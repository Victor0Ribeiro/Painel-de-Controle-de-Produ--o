import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon, type IconName } from './icons.tsx';
import type { Item } from '../../../server/domain/items.ts';
import type { Operator } from '../../../server/domain/resources.ts';
import { api, qs } from '../api.ts';
import { ITEM_TYPE_LABEL, OP_STATUS_LABEL, ORDER_STATUS_LABEL, PRIORITY_LABEL, SALES_STATUS_LABEL, SHIFT_LABEL, fmtQty } from '../format.ts';

/* ---------- data loading ---------- */

export interface Loaded<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (value: T) => void;
}

/*
 * Last answer of screens that opt in with `{ keep: true }`: reopening the screen shows it at once
 * while the fresh one loads (each request to the server takes ~0.3 s from the factory). Only for
 * read-only lists; forms load fresh so nobody edits stale values. Cleared on login and logout.
 */
const KEPT_MAX = 60;
const kept = new Map<string, unknown>();

export function clearKept(): void {
  kept.clear();
}

function keep(slot: string, value: unknown): void {
  kept.delete(slot);
  kept.set(slot, value);
  if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string);
}

/**
 * Loads data on mount and whenever `key` changes; keeps previous data while reloading.
 * `keep`: show the last answer of this same loader and key right away, then refresh it.
 */
export function useLoad<T>(loader: () => Promise<T>, key: string, options: { keep?: boolean } = {}): Loaded<T> {
  // The loader's code tells screens apart (two screens may use the same key).
  const slot = options.keep ? `${loader.toString()}|${key}` : null;
  const [data, setDataState] = useState<T | undefined>(() => (slot ? (kept.get(slot) as T | undefined) : undefined));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const slotRef = useRef(slot);
  slotRef.current = slot;

  useEffect(() => {
    let active = true;
    const current = slotRef.current;
    if (current && kept.has(current)) setDataState(kept.get(current) as T);
    setLoading(true);
    loaderRef.current()
      .then((value) => {
        if (current) keep(current, value);
        if (active) { setDataState(value); setError(null); }
      })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [key, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((value: T) => {
    if (slotRef.current) keep(slotRef.current, value);
    setDataState(value);
  }, []);
  return { data, error, loading, reload, setData };
}

/**
 * Calls `refresh` every `ms` while the screen is visible. A hidden tab or a locked phone asks
 * nothing from the server; coming back refreshes at once.
 */
export function usePolling(refresh: () => void, ms: number): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    let timer: number | undefined;
    const start = () => { if (timer === undefined) timer = window.setInterval(() => refreshRef.current(), ms); };
    const stop = () => { window.clearInterval(timer); timer = undefined; };
    const onVisibility = () => {
      if (document.hidden) { stop(); return; }
      refreshRef.current();
      start();
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [ms]);
}

/* ---------- toasts ---------- */

type ToastKind = 'ok' | 'error';
const TOAST_EVENT = 'mrp-toast';

export function toast(message: string, kind: ToastKind = 'ok'): void {
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { message, kind } }));
}

/** Runs an async action and reports failure as an error toast. Returns undefined on failure. */
export async function attempt<T>(action: () => Promise<T>, success?: string): Promise<T | undefined> {
  try {
    const result = await action();
    if (success) toast(success);
    return result;
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
    return undefined;
  }
}

export function Toaster() {
  const [items, setItems] = useState<Array<{ id: number; message: string; kind: ToastKind }>>([]);
  useEffect(() => {
    let seq = 0;
    const onToast = (event: Event) => {
      const { message, kind } = (event as CustomEvent<{ message: string; kind: ToastKind }>).detail;
      const id = ++seq;
      setItems((list) => [...list, { id, message, kind }]);
      setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3000);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, []);
  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <Icon name={t.kind === 'error' ? 'alert' : 'check'} size={16} />{t.message}
        </div>
      ))}
    </div>
  );
}

/* ---------- small presentational pieces ---------- */

export function StatusBadge({ status }: { status: string }) {
  const label = ORDER_STATUS_LABEL[status] ?? OP_STATUS_LABEL[status] ?? SALES_STATUS_LABEL[status] ?? status;
  return <span className={`badge badge-${status.toLowerCase()}`}>{label}</span>;
}

export function PriorityBadge({ priority }: { priority: number }) {
  if (priority === 2) return null;
  return <span className={`badge prio-${priority}`}>{PRIORITY_LABEL[priority]}</span>;
}

export function TypeTag({ type }: { type: string }) {
  return <span className={`tag type-${type.toLowerCase()}`}>{ITEM_TYPE_LABEL[type] ?? type}</span>;
}

