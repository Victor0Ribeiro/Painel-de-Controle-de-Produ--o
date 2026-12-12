import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { QueueEntry } from '../../../server/domain/queue.ts';
import { api } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { ReportDialog, type ReportTarget } from '../components/ReportDialog.tsx';
import { StationStop } from '../components/StationStop.tsx';
import { useAuth } from '../auth.tsx';
import { attempt, Avatar, Empty, ErrorBox, PageHeader, PriorityBadge, StatusBadge, useLoad } from '../components/ui.tsx';
import { SHIFT_LABEL, fmtDate, fmtDateTime, fmtQty, isLate } from '../format.ts';
import { useResources } from '../resources.tsx';
import { blockReason, MachineDownNotice } from './Production.tsx';

const REFRESH_MS = 20_000;

/** Phone-first screen for the operator: the current task, big buttons, and what comes next. */
export default function MyStation() {
  const res = useResources();
  const { me } = useAuth();
  // The queue shown is always the logged-in person's: badge = operator.
  const operatorId = me.id;
  const queue = useLoad<QueueEntry[]>(() => (operatorId ? api.get<QueueEntry[]>(`/queues/${operatorId}`) : Promise.resolve([])), `me-${operatorId ?? ''}`);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);

  useEffect(() => {
    const timer = setInterval(queue.reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [queue.reload]);

  const operator = res.operators.find((o) => o.id === operatorId);
  const entries = queue.data ?? [];
  // Show first what can be done now: in progress, then ready, then the rest in queue order.
  const current = entries.find((e) => e.status === 'EM_ANDAMENTO') ?? entries.find((e) => e.ready) ?? entries[0];
  const rest = entries.filter((e) => e !== current);

  const start = async (e: QueueEntry) => {
    if (await attempt(() => api.post(`/operations/${e.operation_id}/start`, { operatorId }), 'Bom trabalho! Etapa iniciada')) queue.reload();
  };
  const report = (e: QueueEntry) => setReporting({
    operationId: e.operation_id, processCode: e.process_code, processName: e.process_name, orderNumber: e.order_number,
    itemCode: e.item_code, itemDescription: e.item_description, quantity: e.quantity, unit: e.unit,
  });

  return (
    <>
      <PageHeader
        title="Meu posto"
        subtitle={<span className="row" style={{ gap: 8 }}><Avatar name={me.name} /> {me.name} · crachá {me.registration}{operator?.shift ? ` · ${SHIFT_LABEL(operator.shift)}` : ''}</span>}
      />
      <ErrorBox error={res.error} />
      <ErrorBox error={queue.error} />
      {queue.data && entries.length === 0 && <div className="card"><Empty icon="check">Nenhuma tarefa na sua fila. Bom descanso!</Empty></div>}

      {current && <CurrentTask entry={current} onStart={start} onReport={report} onStopChange={queue.reload} />}

      {rest.length > 0 && (
        <section className="card">
          <h2 style={{ marginBottom: 12 }}>Na fila ({rest.length})</h2>
          {rest.map((e) => {
            const reason = blockReason(e);
            return (
              <div key={e.operation_id} className="queue-item">
                <span className="queue-pos">{e.queue_position}</span>
                <div className="queue-main">
                  <div className="queue-title">{e.process_name} · {e.order_number} <PriorityBadge priority={e.priority} />
                    {e.status === 'EM_ANDAMENTO' ? <StatusBadge status={e.status} /> : reason ? <span className="badge badge-wait">{reason}</span> : <span className="badge badge-ready">liberada</span>}
                  </div>
                  <div className="small"><span className="mono">{e.item_code}</span> · {fmtQty(e.quantity)} {e.unit} · {e.workstation_name ?? 'sem posto'}</div>
                  <div className={`small ${isLate(e.due_date, 'ABERTA') ? 'qty-short' : 'muted'}`}>entrega {fmtDate(e.due_date)}</div>
                </div>
              </div>
            );
          })}
          <p className="muted small" style={{ marginBottom: 0 }}>A ordem da fila é definida pelo PCP em “Sequência por pessoa”.</p>
        </section>
      )}

      {reporting && <ReportDialog target={reporting} operatorId={operatorId} onClose={() => setReporting(null)} onDone={() => { setReporting(null); queue.reload(); }} />}
    </>
  );
}

function CurrentTask({ entry: e, onStart, onReport, onStopChange }: { entry: QueueEntry; onStart: (e: QueueEntry) => void; onReport: (e: QueueEntry) => void; onStopChange: () => void }) {
  const reason = blockReason(e);
  const active = e.status === 'EM_ANDAMENTO';
  return (
    <article className={`station-card ${active ? 'is-active' : 'is-next'}`}>
      <span className="station-eyebrow"><Icon name={processIcon(e.process_code)} size={14} /> {active ? 'EM ANDAMENTO' : 'PRÓXIMA TAREFA'}</span>
      <h2 style={{ fontSize: '1.45rem', margin: '10px 0 4px' }}>{e.process_name} · {e.order_number} <PriorityBadge priority={e.priority} /></h2>
      <div style={{ fontSize: '1.05rem' }}><span className="mono strong">{e.item_code}</span> {e.item_description}</div>
      <div className="station-qty">{fmtQty(e.quantity)} {e.unit}</div>
      <div className="muted">{e.workstation_name ?? 'sem posto definido'}{e.co_operators && ` · junto com ${e.co_operators}`}</div>
      <div className={isLate(e.due_date, 'ABERTA') ? 'qty-short' : 'muted'}>Entrega {fmtDate(e.due_date)}</div>
      {e.started_at && <div className="muted small">Iniciada {fmtDateTime(e.started_at)}</div>}

      {e.machine_down && <MachineDownNotice number={e.machine_down} />}
      {!active && reason && e.process_code !== 'SEPARACAO' && (
        <div className="gate" style={{ marginTop: 14 }}>
          <Icon name="alert" size={18} />
          <div><strong>Ainda não pode começar</strong>{e.machine_down ? `A máquina deste posto está parada (chamado ${e.machine_down}). Aguarde a manutenção liberar.` : e.waiting_for ? `A etapa ${e.waiting_for} precisa ser concluída antes.` : 'O material desta etapa ainda não foi separado pelo almoxarifado.'}</div>
        </div>
      )}

      <div className="station-actions">
        {e.process_code === 'SEPARACAO' ? (
          <Link className="btn btn-primary btn-lg" style={{ gridColumn: '1 / -1' }} to={`/almoxarifado?op=${e.order_id}`}><Icon name="package" size={20} /> Abrir lista de separação</Link>
        ) : active ? (
          <button type="button" className="btn btn-ok btn-lg" style={{ gridColumn: '1 / -1' }} onClick={() => onReport(e)}><Icon name="check" size={20} /> Apontar {fmtQty(e.quantity)} {e.unit}</button>
        ) : (
          <button type="button" className="btn btn-primary btn-lg" style={{ gridColumn: '1 / -1' }} disabled={!!reason} onClick={() => onStart(e)}><Icon name="play" size={20} /> Iniciar</button>
        )}
      </div>
      {e.workstation_id !== null && e.workstation_name && !e.machine_down && (
        <div style={{ marginTop: 14 }}>
          <StationStop workstationId={e.workstation_id} workstationName={e.workstation_name} stopReason={e.station_stop} stopId={e.station_stop_id} onChange={onStopChange} />
        </div>
      )}
      <div style={{ marginTop: 12 }}><Link to={`/ordens/${e.order_id}`} className="small">ver OP completa</Link></div>
    </article>
  );
}
