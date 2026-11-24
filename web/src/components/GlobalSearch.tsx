import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ItemSummary } from '../../../server/domain/items.ts';
import type { OrderRow } from '../../../server/domain/orders.ts';
import { api, qs } from '../api.ts';
import { Icon } from './icons.tsx';
import { StatusBadge } from './ui.tsx';

const ALL_STATUSES = 'ABERTA,EM_SEPARACAO,EM_PRODUCAO,CONCLUIDA,CANCELADA';

interface Result { key: string; to: string; title: string; detail: string; status?: string; kind: 'OP' | 'Item' }

/** Quick jump to an order or item from anywhere. Ctrl+K focuses it. */
export function GlobalSearch() {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (!term) { setResults([]); return; }
    const timer = setTimeout(() => {
      Promise.all([
        api.get<OrderRow[]>(`/orders${qs({ q: term, status: ALL_STATUSES })}`),
        api.get<ItemSummary[]>(`/items${qs({ q: term })}`),
      ]).then(([orders, items]) => {
        setActive(0);
        setResults([
          ...orders.slice(0, 6).map((o): Result => ({
            key: `o${o.id}`, to: `/ordens/${o.id}`, title: o.number, detail: `${o.item_code} · ${o.item_description}`, status: o.status, kind: 'OP',
          })),
          ...items.slice(0, 5).map((i): Result => ({
            key: `i${i.id}`, to: `/roteiros/${i.id}`, title: i.code, detail: i.description, kind: 'Item',
          })),
        ]);
      }).catch(() => setResults([]));
    }, 180);
    return () => clearTimeout(timer);
  }, [q]);

  const go = (result: Result | undefined) => {
    if (!result) return;
    navigate(result.to);
    setQ('');
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="global-search">
      <Icon name="search" className="global-search-icon" />
      <input
        ref={inputRef} value={q} placeholder="Buscar OP ou item…" aria-label="Buscar OP ou item"
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter') go(results[active]);
          if (e.key === 'Escape') inputRef.current?.blur();
        }}
      />
      <kbd className="kbd">Ctrl K</kbd>
      {open && q.trim() && (
        <div className="global-results">
          {results.length === 0 && <div className="global-empty">Nada encontrado para “{q.trim()}”.</div>}
          {results.map((r, index) => (
            <button key={r.key} type="button" className={`global-result ${index === active ? 'is-active' : ''}`}
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => go(r)}>
              <span className={`kind kind-${r.kind === 'OP' ? 'op' : 'item'}`}>{r.kind}</span>
              <span className="grow"><strong className="mono">{r.title}</strong> <span className="muted">{r.detail}</span></span>
              {r.status && <StatusBadge status={r.status} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
