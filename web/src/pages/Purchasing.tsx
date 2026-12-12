import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ItemPurchasing, PurchaseOrder, PurchaseOrderDetail, Suggestion, Supplier } from '../../../server/domain/purchasing.ts';
import { SCAN_STATUS_LABEL, type PurchaseScan, type PurchaseScanDetail, type ScanLine } from '../../../server/domain/supply-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, StatusBadge, Tabs, toast, TypeTag, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty } from '../format.ts';

type Tab = 'lista' | 'ordens' | 'parametros';
const money = (v: number | null): string => (v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const num = (v: string): number => Number(v.replace(',', '.')) || 0;

/** Purchasing: purchase scan (saved list of what is missing) and OCs made from it, purchase orders, item parameters. */
export default function Purchasing() {
  const [tab, setTab] = useState<Tab>('lista');
  return (
    <>
      <PageHeader title="Compras" subtitle="Varra o estoque para gerar a lista do que falta (reservado + estoque de segurança − estoque − compras em aberto) e gere as OCs a partir dela." />
      <Tabs<Tab> value={tab} onChange={setTab} options={[{ value: 'lista', label: 'Lista de compra' }, { value: 'ordens', label: 'Ordens de compra' }, { value: 'parametros', label: 'Parâmetros por item' }]} />
      {tab === 'lista' && <ScanTab onCreated={() => setTab('ordens')} />}
      {tab === 'ordens' && <OrdersTab />}
      {tab === 'parametros' && <ParamsTab />}
    </>
  );
}

/** The current (or a previous) purchase scan list; OCs are made from its lines. */
function ScanTab({ onCreated }: { onCreated: () => void }) {
  const { can } = useAuth();
  const writable = can('purchases.write');
  const scans = useLoad(() => api.get<PurchaseScan[]>('/purchasing/scans'), 'purchase-scans', { keep: true });
  const [selected, setSelected] = useState<number | null>(null);
  const scanId = selected ?? scans.data?.[0]?.id ?? null;
  const scan = useLoad(() => (scanId ? api.get<PurchaseScanDetail>(`/purchasing/scans/${scanId}`) : Promise.resolve(null)), `purchase-scan-${scanId ?? 'none'}`);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const list = scan.data;
  const editable = writable && list?.status === 'ABERTA';
  const chosen = (list?.lines ?? []).filter((l) => picked[l.id] !== undefined);

  const runScan = async () => {
    setBusy(true);
    const created = await attempt(() => api.post<PurchaseScanDetail>('/purchasing/scans', {}));
    setBusy(false);
    if (created) {
      setPicked({});
      setSelected(created.id);
      scans.reload();
      toast(created.lines.length === 0
        ? 'Nada a comprar: o estoque cobre as reservas e o estoque de segurança.'
        : `${created.number}: ${created.lines.length} item(ns) a comprar`);
    }
  };
  const toggle = (l: ScanLine) => {
    const next = { ...picked };
    if (next[l.id] !== undefined) delete next[l.id]; else next[l.id] = String(l.suggested);
    setPicked(next);
  };

  return (
    <>
      <ErrorBox error={scans.error ?? scan.error} />
      <section className="card">
        <div className="card-head">
          <div>
            <h2 style={{ margin: 0 }}>{list ? <>{list.number} <StatusBadge status={list.status} /></> : 'Nenhuma varredura ainda'}</h2>
            {list && <p className="muted small" style={{ margin: '4px 0 0' }}>Varrida em {fmtDateTime(list.created_at)}{list.created_by_name ? ` por ${list.created_by_name}` : ''} · {list.lines_count} item(ns), {list.ordered_count} já em OC</p>}
          </div>
          <div className="row" style={{ gap: 8 }}>
            {(scans.data?.length ?? 0) > 1 && (
              <select className="input" aria-label="Ver outra lista" value={scanId ?? ''} onChange={(e) => { setSelected(Number(e.target.value)); setPicked({}); }}>
                {scans.data?.map((s) => <option key={s.id} value={s.id}>{s.number} · {fmtDateTime(s.created_at)} · {SCAN_STATUS_LABEL[s.status]}</option>)}
              </select>
            )}
            {writable && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void runScan()}><Icon name="search" size={16} /> {busy ? 'Varrendo…' : 'Varrer estoque agora'}</button>}
          </div>
        </div>
        {list?.status === 'SUBSTITUIDA' && <p className="muted small">Esta lista foi substituída por uma varredura mais nova: só consulta.</p>}
        {list && list.lines.length === 0 && <Empty icon="check">Nada a comprar nesta varredura.</Empty>}
        {list && list.lines.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr>{editable && <th />}<th>Item</th><th className="num">Estoque</th><th className="num">Reservado</th><th className="num">Segurança</th><th className="num">Em compra</th><th className="num">Sugerido</th><th>Fornecedor padrão</th><th>Pedidos (OV)</th><th>OC</th></tr></thead>
              <tbody>
                {list.lines.map((l) => (
                  <tr key={l.id}>
                    {editable && <td>{!l.purchase_order_id && <input type="checkbox" checked={picked[l.id] !== undefined} onChange={() => toggle(l)} aria-label={`Selecionar ${l.code}`} />}</td>}
                    <td><span className="mono strong">{l.code}</span> {l.description} <TypeTag type={l.type} /></td>
                    <td className="num">{fmtQty(l.stock)}</td><td className="num">{fmtQty(l.reserved)}</td><td className="num">{fmtQty(l.safety_stock)}</td>
                    <td className="num">{fmtQty(l.incoming)}</td>
                    <td className="num strong">{picked[l.id] !== undefined
                      ? <input className="input num" style={{ maxWidth: 100 }} value={picked[l.id]} onChange={(e) => setPicked({ ...picked, [l.id]: e.target.value })} />
                      : <span className="nowrap">{fmtQty(l.suggested)} {l.unit}</span>}</td>
                    <td>{l.supplier_name ?? <span className="muted">—</span>}</td>
                    <td>{l.sales_orders.map((o) => <Link key={o.id} to={`/pedidos/${o.id}`} className="mono" style={{ marginRight: 6 }}>{o.number}</Link>)}</td>
                    <td>{l.purchase_order_number ? <span className="mono nowrap">{l.purchase_order_number}</span> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {editable && list && list.lines.length > 0 && (
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <button type="button" className="btn btn-primary" disabled={chosen.length === 0} onClick={() => setOpen(true)}>Gerar OC com {chosen.length} item(ns)</button>
          </div>
        )}
      </section>
      <SafetyOrders />
      {open && list && (
        <ScanOrderModal scan={list} lines={chosen} quantities={picked} onClose={() => setOpen(false)}
          onDone={() => { setOpen(false); setPicked({}); scan.reload(); scans.reload(); onCreated(); }} />
      )}
    </>
  );
}

function ScanOrderModal({ scan, lines, quantities, onClose, onDone }: {
  scan: PurchaseScanDetail; lines: ScanLine[]; quantities: Record<number, string>; onClose: () => void; onDone: () => void;
}) {
  const suppliers = useLoad(() => api.get<Supplier[]>('/suppliers'), 'suppliers');
  const [supplierId, setSupplierId] = useState<number | null>(lines.find((l) => l.supplier_id)?.supplier_id ?? null);
  const [expected, setExpected] = useState('');
  const create = async () => {
    const body = { supplierId, expectedDate: expected || null, lines: lines.map((l) => ({ lineId: l.id, quantity: num(quantities[l.id] ?? '0') })) };
    if (await attempt(() => api.post(`/purchasing/scans/${scan.id}/order`, body), 'OC criada')) onDone();
  };
  const otherSupplier = lines.some((l) => l.supplier_id && l.supplier_id !== supplierId);
  return (
    <Modal title={`Nova OC · ${scan.number}`} onClose={onClose}>
      <Field label="Fornecedor">
        <select className="input" value={supplierId ?? ''} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">Selecionar</option>
          {suppliers.data?.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      {otherSupplier && <p className="muted small">Alguns itens têm outro fornecedor padrão.</p>}
      <Field label="Previsão de entrega (opcional)"><input className="input" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></Field>
      <p className="muted small">{lines.length} item(ns); cada linha fica ligada às OVs que precisam dela e à {scan.number}.</p>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!supplierId || lines.some((l) => num(quantities[l.id] ?? '0') <= 0)} onClick={() => void create()}>Criar OC</button>
      </div>
    </Modal>
  );
}

/** Manufactured items below their safety stock: a production order (origin OS), not a purchase. */
function SafetyOrders() {
  const { can } = useAuth();
  const list = useLoad(() => api.get<Suggestion[]>('/purchasing/suggestions'), 'suggestions', { keep: true });
  const make = (list.data ?? []).filter((s) => s.kind === 'PRODUCAO');
  const safetyOrder = async (s: Suggestion) => {
    if (await attempt(() => api.post('/purchasing/safety-orders', { itemId: s.item_id, quantity: s.suggested }), `OP de estoque de segurança emitida para ${s.code}`)) list.reload();
  };
  if (make.length === 0) return null;
  return (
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
                <td>{can('purchases.write') && <button type="button" className="btn btn-sm" onClick={() => void safetyOrder(s)}>Emitir OP (OS)</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function OrdersTab() {
  const { can } = useAuth();
  const list = useLoad(() => api.get<PurchaseOrder[]>('/purchase-orders'), 'purchase-orders', { keep: true });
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
      {openId && <PurchaseModal id={openId} canCancel={can('purchases.write')} onClose={() => { setOpenId(null); list.reload(); }} />}
    </>
  );
}

function PurchaseModal({ id, canCancel, onClose }: { id: number; canCancel: boolean; onClose: () => void }) {
  const po = useLoad(() => api.get<PurchaseOrderDetail>(`/purchase-orders/${id}`), `po-${id}`);
  const cancel = async () => {
    const done = await attempt(() => api.post<PurchaseOrderDetail>(`/purchase-orders/${id}/cancel`, {}), 'OC cancelada');
    if (done) po.setData(done);
  };
  const open = po.data && (po.data.status === 'ABERTA' || po.data.status === 'PARCIAL');
  return (
    <Modal wide title={po.data ? `${po.data.number} · ${po.data.supplier_name}` : 'Ordem de compra'} onClose={onClose}>
      <ErrorBox error={po.error} />
      {po.data && (
        <>
          <p><StatusBadge status={po.data.status} /> · previsão {fmtDate(po.data.expected_date)} · total {money(po.data.total)}{po.data.notes ? ` · ${po.data.notes}` : ''}</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Item</th><th className="num">Pedido</th><th className="num">Recebido</th><th className="num">Preço un.</th><th>OVs</th></tr></thead>
              <tbody>
                {po.data.lines.map((l) => (
                  <tr key={l.id}>
                    <td><span className="mono strong">{l.item_code}</span> {l.item_description}</td>
                    <td className="num">{fmtQty(l.quantity)} {l.unit}</td><td className="num">{fmtQty(l.received_qty)}</td><td className="num">{money(l.unit_price)}</td>
                    <td>{l.sales_orders.map((o) => o.number).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {open && <p className="muted small">A mercadoria entra pelo <Link to="/recebimento">Recebimento</Link>: lança-se a nota desta OC e confere-se o físico.</p>}
          <div className="modal-foot">
            {po.data.status === 'ABERTA' && canCancel && <button type="button" className="btn btn-danger" onClick={() => void cancel()}>Cancelar OC</button>}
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
