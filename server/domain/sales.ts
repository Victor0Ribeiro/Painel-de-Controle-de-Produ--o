import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, todayStamp, tx } from './common.ts';
import { cancelOrder, createOrder } from './orders.ts';
import { getItemStock } from './stock.ts';

/* ---------- customers ---------- */

export interface Customer {
  id: number;
  name: string;
  document: string | null;
  city: string | null;
  active: number;
  /** Sales orders placed for this customer. */
  orders: number;
}

export interface CustomerInput {
  name: string;
  document?: string | null;
  city?: string | null;
  active: boolean;
}

const CUSTOMER_SELECT = `
  SELECT c.id, c.name, c.document, c.city, c.active,
         (SELECT COUNT(*) FROM mrp.sales_orders s WHERE s.customer_id = c.id) AS orders
  FROM mrp.customers c`;

const blankToNull = (value: string | null | undefined): string | null => value?.trim() || null;

export function listCustomers(db: Db): Promise<Customer[]> {
  return all<Customer>(db, `${CUSTOMER_SELECT} ORDER BY c.active DESC, c.name`);
}

export async function getCustomer(db: Db, id: number): Promise<Customer> {
  const customer = await one<Customer>(db, `${CUSTOMER_SELECT} WHERE c.id = ?`, id);
  if (!customer) throw notFound('Cliente');
  return customer;
}

async function checkCustomerUnique(db: Db, input: CustomerInput, exceptId: number): Promise<void> {
  const sameName = await one<{ id: number }>(db, 'SELECT id FROM mrp.customers WHERE lower(name) = lower(?) AND id <> ?', input.name.trim(), exceptId);
  if (sameName) throw conflict(`Já existe um cliente chamado "${input.name.trim()}".`);
  const document = blankToNull(input.document);
  if (!document) return;
  const sameDoc = await one<{ name: string }>(db, 'SELECT name FROM mrp.customers WHERE document = ? AND id <> ?', document, exceptId);
  if (sameDoc) throw conflict(`O documento ${document} já é do cliente ${sameDoc.name}.`);
}

export async function createCustomer(db: Db, input: CustomerInput): Promise<Customer> {
  await checkCustomerUnique(db, input, 0);
  const id = await insert(
    db, 'INSERT INTO mrp.customers (name, document, city, active) VALUES (?, ?, ?, ?)',
    input.name.trim(), blankToNull(input.document), blankToNull(input.city), input.active ? 1 : 0,
  );
  return getCustomer(db, id);
}

export async function updateCustomer(db: Db, id: number, input: CustomerInput): Promise<Customer> {
  await getCustomer(db, id);
  await checkCustomerUnique(db, input, id);
  await run(
    db, 'UPDATE mrp.customers SET name = ?, document = ?, city = ?, active = ? WHERE id = ?',
    input.name.trim(), blankToNull(input.document), blankToNull(input.city), input.active ? 1 : 0, id,
  );
  return getCustomer(db, id);
}

/* ---------- sales orders (OV) ---------- */

export const SALES_STATUSES = ['RASCUNHO', 'ENVIADA', 'APROVADA', 'REPROVADA', 'CANCELADA', 'EXPEDIDA'] as const;
export type SalesStatus = (typeof SALES_STATUSES)[number];

/** Only finished goods are sold. */
const SELLABLE_TYPE = 'ACABADO';

export interface SalesOrderSummary {
  id: number;
  number: string;
  customer_id: number;
  customer_name: string;
  customer_ref: string | null;
  due_date: string;
  status: SalesStatus;
  created_at: string;
  created_by_name: string | null;
  lines: number;
}

export interface SalesOrderLine {
  id: number;
  seq: number;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  quantity: number;
  reserved_qty: number;
  shipped_qty: number;
}

export interface SalesLinkedOrder {
  id: number;
  number: string;
  item_code: string;
  quantity: number;
  status: string;
  origin: string;
  parent_order_id: number | null;
}

export interface SalesOrder extends SalesOrderSummary {
  notes: string | null;
  sent_at: string | null;
  cancelled_at: string | null;
  decided_at: string | null;
  decided_by_name: string | null;
  rejection_reason: string | null;
  items: SalesOrderLine[];
  /** Production orders issued for this sales order (all levels). */
  orders: SalesLinkedOrder[];
}

