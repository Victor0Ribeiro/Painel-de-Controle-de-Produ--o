import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CAUSE_LABEL, MAINTENANCE_STATUS_LABEL, MAINTENANCE_TYPE_LABEL, URGENCY_LABEL,
  type Cause, type CountRow, type CriticalPart, type OeeRow, type MaintenanceReport as Report, type MaintenanceStatus, type MaintenanceType, type Urgency,
} from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { ageOf, fmtHours, fmtMoney, UrgencyBadge } from '../components/MaintenanceUi.tsx';
import { Empty, ErrorBox, Field, Kpi, PageHeader, useLoad } from '../components/ui.tsx';
import { daysFromToday, fmtQty, today } from '../format.ts';

type FullReport = Report & { oee: OeeRow[]; critical_parts: CriticalPart[] };

/**
 * Horizontal bars of one measure (single hue). The number is written next to every bar,
 * so the bar is only a visual aid and the value is always readable.
 */
function Bars({ rows, label, format = (v) => fmtQty(v) }: { rows: Array<{ key: string; value: number }>; label: (key: string) => string; format?: (v: number) => string }) {
  if (rows.length === 0) return <p className="muted small">Sem dados no período.</p>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="hbars">
      {rows.map((r) => (
        <li key={r.key} title={`${label(r.key)}: ${format(r.value)}`}>
          <span className="hbar-label">{label(r.key)}</span>
          <span className="hbar-track"><span className="hbar-fill" style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <span className="hbar-value">{format(r.value)}</span>
        </li>
      ))}
    </ul>
  );
}

const counts = (rows: CountRow[]) => rows.map((r) => ({ key: r.key, value: r.count }));

