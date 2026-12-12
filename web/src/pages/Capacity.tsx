import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import type { WorkstationLoad } from '../../../server/domain/capacity.ts';
import { STOP_REASON_LABEL } from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Kpi, PageHeader, PriorityBadge, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtQty, isLate } from '../format.ts';

const hours = (v: number): string => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h`;
const days = (v: number): string => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} d`;
/** A workstation with more than this many days queued is flagged as a bottleneck. */
const OVERLOAD_DAYS = 5;

/**
 * Load per workstation: hours of work still queued in open production orders (remaining pieces × standard
 * time) and how many working days that is at the workstation's hours per day.
 */
export default function Capacity() {
  const { can } = useAuth();
  const editable = can('resources.write');
  const load = useLoad(() => api.get<WorkstationLoad[]>('/capacity'), 'capacity', { keep: true });
  const [open, setOpen] = useState<string | null>(null);
  const rows = load.data ?? [];
  const max = Math.max(OVERLOAD_DAYS, ...rows.map((r) => r.days));
  const totalHours = rows.reduce((s, r) => s + r.hours, 0);
  const noTime = rows.reduce((s, r) => s + r.steps_without_time, 0);

  const saveHours = async (row: WorkstationLoad, value: string) => {
    const parsed = Number(value.replace(',', '.'));
    if (!row.workstation_id || !Number.isFinite(parsed) || parsed === row.hours_per_day) return;
    const done = await attempt(() => api.put(`/capacity/workstations/${row.workstation_id}`, { hoursPerDay: parsed }), 'Horas por dia salvas');
    if (done !== undefined) load.reload();
  };

  return (
    <>
      <PageHeader title="Carga por posto" subtitle="Horas de trabalho que ainda faltam nas OPs abertas (peças restantes × tempo padrão) e quantos dias isso ocupa em cada posto." />
      <ErrorBox error={load.error} />
      {load.data && (
        <div className="kpis">
          <Kpi label="Horas na fila" value={hours(totalHours)} icon="clock" />
          <Kpi label="Postos acima de 5 dias" value={rows.filter((r) => r.days > OVERLOAD_DAYS).length} icon="alert" tone={rows.some((r) => r.days > OVERLOAD_DAYS) ? 'warn' : 'neutral'} />
          <Kpi label="Etapas atrasadas" value={rows.reduce((s, r) => s + r.late_steps, 0)} icon="calendar" tone="danger" />
          <Kpi label="Etapas sem tempo padrão" value={noTime} icon="routing" tone={noTime ? 'warn' : 'neutral'} />
        </div>
      )}
      <section className="card">
        {rows.length === 0 ? <Empty icon="factory">Nenhum posto com etapa em aberto.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Posto</th><th>Carga</th><th className="num">Horas</th><th className="num">Horas/dia</th><th className="num">Etapas</th><th className="num">Atrasadas</th><th>Próxima entrega</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const key = String(r.workstation_id ?? 'none');
                  const expanded = open === key;
                  return (
                    <Fragment key={key}>
                      <tr className="clickable" onClick={() => setOpen(expanded ? null : key)} aria-expanded={expanded}>
                        <td>
                          <span className="strong">{r.workstation_name}</span>
                          {r.open_stop && <div><span className="badge badge-wait">parado: {STOP_REASON_LABEL[r.open_stop]}</span></div>}
                        </td>
                        <td>
                          <div className="hbar-row" title={`${days(r.days)} de fila`}>
                            <div className="hbar-track"><div className="hbar-fill" style={{ width: `${(r.days / max) * 100}%`, background: r.days > OVERLOAD_DAYS ? 'var(--warn)' : undefined }} /></div>
                            <span className="strong">{days(r.days)}</span>
                          </div>
                        </td>
                        <td className="num">{hours(r.hours)}</td>
                        <td className="num" onClick={(e) => e.stopPropagation()}>
                          {editable && r.workstation_id ? (
                            <input className="input num" style={{ maxWidth: 70 }} inputMode="decimal" defaultValue={String(r.hours_per_day)}
                              aria-label={`Horas por dia de ${r.workstation_name}`} onBlur={(e) => void saveHours(r, e.target.value)} />
                          ) : fmtQty(r.hours_per_day)}
                        </td>
                        <td className="num">{r.steps}{r.steps_without_time > 0 && <div className="muted small">{r.steps_without_time} sem tempo</div>}</td>
                        <td className={`num ${r.late_steps ? 'qty-short' : ''}`}>{r.late_steps}</td>
                        <td>{fmtDate(r.next_due)}</td>
                      </tr>
                      {expanded && (
                        <tr className="subrow">
                          <td colSpan={7}>
                            {r.queue.length === 0 ? <span className="muted">Sem etapas.</span> : (
                              <table className="inner-table">
                                <thead><tr><th>OP</th><th>Item</th><th>Etapa</th><th>Prioridade</th><th className="num">Faltam</th><th className="num">Horas</th><th>Entrega</th></tr></thead>
                                <tbody>
                                  {r.queue.map((s) => (
                                    <tr key={s.operation_id}>
                                      <td className="mono"><Link to={`/ordens/${s.order_id}`}>{s.order_number}</Link></td>
                                      <td><span className="mono">{s.item_code}</span> {s.item_description}</td>
                                      <td>{s.process_name}</td>
                                      <td><PriorityBadge priority={s.priority} /></td>
                                      <td className="num">{fmtQty(s.remaining)} {s.unit}</td>
                                      <td className="num">{s.std_minutes === null ? <span className="muted">sem tempo</span> : hours(s.hours)}</td>
                                      <td className={isLate(s.due_date, s.status) ? 'qty-short' : ''}>{fmtDate(s.due_date)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                            {r.steps > r.queue.length && <p className="muted small">Mostrando as {r.queue.length} primeiras de {r.steps} etapas.</p>}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">Clique no posto para ver a fila. Etapas sem tempo padrão no roteiro não entram nas horas; cadastre o tempo para a carga ficar certa.</p>
      </section>
    </>
  );
}