export interface SalesOrderInput {
  customerId: number;
  customerRef?: string | null;
  dueDate: string;
  notes?: string | null;
  lines: Array<{ itemId: number; quantity: number }>;
}

const ORDER_SELECT = `
  SELECT s.id, s.number, s.customer_id, c.name AS customer_name, s.customer_ref, s.due_date, s.status,
         s.created_at, p.name AS created_by_name, s.notes, s.sent_at, s.cancelled_at,
         s.decided_at, d.name AS decided_by_name, s.rejection_reason,
         (SELECT COUNT(*) FROM mrp.sales_order_lines l WHERE l.sales_order_id = s.id) AS lines
  FROM mrp.sales_orders s
  JOIN mrp.customers c ON c.id = s.customer_id
  LEFT JOIN mrp.operators p ON p.id = s.created_by
  LEFT JOIN mrp.operators d ON d.id = s.decided_by`;

export function listSalesOrders(db: Db, status?: SalesStatus): Promise<SalesOrderSummary[]> {
  return status
    ? all<SalesOrderSummary>(db, `${ORDER_SELECT} WHERE s.status = ? ORDER BY s.id DESC`, status)
    : all<SalesOrderSummary>(db, `${ORDER_SELECT} ORDER BY s.id DESC`);
}

export async function getSalesOrder(db: Db, id: number): Promise<SalesOrder> {
  const order = await one<Omit<SalesOrder, 'items' | 'orders'>>(db, `${ORDER_SELECT} WHERE s.id = ?`, id);
  if (!order) throw notFound('Pedido de venda');
  const items = await all<SalesOrderLine>(
    db,
    `SELECT l.id, l.seq, l.item_id, i.code AS item_code, i.description AS item_description, i.unit, l.quantity,
            l.reserved_qty, l.shipped_qty
     FROM mrp.sales_order_lines l JOIN mrp.items i ON i.id = l.item_id
     WHERE l.sales_order_id = ? ORDER BY l.seq`,
    id,
  );
  const orders = await all<SalesLinkedOrder>(
    db,
    `SELECT o.id, o.number, i.code AS item_code, o.quantity, o.status, o.origin, o.parent_order_id
     FROM mrp.production_orders o JOIN mrp.items i ON i.id = o.item_id
     WHERE o.sales_order_id = ? ORDER BY o.id`,
    id,
  );
  return { ...order, items, orders };
}

const salesNumber = (n: number): string => `OV-${String(n).padStart(6, '0')}`;

/** Number the next order will get (shown on the new-order form; reserved only when saved). */
export async function peekNextSalesNumber(db: Db): Promise<string> {
  const row = await one<{ last_number: number }>(db, 'SELECT last_number FROM mrp.sales_counter WHERE id = 1');
  return salesNumber((row?.last_number ?? 0) + 1);
}

/** Continuous numbering OV-000001, never restarted. */
async function nextSalesNumber(db: Db): Promise<string> {
  const row = await one<{ last_number: number }>(
    db, 'UPDATE mrp.sales_counter SET last_number = last_number + 1 WHERE id = 1 RETURNING last_number',
  );
  if (!row) throw new Error('Contador de pedidos de venda ausente (migração 0005).');
  return salesNumber(row.last_number);
}

/**
 * Checks customer, due date and lines. `keptCustomerId` is the customer already on the order
 * being edited: it stays valid even if it was deactivated since.
 */
async function checkOrderInput(db: Db, input: SalesOrderInput, keptCustomerId: number | null): Promise<void> {
  const customer = await one<{ name: string; active: number }>(db, 'SELECT name, active FROM mrp.customers WHERE id = ?', input.customerId);
  if (!customer) throw badRequest('Escolha um cliente cadastrado.');
  if (!customer.active && input.customerId !== keptCustomerId) throw badRequest(`O cliente ${customer.name} está inativo.`);
  if (input.dueDate < todayStamp()) throw badRequest('O prazo de entrega não pode estar no passado.');
  if (input.lines.length === 0) throw badRequest('Inclua pelo menos um item no pedido.');

  const ids = input.lines.map((line) => line.itemId);
  if (new Set(ids).size !== ids.length) throw badRequest('O mesmo item aparece mais de uma vez; some as quantidades numa linha só.');
  for (const itemId of ids) {
    const item = await one<{ code: string; type: string; active: number }>(db, 'SELECT code, type, active FROM mrp.items WHERE id = ?', itemId);
    if (!item) throw badRequest('Um dos itens do pedido não existe mais.');
    if (item.type !== SELLABLE_TYPE) throw badRequest(`O item ${item.code} não é um produto acabado e não pode ser vendido.`);
    if (!item.active) throw badRequest(`O item ${item.code} está inativo.`);
  }
}

