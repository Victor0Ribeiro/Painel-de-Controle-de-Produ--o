import { useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  CAUSE_LABEL, MAINTENANCE_STATUS_LABEL, MAINTENANCE_TYPE_LABEL, RESOURCE_KIND_LABEL, WORK_STATUSES,
  type MaintenanceDetail as Detail, type MaintenanceStatus,
} from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { CloseForm } from '../components/MaintenanceClose.tsx';
import {
  ageOf, fmtHours, fmtMoney, MaintenanceStatusBadge, PhotoButton, PhotoGallery, PriorityTag, UrgencyBadge,
} from '../components/MaintenanceUi.tsx';
import { attempt, ConfirmDialog, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty, today } from '../format.ts';
import { Checklist } from '../components/MaintenanceChecklist.tsx';
import { TicketForm, type TicketFields } from './MaintenanceNew.tsx';

/** One maintenance ticket: details, photos, history and comments; the maintenance team answers and closes it here. */
export default function MaintenanceDetail() {
  const { id } = useParams();
  const { me, can } = useAuth();
  const load = useLoad(() => api.get<Detail>(`/maintenance/${id}`), `maintenance-${id}`);
  const [closing, setClosing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const order = load.data;
  if (!order) return <><PageHeader title="Chamado" back={{ to: '/manutencao', label: 'Chamados' }} /><ErrorBox error={load.error} /></>;

  const maintenance = can('maintenance.work');
  const closed = order.status === 'ENCERRADO' || order.status === 'CANCELADO';
  const isOwner = order.opened_by === me.id;
  const canEdit = !closed && (maintenance || (isOwner && order.status === 'ABERTO'));
  const canComment = maintenance || isOwner;
  const set = (next: Detail) => load.setData(next);

  const move = async (status: MaintenanceStatus, note: string | null = null) => {
    const next = await attempt(() => api.post<Detail>(`/maintenance/${order.id}/status`, { status, note }), `Chamado: ${MAINTENANCE_STATUS_LABEL[status]}`);
    if (next) set(next);
  };

  return (
    <>
      <PageHeader
        title={<>{order.number} <MaintenanceStatusBadge status={order.status} /></>}
        subtitle={<>{order.machine_code ? `${order.machine_code} · ${order.machine_name}` : 'Sem máquina'}{order.sector_name ? ` · ${order.sector_name}` : ''}</>}
        back={{ to: '/manutencao', label: 'Chamados' }}
        actions={canEdit && !closing ? <button type="button" className="btn" onClick={() => setEditing(true)}><Icon name="pencil" size={15} /> Editar</button> : undefined}
      />
      <ErrorBox error={load.error} />

      <section className="card">
        <div className="row" style={{ marginBottom: 12 }}>
          <UrgencyBadge urgency={order.urgency} />
          <PriorityTag priority={order.priority} />
          <span className="badge">{MAINTENANCE_TYPE_LABEL[order.type]}</span>
          {order.machine_stopped === 1 && !closed && <span className="badge urg-parou"><Icon name="clock" size={12} /> Máquina parada {ageOf(order.opened_at)}</span>}
          {order.plan_title && (
            <span className={`badge ${!closed && order.due_date && order.due_date < today() ? 'urg-parou' : 'mstatus-analise'}`}>
              <Icon name="calendar" size={12} /> {order.plan_title} · vence {fmtDate(order.due_date)}
            </span>
          )}
        </div>
        <dl className="detail-grid">
          <div><dt>Aberto por</dt><dd>{order.opened_by_name ?? '—'} · {fmtDateTime(order.opened_at)}</dd></div>
          <div><dt>Motivo informado</dt><dd>{CAUSE_LABEL[order.reported_cause]}</dd></div>
          <div><dt>Primeiro atendimento</dt><dd>{order.started_at ? fmtDateTime(order.started_at) : 'Aguardando'}</dd></div>
          {order.closed_at && <div><dt>{order.status === 'CANCELADO' ? 'Cancelado' : 'Encerrado'}</dt><dd>{fmtDateTime(order.closed_at)}{order.closed_by_name ? ` · ${order.closed_by_name}` : ''}</dd></div>}
        </dl>
        <p style={{ whiteSpace: 'pre-wrap', marginTop: 12 }}>{order.description}</p>
        {order.cancel_reason && <p className="small"><b>Motivo do cancelamento:</b> {order.cancel_reason}</p>}
      </section>

      {maintenance && !closed && !closing && (
        <section className="card">
          <div className="card-head"><h2>Atender</h2></div>
          <div className="row">
            {WORK_STATUSES.filter((s) => s !== order.status && !(s === 'ABERTO' && order.started_at)).map((s) => (
              <button key={s} type="button" className="btn" onClick={() => void move(s)}>{MAINTENANCE_STATUS_LABEL[s]}</button>
            ))}
            <button type="button" className="btn btn-primary" onClick={() => setClosing(true)}><Icon name="check" size={15} /> Encerrar chamado</button>
            <button type="button" className="btn btn-ghost" onClick={() => setCancelling(true)}>Cancelar chamado</button>
          </div>
        </section>
      )}

      {order.checklist.length > 0 && <Checklist order={order} editable={maintenance && !closed} onChange={set} />}
      {closing && <CloseForm order={order} onPhotos={set} onCancel={() => setClosing(false)} onClosed={(next) => { set(next); setClosing(false); }} />}
      {order.status === 'ENCERRADO' && <ClosingReport order={order} />}

      <section className="card">
        <div className="card-head">
          <h2>Fotos</h2>
          {!closed && (maintenance || isOwner) && <PhotoButton orderId={order.id} stage="ABERTURA" label="Adicionar foto do problema" onDone={set} />}
        </div>
        <PhotoGallery photos={order.photos.filter((p) => p.stage === 'ABERTURA')} />
        {order.photos.some((p) => p.stage === 'ENCERRAMENTO') && !closing && (
          <>
            <h3 className="small strong" style={{ marginTop: 14 }}>Serviço feito</h3>
            <PhotoGallery photos={order.photos.filter((p) => p.stage === 'ENCERRAMENTO')} />
          </>
        )}
      </section>

      <Timeline order={order} canComment={canComment} onChange={set} />

      {editing && <EditModal order={order} maintenance={maintenance} onClose={() => setEditing(false)} onSaved={(next) => { set(next); setEditing(false); }} />}
      {cancelling && <CancelDialog onClose={() => setCancelling(false)} onConfirm={async (reason) => { await move('CANCELADO', reason); setCancelling(false); }} />}
    </>
  );
}

/** What was done, by whom, with what, and how much it cost. */
function ClosingReport({ order }: { order: Detail }) {
  const total = (order.external_cost ?? 0) + (order.downtime_cost ?? 0);
  const repair = order.work_start && order.work_end ? (Date.parse(order.work_end.replace(' ', 'T')) - Date.parse(order.work_start.replace(' ', 'T'))) / 3_600_000 : null;
  return (
    <section className="card">
      <div className="card-head"><h2><Icon name="check" size={18} /> Documentação do encerramento</h2></div>
      <p style={{ whiteSpace: 'pre-wrap' }}>{order.solution}</p>
      <dl className="detail-grid">
        <div><dt>Causa confirmada</dt><dd>{order.confirmed_cause ? CAUSE_LABEL[order.confirmed_cause] : '—'}</dd></div>
        <div><dt>Serviço</dt><dd>{fmtDateTime(order.work_start)} → {fmtDateTime(order.work_end)} ({fmtHours(repair)})</dd></div>
        {order.machine_stopped === 1 && <div><dt>Máquina parada</dt><dd>{fmtHours(order.downtime_hours)} · liberada {fmtDateTime(order.released_at)}</dd></div>}
        <div><dt>Equipe</dt><dd>{order.workers.map((w) => `${w.name} (${fmtHours(w.hours)})`).join(', ') || '—'}</dd></div>
      </dl>
      {order.resources.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Recurso</th><th>Descrição</th><th className="num">Qtd.</th>{order.costs_visible && <><th className="num">Unitário</th><th className="num">Total</th></>}</tr></thead>
            <tbody>
              {order.resources.map((r) => (
                <tr key={r.id}>
                  <td className="small">{RESOURCE_KIND_LABEL[r.kind]}</td>
                  <td>{r.description}{r.supplier ? <span className="muted small"> · {r.supplier}</span> : null}</td>
                  <td className="num">{fmtQty(r.quantity)}</td>
                  {order.costs_visible && <>
                    <td className="num">{r.unit_cost == null ? <span className="muted">estoque</span> : fmtMoney(r.unit_cost)}</td>
                    <td className="num">{r.unit_cost == null ? '—' : fmtMoney(r.unit_cost * r.quantity)}</td>
                  </>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {order.costs_visible && <div className="close-summary">
        <span>Custo externo: <b>{fmtMoney(order.external_cost)}</b></span>
        {order.machine_stopped === 1 && <span>Prejuízo da parada: <b>{fmtMoney(order.downtime_cost)}</b>{order.downtime_cost_per_hour != null && <span className="muted small"> ({fmtMoney(order.downtime_cost_per_hour)}/h)</span>}</span>}
        <span>Total para a empresa: <b>{fmtMoney(total)}</b></span>
      </div>}
    </section>
  );
}

function Timeline({ order, canComment, onChange }: { order: Detail; canComment: boolean; onChange: (next: Detail) => void }) {
  const [text, setText] = useState('');
  const send = async () => {
    const next = await attempt(() => api.post<Detail>(`/maintenance/${order.id}/comments`, { message: text }));
    if (next) { setText(''); onChange(next); }
  };
  return (
    <section className="card">
      <div className="card-head"><h2>Histórico e comentários</h2></div>
      <ul className="mtimeline">
        {order.events.map((e) => (
          <li key={e.id} className={`mt-${e.kind.toLowerCase()}`}>
            <div className="small muted">{fmtDateTime(e.created_at)}{e.operator_name ? ` · ${e.operator_name}` : ''}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{e.message}</div>
          </li>
        ))}
      </ul>
      {canComment && (
        <div className="row" style={{ alignItems: 'flex-start', marginTop: 12 }}>
          <textarea className="input" rows={2} style={{ flex: '1 1 260px' }} maxLength={2000} placeholder="Escreva um comentário" value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" className="btn btn-primary" disabled={!text.trim()} onClick={() => void send()}>Enviar</button>
        </div>
      )}
    </section>
  );
}

function EditModal({ order, maintenance, onClose, onSaved }: { order: Detail; maintenance: boolean; onClose: () => void; onSaved: (next: Detail) => void }) {
  const [fields, setFields] = useState<TicketFields>({
    machineId: order.machine_id, sectorId: order.sector_id, urgency: order.urgency, type: order.type, priority: order.priority,
    reportedCause: order.reported_cause, description: order.description, machineStopped: order.machine_stopped === 1,
  });
  const save = async () => {
    const next = await attempt(() => api.put<Detail>(`/maintenance/${order.id}`, fields), 'Chamado atualizado');
    if (next) onSaved(next);
  };
  return (
    <Modal title={`Editar ${order.number}`} onClose={onClose} wide>
      <TicketForm value={fields} onChange={setFields} maintenance={maintenance} showStopped />
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Voltar</button>
        <button type="button" className="btn btn-primary" disabled={!fields.description.trim()} onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}

function CancelDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  return (
    <ConfirmDialog title="Cancelar chamado" confirmLabel="Cancelar chamado" tone="danger" disabled={!reason.trim()} onClose={onClose} onConfirm={() => onConfirm(reason)}>
      <Field label="Motivo"><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: chamado repetido, resolvido pelo operador…" /></Field>
    </ConfirmDialog>
  );
}