export function Progress({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="progress-wrap" title={`${done} de ${total} etapas concluídas`}>
      <div className="progress"><div className="progress-bar" style={{ width: `${pct}%` }} /></div>
      <span className="progress-text">{done}/{total}</span>
    </div>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error-box" role="alert"><Icon name="alert" size={16} />{error}</div> : null;
}

export function Empty({ children, icon = 'layers' }: { children: ReactNode; icon?: IconName }) {
  return <div className="empty"><Icon name={icon} size={30} />{children}</div>;
}

export type Tone = 'accent' | 'info' | 'ok' | 'warn' | 'danger' | 'purple' | 'neutral';

/** Metric tile with an icon; renders as a link when `to` is given. */
export function Kpi({ label, value, icon, tone = 'neutral', to }: { label: string; value: ReactNode; icon: IconName; tone?: Tone; to?: string }) {
  const body = (
    <>
      <span className="kpi-icon"><Icon name={icon} size={20} /></span>
      <span><div className="kpi-value">{value}</div><div className="kpi-label">{label}</div></span>
    </>
  );
  return to
    ? <Link to={to} className={`kpi tone-${tone}`}>{body}</Link>
    : <div className={`kpi tone-${tone}`}>{body}</div>;
}

export function Avatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('');
  return <span className="avatar" aria-hidden>{initials}</span>;
}

