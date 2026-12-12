import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { StockDetail } from '../../../server/domain/stock.ts';
import {
  ADJUSTMENT_REASON_LABEL, ADJUSTMENT_REASONS, type AdjustmentReason, type AdjustmentStatus, type StockAdjustment,
} from '../../../server/domain/supply-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { attempt, Empty, ErrorBox, Field, ItemSearch, Modal, PageHeader, StatusBadge, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDateTime, fmtQty } from '../format.ts';

type Filter = AdjustmentStatus | 'TODOS';
interface Picked { id: number; code: string; description: string; unit: string; stock: number }
const num = (v: string): number => Number(v.replace(',', '.'));
const signed = (v: number): string => `${v > 0 ? '+' : ''}${fmtQty(v)}`;

/**
 * Stock adjustment by request: anyone reports a count that differs from the system, with the reason;
 * Compras or PPCP approve (the balance moves by the difference) or reject it.
 */
export default function StockAdjustments() {
  const { can } = useAuth();
  const decider = can('stock.adjust.decide');
  const [params, setParams] = useSearchParams();
  const preset = Number(params.get('item')) || null;
  const [filter, setFilter] = useState<Filter>('PENDENTE');
  const list = useLoad(() => api.get<StockAdjustment[]>(`/stock-adjustments${filter === 'TODOS' ? '' : `?status=${filter}`}`), `adj-${filter}`, { keep: true });
  const [creating, setCreating] = useState(preset !== null);
  const [deciding, setDeciding] = useState<StockAdjustment | null>(null);
  const close = () => { setCreating(false); if (preset) setParams({}, { replace: true }); };

  return (
    <>
      <PageHeader
        title="Ajustes de estoque"
        subtitle={decider
          ? 'Pedidos de correção de saldo. Confira a contagem e aprove ou reprove: só o aprovado muda o estoque.'
          : 'Encontrou diferença entre o físico e o sistema? Abra um pedido de ajuste; Compras ou PPCP decide.'}
        actions={<button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Pedir ajuste</button>}
      />
      <Tabs<Filter> value={filter} onChange={setFilter} options={[
        { value: 'PENDENTE', label: 'Pendentes' }, { value: 'APROVADO', label: 'Aprovados' }, { value: 'REPROVADO', label: 'Reprovados' }, { value: 'TODOS', label: 'Todos' },
      ]} />
      <ErrorBox error={list.error} />
      <section className="card">
        {list.data?.length === 0 ? <Empty icon="warehouse">Nenhum pedido de ajuste.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Pedido</th><th>Item</th><th className="num">Sistema</th><th className="num">Físico</th><th className="num">Diferença</th><th>Motivo</th><th>Pedido por</th><th>Situação</th>{decider && <th />}</tr></thead>
              <tbody>
                {list.data?.map((a) => (
                  <tr key={a.id}>
                    <td className="mono strong nowrap">{a.number}</td>
                    <td><span className="mono strong">{a.item_code}</span> {a.item_description}</td>
                    <td className="num nowrap">{fmtQty(a.system_qty)} {a.unit}</td>
                    <td className="num nowrap">{fmtQty(a.counted_qty)} {a.unit}</td>
                    <td className={`num nowrap strong ${a.difference < 0 ? 'qty-short' : ''}`}>{signed(a.difference)}</td>
                    <td>{ADJUSTMENT_REASON_LABEL[a.reason]}<div className="muted small">{a.notes}</div></td>
                    <td className="muted">{a.requested_by_name ?? '—'}<div className="small">{fmtDateTime(a.requested_at)}</div></td>
                    <td>
                      <StatusBadge status={a.status} />
                      {a.decided_at && <div className="muted small">{a.decided_by_name ?? ''} · {fmtDateTime(a.decided_at)}{a.decision_note ? ` · ${a.decision_note}` : ''}</div>}
                      {a.stock_before !== null && <div className="muted small">saldo {fmtQty(a.stock_before)} → {fmtQty(a.stock_after)}</div>}
                    </td>
                    {decider && <td>{a.status === 'PENDENTE' && <button type="button" className="btn btn-sm" onClick={() => setDeciding(a)}>Decidir</button>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {creating && <RequestModal presetId={preset} onClose={close} onDone={() => { close(); setFilter('PENDENTE'); list.reload(); }} />}
      {deciding && <DecideModal adjustment={deciding} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); list.reload(); }} />}
    </>
  );
}

function RequestModal({ presetId, onClose, onDone }: { presetId: number | null; onClose: () => void; onDone: () => void }) {
  const [item, setItem] = useState<Picked | null>(null);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState<AdjustmentReason>('INVENTARIO');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!presetId) return;
    api.get<StockDetail>(`/stock/${presetId}`).then((s) => setItem(s), () => undefined);
  }, [presetId]);

  const value = num(counted);
  const validCount = counted.trim() !== '' && Number.isFinite(value) && value >= 0;
  const difference = item && validCount ? value - item.stock : 0;
  const save = async () => {
    if (!item) return;
    setBusy(true);
    const created = await attempt(() => api.post('/stock-adjustments', { itemId: item.id, countedQty: value, reason, notes: notes.trim() }), 'Pedido de ajuste enviado para Compras/PPCP');
    setBusy(false);
    if (created) onDone();
  };

  return (
    <Modal title="Pedir ajuste de estoque" onClose={onClose}>
      {item ? (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><span className="mono strong">{item.code}</span> {item.description}</div>
          <button type="button" className="btn btn-sm" onClick={() => setItem(null)}>Trocar item</button>
        </div>
      ) : <ItemSearch autoFocus onSelect={(i) => setItem(i)} />}
      {item && (
        <>
          <div className="form-grid" style={{ marginTop: 14 }}>
            <Field label="Consta no sistema"><input className="input num" readOnly value={`${fmtQty(item.stock)} ${item.unit}`} /></Field>
            <Field label="Contado no físico"><input className="input num" inputMode="decimal" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="0" /></Field>
            <Field label="Diferença"><input className={`input num ${difference < 0 ? 'qty-short' : ''}`} readOnly value={validCount ? `${signed(difference)} ${item.unit}` : '—'} /></Field>
          </div>
          <Field label="Motivo">
            <select className="input" value={reason} onChange={(e) => setReason(e.target.value as AdjustmentReason)}>
              {ADJUSTMENT_REASONS.map((r) => <option key={r} value={r}>{ADJUSTMENT_REASON_LABEL[r]}</option>)}
            </select>
          </Field>
          <Field label="Explique o que aconteceu"><textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: contagem do inventário de sexta, 3 chapas empenadas descartadas" /></Field>
          {validCount && difference === 0 && <p className="muted small">A contagem bate com o sistema: não há o que ajustar.</p>}
        </>
      )}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!item || !validCount || difference === 0 || !notes.trim() || busy} onClick={() => void save()}>Enviar pedido</button>
      </div>
    </Modal>
  );
}

