import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import type { Me } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { Field } from '../components/ui.tsx';

type Mode = 'badge' | 'office';

/** Two ways in: shop floor by badge + PIN, office by e-mail + password. */
export default function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [mode, setMode] = useState<Mode>('badge');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [registration, setRegistration] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const me = mode === 'office'
        ? await api.post<Me>('/auth/office', { email: email.trim(), password })
        : await api.post<Me>('/auth/badge', { registration: registration.trim(), pin });
      onLogin(me);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const choose = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  const ready = mode === 'badge' ? registration.trim() && pin : email.trim() && password;

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark"><Icon name="factory" size={20} /></span>
          <div><div className="login-title">MRP <b>Bancadas</b></div><div className="muted small">Painel de controle de produção</div></div>
        </div>

        <div className="login-options" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'badge'} className={`login-option ${mode === 'badge' ? 'active' : ''}`} onClick={() => choose('badge')}>
            <Icon name="user" size={22} />
            <span><strong>Crachá e PIN</strong><small>Chão de fábrica</small></span>
          </button>
          <button type="button" role="tab" aria-selected={mode === 'office'} className={`login-option ${mode === 'office' ? 'active' : ''}`} onClick={() => choose('office')}>
            <Icon name="users" size={22} />
            <span><strong>E-mail e senha</strong><small>Escritório</small></span>
          </button>
        </div>

        <form className="login-form" onSubmit={(e) => void submit(e)}>
          {mode === 'badge' ? (
            <>
              <Field label="Número do crachá">
                <input autoFocus className="input input-lg mono" value={registration} autoComplete="username" placeholder="Ex.: 1002"
                  onChange={(e) => setRegistration(e.target.value.toUpperCase())} />
              </Field>
              <Field label="PIN">
                <input className="input input-lg mono" type="password" inputMode="numeric" pattern="\d*" maxLength={6} autoComplete="current-password"
                  value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
              </Field>
            </>
          ) : (
            <>
              <Field label="E-mail">
                <input autoFocus className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Senha">
                <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            </>
          )}
          {error && <div className="error-box" role="alert"><Icon name="alert" size={16} />{error}</div>}
          <button type="submit" className="btn btn-primary btn-lg" disabled={busy || !ready}>{busy ? 'Entrando…' : 'Entrar'}</button>
        </form>
        <p className="muted small login-foot">Esqueceu o PIN ou a senha? Procure o PPCP, o RH ou a TI.</p>
      </div>
    </div>
  );
}
