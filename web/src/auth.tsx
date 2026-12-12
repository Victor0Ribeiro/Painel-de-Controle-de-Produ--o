import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Capability } from '../../server/permissions.ts';
import { api, MUST_CHANGE_EVENT, UNAUTHORIZED_EVENT } from './api.ts';
import { clearKept, Field, Modal } from './components/ui.tsx';
import Login from './pages/Login.tsx';

/** Logged-in collaborator, as returned by /api/auth/me. */
export interface Me {
  id: number;
  name: string;
  registration: string;
  roles: string[];
  master: boolean;
  method: 'office' | 'badge';
  /** Still using the provisional PIN/password set by PPCP, RH or TI. */
  mustChange: boolean;
  ledSectorId: number | null;
  capabilities: Capability[];
}

interface AuthValue {
  me: Me;
  can: (capability: Capability) => boolean;
  logout: () => Promise<void>;
  changeSecret: () => void;
}

const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth fora do AuthGate');
  return value;
}

/** The answer boot.js started before the app loaded (used once: later checks go to the server). */
function takeEarlyMe(): Promise<Me | null | undefined> {
  const holder = window as Window & { __mrpMe?: Promise<Me | null | undefined> };
  const early = holder.__mrpMe;
  holder.__mrpMe = undefined;
  return early ?? Promise.resolve(undefined);
}

/** Shows the login screen until there is a valid session; then renders the app. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [askChange, setAskChange] = useState(false);

  // Screens kept in memory belong to whoever was logged in: another person starts clean.
  const login = useCallback((user: Me) => {
    clearKept();
    setMe(user);
    setAskChange(user.mustChange);
  }, []);

  useEffect(() => {
    // web/public/boot.js already asked while the app was downloading; ask again only if it could not tell.
    const early = takeEarlyMe();
    early
      .then((user) => (user === undefined ? api.get<Me>('/auth/me') : user))
      .then((user) => (user ? login(user) : setMe(null)))
      .catch(() => setMe(null));
    const onUnauthorized = () => { clearKept(); setMe(null); };
    const onMustChange = () => { api.get<Me>('/auth/me').then(login).catch(() => setMe(null)); };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    window.addEventListener(MUST_CHANGE_EVENT, onMustChange);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      window.removeEventListener(MUST_CHANGE_EVENT, onMustChange);
    };
  }, [login]);

  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => undefined);
    clearKept();
    setMe(null);
  }, []);

  if (me === undefined) return <div className="splash"><span className="brand-mark" /></div>;
  if (me === null) return <Login onLogin={login} />;
  const can = (capability: Capability) => me.capabilities.includes(capability);
  // The server refuses everything else until a provisional PIN/password is replaced.
  if (me.mustChange) {
    return (
      <div className="splash">
        <ChangeSecretDialog me={me} onClose={logout} onChanged={setMe} />
      </div>
    );
  }
  return (
    <AuthContext.Provider value={{ me, can, logout, changeSecret: () => setAskChange(true) }}>
      {children}
      {askChange && (
        <ChangeSecretDialog me={me} onClose={() => setAskChange(false)} onChanged={(user) => { setMe(user); setAskChange(false); }} />
      )}
    </AuthContext.Provider>
  );
}

function ChangeSecretDialog({ me, onClose, onChanged }: { me: Me; onClose: () => void; onChanged: (me: Me) => void }) {
  const isPin = me.method === 'badge';
  const noun = isPin ? 'PIN' : 'senha';
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== repeat) {
      setError(`A confirmação não confere com ${isPin ? 'o novo PIN' : 'a nova senha'}.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onChanged(await api.post<Me>('/auth/change-secret', { current, next }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const inputProps = isPin
    ? { inputMode: 'numeric' as const, pattern: '\\d*', maxLength: 6, className: 'input input-lg mono' }
    : { className: 'input' };

  return (
    <Modal title={me.mustChange ? `Crie ${isPin ? 'seu PIN' : 'sua senha'}` : `Trocar ${noun}`} onClose={onClose}>
      <form className="login-form" onSubmit={(e) => void submit(e)}>
        {me.mustChange && (
          <p className="muted" style={{ margin: 0 }}>
            Você está usando {isPin ? 'um PIN provisório' : 'uma senha provisória'}. Crie {isPin ? 'um PIN só seu (4 a 6 números)' : 'uma senha só sua (mínimo 8 caracteres)'}.
          </p>
        )}
        <Field label={`${isPin ? 'PIN' : 'Senha'} atual`}>
          <input autoFocus type="password" autoComplete="current-password" {...inputProps} value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label={isPin ? 'Novo PIN' : 'Nova senha'}>
          <input type="password" autoComplete="new-password" {...inputProps} value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Repita">
          <input type="password" autoComplete="new-password" {...inputProps} value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </Field>
        {error && <div className="error-box" role="alert">{error}</div>}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>{me.mustChange ? 'Sair' : 'Cancelar'}</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !current || !next || !repeat}>{busy ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </form>
    </Modal>
  );
}