async function writeLines(db: Db, orderId: number, lines: SalesOrderInput['lines']): Promise<void> {
  await run(db, 'DELETE FROM mrp.sales_order_lines WHERE sales_order_id = ?', orderId);
  for (const [index, line] of lines.entries()) {
    await run(
      db, 'INSERT INTO mrp.sales_order_lines (sales_order_id, seq, item_id, quantity) VALUES (?, ?, ?, ?)',
      orderId, index + 1, line.itemId, line.quantity,
    );
  }
}

export function createSalesOrder(db: Db, input: SalesOrderInput): Promise<SalesOrder> {
  return tx(db, async (t) => {
    await checkOrderInput(t, input, null);
    const id = await insert(
      t,
      `INSERT INTO mrp.sales_orders (number, customer_id, customer_ref, due_date, notes, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'RASCUNHO', ?, ?)`,
      await nextSalesNumber(t), input.customerId, blankToNull(input.customerRef), input.dueDate,
      blankToNull(input.notes), currentActor()?.id ?? null, nowStamp(),
    );
    await writeLines(t, id, input.lines);
    return getSalesOrder(t, id);
  });
}

interface LockedOrder { status: SalesStatus; number: string; customer_id: number }

/** Locks the order row, so two people cannot change the same order at once. */
async function lockSalesOrder(db: Db, id: number): Promise<LockedOrder> {
  const row = await one<LockedOrder>(db, 'SELECT status, number, customer_id FROM mrp.sales_orders WHERE id = ? FOR UPDATE', id);
  if (!row) throw notFound('Pedido de venda');
  return row;
}

export function updateSalesOrder(db: Db, id: number, input: SalesOrderInput): Promise<SalesOrder> {
  return tx(db, async (t) => {
    const current = await lockSalesOrder(t, id);
    if (current.status !== 'RASCUNHO') throw conflict(`O pedido ${current.number} já foi enviado ao PPCP e não pode mais ser alterado.`);
    await checkOrderInput(t, input, current.customer_id);
    await run(
      t, 'UPDATE mrp.sales_orders SET customer_id = ?, customer_ref = ?, due_date = ?, notes = ? WHERE id = ?',
      input.customerId, blankToNull(input.customerRef), input.dueDate, blankToNull(input.notes), id,
    );
    await writeLines(t, id, input.lines);
    return getSalesOrder(t, id);
  });
}

/** Commercial hands the order over to PPCP for approval (phase 2b-2). */
export function sendSalesOrder(db: Db, id: number): Promise<SalesOrder> {
  return tx(db, async (t) => {
    const current = await lockSalesOrder(t, id);
    if (current.status !== 'RASCUNHO') throw conflict(`O pedido ${current.number} já foi enviado.`);
    const lines = await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM mrp.sales_order_lines WHERE sales_order_id = ?', id);
    if (!Number(lines?.n)) throw badRequest('Inclua pelo menos um item antes de enviar.');
    await run(t, "UPDATE mrp.sales_orders SET status = 'ENVIADA', sent_at = ? WHERE id = ?", nowStamp(), id);
    return getSalesOrder(t, id);
  });
}

export function cancelSalesOrder(db: Db, id: number): Promise<SalesOrder> {
  return tx(db, async (t) => {
    const current = await lockSalesOrder(t, id);
    if (!['RASCUNHO', 'ENVIADA', 'APROVADA'].includes(current.status)) {
      throw conflict(`O pedido ${current.number} está ${current.status.toLowerCase()} e não pode ser cancelado.`);
    }
    if (current.status === 'APROVADA') await cancelLinkedOrders(t, id, current.number);
    await run(t, "UPDATE mrp.sales_orders SET status = 'CANCELADA', cancelled_at = ? WHERE id = ?", nowStamp(), id);
    return getSalesOrder(t, id);
  });
}

