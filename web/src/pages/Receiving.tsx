import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ReceivableOrder, Receipt, ReceiptDetail, ReceiptStatus } from '../../../server/domain/supply-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { LocationPicker } from '../components/LocationPicker.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, StatusBadge, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty, today } from '../format.ts';

type Filter = 'AGUARDANDO_CONFERENCIA' | 'RECEBIDA' | 'TODAS';
const money = (v: number | null): string => (v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const num = (v: string): number => Number(v.replace(',', '.')) || 0;

/**
 * Recebimento: the supplier note is entered against an OC, then the dock counts what arrived and
 * confirms. Only the counted quantity goes into the stock.
 */
export default function Receiving() {
  const { can } = useAuth();
  const writable = can('receiving.write');
  const [filter, setFilter] = useState<Filter>('AGUARDANDO_CONFERENCIA');
  const list = useLoad(() => api.get<Receipt[]>(`/receipts${filter === 'TODAS' ? '' : `?status=${filter}`}`), `receipts-${filter}`, { keep: true });
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title="Recebimento"
        subtitle="Lance a nota do fornecedor contra a OC e confira o que chegou. Só o que foi conferido entra no estoque."
        actions={writable && <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Lançar nota</button>}
      />
      <Tabs<Filter> value={filter} onChange={setFilter} options={[
        { value: 'AGUARDANDO_CONFERENCIA', label: 'Aguardando conferência' }, { value: 'RECEBIDA', label: 'Recebidas' }, { value: 'TODAS', label: 'Todas' },
      ]} />
      <ErrorBox error={list.error} />
      <section className="card">
        {list.data?.length === 0 ? <Empty icon="package">{filter === 'AGUARDANDO_CONFERENCIA' ? 'Nenhuma nota esperando conferência.' : 'Nenhuma nota.'}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Entrada</th><th>Nota</th><th>Fornecedor</th><th>OC</th><th>Emissão</th><th className="num">Itens</th><th className="num">Total</th><th>Situação</th><th>Lançada</th></tr></thead>
              <tbody>
                {list.data?.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => setOpenId(r.id)}>
                    <td className="mono strong nowrap">{r.number}</td>
                    <td className="nowrap">{r.invoice_number} <span className="muted">série {r.invoice_series}</span></td>
                    <td>{r.supplier_name}</td><td className="mono nowrap">{r.purchase_order_number}</td>
                    <td>{fmtDate(r.invoice_date)}</td><td className="num">{r.lines_count}</td><td className="num">{money(r.total)}</td>
                    <td><StatusBadge status={r.status} /></td>
                    <td className="muted">{fmtDateTime(r.created_at)}{r.created_by_name ? ` · ${r.created_by_name}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {creating && <NewReceipt onClose={() => setCreating(false)} onDone={(r) => { setCreating(false); list.reload(); setOpenId(r.id); }} />}
      {openId && <ReceiptModal id={openId} writable={writable} onClose={() => { setOpenId(null); list.reload(); }} />}
    </>
  );
}

function NewReceipt({ onClose, onDone }: { onClose: () => void; onDone: (r: ReceiptDetail) => void }) {
  const orders = useLoad(() => api.get<ReceivableOrder[]>('/receipts/receivable'), 'receivable');
  const [orderId, setOrderId] = useState<number | null>(null);
  const [invoice, setInvoice] = useState('');
  const [series, setSeries] = useState('1');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [qty, setQty] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const order = orders.data?.find((o) => o.id === orderId);

  const choose = (id: number) => {
    setOrderId(id);
    const chosen = orders.data?.find((o) => o.id === id);
    setQty(Object.fromEntries((chosen?.lines ?? []).filter((l) => l.available > 0).map((l) => [l.id, String(l.available)])));
  };
  const lines = (order?.lines ?? []).map((l) => ({ lineId: l.id, quantity: num(qty[l.id] ?? '0'), unitPrice: l.unit_price })).filter((l) => l.quantity > 0);
  const tooMuch = (order?.lines ?? []).some((l) => num(qty[l.id] ?? '0') > l.available + 1e-9);
  const save = async () => {
    setBusy(true);
    const created = await attempt(() => api.post<ReceiptDetail>('/receipts', {
      purchaseOrderId: orderId, invoiceNumber: invoice.trim(), invoiceSeries: series.trim() || null, invoiceDate: date, notes: notes.trim() || null, lines,
    }), 'Nota lançada: confira o físico para dar entrada');
    setBusy(false);
    if (created) onDone(created);
  };

  return (
    <Modal wide title="Lançar nota de entrada" onClose={onClose}>
      <ErrorBox error={orders.error} />
      {orders.data?.length === 0 && <Empty icon="package">Nenhuma OC esperando mercadoria.</Empty>}
      {(orders.data?.length ?? 0) > 0 && (
        <>
          <Field label="Ordem de compra">
            <select className="input" value={orderId ?? ''} onChange={(e) => choose(Number(e.target.value))}>
              <option value="">Selecionar a OC da nota</option>
              {orders.data?.map((o) => <option key={o.id} value={o.id}>{o.number} · {o.supplier_name}{o.expected_date ? ` · previsão ${fmtDate(o.expected_date)}` : ''}</option>)}
            </select>
          </Field>
          {order && (
            <>
              <div className="form-grid">
                <Field label="Número da nota"><input className="input mono" value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="Ex.: 12345" /></Field>
                <Field label="Série"><input className="input mono" value={series} onChange={(e) => setSeries(e.target.value)} /></Field>
                <Field label="Emissão"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
              </div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Item</th><th className="num">Pedido</th><th className="num">Já recebido</th><th className="num">Em outras notas</th><th className="num">Na nota</th></tr></thead>
                  <tbody>
                    {order.lines.map((l) => (
                      <tr key={l.id}>
                        <td><span className="mono strong">{l.item_code}</span> {l.item_description}</td>
                        <td className="num">{fmtQty(l.quantity)} {l.unit}</td><td className="num">{fmtQty(l.received_qty)}</td><td className="num">{fmtQty(l.pending_in_notes)}</td>
                        <td className="num">{l.available > 0
                          ? <input className="input num" style={{ maxWidth: 110 }} inputMode="decimal" value={qty[l.id] ?? ''} placeholder="0" onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
                          : <span className="muted">completo</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {tooMuch && <p className="error-box">A nota não pode trazer mais do que a OC ainda espera.</p>}
              <Field label="Observação (opcional)"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            </>
          )}
        </>
      )}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!order || !invoice.trim() || !date || lines.length === 0 || tooMuch || busy} onClick={() => void save()}>Lançar nota</button>
      </div>
    </Modal>
  );
}

function ReceiptModal({ id, writable, onClose }: { id: number; writable: boolean; onClose: () => void }) {
  const receipt = useLoad(() => api.get<ReceiptDetail>(`/receipts/${id}`), `receipt-${id}`);
  const [counted, setCounted] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState('');
  const [location, setLocation] = useState('RECEBIMENTO');
  const [cancelReason, setCancelReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const r = receipt.data;
  const waiting = r?.status === 'AGUARDANDO_CONFERENCIA';
  const value = (lineId: number, invoiceQty: number): number => (counted[lineId] === undefined ? invoiceQty : num(counted[lineId]));
  const short = (r?.lines ?? []).some((l) => value(l.id, l.invoice_qty) < l.invoice_qty - 1e-9);
  const over = (r?.lines ?? []).some((l) => value(l.id, l.invoice_qty) > l.invoice_qty + 1e-9);

  const confirm = async () => {
    if (!r) return;
    setBusy(true);
    const done = await attempt(() => api.post<ReceiptDetail>(`/receipts/${id}/check`, {
      lines: r.lines.map((l) => ({ lineId: l.id, checkedQty: value(l.id, l.invoice_qty) })), notes: notes.trim() || null,
      locationCode: location,
    }), `Conferido: entrou no estoque em ${location}, uma placa por item`);
    setBusy(false);
    if (done) receipt.setData(done);
  };
  const cancel = async () => {
    setBusy(true);
    const done = await attempt(() => api.post<ReceiptDetail>(`/receipts/${id}/cancel`, { reason: cancelReason ?? '' }), 'Nota cancelada');
    setBusy(false);
    if (done) { receipt.setData(done); setCancelReason(null); }
  };

  return (
    <Modal wide title={r ? `${r.number} · nota ${r.invoice_number}` : 'Nota de entrada'} onClose={onClose}>
      <ErrorBox error={receipt.error} />
      {r && (
        <>
          <p><StatusBadge status={r.status as ReceiptStatus} /> · {r.supplier_name} · <span className="mono">{r.purchase_order_number}</span> · emissão {fmtDate(r.invoice_date)} · total {money(r.total)}</p>
          {r.notes && <p className="muted small">{r.notes}</p>}
          <div className="table-wrap">
            <table>
              <thead><tr><th>Item</th><th className="num">Na nota</th><th className="num">{waiting ? 'Chegou (conferido)' : 'Conferido'}</th><th className="num">Preço un.</th></tr></thead>
              <tbody>
                {r.lines.map((l) => (
                  <tr key={l.id}>
                    <td><span className="mono strong">{l.item_code}</span> {l.item_description}</td>
                    <td className="num">{fmtQty(l.invoice_qty)} {l.unit}</td>
                    <td className="num">{waiting && writable
                      ? <input className="input num" style={{ maxWidth: 110 }} inputMode="decimal" value={counted[l.id] ?? String(l.invoice_qty)} onChange={(e) => setCounted({ ...counted, [l.id]: e.target.value })} onFocus={(e) => e.target.select()} />
                      : l.checked_qty === null ? <span className="muted">—</span> : <span className={l.checked_qty < l.invoice_qty ? 'qty-short' : ''}>{fmtQty(l.checked_qty)}</span>}</td>
                    <td className="num">{money(l.unit_price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.status !== 'AGUARDANDO_CONFERENCIA' && (
            <p className="muted small">{r.status === 'RECEBIDA' ? 'Conferida' : 'Cancelada'} {fmtDateTime(r.checked_at)}{r.checked_by_name ? ` por ${r.checked_by_name}` : ''}{r.check_notes ? ` · ${r.check_notes}` : ''}</p>
          )}
          {r.plates.length > 0 && (
            <div className="warn-box" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <Icon name="tag" size={16} />
              <span className="grow">Placas criadas: {r.plates.map((p) => <Link key={p.code} className="mono" to={`/placas/${p.code}`} style={{ marginRight: 8 }}>{p.code} ({p.item_code} · {fmtQty(p.qty)} em {p.location_code})</Link>)}</span>
              <a className="btn btn-primary btn-sm" href={`/placas/imprimir?codes=${r.plates.map((p) => p.code).join(',')}`} target="_blank" rel="noreferrer"><Icon name="printer" size={14} /> Imprimir etiquetas</a>
            </div>
          )}
          {waiting && writable && (
            <>
              {over && <p className="error-box">Conferido maior que a nota: lance outra nota para o que veio a mais.</p>}
              <LocationPicker value={location} onChange={setLocation} label="Onde o material fica" hint="Cada item vira uma placa de licença neste endereço (etiqueta para imprimir)" />
              <Field label={short ? 'Divergência (obrigatório: chegou menos que a nota)' : 'Observação da conferência (opcional)'}>
                <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={short ? 'Ex.: 2 barras amassadas, voltaram com o motorista' : ''} />
              </Field>
              {cancelReason !== null && (
                <Field label="Por que cancelar a nota?"><input className="input" autoFocus value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} /></Field>
              )}
              <div className="modal-foot">
                {cancelReason === null
                  ? <button type="button" className="btn btn-danger" onClick={() => setCancelReason('')}>Cancelar nota</button>
                  : <button type="button" className="btn btn-danger" disabled={!cancelReason.trim() || busy} onClick={() => void cancel()}>Confirmar cancelamento</button>}
                <button type="button" className="btn btn-ok" disabled={busy || over || !location || (short && !notes.trim())} onClick={() => void confirm()}><Icon name="check" size={16} /> Conferido: dar entrada</button>
              </div>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
