import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { createOrder } from './orders.ts';
import { listStock } from './stock.ts';

/* ---------- document numbers (OC-000001, EXP-000001) ---------- */

export async function nextDocNumber(db: Db, kind: 'OC' | 'EXP' | 'OM'): Promise<string> {
  const row = await one<{ last_number: number }>(db, 'UPDATE mrp.doc_counters SET last_number = last_number + 1 WHERE kind = ? RETURNING last_number', kind);
  if (!row) throw new Error(`Contador ${kind} ausente (migração 0008).`);
  return `${kind}-${String(row.last_number).padStart(6, '0')}`;
}

const blankToNull = (value: string | null | undefined): string | null => value?.trim() || null;
const round = (value: number): number => Math.round(value * 10000) / 10000;

/* ---------- suppliers ---------- */

export interface Supplier {
  id: number;
  name: string;
  document: string | null;
  contact: string | null;
  phone: string | null;
  email: string | null;
  active: number;
  open_orders: number;
}

export interface SupplierInput {
  name: string;
  document?: string | null;
  contact?: string | null;
  phone?: string | null;
  email?: string | null;
  active: boolean;
}

const SUPPLIER_SELECT = `
  SELECT s.id, s.name, s.document, s.contact, s.phone, s.email, s.active,
         (SELECT COUNT(*) FROM mrp.purchase_orders p WHERE p.supplier_id = s.id AND p.status IN ('ABERTA','PARCIAL')) AS open_orders
  FROM mrp.suppliers s`;

export const listSuppliers = (db: Db): Promise<Supplier[]> => all<Supplier>(db, `${SUPPLIER_SELECT} ORDER BY s.active DESC, s.name`);

async function getSupplier(db: Db, id: number): Promise<Supplier> {
  const supplier = await one<Supplier>(db, `${SUPPLIER_SELECT} WHERE s.id = ?`, id);
  if (!supplier) throw notFound('Fornecedor');
  return supplier;
}

async function saveSupplier(db: Db, id: number | null, input: SupplierInput): Promise<Supplier> {
  const same = await one<{ id: number }>(db, 'SELECT id FROM mrp.suppliers WHERE lower(name) = lower(?) AND id <> ?', input.name.trim(), id ?? 0);
  if (same) throw conflict(`Já existe um fornecedor chamado "${input.name.trim()}".`);
  const values = [input.name.trim(), blankToNull(input.document), blankToNull(input.contact), blankToNull(input.phone), blankToNull(input.email), input.active ? 1 : 0];
  if (id === null) {
    return getSupplier(db, await insert(db, 'INSERT INTO mrp.suppliers (name, document, contact, phone, email, active) VALUES (?, ?, ?, ?, ?, ?)', ...values));
  }
  await getSupplier(db, id);
  await run(db, 'UPDATE mrp.suppliers SET name = ?, document = ?, contact = ?, phone = ?, email = ?, active = ? WHERE id = ?', ...values, id);
  return getSupplier(db, id);
}

export const createSupplier = (db: Db, input: SupplierInput): Promise<Supplier> => saveSupplier(db, null, input);
export const updateSupplier = (db: Db, id: number, input: SupplierInput): Promise<Supplier> => saveSupplier(db, id, input);

/* ---------- replenishment parameters and suggestions ---------- */

const PURCHASED_TYPES = ['MATERIA_PRIMA', 'COMPRADO', 'INSUMO', 'EMBALAGEM'];

export async function setItemPurchasing(db: Db, itemId: number, input: { safetyStock: number; supplierId: number | null }): Promise<void> {
  if (input.supplierId !== null) await getSupplier(db, input.supplierId);
  const found = await one<{ id: number }>(db, 'SELECT id FROM mrp.items WHERE id = ?', itemId);
  if (!found) throw notFound('Item');
  await run(db, 'UPDATE mrp.items SET safety_stock = ?, supplier_id = ? WHERE id = ?', input.safetyStock, input.supplierId, itemId);
}