/* ---------- approval by PPCP (phase 2b-2) ---------- */

export interface ApprovalLine {
  line_id: number;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  quantity: number;
  /** Free stock of the product right now (stock − everything already reserved). */
  available: number;
  /** Taken from stock for this order on approval. */
  reserve: number;
  /** Production orders will be issued for this. */
  produce: number;
}

const roundQty = (value: number): number => Math.round(value * 10000) / 10000;

/** What approving would do: per line, how much comes from stock and how much must be produced. */
export async function approvalPlan(db: Db, id: number): Promise<ApprovalLine[]> {
  const order = await getSalesOrder(db, id);
  const plan: ApprovalLine[] = [];
  for (const line of order.items) {
    const stock = await getItemStock(db, line.item_id);
    const available = roundQty(stock.available);
    const reserve = roundQty(Math.min(Math.max(available, 0), line.quantity));
    plan.push({
      line_id: line.id, item_id: line.item_id, item_code: line.item_code, item_description: line.item_description,
      unit: line.unit, quantity: line.quantity, available, reserve, produce: roundQty(line.quantity - reserve),
    });
  }
  return plan;
}

/** PPCP approves: reserves what is in stock and issues production orders (with sub-orders) for the rest. */
export function approveSalesOrder(db: Db, id: number): Promise<SalesOrder> {
  return tx(db, async (t) => {
    const current = await lockSalesOrder(t, id);
    if (current.status !== 'ENVIADA') throw conflict(`Só pedido aguardando o PPCP pode ser aprovado (${current.number} está ${current.status.toLowerCase()}).`);
    const order = await getSalesOrder(t, id);
    const plan = await approvalPlan(t, id);
    for (const line of plan) {
      await run(t, 'UPDATE mrp.sales_order_lines SET reserved_qty = ? WHERE id = ?', line.reserve, line.line_id);
      if (line.produce <= 0) continue;
      await createOrder(t, {
        itemId: line.item_id, quantity: line.produce, dueDate: order.due_date, priority: 2,
        notes: `${order.number} · ${order.customer_name}`, generateChildren: true,
        origin: 'OV', salesOrderId: id, salesOrderLineId: line.line_id,
      });
    }
    await run(t, "UPDATE mrp.sales_orders SET status = 'APROVADA', decided_by = ?, decided_at = ? WHERE id = ?", currentActor()?.id ?? null, nowStamp(), id);
    return getSalesOrder(t, id);
  });
}

export function rejectSalesOrder(db: Db, id: number, reason: string): Promise<SalesOrder> {
  return tx(db, async (t) => {
    const current = await lockSalesOrder(t, id);
    if (current.status !== 'ENVIADA') throw conflict(`Só pedido aguardando o PPCP pode ser reprovado (${current.number} está ${current.status.toLowerCase()}).`);
    if (!reason.trim()) throw badRequest('Informe o motivo da reprovação para o Comercial.');
    await run(
      t, "UPDATE mrp.sales_orders SET status = 'REPROVADA', decided_by = ?, decided_at = ?, rejection_reason = ? WHERE id = ?",
      currentActor()?.id ?? null, nowStamp(), reason.trim(), id,
    );
    return getSalesOrder(t, id);
  });
}

/** Cancelling an approved order is only possible while none of its production orders has started. */
async function cancelLinkedOrders(db: Db, salesOrderId: number, number: string): Promise<void> {
  const linked = await all<{ id: number; number: string; status: string; parent_order_id: number | null; started: number }>(
    db,
    `SELECT o.id, o.number, o.status, o.parent_order_id,
            (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id AND x.status <> 'PENDENTE') AS started
     FROM mrp.production_orders o WHERE o.sales_order_id = ? AND o.status <> 'CANCELADA'`,
    salesOrderId,
  );
  const busy = linked.find((o) => o.status !== 'ABERTA' || Number(o.started) > 0);
  if (busy) throw conflict(`A ${busy.number} do pedido ${number} já começou; cancele ou conclua a produção antes.`);
  for (const order of linked.filter((o) => o.parent_order_id === null)) {
    await cancelOrder(db, order.id, `pedido ${number} cancelado`);
  }
}
