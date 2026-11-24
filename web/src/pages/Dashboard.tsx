import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import type { Dashboard as DashboardData } from '../../../server/domain/reports.ts';
import { api } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { ActionTile, Empty, ErrorBox, Kpi, PageHeader, StatusBadge, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime } from '../format.ts';

const REFRESH_MS = 30_000;

const greeting = (): string => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
};

export default function Dashboard() {
  const { data, error, reload } = useLoad(() => api.get<DashboardData>('/reports/dashboard'), 'dash');
  useEffect(() => {
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  const s = data?.orders_by_status ?? {};
  const load = (data?.load_by_process ?? []).filter((p) => p.pending + p.in_progress > 0);
  const maxLoad = Math.max(1, ...load.map((p) => p.pending + p.in_progress));
  const late = data?.late_orders.length ?? 0;

  return (
    <>
      <PageHeader
        title={`${greeting()}! Este é o painel da fábrica`}
        subtitle={data ? `Hoje, ${fmtDate(data.today)} · atualiza sozinho a cada 30 segundos` : 'Carregando…'}
      />
      <ErrorBox error={error} />

      <div className="actions-grid">
        <ActionTile to="/ordens/nova" icon="plus" tone="accent" title="Emitir nova OP" description="Escolha o produto, revise o material e defina quem faz" />
        <ActionTile to="/almoxarifado" icon="package" tone="purple" title="Separar material" description="Lista de separação por OP e por etapa"
          badge={(data?.picking_pending ?? 0) > 0 ? <span className="count">{data?.picking_pending}</span> : undefined} />
        <ActionTile to="/meu-posto" icon="user" tone="info" title="Apontar produção" description="Fila do operador: iniciar e apontar etapas" />
        <ActionTile to="/estoque" icon="warehouse" tone="ok" title="Consultar estoque" description="Disponível, reservado e separado por item" />
      </div>

      <div className="section-title"><Icon name="dashboard" size={14} /> Situação agora</div>
      <div className="kpis">
        <Kpi label="OPs abertas" value={s.ABERTA ?? 0} icon="orders" to="/ordens?status=ABERTA" />
        <Kpi label="Em separação" value={s.EM_SEPARACAO ?? 0} icon="package" tone="purple" to="/almoxarifado" />
        <Kpi label="Em produção" value={s.EM_PRODUCAO ?? 0} icon="factory" tone="info" to="/producao" />
        <Kpi label="Atrasadas" value={late} icon="alert" tone={late > 0 ? 'danger' : 'ok'} to="/ordens?late=1" />
        <Kpi label="Etapas feitas hoje" value={data?.finished_today ?? 0} icon="check" tone="ok" to="/historico" />
        <Kpi label="Aguardando material" value={data?.picking_pending ?? 0} icon="clipboardCheck" tone="warn" to="/almoxarifado" />
      </div>

      <div className="grid grid-main">
        <div>
          <section className="card">
            <div className="card-head">
              <h2><Icon name="factory" /> Carga por setor</h2>
              <div className="legend"><span><i style={{ background: 'var(--info)' }} />em andamento</span><span><i style={{ background: 'color-mix(in srgb, var(--info) 35%, transparent)' }} />na fila</span></div>
            </div>
            {data && load.length === 0 && <Empty icon="check">Nenhuma etapa aberta na fábrica.</Empty>}
            <div className="bars">
              {load.map((p) => (
                <Link key={p.process_id} to="/producao" className="bar-row" style={{ color: 'inherit', textDecoration: 'none' }}>
                  <Icon name={processIcon(p.process_code)} size={16} />
                  <span className="ellipsis">{p.process_name}</span>
                  <span className="bar-track">
                    <span className="bar-fill-active" style={{ width: `${(p.in_progress / maxLoad) * 100}%` }} />
                    <span className="bar-fill-queue" style={{ width: `${(p.pending / maxLoad) * 100}%` }} />
                  </span>
                  <span className="bar-count">{p.in_progress > 0 ? `${p.in_progress} + ` : ''}{p.pending}</span>
                </Link>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-head"><h2><Icon name="play" /> Em andamento agora</h2><span className="count">{data?.active_operations.length ?? 0}</span></div>
            {data?.active_operations.length === 0 && <Empty icon="clock">Ninguém trabalhando em uma etapa neste momento.</Empty>}
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
              {data?.active_operations.map((op) => (
                <Link key={`${op.order_id}-${op.process_name}`} to={`/ordens/${op.order_id}`} className="ticket is-active" style={{ color: 'inherit', textDecoration: 'none' }}>
                  <div className="ticket-top"><strong>{op.order_number}</strong><span className="muted small">{fmtDateTime(op.started_at)}</span></div>
                  <div className="strong">{op.process_name} <span className="mono muted">· {op.item_code}</span></div>
                  <div className="muted small">{op.workstation_name ?? 'sem posto'} — {op.operators ?? 'sem operador'}</div>
                </Link>
              ))}
            </div>
          </section>
        </div>

        <div>
          <section className="card">
            <div className="card-head"><h2><Icon name="alert" /> OPs atrasadas</h2>{late > 0 && <span className="badge badge-late no-dot">{late}</span>}</div>
            {data && late === 0 && <Empty icon="check">Tudo dentro do prazo.</Empty>}
            <div className="stack">
              {data?.late_orders.map((o) => (
                <Link key={o.id} to={`/ordens/${o.id}`} className="order-card is-late">
                  <div className="order-card-top"><strong>{o.number}</strong><StatusBadge status={o.status} /></div>
                  <div className="small"><span className="mono">{o.item_code}</span> {o.item_description}</div>
                  <div className="small qty-short">entrega era {fmtDate(o.due_date)}</div>
                </Link>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-head"><h2><Icon name="history" /> Últimos apontamentos</h2><Link to="/historico" className="small">ver histórico</Link></div>
            <ul className="feed">
              {data?.recent_events.map((e) => (
                <li key={e.id}>
                  <span className={`feed-dot t-${e.type}`} />
                  <div>
                    <div>{e.message}</div>
                    <div className="feed-meta"><Link to={`/ordens/${e.order_id}`}>{e.order_number}</Link> · {fmtDateTime(e.created_at)}</div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}

