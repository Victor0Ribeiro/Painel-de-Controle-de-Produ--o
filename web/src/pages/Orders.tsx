import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { OrderRow } from '../../../server/domain/orders.ts';
import type { Dashboard } from '../../../server/domain/reports.ts';
import { api, qs } from '../api.ts';
import { ExportMenu } from '../components/ExportMenu.tsx';
import { Icon } from '../components/icons.tsx';
import { Empty, ErrorBox, Field, Loading, PageHeader, PriorityBadge, Progress, StatusBadge, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtQty, isLate } from '../format.ts';

const ACTIVE = 'ABERTA,EM_SEPARACAO,EM_PRODUCAO';
const ALL = 'ABERTA,EM_SEPARACAO,EM_PRODUCAO,CONCLUIDA,CANCELADA';

export default function Orders() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [selected, setSelected] = useState<number[]>([]);
  const [showFilters, setShowFilters] = useState(Boolean(params.get('from') || params.get('to')));
  const status = params.get('status') ?? ACTIVE;
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const dateField = params.get('dateField') ?? 'created';
  const onlyLate = params.get('late') === '1';
  const showChildren = params.get('children') !== '0';

  const query = qs({ q: params.get('q'), status, from, to, dateField, topLevelOnly: showChildren ? undefined : '1' });
  const { data, error, loading } = useLoad(() => api.get<OrderRow[]>(`/orders${query}`), query, { keep: true });
  const counts = useLoad(() => api.get<Dashboard>('/reports/dashboard'), 'counts', { keep: true }).data?.orders_by_status ?? {};
  const rows = (data ?? []).filter((o) => !onlyLate || isLate(o.due_date, o.status));
  useEffect(() => setSelected([]), [query, onlyLate]);

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([key, value]) => { if (value) next.set(key, value); else next.delete(key); });
    setParams(next, { replace: true });
  };

  const sum = (...keys: string[]) => keys.reduce((n, k) => n + (counts[k] ?? 0), 0);
  const tabValue = onlyLate ? 'LATE' : status;
  const tabs = [
    { value: ACTIVE, label: 'Em aberto', count: sum('ABERTA', 'EM_SEPARACAO', 'EM_PRODUCAO') },
    { value: 'ABERTA', label: 'Abertas', count: sum('ABERTA') },
    { value: 'EM_SEPARACAO', label: 'Em separação', count: sum('EM_SEPARACAO') },
    { value: 'EM_PRODUCAO', label: 'Em produção', count: sum('EM_PRODUCAO') },
    { value: 'LATE', label: 'Atrasadas' },
    { value: 'CONCLUIDA', label: 'Concluídas', count: sum('CONCLUIDA') },
    { value: 'CANCELADA', label: 'Canceladas', count: sum('CANCELADA') },
    { value: ALL, label: 'Todas' },
  ];
  const onTab = (value: string) => set(value === 'LATE' ? { status: ACTIVE, late: '1' } : { status: value, late: '' });

  const allSelected = rows.length > 0 && rows.every((o) => selected.includes(o.id));
  const toggle = (id: number) => setSelected((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const exportIds = selected.length > 0 ? selected : rows.map((o) => o.id);

  return (
    <>
      <PageHeader
        title="Ordens de produção"
        subtitle="Acompanhe, filtre e exporte as OPs. Clique em uma linha para abrir."
        actions={
          <ExportMenu ids={exportIds} label={selected.length > 0 ? `Exportar ${selected.length}` : `Exportar ${rows.length}`} />
        }
      />

      <Tabs value={tabValue} onChange={onTab} options={tabs} />

      <div className="card">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() }); }}>
          <div className="grow-field search-box">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Buscar por nº da OP, código ou descrição do item" value={q}
              onChange={(e) => setQ(e.target.value)} onBlur={() => set({ q: q.trim() })} />
          </div>
          <button type="button" className={`btn ${showFilters ? 'btn-ghost' : ''}`} onClick={() => setShowFilters((v) => !v)}>
            <Icon name="calendar" size={16} /> Período
          </button>
          <label className="check"><input type="checkbox" checked={showChildren} onChange={(e) => set({ children: e.target.checked ? '' : '0' })} /> OPs filhas</label>
        </form>
        {showFilters && (
          <div className="toolbar">
            <Field label="Filtrar pela data de">
              <select className="input" value={dateField} onChange={(e) => set({ dateField: e.target.value })}>
                <option value="created">Emissão</option>
                <option value="due">Entrega</option>
                <option value="finished">Conclusão</option>
              </select>
            </Field>
            <Field label="De"><input type="date" className="input" value={from} onChange={(e) => set({ from: e.target.value })} /></Field>
            <Field label="Até"><input type="date" className="input" value={to} onChange={(e) => set({ to: e.target.value })} /></Field>
            {(from || to) && <button type="button" className="btn btn-ghost" onClick={() => set({ from: '', to: '' })}>Limpar período</button>}
          </div>
        )}

        {selected.length > 0 && (
          <div className="selection-bar">
            <strong>{selected.length} selecionada(s)</strong>
            <ExportMenu ids={selected} compact />
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelected([])}>Limpar seleção</button>
          </div>
        )}

        <ErrorBox error={error} />
        <Loading show={loading && !data} />
        {data && rows.length === 0 && <Empty icon="orders">Nenhuma ordem encontrada com esses filtros.</Empty>}

        {rows.length > 0 && (
          <>
            <div className="table-wrap orders-table">
              <table>
                <thead>
                  <tr>
                    <th className="check-cell">
                      <input type="checkbox" aria-label="Selecionar todas" checked={allSelected}
                        onChange={() => setSelected(allSelected ? [] : rows.map((o) => o.id))} />
                    </th>
                    <th>OP</th><th>Item</th><th className="num">Qtd</th><th>Situação</th><th>Etapa atual</th>
                    <th>Progresso</th><th>Entrega</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => {
                    const late = isLate(o.due_date, o.status);
                    return (
                      <tr key={o.id} className={`clickable ${late ? 'is-late' : ''} ${selected.includes(o.id) ? 'is-selected' : ''}`} onClick={() => navigate(`/ordens/${o.id}`)}>
                        <td className="check-cell" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" aria-label={`Selecionar ${o.number}`} checked={selected.includes(o.id)} onChange={() => toggle(o.id)} />
                        </td>
                        <td className="nowrap">
                          <div className="cell-title">{o.number} <PriorityBadge priority={o.priority} /></div>
                          <div className="cell-sub">{o.parent_number ? `filha de ${o.parent_number}` : `emitida ${fmtDate(o.created_at)}`}</div>
                        </td>
                        <td><div className="cell-title mono">{o.item_code}</div><div className="cell-sub">{o.item_description}</div></td>
                        <td className="num nowrap">{fmtQty(o.quantity)} {o.unit}</td>
                        <td><StatusBadge status={o.status} /></td>
                        <td>{o.current_process ?? '—'}<div className="cell-sub">{o.current_operators ?? ''}</div></td>
                        <td><Progress done={o.ops_done} total={o.ops_total} /></td>
                        <td className={`nowrap ${late ? 'qty-short' : ''}`}>{late && <Icon name="alert" size={14} />} {fmtDate(o.due_date)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="order-cards">
              {rows.map((o) => (
                <Link key={o.id} to={`/ordens/${o.id}`} className={`order-card ${isLate(o.due_date, o.status) ? 'is-late' : ''}`}>
                  <div className="order-card-top"><strong>{o.number} <PriorityBadge priority={o.priority} /></strong><StatusBadge status={o.status} /></div>
                  <div className="small"><span className="mono strong">{o.item_code}</span> {o.item_description}</div>
                  <div className="row small muted" style={{ justifyContent: 'space-between', marginTop: 6 }}>
                    <span>{fmtQty(o.quantity)} {o.unit} · {o.current_process ?? 'concluída'}</span>
                    <span className={isLate(o.due_date, o.status) ? 'qty-short' : ''}>entrega {fmtDate(o.due_date)}</span>
                  </div>
                  <div style={{ marginTop: 8 }}><Progress done={o.ops_done} total={o.ops_total} /></div>
                </Link>
              ))}
            </div>
            <p className="muted small" style={{ margin: '12px 0 0' }}>{rows.length} ordem(ns) · marque as caixas para exportar ou imprimir só algumas.</p>
          </>
        )}
      </div>
    </>
  );
}