export interface Suggestion {
  item_id: number;
  code: string;
  description: string;
  type: string;
  unit: string;
  /** COMPRA for purchased items; PRODUCAO (safety stock order, origin OS) for manufactured ones. */
  kind: 'COMPRA' | 'PRODUCAO';
  stock: number;
  reserved: number;
  safety_stock: number;
  /** Already on the way: open purchase lines, or open production orders of the item. */
  incoming: number;
  suggested: number;
  supplier_id: number | null;
  supplier_name: string | null;
  /** Sales orders whose production orders need this item. */
  sales_orders: Array<{ id: number; number: string }>;
}

export interface ItemPurchasing {
  id: number; code: string; description: string; type: string; unit: string; stock: number;
  safety_stock: number; supplier_id: number | null; supplier_name: string | null; active: number;
}

export function listItemPurchasing(db: Db): Promise<ItemPurchasing[]> {
  return all<ItemPurchasing>(
    db,
    `SELECT i.id, i.code, i.description, i.type, i.unit, i.stock, i.safety_stock, i.supplier_id, s.name AS supplier_name, i.active
     FROM mrp.items i LEFT JOIN mrp.suppliers s ON s.id = i.supplier_id WHERE i.active = 1 ORDER BY i.code`,
  );
}

/**
 * What to buy (or produce for safety stock): shortage = reserved + safety stock − stock − what is already coming.
 * Counts open purchase orders, so a suggestion disappears once the purchase order is placed.
 */
export async function purchaseSuggestions(db: Db): Promise<Suggestion[]> {
  const params = new Map((await listItemPurchasing(db)).map((p) => [p.id, p]));
  const openPurchases = new Map((await all<{ item_id: number; qty: number }>(
    db,
    `SELECT l.item_id, SUM(GREATEST(l.quantity - l.received_qty, 0)) AS qty FROM mrp.purchase_order_lines l
     JOIN mrp.purchase_orders p ON p.id = l.purchase_order_id WHERE p.status IN ('ABERTA','PARCIAL') GROUP BY l.item_id`,
  )).map((r) => [r.item_id, Number(r.qty)]));
  const demand = await all<{ item_id: number; id: number; number: string }>(
    db,
    `SELECT DISTINCT m.item_id, so.id, so.number FROM mrp.order_materials m
     JOIN mrp.production_orders o ON o.id = m.order_id JOIN mrp.sales_orders so ON so.id = o.sales_order_id
     WHERE o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO') AND m.qty_picked < m.qty_required ORDER BY so.number`,
  );
  const suggestions: Suggestion[] = [];
  for (const row of await listStock(db)) {
    const p = params.get(row.id);
    if (!p) continue;
    const purchased = PURCHASED_TYPES.includes(row.type);
    const incoming = purchased ? (openPurchases.get(row.id) ?? 0) : row.incoming;
    const suggested = round(row.reserved + p.safety_stock - row.stock - incoming);
    if (suggested <= 0) continue;
    suggestions.push({
      item_id: row.id, code: row.code, description: row.description, type: row.type, unit: row.unit,
      kind: purchased ? 'COMPRA' : 'PRODUCAO', stock: row.stock, reserved: row.reserved, safety_stock: p.safety_stock,
      incoming: round(incoming), suggested, supplier_id: p.supplier_id, supplier_name: p.supplier_name,
      sales_orders: demand.filter((d) => d.item_id === row.id).map((d) => ({ id: d.id, number: d.number })),
    });
  }
  return suggestions;
}

/** Safety stock order (origin OS) for a manufactured item below its minimum. */
export function createSafetyOrder(db: Db, itemId: number, quantity: number): Promise<{ id: number; number: string }> {
  return createOrder(db, { itemId, quantity, origin: 'OS', generateChildren: true, notes: 'Reposição de estoque de segurança' })
    .then((order) => ({ id: order.id, number: order.number }));
}

/* ---------- purchase orders (OC) ---------- */

