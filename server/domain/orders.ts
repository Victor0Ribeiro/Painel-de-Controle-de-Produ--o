import type { Db } from '../db.ts';
import { all, badRequest, conflict, insert, lockOrder, logEvent, notFound, nowStamp, one, run, todayStamp, tx } from './common.ts';
import { orderDrawings, snapshotOrderDrawings, type OrderDrawing } from './drawings.ts';
import { getBom, getItemRow, getRouting, MANUFACTURED_TYPES, type Item } from './items.ts';
import { assignOperation, type AssignmentInput } from './queue.ts';
import { unpickMaterial } from './inventory.ts';

export const ORDER_STATUSES = ['ABERTA', 'EM_SEPARACAO', 'EM_PRODUCAO', 'CONCLUIDA', 'CANCELADA'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface PlannedOperation {
  /** Routing step it comes from (null for the automatic Separação/Endereçamento). */
  routing_step_id: number | null;
  process_id: number;
  process_code: string;
  process_name: string;
  workstation_id: number | null;
  workstation_name: string | null;
  std_minutes: number | null;
  instructions: string | null;
}

export interface PlannedMaterial {
  item_id: number;
  code: string;
  description: string;
  type: string;
  unit: string;
  stock: number;
  qty_per_unit: number;
  qty_required: number;
  shortage: number;
  routing_step_id: number | null;
  /** Step where it is consumed; null = first production step. */
  step_process_name: string | null;
}

export const ORDER_ORIGINS = ['OV', 'OE', 'OR', 'OS'] as const;
export type OrderOrigin = (typeof ORDER_ORIGINS)[number];

export interface OrderPreview {
  item: Item;
  quantity: number;
  materials: PlannedMaterial[];
  operations: PlannedOperation[];
  children: OrderPreview[];
}

export interface CreateOrderInput {
  itemId: number;
  quantity: number;
  dueDate?: string | null;
  priority?: number;
  notes?: string | null;
  generateChildren?: boolean;
  /** Source document: OV (sale), OE (stock, manual), OR (scrap replacement), OS (safety stock). Default OE. */
  origin?: OrderOrigin;
  salesOrderId?: number | null;
  /** Sales order line this order fulfils (top-level order only). */
  salesOrderLineId?: number | null;
  /** Order where the scrap happened (replacement orders, origin OR). */
  sourceOrderId?: number | null;
  /** Assignments aligned by index with the planned operations of the top-level order. */
  operations?: AssignmentInput[];
}

export interface OrderOperation {
  id: number;
  seq: number;
  /** 14 random digits printed in the step QR (the URL is /apontar/<qr_code>). */
  qr_code: string;
  /** Last production step: its good pieces need a storage location. */
  is_last: boolean;
  process_id: number;
  process_code: string;
  process_name: string;
  workstation_id: number | null;
  workstation_name: string | null;
  status: string;
  qty_done: number;
  std_minutes: number | null;
  instructions: string | null;
  started_at: string | null;
  finished_at: string | null;
  operators: Array<{ id: number; name: string; registration: string; shift: number; queue_position: number }>;
  qty_rework: number;
  qty_scrap: number;
  /** Reported as rework, waiting for the result (keeps the step open). */
  qty_rework_pending: number;
  /** Pieces that reached the step (order quantity for the first step, else produced by the previous). */
  qty_input: number;
  /** Still to report on the step. */
  qty_remaining: number;
  /** Previous production step that has not produced anything yet (the step waits for its pieces). */
  waiting_for: string[];
  /** Material codes of this step not picked yet. */
  missing_materials: string[];
}

export interface OperationGate {
  waiting_for: string[];
  missing_materials: string[];
}

/**
 * Reporting rules for a step: every earlier production step must be finished (no skipping)
 * and all material consumed in the step must already be picked. Separação runs in parallel.
 */
export async function operationGate(db: Db, operationId: number): Promise<OperationGate> {
  const op = await one<{ order_id: number; seq: number; process_code: string }>(
    db,
    'SELECT op.order_id, op.seq, p.code AS process_code FROM mrp.order_operations op JOIN mrp.processes p ON p.id = op.process_id WHERE op.id = ?',
    operationId,
  );
  if (!op) throw notFound('Operação');
  if (op.process_code === 'SEPARACAO') return { waiting_for: [], missing_materials: [] };
  // Released as soon as the previous production step produced something (partial reporting).
  const waiting = await all<{ name: string }>(
    db,
    `SELECT p.name FROM mrp.order_operations x JOIN mrp.processes p ON p.id = x.process_id
     WHERE x.order_id = ? AND x.seq < ? AND p.code <> 'SEPARACAO' AND x.qty_done <= 0
       AND x.seq = (SELECT MAX(y.seq) FROM mrp.order_operations y JOIN mrp.processes q ON q.id = y.process_id
                    WHERE y.order_id = x.order_id AND y.seq < ? AND q.code <> 'SEPARACAO')`,
    op.order_id, op.seq, op.seq,
  );
  const missing = await all<{ code: string }>(
    db,
    `SELECT i.code FROM mrp.order_materials m JOIN mrp.items i ON i.id = m.item_id
     WHERE m.operation_id = ? AND m.qty_picked < m.qty_required ORDER BY i.code`,
    operationId,
  );
  return { waiting_for: waiting.map((w) => w.name), missing_materials: missing.map((m) => m.code) };
}

export interface OrderMaterial {
  id: number;
  item_id: number;
  code: string;
  description: string;
  unit: string;
  stock: number;
  qty_per_unit: number;
  qty_required: number;
  qty_picked: number;
  picked_by_name: string | null;
  picked_at: string | null;
  /** Operation where the material is consumed. */
  operation_id: number | null;
  operation_seq: number | null;
  operation_name: string | null;
  /** Consumed when its step started (left the entry of the step). */
  consumed_qty: number;
  /** Consumption location (entry of the step) where the picked material waits. */
  staged_location_code: string | null;
}

export interface OrderRow {
  id: number;
  number: string;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  quantity: number;
  status: OrderStatus;
  priority: number;
  due_date: string | null;
  notes: string | null;
  parent_order_id: number | null;
  parent_number: string | null;
  origin: OrderOrigin;
  item_finish: string | null;
  paint_code: string | null;
  paint_description: string | null;
  source_order_id: number | null;
  produced_qty: number | null;
  sales_order_id: number | null;
  sales_order_number: string | null;
  customer_name: string | null;
  storage_location: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  ops_total: number;
  ops_done: number;
  current_process: string | null;
  current_operators: string | null;
  materials_total: number;
  materials_picked: number;
}

export interface OrderDetail extends OrderRow {
  materials: OrderMaterial[];
  operations: OrderOperation[];
  children: OrderRow[];
  /** Drawing revisions current when the order was created. */
  drawings: OrderDrawing[];
  /** License plates of the finished goods of this order (and the plates split from them). */
  plates: Array<{ code: string; qty: number; initial_qty: number; status: string; location_code: string }>;
  events: Array<{ id: number; type: string; message: string; created_at: string; operator_name: string | null; actor: string | null }>;
}

export interface OrderFilters {
  q?: string;
  status?: string;
  from?: string;
  to?: string;
  dateField?: 'created' | 'finished' | 'due';
  parentId?: number;
  topLevelOnly?: boolean;
  limit?: number;
}

async function automaticStep(db: Db, code: 'SEPARACAO' | 'ENDERECAMENTO'): Promise<PlannedOperation> {
  const p = await one<{ id: number; code: string; name: string }>(db, 'SELECT id, code, name FROM mrp.processes WHERE code = ?', code);
  if (!p) throw notFound(`Processo ${code}`);
  return {
    routing_step_id: null, process_id: p.id, process_code: p.code, process_name: p.name,
    workstation_id: null, workstation_name: null, std_minutes: null, instructions: null,
  };
}

/**
 * Operations an order will have: the item routing, plus Separação first (when the item consumes
 * materials) and Endereçamento last (top-level orders only), unless the routing already has them.
 */
export async function planOperations(db: Db, itemId: number, topLevel: boolean): Promise<PlannedOperation[]> {
  const routing: PlannedOperation[] = (await getRouting(db, itemId)).map((step) => ({
    routing_step_id: step.id,
    process_id: step.process_id,
    process_code: step.process_code,
    process_name: step.process_name,
    workstation_id: step.workstation_id,
    workstation_name: step.workstation_name,
    std_minutes: step.std_minutes,
    instructions: step.instructions,
  }));
  const hasMaterials = (await getBom(db, itemId)).length > 0;
  const needsSeparation = hasMaterials && !routing.some((s) => s.process_code === 'SEPARACAO');
  const needsStorage = topLevel && !routing.some((s) => s.process_code === 'ENDERECAMENTO');
  return [
    ...(needsSeparation ? [await automaticStep(db, 'SEPARACAO')] : []),
    ...routing,
    ...(needsStorage ? [await automaticStep(db, 'ENDERECAMENTO')] : []),
  ];
}

const isManufactured = (type: string): boolean => (MANUFACTURED_TYPES as readonly string[]).includes(type);
const round = (value: number): number => Math.round(value * 10000) / 10000;

/** What an order would look like, without writing anything. Used by the "Nova OP" screen. */
export async function previewOrder(db: Db, itemId: number, quantity: number, generateChildren = true, topLevel = true): Promise<OrderPreview> {
  const item = await getItemRow(db, itemId);
  const bom = await getBom(db, itemId);
  const materials: PlannedMaterial[] = bom.map((line) => {
    const required = round(line.qty_per_unit * quantity);
    return {
      item_id: line.component_item_id,
      code: line.code,
      description: line.description,
      type: line.type,
      unit: line.unit,
      stock: line.stock,
      qty_per_unit: line.qty_per_unit,
      qty_required: required,
      shortage: Math.max(0, round(required - line.stock)),
      routing_step_id: line.routing_step_id,
      step_process_name: line.step_process_name,
    };
  });
  const children: OrderPreview[] = [];
  if (generateChildren) {
    for (const line of bom.filter((l) => isManufactured(l.type))) {
      children.push(await previewOrder(db, line.component_item_id, round(line.qty_per_unit * quantity), true, false));
    }
  }
  return { item, quantity, materials, operations: await planOperations(db, itemId, topLevel), children };
}

/** Next number of the year, taken atomically so concurrent emissions never collide. */
async function nextOrderNumber(db: Db): Promise<string> {
  // Continuous numbering OP-000001 (never restarted): global counter on row year = 0.
  const row = await one<{ last_number: number }>(
    db,
    `INSERT INTO mrp.order_counters (year, last_number) VALUES (0, (SELECT COUNT(*) FROM mrp.production_orders) + 1)
     ON CONFLICT (year) DO UPDATE SET last_number = mrp.order_counters.last_number + 1
     RETURNING last_number`,
  );
  return `OP-${String(row?.last_number ?? 1).padStart(6, '0')}`;
}

async function insertOrder(db: Db, preview: OrderPreview, input: CreateOrderInput, parentId: number | null): Promise<number> {
  if (preview.operations.length === 0) {
    throw badRequest(`Item ${preview.item.code} não tem roteiro nem estrutura cadastrados.`);
  }
  const number = await nextOrderNumber(db);
  const orderId = await insert(
    db,
    `INSERT INTO mrp.production_orders
       (number, item_id, quantity, status, priority, due_date, notes, parent_order_id, created_at, origin, sales_order_id, sales_order_line_id, source_order_id)
     VALUES (?, ?, ?, 'ABERTA', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    number, preview.item.id, preview.quantity, input.priority ?? 2, input.dueDate ?? null,
    parentId === null ? (input.notes ?? null) : null, parentId, nowStamp(),
    input.origin ?? 'OE', input.salesOrderId ?? null, parentId === null ? (input.salesOrderLineId ?? null) : null,
    parentId === null ? (input.sourceOrderId ?? null) : null,
  );
  const operationIds: number[] = [];
  for (const [index, op] of preview.operations.entries()) {
    operationIds.push(await insert(
      db,
      `INSERT INTO mrp.order_operations (order_id, seq, process_id, workstation_id, std_minutes, instructions)
       VALUES (?, ?, ?, ?, ?, ?)`,
      orderId, (index + 1) * 10, op.process_id, op.workstation_id, op.std_minutes, op.instructions,
    ));
  }
  // Each material is consumed at the operation that came from its routing step;
  // materials without a step go to the first production (non-separation) operation.
  const byStep = new Map<number, number>();
  preview.operations.forEach((op, index) => {
    if (op.routing_step_id !== null) byStep.set(op.routing_step_id, operationIds[index] ?? 0);
  });
  const firstProductionIndex = preview.operations.findIndex((op) => op.process_code !== 'SEPARACAO');
  const fallbackOperation = firstProductionIndex >= 0 ? (operationIds[firstProductionIndex] ?? null) : null;
  for (const m of preview.materials) {
    await run(
      db,
      'INSERT INTO mrp.order_materials (order_id, item_id, qty_per_unit, qty_required, operation_id) VALUES (?, ?, ?, ?, ?)',
      orderId, m.item_id, m.qty_per_unit, m.qty_required,
      (m.routing_step_id !== null ? byStep.get(m.routing_step_id) : undefined) ?? fallbackOperation,
    );
  }
  await snapshotOrderDrawings(db, orderId, preview.item.id);
  const parentNote = parentId === null ? '' : ' (OP filha)';
  await logEvent(db, { orderId, type: 'EMISSAO', message: `${number} emitida: ${preview.quantity} ${preview.item.unit} de ${preview.item.code}${parentNote}` });
  for (const child of preview.children) await insertOrder(db, child, input, orderId);
  return orderId;
}

export async function createOrder(db: Db, input: CreateOrderInput): Promise<OrderDetail> {
  const item = await getItemRow(db, input.itemId);
  if (!isManufactured(item.type)) throw badRequest(`Item ${item.code} é do tipo ${item.type}; só itens fabricados recebem OP.`);
  if (!item.active) throw badRequest(`Item ${item.code} está inativo.`);

  const preview = await previewOrder(db, input.itemId, input.quantity, input.generateChildren !== false);
  const orderId = await tx(db, async (t) => {
    const id = await insertOrder(t, preview, input, null);
    const operations = await all<{ id: number }>(t, 'SELECT id FROM mrp.order_operations WHERE order_id = ? ORDER BY seq', id);
    for (const [index, assignment] of (input.operations ?? []).entries()) {
      const op = operations[index];
      if (op) await assignOperation(t, op.id, assignment);
    }
    return id;
  });
  return getOrder(db, orderId);
}

const ORDER_SELECT = `
  SELECT o.id, o.number, o.item_id, i.code AS item_code, i.description AS item_description, i.unit,
         o.quantity, o.status, o.priority, o.due_date, o.notes, o.parent_order_id, parent.number AS parent_number,
         o.storage_location, o.created_at, o.started_at, o.finished_at,
         o.origin, o.sales_order_id, so.number AS sales_order_number, cu.name AS customer_name,
         i.finish AS item_finish, pt.code AS paint_code, pt.description AS paint_description, o.source_order_id, o.produced_qty,
         (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id) AS ops_total,
         (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id AND x.status = 'CONCLUIDA') AS ops_done,
         (SELECT p.name FROM mrp.order_operations x JOIN mrp.processes p ON p.id = x.process_id
            WHERE x.order_id = o.id AND x.status <> 'CONCLUIDA' ORDER BY x.seq LIMIT 1) AS current_process,
         (SELECT string_agg(opr.name, ', ' ORDER BY opr.name) FROM mrp.operation_assignments a JOIN mrp.operators opr ON opr.id = a.operator_id
            WHERE a.operation_id = (SELECT x.id FROM mrp.order_operations x WHERE x.order_id = o.id AND x.status <> 'CONCLUIDA'
                                    ORDER BY x.seq LIMIT 1)) AS current_operators,
         (SELECT COUNT(*) FROM mrp.order_materials m WHERE m.order_id = o.id) AS materials_total,
         (SELECT COUNT(*) FROM mrp.order_materials m WHERE m.order_id = o.id AND m.qty_picked >= m.qty_required) AS materials_picked
  FROM mrp.production_orders o
  JOIN mrp.items i ON i.id = o.item_id
  LEFT JOIN mrp.production_orders parent ON parent.id = o.parent_order_id
  LEFT JOIN mrp.paints pt ON pt.id = i.paint_id
  LEFT JOIN mrp.sales_orders so ON so.id = o.sales_order_id
  LEFT JOIN mrp.customers cu ON cu.id = so.customer_id`;

const DATE_COLUMNS = { created: 'o.created_at', finished: 'o.finished_at', due: 'o.due_date' } as const;

export function listOrders(db: Db, filters: OrderFilters = {}): Promise<OrderRow[]> {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filters.q) {
    where.push('(o.number ILIKE ? OR i.code ILIKE ? OR i.description ILIKE ? OR so.number ILIKE ? OR cu.name ILIKE ?)');
    params.push(...Array<string>(5).fill(`%${filters.q}%`));
  }
  if (filters.status) {
    const statuses = filters.status.split(',').filter((s) => (ORDER_STATUSES as readonly string[]).includes(s));
    if (statuses.length > 0) {
      where.push(`o.status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
  }
  const column = DATE_COLUMNS[filters.dateField ?? 'created'];
  if (filters.from) {
    where.push(`substr(${column}, 1, 10) >= ?`);
    params.push(filters.from);
  }
  if (filters.to) {
    where.push(`substr(${column}, 1, 10) <= ?`);
    params.push(filters.to);
  }
  if (filters.parentId !== undefined) {
    where.push('o.parent_order_id = ?');
    params.push(filters.parentId);
  }
  if (filters.topLevelOnly) where.push('o.parent_order_id IS NULL');
  params.push(filters.limit ?? 300);
  return all<OrderRow>(
    db,
    `${ORDER_SELECT} WHERE ${where.join(' AND ')} ORDER BY o.priority, COALESCE(o.due_date, '9999'), o.id DESC LIMIT ?`,
    ...params,
  );
}

export async function getOrderRow(db: Db, id: number): Promise<OrderRow> {
  const row = await one<OrderRow>(db, `${ORDER_SELECT} WHERE o.id = ?`, id);
  if (!row) throw notFound('Ordem de produção');
  return row;
}

type OperatorOfStep = OrderOperation['operators'][number] & { operation_id: number };
type BaseOperation = Omit<OrderOperation, 'operators' | 'waiting_for' | 'missing_materials' | 'qty_input' | 'qty_remaining' | 'is_last'>;

/** Same rules as operationGate, computed from rows already loaded (no extra round trips). */
function gateFromRows(op: BaseOperation, ops: readonly BaseOperation[], materials: readonly OrderMaterial[]): OperationGate {
  if (op.status === 'CONCLUIDA' || op.process_code === 'SEPARACAO') return { waiting_for: [], missing_materials: [] };
  const previous = ops.filter((x) => x.seq < op.seq && x.process_code !== 'SEPARACAO').at(-1);
  const waiting_for = previous && previous.qty_done <= 0 ? [previous.process_name] : [];
  const missing_materials = materials
    .filter((m) => m.operation_id === op.id && m.qty_picked < m.qty_required)
    .map((m) => m.code)
    .sort();
  return { waiting_for, missing_materials };
}

/** Steps of an order with their gate and assigned people: three queries, whatever the number of steps. */
async function getOperations(db: Db, orderId: number, quantity: number, materials: readonly OrderMaterial[]): Promise<OrderOperation[]> {
  const [ops, people] = await Promise.all([
    all<BaseOperation>(
      db,
      `SELECT op.id, op.seq, op.qr_code, op.process_id, p.code AS process_code, p.name AS process_name,
              op.workstation_id, w.name AS workstation_name, op.status, op.qty_done, op.qty_rework, op.qty_rework_pending, op.qty_scrap, op.std_minutes,
              op.instructions, op.started_at, op.finished_at
       FROM mrp.order_operations op JOIN mrp.processes p ON p.id = op.process_id
       LEFT JOIN mrp.workstations w ON w.id = op.workstation_id
       WHERE op.order_id = ? ORDER BY op.seq`,
      orderId,
    ),
    all<OperatorOfStep>(
      db,
      `SELECT a.operation_id, opr.id, opr.name, opr.registration, opr.shift, a.queue_position
       FROM mrp.operation_assignments a JOIN mrp.operators opr ON opr.id = a.operator_id
       JOIN mrp.order_operations op ON op.id = a.operation_id
       WHERE op.order_id = ? ORDER BY opr.name`,
      orderId,
    ),
  ]);
  const result: OrderOperation[] = [];
  const lastId = ops.filter((op) => op.process_code !== 'SEPARACAO').at(-1)?.id ?? null;
  let input = quantity;
  for (const op of ops) {
    const isSeparation = op.process_code === 'SEPARACAO';
    const qty_input = isSeparation ? quantity : round(input);
    const qty_remaining = isSeparation ? 0 : round(Math.max(input - op.qty_done - op.qty_scrap - op.qty_rework_pending, 0));
    if (!isSeparation) input = op.qty_done;
    const operators = people.filter((p) => p.operation_id === op.id).map(({ operation_id: _, ...rest }) => rest);
    result.push({ ...op, ...gateFromRows(op, ops, materials), operators, qty_input, qty_remaining, is_last: op.id === lastId });
  }
  return result;
}

export async function getOrder(db: Db, id: number): Promise<OrderDetail> {
  // Independent reads run in parallel: on a remote database each one costs a network round trip.
  const [row, materials, events, children, drawings, plates] = await Promise.all([
    getOrderRow(db, id),
    all<OrderMaterial>(
      db,
      `SELECT m.id, m.item_id, i.code, i.description, i.unit, i.stock, m.qty_per_unit, m.qty_required, m.qty_picked,
              opr.name AS picked_by_name, m.picked_at,
              m.operation_id, oo.seq AS operation_seq, p.name AS operation_name, m.consumed_qty, sl.code AS staged_location_code
       FROM mrp.order_materials m JOIN mrp.items i ON i.id = m.item_id LEFT JOIN mrp.operators opr ON opr.id = m.picked_by
       LEFT JOIN mrp.order_operations oo ON oo.id = m.operation_id
       LEFT JOIN mrp.processes p ON p.id = oo.process_id
       LEFT JOIN mrp.locations sl ON sl.id = m.staged_location_id
       WHERE m.order_id = ? ORDER BY COALESCE(oo.seq, 0), m.id`,
      id,
    ),
    all<OrderDetail['events'][number]>(
      db,
      `SELECT e.id, e.type, e.message, e.created_at, opr.name AS operator_name, e.actor
       FROM mrp.order_events e LEFT JOIN mrp.operators opr ON opr.id = e.operator_id
       WHERE e.order_id = ? ORDER BY e.id DESC`,
      id,
    ),
    listOrders(db, { parentId: id }),
    orderDrawings(db, id),
    all<OrderDetail['plates'][number]>(
      db,
      `SELECT lp.code, lp.qty, lp.initial_qty, lp.status, l.code AS location_code
       FROM mrp.license_plates lp JOIN mrp.locations l ON l.id = lp.location_id WHERE lp.order_id = ? ORDER BY lp.id`,
      id,
    ),
  ]);
  const operations = await getOperations(db, id, row.quantity, materials);
  return { ...row, materials, operations, children, events, drawings, plates };
}

export async function updateOrderHeader(
  db: Db, id: number, input: { dueDate?: string | null; priority?: number; notes?: string | null },
): Promise<OrderDetail> {
  const order = await getOrderRow(db, id);
  if (order.status === 'CANCELADA') throw conflict('Ordem cancelada não pode ser alterada.');
  await run(
    db,
    'UPDATE mrp.production_orders SET due_date = ?, priority = ?, notes = ? WHERE id = ?',
    input.dueDate === undefined ? order.due_date : input.dueDate,
    input.priority ?? order.priority,
    input.notes === undefined ? order.notes : input.notes,
    id,
  );
  return getOrder(db, id);
}

/**
 * Puts material picked for a cancelled order back on the plates it came from. Material already consumed by a
 * started step stays consumed (it is in the pieces).
 */
async function returnPickedMaterial(db: Db, orderId: number): Promise<void> {
  const picked = await all<{ id: number; order_id: number; item_id: number; code: string; qty_picked: number; consumed_qty: number; staged_location_id: number | null }>(
    db,
    `SELECT m.id, m.order_id, m.item_id, i.code, m.qty_picked, m.consumed_qty, m.staged_location_id
     FROM mrp.order_materials m JOIN mrp.items i ON i.id = m.item_id
     WHERE m.order_id = ? AND m.qty_picked > 0`,
    orderId,
  );
  for (const m of picked) {
    if (m.consumed_qty > 0) {
      await logEvent(db, { orderId, type: 'DEVOLUCAO', message: `Material ${m.code}: ${m.consumed_qty} já consumido pela etapa; não volta ao estoque` });
      continue;
    }
    const given = await unpickMaterial(db, m);
    await logEvent(db, { orderId, type: 'DEVOLUCAO', message: `Material ${m.code}: ${given} devolvido ao estoque` });
  }
}

/** Cancels an order and its unfinished child orders, returning picked material. Finished orders cannot be cancelled. */
export async function cancelOrder(db: Db, id: number, reason: string | null = null): Promise<OrderDetail> {
  await tx(db, async (t) => {
    await lockOrder(t, id);
    const order = await getOrderRow(t, id);
    if (order.status === 'CONCLUIDA') throw conflict('Ordem concluída não pode ser cancelada.');
    if (order.status === 'CANCELADA') return;
    const cancelTree = async (orderId: number): Promise<void> => {
      await run(t, "UPDATE mrp.production_orders SET status = 'CANCELADA' WHERE id = ?", orderId);
      await logEvent(t, { orderId, type: 'CANCELAMENTO', message: `Ordem cancelada${reason ? `: ${reason}` : ''}` });
      await returnPickedMaterial(t, orderId);
      const children = await all<{ id: number }>(
        t, "SELECT id FROM mrp.production_orders WHERE parent_order_id = ? AND status NOT IN ('CONCLUIDA','CANCELADA')", orderId,
      );
      for (const child of children) await cancelTree(child.id);
    };
    await cancelTree(id);
  });
  return getOrder(db, id);
}
