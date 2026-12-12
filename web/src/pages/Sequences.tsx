import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { QueueEntry, QueueSummary } from '../../../server/domain/queue.ts';
import { api, qs } from '../api.ts';
import { blockReason } from './Production.tsx';
import { Icon, processIcon } from '../components/icons.tsx';
import { attempt, Avatar, Empty, ErrorBox, Modal, OperatorPicker, PageHeader, PriorityBadge, StatusBadge, useLoad } from '../components/ui.tsx';
import { SHIFT_LABEL, fmtDate, fmtQty, isLate } from '../format.ts';
import { useResources } from '../resources.tsx';

export default function Sequences() {
  const [params, setParams] = useSearchParams();
  const res = useResources();
  const selected = params.get('pessoa') ?? '';
  const [search, setSearch] = useState('');
  const summary = useLoad(() => api.get<QueueSummary[]>('/queues'), 'queues', { keep: true });
  const queue = useLoad<QueueEntry[]>(() => (selected ? api.get<QueueEntry[]>(`/queues/${selected}`) : Promise.resolve([])), `q-${selected}`);
  const results = useLoad<QueueEntry[]>(
    () => (search.trim() ? api.get<QueueEntry[]>(`/queues/search${qs({ q: search.trim() })}`) : Promise.resolve([])),
    `s-${search.trim()}`,
  );
  const [transferring, setTransferring] = useState<QueueEntry | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const choose = (operatorId: number) => setParams({ pessoa: String(operatorId) }, { replace: true });
  const entries = queue.data ?? [];
  const person = summary.data?.find((s) => String(s.operator_id) === selected);

  const saveOrder = async (next: QueueEntry[]) => {
    queue.setData(next); // optimistic
    const saved = await attempt(() => api.put<QueueEntry[]>(`/queues/${selected}`, { operationIds: next.map((e) => e.operation_id) }));
    if (saved) queue.setData(saved); else queue.reload();
  };
  const moveTo = (from: number, to: number) => {
    if (from === to || to < 0 || to >= entries.length) return;
    const next = [...entries];
    const [moved] = next.splice(from, 1);
    if (moved) next.splice(to, 0, moved);
    void saveOrder(next);
  };

  const shifts = [...new Set((summary.data ?? []).map((s) => s.shift))].sort();

  return (
    <>
      <PageHeader title="Sequência por pessoa" subtitle="Veja e reorganize a fila de trabalho de cada operador. Arraste ou use as setas." />
      <ErrorBox error={summary.error ?? queue.error} />
      <div className="queue-layout">
        <section className="card">
          <input className="input" placeholder="Buscar OP, item ou pessoa" value={search} onChange={(e) => setSearch(e.target.value)} style={{ marginBottom: 10 }} />
          {search.trim() ? (
            <div className="person-list">
              {results.data?.length === 0 && <Empty>Nada encontrado nas filas.</Empty>}
              {results.data?.map((r) => (
                <button key={`${r.operator_id}-${r.operation_id}`} type="button" className="person" onClick={() => { choose(r.operator_id); setSearch(''); }}>
                  <span className="grow">
                    <strong>{r.order_number}</strong> · {r.process_name}
                    <div className="small muted">{r.operator_name} — posição {r.queue_position}</div>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="person-list">
              {shifts.map((shift) => (
                <div key={shift}>
                  <div className="picker-group-title">{SHIFT_LABEL(shift)}</div>
                  {summary.data?.filter((s) => s.shift === shift).map((s) => (
                    <button key={s.operator_id} type="button" className={`person ${String(s.operator_id) === selected ? 'active' : ''}`} onClick={() => choose(s.operator_id)}>
                      <Avatar name={s.name} />
                      <span className="grow">
                        <strong>{s.name}</strong> <span className="mono muted small">{s.registration}</span>
                        <div className="small muted">{s.process_name ?? ''}{s.in_progress_count > 0 && ` · ${s.in_progress_count} em andamento`}</div>
                      </span>
                      <span className="count">{s.pending_count + s.in_progress_count}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card">
          {!selected && <Empty>Escolha uma pessoa para ver a sequência.</Empty>}
          {selected && (
            <>
              <div className="card-head">
                <h2>{person ? `${person.name} (${person.registration}) — ${SHIFT_LABEL(person.shift)}` : 'Fila'}</h2>
                <span className="muted small">{entries.length} etapa(s) na fila</span>
              </div>
              {queue.data && entries.length === 0 && <Empty>Fila vazia.</Empty>}
              {entries.map((e, index) => (
                <div
                  key={e.operation_id}
                  className={`queue-item ${dragIndex === index ? 'dragging' : ''} ${overIndex === index && dragIndex !== index ? 'drop-target' : ''}`}
                  draggable
                  onDragStart={() => setDragIndex(index)}
                  onDragOver={(ev) => { ev.preventDefault(); setOverIndex(index); }}
                  onDragEnd={() => { setDragIndex(null); setOverIndex(null); }}
                  onDrop={(ev) => { ev.preventDefault(); if (dragIndex !== null) moveTo(dragIndex, index); setDragIndex(null); setOverIndex(null); }}
                >
                  <span className="queue-pos"><span className="drag-handle" aria-hidden><Icon name="grip" size={14} /></span>{index + 1}</span>
                  <div className="queue-main">
                    <div className="queue-title">
                      <Link to={`/ordens/${e.order_id}`}>{e.order_number}</Link>
                      <span>{e.process_name}</span>
                      <PriorityBadge priority={e.priority} />
                      {e.status === 'EM_ANDAMENTO' ? <StatusBadge status={e.status} />
                        : blockReason(e) ? <span className="badge badge-wait">{blockReason(e)}</span> : <span className="badge badge-ready">liberada</span>}
                    </div>
                    <div className="small"><span className="mono">{e.item_code}</span> {e.item_description} · {fmtQty(e.quantity)} {e.unit}</div>
                    <div className="small muted">
                      {e.workstation_name ?? 'sem posto'}{e.co_operators && ` · com ${e.co_operators}`}
                      {' · '}<span className={isLate(e.due_date, 'ABERTA') ? 'qty-short' : ''}>entrega {fmtDate(e.due_date)}</span>
                    </div>
                  </div>
                  <div className="queue-move">
                    <button type="button" className="btn-icon" title="Topo" disabled={index === 0} onClick={() => moveTo(index, 0)}><Icon name="toTop" size={16} /></button>
                    <button type="button" className="btn-icon" title="Subir" disabled={index === 0} onClick={() => moveTo(index, index - 1)}><Icon name="arrowUp" size={16} /></button>
                    <button type="button" className="btn-icon" title="Descer" disabled={index === entries.length - 1} onClick={() => moveTo(index, index + 1)}><Icon name="arrowDown" size={16} /></button>
                    <button type="button" className="btn-icon" title="Transferir para outra pessoa" onClick={() => setTransferring(e)}><Icon name="transfer" size={16} /></button>
                  </div>
                </div>
              ))}
            </>
          )}
        </section>
      </div>

      {transferring && (
        <TransferModal entry={transferring} operators={res.operators.filter((o) => String(o.id) !== selected)} onClose={() => setTransferring(null)}
          onConfirm={async (toOperatorId) => {
            const ok = await attempt(() => api.post('/queues/transfer', {
              operationId: transferring.operation_id, fromOperatorId: Number(selected), toOperatorId,
            }), 'Etapa transferida');
            setTransferring(null);
            if (ok) { queue.reload(); summary.reload(); }
          }} />
      )}
    </>
  );
}

function TransferModal({ entry, operators, onClose, onConfirm }: {
  entry: QueueEntry;
  operators: Parameters<typeof OperatorPicker>[0]['operators'];
  onClose: () => void;
  onConfirm: (operatorId: number) => Promise<void>;
}) {
  const [target, setTarget] = useState<number[]>([]);
  return (
    <Modal title={`Transferir ${entry.order_number} · ${entry.process_name}`} onClose={onClose}>
      <p className="muted" style={{ margin: 0 }}>A etapa sai desta fila e entra no fim da fila da pessoa escolhida.</p>
      <OperatorPicker single operators={operators} value={target} onChange={setTarget} placeholder="Escolher destino" />
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!target[0]} onClick={() => target[0] && void onConfirm(target[0])}>Transferir</button>
      </div>
    </Modal>
  );
}