function DecideModal({ adjustment: a, onClose, onDone }: { adjustment: StockAdjustment; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const after = a.current_stock + a.difference;
  const moved = Math.abs(a.current_stock - a.system_qty) > 1e-9;
  const decide = async (approve: boolean) => {
    setBusy(true);
    const done = await attempt(() => api.post(`/stock-adjustments/${a.id}/${approve ? 'approve' : 'reject'}`, { note: note.trim() || null }), approve ? 'Ajuste aprovado: saldo corrigido' : 'Ajuste reprovado');
    setBusy(false);
    if (done) onDone();
  };
  return (
    <Modal title={`${a.number} · ${a.item_code}`} onClose={onClose}>
      <div className="stack" style={{ gap: 4, marginBottom: 14 }}>
        <strong>{a.item_description}</strong>
        <span>{ADJUSTMENT_REASON_LABEL[a.reason]} · pedido por {a.requested_by_name ?? '—'} em {fmtDateTime(a.requested_at)}</span>
        <span className="muted">{a.notes}</span>
      </div>
      <div className="form-grid">
        <Field label="Sistema no pedido"><strong>{fmtQty(a.system_qty)} {a.unit}</strong></Field>
        <Field label="Físico contado"><strong>{fmtQty(a.counted_qty)} {a.unit}</strong></Field>
        <Field label="Saldo após aprovar"><strong className={after < 0 ? 'qty-short' : ''}>{fmtQty(after)} {a.unit} ({signed(a.difference)})</strong></Field>
      </div>
      {moved && <p className="muted small">O saldo mudou desde o pedido (agora {fmtQty(a.current_stock)}): a aprovação aplica só a diferença contada.</p>}
      <Field label="Observação (obrigatória para reprovar)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="modal-foot">
        <button type="button" className="btn btn-danger" disabled={busy || !note.trim()} onClick={() => void decide(false)}>Reprovar</button>
        <button type="button" className="btn btn-ok" disabled={busy || after < 0} onClick={() => void decide(true)}><Icon name="check" size={16} /> Aprovar ajuste</button>
      </div>
    </Modal>
  );
}
