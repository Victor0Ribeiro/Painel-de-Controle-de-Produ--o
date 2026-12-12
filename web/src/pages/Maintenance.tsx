import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MAINTENANCE_STATUS_LABEL, type MaintenanceStatus, type MaintenanceSummary } from '../../../server/domain/maintenance-types.ts';
import { api, qs } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { ageOf, MaintenanceStatusBadge, PriorityTag, PushToggle, UrgencyBadge } from '../components/MaintenanceUi.tsx';
import { Empty, ErrorBox, PageHeader, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, today } from '../format.ts';

type View = 'abertos' | 'meus' | 'encerrados' | 'todos';

/**
 * Maintenance tickets. Everyone sees the open tickets (so nobody opens the same one twice) and
 * their own; the maintenance team works from here, the most urgent first.
 */
export default function Maintenance() {
  const { can } = useAuth();
  const maintenance = can('maintenance.work');
  const [view, setView] = useState<View>(maintenance ? 'abertos' : 'meus');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<MaintenanceStatus | null>(null);
  const query = view === 'meus' ? { status: 'todos', mine: '1', q } : { status: view === 'abertos' && status ? status : view, q };
  const list = useLoad(() => api.get<MaintenanceSummary[]>(`/maintenance${qs(query)}`), `maintenance-${JSON.stringify(query)}`, { keep: true });
  const rows = list.data ?? [];
  const counts = (view === 'abertos' && !status ? rows : []).reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
  const stopped = rows.filter((r) => r.machine_stopped && r.status !== 'ENCERRADO' && r.status !== 'CANCELADO').length;

  return (
    <>
      <PageHeader
        title="Chamados de manutenção"
        subtitle="Qualquer pessoa abre; a manutenção atende, documenta e encerra."
        actions={(
          <>
            {maintenance && <PushToggle />}
            <Link to="/manutencao/novo" className="btn btn-primary"><Icon name="plus" size={16} /> Abrir chamado</Link>
          </>
        )}
      />
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="chips">
          {(['abertos', 'meus', 'encerrados', 'todos'] as View[]).map((v) => (
            <button key={v} type="button" className={`chip ${view === v ? 'active' : ''}`} onClick={() => { setView(v); setStatus(null); }}>
              {{ abertos: 'Em aberto', meus: 'Abertos por mim', encerrados: 'Encerrados', todos: 'Todos' }[v]}
            </button>
          ))}
        </div>
        <input className="input input-sm" style={{ maxWidth: 280 }} placeholder="Buscar nº, máquina ou descrição" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {view === 'abertos' && (
        <div className="chips" style={{ marginBottom: 12 }}>
          {status && <button type="button" className="chip active" onClick={() => setStatus(null)}>{MAINTENANCE_STATUS_LABEL[status]} <Icon name="x" size={12} /></button>}
          {!status && Object.entries(counts).map(([s, n]) => (
            <button key={s} type="button" className="chip" onClick={() => setStatus(s as MaintenanceStatus)}>{MAINTENANCE_STATUS_LABEL[s as MaintenanceStatus]}: {n}</button>
          ))}
          {!status && stopped > 0 && <span className="badge urg-parou"><Icon name="alert" size={12} /> {stopped} {stopped === 1 ? 'máquina parada' : 'máquinas paradas'}</span>}
        </div>
      )}
      <ErrorBox error={list.error} />
      {list.data && rows.length === 0 ? (
        <section className="card"><Empty icon="wrench">{view === 'abertos' ? 'Nenhum chamado em aberto.' : 'Nenhum chamado encontrado.'}</Empty></section>
      ) : (
        <ul className="mticket-list">
          {rows.map((r) => (
            <li key={r.id} className={`mticket mticket-${r.urgency.toLowerCase()}`}>
              <Link to={`/manutencao/${r.id}`}>
                <div className="mticket-top">
                  <span className="mono strong">{r.number}</span>
                  <MaintenanceStatusBadge status={r.status} />
                  <UrgencyBadge urgency={r.urgency} />
                  <PriorityTag priority={r.priority} />
                  {r.plan_id && r.due_date && (
                    <span className={`badge ${r.status !== 'ENCERRADO' && r.status !== 'CANCELADO' && r.due_date < today() ? 'urg-parou' : 'mstatus-analise'}`}>
                      <Icon name="calendar" size={12} /> Programada · {fmtDate(r.due_date)}
                    </span>
                  )}
                </div>
                <div className="mticket-machine">
                  <Icon name="wrench" size={14} />
                  <span className="strong">{r.machine_code ? `${r.machine_code} · ${r.machine_name}` : 'Sem máquina'}</span>
                  {r.sector_name && <span className="muted small">{r.sector_name}</span>}
                </div>
                <p className="mticket-desc">{r.description}</p>
                <div className="small muted">
                  {r.opened_by_name ?? '—'} · {fmtDateTime(r.opened_at)}
                  {r.closed_at ? ` · encerrado ${fmtDateTime(r.closed_at)}` : ` · ${ageOf(r.opened_at)}`}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