/** Maintenance indicators: completion times, machines that break the most, causes, costs and team. */
export default function MaintenanceReport() {
  const [from, setFrom] = useState(daysFromToday(-30));
  const [to, setTo] = useState(today());
  const report = useLoad(() => api.get<FullReport>(`/maintenance/report?from=${from}&to=${to}`), `maintenance-report-${from}-${to}`, { keep: true });
  const r = report.data;

  return (
    <>
      <PageHeader title="Indicadores da manutenção" subtitle="Abertos no período, encerrados no período e o que está em aberto agora. Custo = peças e serviços de fora + prejuízo das máquinas paradas." />
      <section className="card">
        <div className="form-grid">
          <Field label="De"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Até"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
      </section>
      <ErrorBox error={report.error} />
      {r && (
        <>
          <div className="kpis">
            <Kpi label="Em aberto agora" value={fmtQty(r.open_now)} icon="wrench" tone={r.open_now ? 'warn' : 'ok'} to="/manutencao" />
            <Kpi label="Máquinas paradas agora" value={fmtQty(r.stopped_now)} icon="alert" tone={r.stopped_now ? 'danger' : 'ok'} />
            <Kpi label="Abertos no período" value={fmtQty(r.opened)} icon="plus" />
            <Kpi label="Encerrados no período" value={fmtQty(r.closed)} icon="check" tone="ok" />
          </div>
          <div className="kpis">
            <Kpi label="Tempo médio de conclusão" value={fmtHours(r.avg_resolution_hours)} icon="clock" />
            <Kpi label="Tempo médio até o 1º atendimento" value={fmtHours(r.avg_first_response_hours)} icon="clock" />
            <Kpi label="Tempo médio de reparo (MTTR)" value={fmtHours(r.avg_repair_hours)} icon="wrench" />
            <Kpi label="Horas da equipe" value={fmtHours(r.labor_hours)} icon="users" />
          </div>
          <div className="kpis">
            <Kpi label="Horas de máquina parada" value={fmtHours(r.downtime_hours)} icon="alert" tone={r.downtime_hours ? 'warn' : 'neutral'} />
            <Kpi label="Prejuízo das paradas" value={fmtMoney(r.downtime_cost)} icon="flame" tone={r.downtime_cost ? 'danger' : 'neutral'} />
            <Kpi label="Peças e serviços de fora" value={fmtMoney(r.external_cost)} icon="package" />
            <Kpi label="Custo total" value={fmtMoney(r.downtime_cost + r.external_cost)} icon="sheet" />
          </div>
          <OeeCard rows={r.oee} />
          {r.critical_parts.length > 0 && <CriticalPartsCard parts={r.critical_parts} />}

          <section className="card">
            <div className="card-head"><h2>Máquinas que mais quebram</h2></div>
            {r.machines.length === 0 ? <Empty icon="wrench">Nenhum chamado de máquina no período.</Empty> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Máquina</th><th>Setor</th><th className="num">Falhas (corretivas)</th><th className="num">Horas paradas</th><th className="num">Custo</th><th className="num" title="Horas do período ÷ falhas">MTBF</th></tr></thead>
                  <tbody>
                    {r.machines.map((m) => (
                      <tr key={m.machine_id}>
                        <td><span className="mono strong">{m.code}</span> {m.name}</td>
                        <td>{m.sector_name ?? '—'}</td>
                        <td className="num strong">{m.failures}</td>
                        <td className="num">{fmtHours(m.downtime_hours)}</td>
                        <td className="num">{fmtMoney(m.cost)}</td>
                        <td className="num">{fmtHours(m.mtbf_hours)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="report-grid">
            <section className="card">
              <div className="card-head"><h2>Causas</h2></div>
              <Bars rows={counts(r.by_cause)} label={(k) => CAUSE_LABEL[k as Cause] ?? k} />
              <p className="small muted" style={{ marginTop: 8 }}>Usa a causa confirmada no encerramento; nos abertos, a informada.</p>
            </section>
            <section className="card">
              <div className="card-head"><h2>Por setor</h2></div>
              <Bars rows={counts(r.by_sector)} label={(k) => k} />
            </section>
            <section className="card">
              <div className="card-head"><h2>Por tipo</h2></div>
              <Bars rows={counts(r.by_type)} label={(k) => MAINTENANCE_TYPE_LABEL[k as MaintenanceType] ?? k} />
            </section>
            <section className="card">
              <div className="card-head"><h2>Por urgência</h2></div>
              <Bars rows={counts(r.by_urgency)} label={(k) => URGENCY_LABEL[k as Urgency] ?? k} />
            </section>
          </div>

          <div className="report-grid">
            <section className="card">
              <div className="card-head"><h2>Equipe</h2></div>
              {r.technicians.length === 0 ? <p className="muted small">Nenhum chamado encerrado no período.</p> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Pessoa</th><th className="num">Chamados</th><th className="num">Horas</th></tr></thead>
                    <tbody>{r.technicians.map((t) => <tr key={t.operator_id}><td>{t.name}</td><td className="num">{t.orders}</td><td className="num">{fmtHours(t.hours)}</td></tr>)}</tbody>
                  </table>
                </div>
              )}
            </section>
            <section className="card">
              <div className="card-head"><h2>Em aberto agora</h2></div>
              <Bars rows={counts(r.open_by_status)} label={(k) => MAINTENANCE_STATUS_LABEL[k as MaintenanceStatus] ?? k} />
              <h3 className="small strong" style={{ marginTop: 14 }}>Mais antigos</h3>
              {r.oldest_open.length === 0 ? <p className="muted small">Nenhum.</p> : (
                <ul className="plain-list">
                  {r.oldest_open.map((o) => (
                    <li key={o.id}>
                      <Link to={`/manutencao/${o.id}`} className="history-row">
                        <span className="mono strong">{o.number}</span> <UrgencyBadge urgency={o.urgency} />
                        <div className="small">{o.machine_code ? `${o.machine_code} · ${o.machine_name}` : o.sector_name}</div>
                        <div className="small muted">aberto {ageOf(o.opened_at)}</div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}

const pct = (value: number | null): string => (value === null ? '—' : `${Math.round(value * 100)}%`);

/** OEE per machine: availability (maintenance) × performance (standard times) × quality (first pass). */
function OeeCard({ rows }: { rows: OeeRow[] }) {
  const shown = rows.filter((r) => r.planned_hours > 0);
  return (
    <section className="card">
      <div className="card-head"><h2>OEE por máquina</h2></div>
      <p className="small muted" style={{ marginTop: 0 }}>
        Disponibilidade = tempo sem parada ÷ horas disponíveis (dias úteis × horas por dia da máquina); contam as paradas de manutenção e as paradas do posto (falta de material, setup…). Performance = horas-padrão das peças
        apontadas no posto ÷ horas que rodou. Qualidade = boas de primeira ÷ todas as peças. Sem tempo padrão nas etapas, a performance e o OEE ficam em branco.
      </p>
      {shown.length === 0 ? <Empty icon="factory">Nenhuma máquina ativa no período.</Empty> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Máquina</th><th className="num">Disponibilidade</th><th className="num">Performance</th><th className="num">Qualidade</th><th>OEE</th><th className="num">Horas paradas</th><th className="num">Peças</th></tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.machine_id}>
                  <td><span className="mono strong">{r.code}</span> <span className="small">{r.name}</span>{r.workstation_name ? <div className="small muted">{r.workstation_name}</div> : <div className="small muted">sem posto: sem peças</div>}</td>
                  <td className="num">{pct(r.availability)}</td>
                  <td className="num" title={r.performance === null ? 'Sem apontamento ou sem tempo padrão' : undefined}>{pct(r.performance)}</td>
                  <td className="num">{pct(r.quality)}</td>
                  <td>
                    {r.oee === null ? <span className="muted">—</span> : (
                      <div className="hbar-row"><div className="hbar-track"><div className="hbar-fill" style={{ width: `${Math.round(r.oee * 100)}%` }} /></div><span className="strong">{pct(r.oee)}</span></div>
                    )}
                  </td>
                  <td className="num">{fmtHours(r.downtime_hours)} <span className="muted small">de {fmtHours(r.planned_hours)}</span>{r.other_stop_hours > 0 && <div className="muted small">{fmtHours(r.other_stop_hours)} fora da manutenção</div>}</td>
                  <td className="num">{fmtQty(r.pieces)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Critical spare parts of the machines whose stock is under the minimum (they show up in purchase suggestions). */
function CriticalPartsCard({ parts }: { parts: CriticalPart[] }) {
  return (
    <section className="card">
      <div className="card-head"><h2>Peças críticas abaixo do mínimo</h2><Link to="/compras" className="btn btn-sm">Ver compras</Link></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Peça</th><th className="num">Estoque</th><th className="num">Mínimo</th><th>Máquinas</th></tr></thead>
          <tbody>
            {parts.map((p) => (
              <tr key={p.item_id}>
                <td><span className="mono strong">{p.item_code}</span> {p.item_description}</td>
                <td className="num qty-short">{fmtQty(p.stock)} {p.unit}</td>
                <td className="num">{fmtQty(p.safety_stock)}</td>
                <td className="small">{p.machines}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
