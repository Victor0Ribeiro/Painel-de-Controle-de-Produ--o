import { Link, useSearchParams } from 'react-router-dom';
import type { HistoryRow } from '../../../server/domain/reports.ts';
import { api, qs } from '../api.ts';
import { Empty, ErrorBox, Field, Loading, PageHeader, StatusBadge, useLoad } from '../components/ui.tsx';
import { daysFromToday, fmtDateTime, fmtQty, today } from '../format.ts';
import { useResources } from '../resources.tsx';

const PRESETS: Array<[string, number]> = [['Hoje', 0], ['7 dias', 6], ['30 dias', 29]];

export default function History() {
  const [params, setParams] = useSearchParams();
  const res = useResources();
  const filters = {
    from: params.get('from') ?? today(),
    to: params.get('to') ?? today(),
    processId: params.get('processId') ?? '',
    operatorId: params.get('operatorId') ?? '',
    workstationId: params.get('workstationId') ?? '',
    q: params.get('q') ?? '',
  };
  const key = qs(filters);
  const { data, error, loading } = useLoad(() => api.get<HistoryRow[]>(`/reports/history${key}`), key, { keep: true });

  const set = (patch: Partial<typeof filters>) => {
    const next = { ...filters, ...patch };
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  };
  const finished = (data ?? []).filter((r) => r.status === 'CONCLUIDA');
  const totalQty = finished.reduce((sum, r) => sum + r.qty_done, 0);
  const orders = new Set((data ?? []).map((r) => r.order_id)).size;

  return (
    <>
      <PageHeader title="Histórico" subtitle="Quais ordens passaram por cada setor, posto e pessoa no período escolhido." />
      <div className="card">
        <div className="toolbar">
          <Field label="De"><input type="date" className="input" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></Field>
          <Field label="Até"><input type="date" className="input" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></Field>
          <div className="row" style={{ gap: 6 }}>
            {PRESETS.map(([label, days]) => (
              <button key={label} type="button" className="btn btn-sm" onClick={() => set({ from: daysFromToday(-days), to: today() })}>{label}</button>
            ))}
          </div>
        </div>
        <div className="toolbar">
          <Field label="Setor">
            <select className="input" value={filters.processId} onChange={(e) => set({ processId: e.target.value })}>
              <option value="">Todos</option>
              {res.processes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Posto / máquina">
            <select className="input" value={filters.workstationId} onChange={(e) => set({ workstationId: e.target.value })}>
              <option value="">Todos</option>
              {res.workstations.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </Field>
          <Field label="Operador">
            <select className="input" value={filters.operatorId} onChange={(e) => set({ operatorId: e.target.value })}>
              <option value="">Todos</option>
              {res.operators.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.registration})</option>)}
            </select>
          </Field>
          <Field label="OP / item"><input className="input" value={filters.q} placeholder="Buscar" onChange={(e) => set({ q: e.target.value })} /></Field>
        </div>
      </div>

      <div className="grid grid-stats">
        <div className="stat"><div className="stat-value">{data?.length ?? 0}</div><div className="stat-label">Apontamentos</div></div>
        <div className="stat"><div className="stat-value">{finished.length}</div><div className="stat-label">Etapas concluídas</div></div>
        <div className="stat"><div className="stat-value">{orders}</div><div className="stat-label">OPs diferentes</div></div>
        <div className="stat"><div className="stat-value">{fmtQty(totalQty)}</div><div className="stat-label">Peças/qtd concluída</div></div>
      </div>

      <div className="card">
        <ErrorBox error={error} />
        <Loading show={loading && !data} />
        {data?.length === 0 && <Empty>Nenhuma movimentação no período.</Empty>}
        {data && data.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Início</th><th>Fim</th><th>OP</th><th>Item</th><th>Setor</th><th>Posto</th><th>Operador(es)</th><th className="num">Qtd</th><th className="num">Min</th><th /></tr></thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.operation_id}>
                    <td className="nowrap">{fmtDateTime(r.started_at)}</td>
                    <td className="nowrap">{fmtDateTime(r.finished_at)}</td>
                    <td className="nowrap"><Link to={`/ordens/${r.order_id}`}>{r.order_number}</Link></td>
                    <td><span className="mono">{r.item_code}</span> <span className="muted small">{r.item_description}</span></td>
                    <td>{r.process_name}</td>
                    <td>{r.workstation_name ?? '—'}</td>
                    <td>{r.operators ?? '—'}</td>
                    <td className="num">{r.status === 'CONCLUIDA' ? fmtQty(r.qty_done) : '—'}</td>
                    <td className="num">{r.minutes ?? '—'}</td>
                    <td>{r.status !== 'CONCLUIDA' && <StatusBadge status={r.status} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
