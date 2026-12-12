import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { STOP_REASON_LABEL, URGENCY_LABEL, type TvOrder, type TvPanel as Panel } from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { ageOf } from '../components/MaintenanceUi.tsx';
import { fmtDate, fmtQty } from '../format.ts';

const REFRESH_MS = 30_000;

/** Big screen for the factory floor: refreshes by itself, readable from a distance. */
export default function TvPanel() {
  const [data, setData] = useState<Panel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => new Date());

  useEffect(() => {
    let alive = true;
    const load = () => api.get<Panel>('/tv')
      .then((next) => { if (alive) { setData(next); setError(null); } })
      .catch((e: Error) => { if (alive) setError(e.message); });
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    const tick = window.setInterval(() => setClock(new Date()), 1000);
    return () => { alive = false; window.clearInterval(timer); window.clearInterval(tick); };
  }, []);

  const fullscreen = () => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen().catch(() => undefined));

  return (
    <div className="tv">
      <header className="tv-head">
        <div>
          <div className="tv-title">Produção agora</div>
          <div className="tv-sub">{clock.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}</div>
        </div>
        <div className="tv-clock">{clock.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>
        <div className="tv-tools">
          <button type="button" className="tv-btn" onClick={fullscreen} aria-label="Tela cheia"><Icon name="monitor" size={18} /></button>
          <Link to="/" className="tv-btn" aria-label="Sair do painel"><Icon name="x" size={18} /></Link>
        </div>
      </header>
      {error && <div className="tv-error">Sem atualização: {error}</div>}
      {data && (
        <>
          <div className="tv-kpis">
            <Kpi label="Em produção" value={data.in_progress.length} />
            <Kpi label="Entregas hoje" value={data.due_today.length} />
            <Kpi label="Atrasadas" value={data.late.length} tone={data.late.length ? 'bad' : undefined} />
            <Kpi label="Concluídas hoje" value={data.finished_today} tone="good" />
            <Kpi label="Máquinas paradas" value={data.stopped_machines.length} tone={data.stopped_machines.length ? 'bad' : undefined} />
            <Kpi label="Chamados urgentes" value={data.urgent_maintenance} tone={data.urgent_maintenance ? 'bad' : undefined} />
            <Kpi label="Preventivas atrasadas" value={data.overdue_preventives} tone={data.overdue_preventives ? 'warn' : undefined} />
          </div>
          {data.stopped_machines.length > 0 && (
            <section className="tv-stopped">
              {data.stopped_machines.map((m) => (
                <div key={m.order_number} className="tv-stop">
                  <Icon name="wrench" size={28} />
                  <div>
                    <div className="tv-stop-name">{m.code} · {m.name}</div>
                    <div>{m.workstation_name ?? 'sem posto'} · {URGENCY_LABEL[m.urgency]} · parada {ageOf(m.opened_at)} · {m.order_number}</div>
                  </div>
                </div>
              ))}
            </section>
          )}
          {data.stopped_stations.length > 0 && (
            <section className="tv-stopped tv-stopped-warn">
              {data.stopped_stations.map((s) => (
                <div key={s.id} className="tv-stop">
                  <Icon name="clock" size={28} />
                  <div>
                    <div className="tv-stop-name">{s.workstation_name} · posto parado</div>
                    <div>{STOP_REASON_LABEL[s.reason]}{s.notes ? ` · ${s.notes}` : ''} · {ageOf(s.started_at)}</div>
                  </div>
                </div>
              ))}
            </section>
          )}
          <div className="tv-cols">
            <OrderColumn title="Atrasadas" orders={data.late} tone="bad" empty="Nenhuma OP atrasada" />
            <OrderColumn title="Em produção" orders={data.in_progress} empty="Nenhuma OP em produção agora" />
            <OrderColumn title="Entregas de hoje" orders={data.due_today} empty="Nenhuma entrega para hoje" />
          </div>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: number; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className={`tv-kpi ${tone ? `tv-${tone}` : ''}`}>
      <div className="tv-kpi-value">{value}</div>
      <div className="tv-kpi-label">{label}</div>
    </div>
  );
}

function OrderColumn({ title, orders, tone, empty }: { title: string; orders: TvOrder[]; tone?: 'bad'; empty: string }) {
  return (
    <section className={`tv-col ${tone ? `tv-${tone}` : ''}`}>
      <h2>{title} <span>{orders.length}</span></h2>
      {orders.length === 0 && <p className="tv-empty">{empty}</p>}
      {orders.map((o) => {
        const pct = o.steps_total ? Math.round((o.steps_done / o.steps_total) * 100) : 0;
        return (
          <article key={o.id} className="tv-order">
            <div className="tv-order-top">
              <span className="tv-order-number">{o.number}</span>
              <span>{fmtQty(o.quantity)} {o.unit}</span>
              <span className="tv-due">{fmtDate(o.due_date)}</span>
            </div>
            <div className="tv-order-item"><b>{o.item_code}</b> {o.item_description}</div>
            <div className="tv-progress">
              <div className="tv-bar"><div style={{ width: `${pct}%` }} /></div>
              <span>{o.steps_done}/{o.steps_total} etapas</span>
            </div>
            {o.current_steps && <div className="tv-now">Agora: {o.current_steps}</div>}
          </article>
        );
      })}
    </section>
  );
}