export const PURCHASE_STATUSES = ['ABERTA', 'PARCIAL', 'RECEBIDA', 'CANCELADA'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

export interface PurchaseLine {
  id: number; seq: number; item_id: number; item_code: string; item_description: string; unit: string;
  quantity: number; received_qty: number; unit_price: number | null;
  sales_orders: Array<{ id: number; number: string }>;
}

export interface PurchaseOrder {
  id: number; number: string; supplier_id: number; supplier_name: string; status: PurchaseStatus;
  expected_date: string | null; notes: string | null; created_at: string; created_by_name: string | null; closed_at: string | null;
  total: number | null; lines_count: number;
}

export interface PurchaseOrderDetail extends PurchaseOrder { lines: PurchaseLine[] }

export interface PurchaseInput {
  supplierId: number;
  expectedDate?: string | null;
  notes?: string | null;
  lines: Array<{ itemId: number; quantity: number; unitPrice?: number | null; salesOrderIds?: number[] }>;
}

const PO_SELECT = `
  SELECT p.id, p.number, p.supplier_id, s.name AS supplier_name, p.status, p.expected_date, p.notes, p.created_at,
         c.name AS created_by_name, p.closed_at,
         (SELECT SUM(l.quantity * l.unit_price) FROM mrp.purchase_order_lines l WHERE l.purchase_order_id = p.id) AS total,
         (SELECT COUNT(*) FROM mrp.purchase_order_lines l WHERE l.purchase_order_id = p.id) AS lines_count
  FROM mrp.purchase_orders p JOIN mrp.suppliers s ON s.id = p.supplier_id LEFT JOIN mrp.operators c ON c.id = p.created_by`;

export function listPurchaseOrders(db: Db, status?: PurchaseStatus): Promise<PurchaseOrder[]> {
  return status
    ? all<PurchaseOrder>(db, `${PO_SELECT} WHERE p.status = ? ORDER BY p.id DESC`, status)
    : all<PurchaseOrder>(db, `${PO_SELECT} ORDER BY p.id DESC`);
}

export async function getPurchaseOrder(db: Db, id: number): Promise<PurchaseOrderDetail> {
  const order = await one<PurchaseOrder>(db, `${PO_SELECT} WHERE p.id = ?`, id);
  if (!order) throw notFound('Ordem de compra');
  const lines = await all<Omit<PurchaseLine, 'sales_orders'>>(
    db,
    `SELECT l.id, l.seq, l.item_id, i.code AS item_code, i.description AS item_description, i.unit, l.quantity, l.received_qty, l.unit_price
     FROM mrp.purchase_order_lines l JOIN mrp.items i ON i.id = l.item_id WHERE l.purchase_order_id = ? ORDER BY l.seq`,
    id,
  );
  const links = await all<{ purchase_line_id: number; id: number; number: string }>(
    db,
    `SELECT pls.purchase_line_id, so.id, so.number FROM mrp.purchase_line_sales pls JOIN mrp.sales_orders so ON so.id = pls.sales_order_id
     JOIN mrp.purchase_order_lines l ON l.id = pls.purchase_line_id WHERE l.purchase_order_id = ? ORDER BY so.number`,
    id,
  );
  return { ...order, lines: lines.map((l) => ({ ...l, sales_orders: links.filter((x) => x.purchase_line_id === l.id).map(({ id: soId, number }) => ({ id: soId, number })) })) };
}

export function createPurchaseOrder(db: Db, input: PurchaseInput): Promise<PurchaseOrderDetail> {
  return tx(db, async (t) => {
    const supplier = await getSupplier(t, input.supplierId);
    if (!supplier.active) throw badRequest(`O fornecedor ${supplier.name} está inativo.`);
    if (input.lines.length === 0) throw badRequest('Inclua pelo menos um item na OC.');
    const ids = input.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw badRequest('O mesmo item aparece mais de uma vez na OC.');
    const id = await insert(
      t, 'INSERT INTO mrp.purchase_orders (number, supplier_id, expected_date, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      await nextDocNumber(t, 'OC'), input.supplierId, input.expectedDate ?? null, blankToNull(input.notes), currentActor()?.id ?? null, nowStamp(),
    );
    for (const [index, line] of input.lines.entries()) {
      const item = await one<{ code: string; type: string }>(t, 'SELECT code, type FROM mrp.items WHERE id = ?', line.itemId);
      if (!item) throw badRequest('Um dos itens da OC não existe.');
      if (!PURCHASED_TYPES.includes(item.type)) throw badRequest(`O item ${item.code} é fabricado; compre só matéria-prima, comprados, insumos e embalagens.`);
      const lineId = await insert(
        t, 'INSERT INTO mrp.purchase_order_lines (purchase_order_id, seq, item_id, quantity, unit_price) VALUES (?, ?, ?, ?, ?)',
        id, index + 1, line.itemId, line.quantity, line.unitPrice ?? null,
      );
      for (const salesOrderId of new Set(line.salesOrderIds ?? [])) {
        await run(t, 'INSERT INTO mrp.purchase_line_sales (purchase_line_id, sales_order_id) VALUES (?, ?)', lineId, salesOrderId);
      }
    }
    return getPurchaseOrder(t, id);
  });
}

async function lockPurchase(db: Db, id: number): Promise<{ status: PurchaseStatus; number: string }> {
  const row = await one<{ status: PurchaseStatus; number: string }>(db, 'SELECT status, number FROM mrp.purchase_orders WHERE id = ? FOR UPDATE', id);
  if (!row) throw notFound('Ordem de compra');
  return row;
}

/** Receiving adds to stock; the OC becomes PARCIAL or RECEBIDA. */
export function receivePurchase(db: Db, id: number, lines: Array<{ lineId: number; quantity: number }>): Promise<PurchaseOrderDetail> {
  return tx(db, async (t) => {
    const current = await lockPurchase(t, id);
    if (current.status !== 'ABERTA' && current.status !== 'PARCIAL') throw conflict(`A ${current.number} está ${current.status.toLowerCase()}.`);
    const received = lines.filter((l) => l.quantity > 0);
    if (received.length === 0) throw badRequest('Informe a quantidade recebida de pelo menos um item.');
    for (const entry of received) {
      const line = await one<{ item_id: number; quantity: number; received_qty: number; code: string }>(
        t, `SELECT l.item_id, l.quantity, l.received_qty, i.code FROM mrp.purchase_order_lines l JOIN mrp.items i ON i.id = l.item_id
            WHERE l.id = ? AND l.purchase_order_id = ?`, entry.lineId, id,
      );
      if (!line) throw badRequest('Item não pertence a esta OC.');
      const left = round(line.quantity - line.received_qty);
      if (entry.quantity > left + 1e-9) throw badRequest(`${line.code}: faltam receber só ${left}.`);
      await run(t, 'UPDATE mrp.purchase_order_lines SET received_qty = received_qty + ? WHERE id = ?', entry.quantity, entry.lineId);
      await run(t, 'UPDATE mrp.items SET stock = stock + ? WHERE id = ?', entry.quantity, line.item_id);
    }
    const pending = await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM mrp.purchase_order_lines WHERE purchase_order_id = ? AND received_qty < quantity', id);
    const done = !Number(pending?.n);
    await run(t, 'UPDATE mrp.purchase_orders SET status = ?, closed_at = ? WHERE id = ?', done ? 'RECEBIDA' : 'PARCIAL', done ? nowStamp() : null, id);
    return getPurchaseOrder(t, id);
  });
}

export function cancelPurchase(db: Db, id: number): Promise<PurchaseOrderDetail> {
  return tx(db, async (t) => {
    const current = await lockPurchase(t, id);
    if (current.status !== 'ABERTA') throw conflict(`Só OC sem recebimento pode ser cancelada (${current.number} está ${current.status.toLowerCase()}).`);
    await run(t, "UPDATE mrp.purchase_orders SET status = 'CANCELADA', closed_at = ? WHERE id = ?", nowStamp(), id);
    return getPurchaseOrder(t, id);
  });
}