export function Tabs<T extends string>({ value, onChange, options }: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string; count?: number }>;
}) {
  return (
    <div className="tabs" role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value}
          className={`tab ${o.value === value ? 'active' : ''}`} onClick={() => onChange(o.value)}>
          {o.label}{o.count !== undefined && <span className="tab-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Loading({ show }: { show: boolean }) {
  return show ? <div className="loading">Carregando…</div> : null;
}

export function PageHeader({ title, subtitle, actions, back }: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <header className="page-header">
      <div>
        {back && <Link to={back.to} className="back-link"><Icon name="arrowLeft" size={14} /> {back.label}</Link>}
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Fechar"><Icon name="x" /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/** Side panel (bottom sheet on phones) for details of one thing, keeping the page uncluttered. */
export function Drawer({ title, subtitle, onClose, children, footer }: {
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="drawer" role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div className="grow"><h2>{title}</h2>{subtitle && <div className="muted small">{subtitle}</div>}</div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Fechar"><Icon name="x" /></button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </aside>
    </div>
  );
}

/** Yes/no confirmation with a clear primary action. */
export function ConfirmDialog({ title, children, confirmLabel, tone = 'primary', onConfirm, onClose, disabled }: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: 'primary' | 'ok' | 'danger';
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await onConfirm(); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose}>
      {children}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Voltar</button>
        <button type="button" className={`btn btn-${tone === 'danger' ? 'danger-solid' : tone}`} disabled={busy || disabled} onClick={() => void run()}>
          {busy ? 'Aguarde…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/** Header of a step-by-step flow (wizard). */
export function Stepper({ steps, current, onSelect }: { steps: string[]; current: number; onSelect?: (index: number) => void }) {
  return (
    <ol className="stepper">
      {steps.map((label, index) => {
        const state = index < current ? 'done' : index === current ? 'current' : 'todo';
        return (
          <li key={label} className={`stepper-item is-${state}`}>
            <button type="button" disabled={!onSelect || index > current} onClick={() => onSelect?.(index)}>
              <span className="stepper-dot">{state === 'done' ? <Icon name="check" size={14} /> : index + 1}</span>
              <span className="stepper-label">{label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Big shortcut button for a daily task. */
export function ActionTile({ to, icon, title, description, tone = 'neutral', badge }: {
  to: string; icon: IconName; title: string; description: string; tone?: Tone; badge?: ReactNode;
}) {
  return (
    <Link to={to} className={`action-tile tone-${tone}`}>
      <span className="kpi-icon"><Icon name={icon} size={22} /></span>
      <span className="grow">
        <span className="action-title">{title} {badge}</span>
        <span className="action-desc">{description}</span>
      </span>
      <Icon name="chevronRight" className="action-arrow" />
    </Link>
  );
}

/** Explains why a step cannot be reported yet (or that it can). */
export function GateNotice({ waitingFor, missingMaterials, compact }: { waitingFor: string[]; missingMaterials: string[]; compact?: boolean }) {
  if (waitingFor.length === 0 && missingMaterials.length === 0) {
    return compact ? <span className="badge badge-ready">liberada</span> : null;
  }
  if (compact) {
    return (
      <span className="badge badge-wait" title={[...waitingFor.map((w) => `aguarda ${w}`), ...missingMaterials.map((m) => `falta separar ${m}`)].join(' · ')}>
        {waitingFor.length > 0 ? `aguarda ${waitingFor.at(-1)}` : 'material não separado'}
      </span>
    );
  }
  return (
    <div className="gate">
      <Icon name="alert" size={18} />
      <div>
        <strong>Ainda não pode ser apontada</strong>
        {waitingFor.length > 0 && <div>Conclua antes: {waitingFor.join(' → ')}</div>}
        {missingMaterials.length > 0 && <div>Material não separado: {missingMaterials.join(', ')}</div>}
      </div>
    </div>
  );
}

/* ---------- operator picker: grouped by shift, shows registration ---------- */

export function OperatorPicker({ operators, value, onChange, single, placeholder = 'Selecionar operador' }: {
  operators: Operator[];
  value: number[];
  onChange: (ids: number[]) => void;
  single?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const selected = operators.filter((o) => value.includes(o.id));
  const groups = useMemo(() => {
    const term = q.trim().toLowerCase();
    const filtered = operators.filter((o) => !term || o.name.toLowerCase().includes(term) || o.registration.includes(term)
      || (o.process_name ?? '').toLowerCase().includes(term));
    // 0 = no shift, listed last.
    const byShift = new Map<number, Operator[]>();
    filtered.forEach((o) => byShift.set(o.shift ?? 0, [...(byShift.get(o.shift ?? 0) ?? []), o]));
    return [...byShift.entries()].sort(([a], [b]) => (a || 9) - (b || 9));
  }, [operators, q]);

  const toggle = (id: number) => {
    if (single) {
      onChange(value.includes(id) ? [] : [id]);
      setOpen(false);
      return;
    }
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  };

  return (
    <div className="picker">
      <button type="button" className={`picker-trigger ${selected.length ? '' : 'is-empty'}`} onClick={() => setOpen(true)}>
        <Icon name={selected.length > 1 ? 'users' : 'user'} size={16} />
        <span>{selected.length ? selected.map((o) => o.name).join(', ') : placeholder}</span>
      </button>
      {open && (
        <Modal title={single ? 'Selecionar operador' : 'Selecionar operadores'} onClose={() => setOpen(false)}>
          <input autoFocus className="input" placeholder="Buscar por nome, matrícula ou setor" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="picker-list">
            {groups.length === 0 && <Empty>Nenhum operador encontrado.</Empty>}
            {groups.map(([shift, list]) => (
              <div key={shift} className="picker-group">
                <div className="picker-group-title">{SHIFT_LABEL(shift)}</div>
                {list.map((o) => (
                  <label key={o.id} className={`picker-row ${value.includes(o.id) ? 'is-on' : ''}`}>
                    <input type={single ? 'radio' : 'checkbox'} checked={value.includes(o.id)} onChange={() => toggle(o.id)} />
                    <span className="picker-name">{o.name}</span>
                    <span className="mono muted">{o.registration}</span>
                    <span className="muted small">{o.process_name ?? ''}</span>
                  </label>
                ))}
              </div>
            ))}
          </div>
          {!single && (
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => onChange([])}>Limpar</button>
              <button type="button" className="btn btn-primary" onClick={() => setOpen(false)}>Confirmar ({value.length})</button>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

/* ---------- item search with dropdown ---------- */

export function ItemSearch({ onSelect, types, placeholder = 'Buscar item por código ou descrição', autoFocus }: {
  onSelect: (item: Item) => void;
  types?: string[];
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [open, setOpen] = useState(false);
  const typesKey = types?.join(',') ?? '';

  useEffect(() => {
    const term = q.trim();
    if (!term) { setResults([]); return; }
    const allowed = typesKey ? typesKey.split(',') : null;
    const timer = setTimeout(() => {
      api.get<Item[]>(`/items${qs({ q: term })}`)
        .then((list) => setResults(list.filter((i) => !allowed || allowed.includes(i.type)).slice(0, 12)))
        .catch(() => setResults([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [q, typesKey]);

  const choose = (item: Item) => {
    onSelect(item);
    setQ('');
    setOpen(false);
  };

  return (
    <div className="search-box">
      <Icon name="search" size={16} />
      <input
        className="input" value={q} placeholder={placeholder} autoFocus={autoFocus}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => { if (e.key === 'Enter' && results[0]) { e.preventDefault(); choose(results[0]); } }}
      />
      {open && results.length > 0 && (
        <ul className="search-results">
          {results.map((item) => (
            <li key={item.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(item)}>
                <span className="mono strong">{item.code}</span>
                <span className="grow">{item.description}</span>
                <span className="muted small">{fmtQty(item.stock)} {item.unit}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
