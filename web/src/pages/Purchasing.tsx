import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ItemPurchasing, PurchaseOrder, PurchaseOrderDetail, Suggestion, Supplier } from '../../../server/domain/purchasing.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, StatusBadge, Tabs, TypeTag, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty } from '../format.ts';

type Tab = 'sugestoes' | 'ordens' | 'parametros';
const money = (v: number | null): string => (v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const num = (v: string): number => Number(v.replace(',', '.')) || 0;

/** Purchasing: suggestions from shortages and safety stock, purchase orders (OC) and receiving, item parameters. */
export default function Purchasing() {
  const [tab, setTab] = useState<Tab>('sugestoes');
  return (
    <>
      <PageHeader title="Compras" subtitle="Sugestões a partir da falta (reservado + estoque de segurança − estoque − compras em aberto). Agrupe por fornecedor numa OC." />
      <Tabs<Tab> value={tab} onChange={setTab} options={[{ value: 'sugestoes', label: 'Sugestões' }, { value: 'ordens', label: 'Ordens de compra' }, { value: 'parametros', label: 'Parâmetros por item' }]} />
      {tab === 'sugestoes' && <SuggestionsTab onCreated={() => setTab('ordens')} />}
      {tab === 'ordens' && <OrdersTab />}
      {tab === 'parametros' && <ParamsTab />}
    </>
  );
}

function SuggestionsTab({ onCreated }: { onCreated: () => void }) {
  const { can } = useAuth();
  const list = useLoad(() => api.get<Suggestion[]>('/purchasing/suggestions'), 'suggestions');
  const suppliers = useLoad(() => api.get<Supplier[]>('/suppliers'), 'suppliers');
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [expected, setExpected] = useState('');
  const [open, setOpen] = useState(false);
  const writable = can('purchases.write');
  const buy = (list.data ?? []).filter((s) => s.kind === 'COMPRA');
  const make = (list.data ?? []).filter((s) => s.kind === 'PRODUCAO');
  const chosen = buy.filter((s) => picked[s.item_id] !== undefined);

  const toggle = (s: Suggestion) => {
    const next = { ...picked };
    if (next[s.item_id] !== undefined) delete next[s.item_id]; else next[s.item_id] = String(s.suggested);
    setPicked(next);
    if (supplierId === null && s.supplier_id) setSupplierId(s.supplier_id);
  };
  const create = async () => {
    const lines = chosen.map((s) => ({ itemId: s.item_id, quantity: num(picked[s.item_id] ?? '0'), salesOrderIds: s.sales_orders.map((o) => o.id) }));
    const po = await attempt(() => api.post<PurchaseOrderDetail>('/purchase-orders', { supplierId, expectedDate: expected || null, lines }), 'OC criada');
    if (po) { setOpen(false); setPicked({}); list.reload(); onCreated(); }
  };
  const safetyOrder = async (s: Suggestion) => {
    if (await attempt(() => api.post('/purchasing/safety-orders', { itemId: s.item_id, quantity: s.suggested }), `OP de estoque de segurança emitida para ${s.code}`)) list.reload();
  };

  return (
    <>
      <ErrorBox error={list.error} />
      <section className="card">
        <div className="card-head">
          <h2>Comprar</h2>
          {writable && <button type="button" className="btn btn-primary" disabled={chosen.length === 0} onClick={() => setOpen(true)}>Gerar OC com {chosen.length} item(ns)</button>}
        </div>
        {list.data && buy.length === 0 ? <Empty icon="check">Nada a comprar agora.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr>{writable && <th />}<th>Item</th><th className="num">Estoque</th><th className="num">Reservado</th><th className="num">Segurança</th><th className="num">Em compra</th><th className="num">Sugerido</th><th>Fornecedor padrão</th><th>Pedidos (OV)</th></tr></thead>
              <tbody>
                {buy.map((s) => (
                  <tr key={s.item_id}>
                    {writable && <td><input type="checkbox" checked={picked[s.item_id] !== undefined} onChange={() => toggle(s)} aria-label={`Selecionar ${s.code}`} /></td>}
                    <td><span className="mono strong">{s.code}</span> {s.description} <TypeTag type={s.type} /></td>
                    <td className="num">{fmtQty(s.stock)}</td><td className="num">{fmtQty(s.reserved)}</td><td className="num">{fmtQty(s.safety_stock)}</td>
                    <td className="num">{fmtQty(s.incoming)}</td>
                    <td className="num strong">{picked[s.item_id] !== undefined
                      ? <input className="input num" style={{ maxWidth: 100 }} value={picked[s.item_id]} onChange={(e) => setPicked({ ...picked, [s.item_id]: e.target.value })} />
                      : `${fmtQty(s.suggested)} ${s.unit}`}</td>
                    <td>{s.supplier_name ?? <span className="muted">—</span>}</td>
                    <td>{s.sales_orders.map((o) => <Link key={o.id} to={`/pedidos/${o.id}`} className="mono" style={{ marginRight: 6 }}>{o.number}</Link>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {make.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Produzir para estoque de segurança</h2></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Item</th><th className="num">Estoque</th><th className="num">Segurança</th><th className="num">Em produção</th><th className="num">Sugerido</th><th /></tr></thead>
              <tbody>
                {make.map((s) => (
                  <tr key={s.item_id}>
                    <td><span className="mono strong">{s.code}</span> {s.description}</td><td className="num">{fmtQty(s.stock)}</td>
                    <td className="num">{fmtQty(s.safety_stock)}</td><td className="num">{fmtQty(s.incoming)}</td><td className="num strong">{fmtQty(s.suggested)} {s.unit}</td>
                    <td>{writable && <button type="button" className="btn btn-sm" onClick={() => void safetyOrder(s)}>Emitir OP (OS)</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open && (
        <Modal title="Nova ordem de compra" onClose={() => setOpen(false)}>
          <Field label="Fornecedor">
            <select className="input" value={supplierId ?? ''} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Selecionar</option>
              {suppliers.data?.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Previsão de entrega (opcional)"><input className="input" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></Field>
          <p className="muted small">{chosen.length} item(ns); cada linha fica ligada às OVs que precisam dela.</p>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setOpen(false)}>Cancelar</button>
            <button type="button" className="btn btn-primary" disabled={!supplierId} onClick={() => void create()}>Criar OC</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function OrdersTab() {
  const { can } = useAuth();
  const list = useLoad(() => api.get<PurchaseOrder[]>('/purchase-orders'), 'purchase-orders');
  const [openId, setOpenId] = useState<number | null>(null);
  return (
    <>
      <ErrorBox error={list.error} />
      <section className="card">
        {list.data?.length === 0 ? <Empty icon="package">Nenhuma OC ainda.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>OC</th><th>Fornecedor</th><th>Previsão</th><th className="num">Itens</th><th className="num">Total</th><th>Situação</th><th>Criada</th></tr></thead>
              <tbody>
                {list.data?.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => setOpenId(p.id)}>
                    <td className="mono strong">{p.number}</td><td>{p.supplier_name}</td><td>{fmtDate(p.expected_date)}</td>
                    <td className="num">{p.lines_count}</td><td className="num">{money(p.total)}</td><td><StatusBadge status={p.status} /></td>
                    <td className="muted">{fmtDateTime(p.created_at)}{p.created_by_name ? ` · ${p.created_by_name}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {openId && <PurchaseModal id={openId} canReceive={can('purchases.receive')} canCancel={can('purchases.write')} onClose={() => { setOpenId(null); list.reload(); }} />}
    </>
  );
}

function PurchaseModal({ id, canReceive, canCancel, onClose }: { id: number; canReceive: boolean; canCancel: boolean; onClose: () => void }) {
  const po = useLoad(() => api.get<PurchaseOrderDetail>(`/purchase-orders/${id}`), `po-${id}`);
  const [qty, setQty] = useState<Record<number, string>>({});
  const open = po.data && (po.data.status === 'ABERTA' || po.data.status === 'PARCIAL');
  const receive = async () => {
    const lines = Object.entries(qty).map(([lineId, v]) => ({ lineId: Number(lineId), quantity: num(v) })).filter((l) => l.quantity > 0);
    const done = await attempt(() => api.post<PurchaseOrderDetail>(`/purchase-orders/${id}/receive`, { lines }), 'Recebimento lançado no estoque');
    if (done) { po.setData(done); setQty({}); }
  };
  const cancel = async () => {
    const done = await attempt(() => api.post<PurchaseOrderDetail>(`/purchase-orders/${id}/cancel`, {}), 'OC cancelada');
    if (done) po.setData(done);
  };
  return (
    <Modal wide title={po.data ? `${po.data.number} · ${po.data.supplier_name}` : 'Ordem de compra'} onClose={onClose}>
      <ErrorBox error={po.error} />
      {po.data && (
        <>
          <p><StatusBadge status={po.data.status} /> · previsão {fmtDate(po.data.expected_date)} · total {money(po.data.total)}</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Item</th><th className="num">Pedido</th><th className="num">Recebido</th><th className="num">Preço un.</th><th>OVs</th>{open && canReceive && <th className="num">Receber agora</th>}</tr></thead>
              <tbody>
                {po.data.lines.map((l) => (
                  <tr key={l.id}>
                    <td><span className="mono strong">{l.item_code}</span> {l.item_description}</td>
                    <td className="num">{fmtQty(l.quantity)} {l.unit}</td><td className="num">{fmtQty(l.received_qty)}</td><td className="num">{money(l.unit_price)}</td>
                    <td>{l.sales_orders.map((o) => o.number).join(', ') || '—'}</td>
                    {open && canReceive && <td className="num">{l.received_qty < l.quantity && <input className="input num" style={{ maxWidth: 100 }} placeholder={fmtQty(l.quantity - l.received_qty)} value={qty[l.id] ?? ''} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="modal-foot">
            {po.data.status === 'ABERTA' && canCancel && <button type="button" className="btn btn-danger" onClick={() => void cancel()}>Cancelar OC</button>}
            {open && canReceive && <button type="button" className="btn btn-primary" disabled={!Object.values(qty).some((v) => num(v) > 0)} onClick={() => void receive()}>Lançar recebimento</button>}
          </div>
        </>
      )}
    </Modal>
  );
}

function ParamsTab() {
  const { can } = useAuth();
  const items = useLoad(() => api.get<ItemPurchasing[]>('/purchasing/items'), 'purchasing-items');
  const suppliers = useLoad(() => api.get<Supplier[]>('/suppliers'), 'suppliers');
  const [filter, setFilter] = useState('');
  const writable = can('purchases.write');
  const save = async (item: ItemPurchasing, safetyStock: number, supplierId: number | null) => {
    if (await attempt(() => api.put(`/purchasing/items/${item.id}`, { safetyStock, supplierId }), `${item.code} atualizado`)) items.reload();
  };
  const term = filter.trim().toLowerCase();
  return (
    <section className="card">
      <div className="card-head"><input className="input" placeholder="Buscar item" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
      <ErrorBox error={items.error} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Estoque</th><th className="num">Estoque de segurança</th><th>Fornecedor padrão</th></tr></thead>
          <tbody>
            {items.data?.filter((i) => !term || `${i.code} ${i.description}`.toLowerCase().includes(term)).map((i) => (
              <tr key={i.id}>
                <td><span className="mono strong">{i.code}</span> {i.description} <TypeTag type={i.type} /></td>
                <td className="num">{fmtQty(i.stock)} {i.unit}</td>
                <td className="num"><input className="input num" style={{ maxWidth: 100 }} disabled={!writable} defaultValue={String(i.safety_stock)}
                  onBlur={(e) => { if (num(e.target.value) !== i.safety_stock) void save(i, num(e.target.value), i.supplier_id); }} /></td>
                <td>
                  <select className="input" disabled={!writable} value={i.supplier_id ?? ''} onChange={(e) => void save(i, i.safety_stock, e.target.value ? Number(e.target.value) : null)}>
                    <option value="">—</option>
                    {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
