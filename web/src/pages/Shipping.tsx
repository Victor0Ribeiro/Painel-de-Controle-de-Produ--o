import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Shipment, ShippableOrder } from '../../../server/domain/shipping.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty, isLate } from '../format.ts';

type Tab = 'prontos' | 'historico';
const num = (v: string): number => Number(v.replace(',', '.')) || 0;

/** Shipping: approved sales orders with what is ready (reserved or already produced) and the shipment history. */
export default function Shipping() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('prontos');
  const ready = useLoad(() => api.get<ShippableOrder[]>('/shipping/ready'), 'shipping-ready', { keep: true });
  const history = useLoad(() => api.get<Shipment[]>('/shipping/shipments'), 'shipping-history', { keep: true });
  const [shipping, setShipping] = useState<ShippableOrder | null>(null);

  return (
    <>
      <PageHeader title="Expedição" subtitle="Pedidos aprovados: sai o que já está reservado ou produzido para cada um. Pode expedir em partes." />
      <Tabs<Tab> value={tab} onChange={setTab} options={[{ value: 'prontos', label: 'A expedir', count: ready.data?.length }, { value: 'historico', label: 'Expedições' }]} />
      <ErrorBox error={ready.error ?? history.error} />
      {tab === 'prontos' && (
        <section className="card">
          {ready.data?.length === 0 ? <Empty icon="package">Nenhum pedido aprovado aguardando expedição.</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Pedido</th><th>Cliente</th><th>Prazo</th><th>Itens (pronto / falta expedir)</th><th /></tr></thead>
                <tbody>
                  {ready.data?.map((o) => {
                    const anyReady = o.lines.some((l) => l.ready > 0);
                    return (
                      <tr key={o.id}>
                        <td><Link to={`/pedidos/${o.id}`} className="mono strong">{o.number}</Link></td>
                        <td>{o.customer_name}{o.customer_ref ? <div className="muted small">pedido {o.customer_ref}</div> : null}</td>
                        <td className={isLate(o.due_date, 'ABERTA') ? 'danger' : undefined}>{fmtDate(o.due_date)}</td>
                        <td>{o.lines.map((l) => (
                          <div key={l.line_id}><span className="mono">{l.item_code}</span> {fmtQty(l.ready)} / {fmtQty(l.quantity - l.shipped_qty)} {l.unit}</div>
                        ))}</td>
                        <td>{can('shipping.write') && <button type="button" className="btn btn-sm btn-primary" disabled={!anyReady} onClick={() => setShipping(o)}>Expedir</button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {tab === 'historico' && (
        <section className="card">
          {history.data?.length === 0 ? <Empty icon="history">Nenhuma expedição ainda.</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Expedição</th><th>Pedido</th><th>Cliente</th><th>Itens</th><th>NF</th><th>Transportadora</th><th>Quando</th></tr></thead>
                <tbody>
                  {history.data?.map((s) => (
                    <tr key={s.id}>
                      <td className="mono strong">{s.number}</td><td><Link to={`/pedidos/${s.sales_order_id}`} className="mono">{s.sales_order_number}</Link></td>
                      <td>{s.customer_name}</td>
                      <td>{s.lines.map((l, i) => <div key={i}><span className="mono">{l.item_code}</span> {fmtQty(l.quantity)} {l.unit}</div>)}</td>
                      <td>{s.invoice ?? '—'}</td><td>{s.carrier ?? '—'}</td>
                      <td className="muted">{fmtDateTime(s.created_at)}{s.created_by_name ? ` · ${s.created_by_name}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {shipping && <ShipModal order={shipping} onClose={() => setShipping(null)} onDone={() => { setShipping(null); ready.reload(); history.reload(); }} />}
    </>
  );
}

function ShipModal({ order, onClose, onDone }: { order: ShippableOrder; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState<Record<number, string>>(Object.fromEntries(order.lines.map((l) => [l.line_id, String(Math.min(l.ready, l.quantity - l.shipped_qty))])));
  const [invoice, setInvoice] = useState('');
  const [carrier, setCarrier] = useState('');
  const ship = async () => {
    const lines = order.lines.map((l) => ({ lineId: l.line_id, quantity: num(qty[l.line_id] ?? '0') })).filter((l) => l.quantity > 0);
    const done = await attempt(() => api.post<Shipment>('/shipping/shipments', { salesOrderId: order.id, invoice, carrier, lines }), 'Expedição registrada');
    if (done) onDone();
  };
  return (
    <Modal title={`Expedir ${order.number} · ${order.customer_name}`} onClose={onClose}>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Pronto</th><th className="num">Expedir</th></tr></thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.line_id}>
                <td><span className="mono strong">{l.item_code}</span> {l.item_description}</td>
                <td className="num">{fmtQty(l.ready)} {l.unit}</td>
                <td className="num"><input className="input num" style={{ maxWidth: 100 }} value={qty[l.line_id] ?? ''} onChange={(e) => setQty({ ...qty, [l.line_id]: e.target.value })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="form-grid">
        <Field label="Nota fiscal (opcional)"><input className="input" value={invoice} onChange={(e) => setInvoice(e.target.value)} /></Field>
        <Field label="Transportadora (opcional)"><input className="input" value={carrier} onChange={(e) => setCarrier(e.target.value)} /></Field>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" onClick={() => void ship()}>Confirmar expedição</button>
      </div>
    </Modal>
  );
}
