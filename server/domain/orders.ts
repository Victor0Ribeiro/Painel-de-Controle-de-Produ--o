import type { Db } from '../db.ts';
import { all, badRequest, conflict, logEvent, notFound, nowStamp, one, run, tx } from './common.ts';
import { getBom, getItemRow, getRouting, MANUFACTURED_TYPES, type Item } from './items.ts';
import { assignOperation, type AssignmentInput } from './queue.ts';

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
  /** Assignments aligned by index with the planned operations of the top-level order. */
  operations?: AssignmentInput[];
}

export interface OrderOperation {
  id: number;
  seq: number;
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
  /** Earlier production steps still open (the step cannot be reported until they are done). */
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
export function operationGate(db: Db, operationId: number): OperationGate {
  const op = one<{ order_id: number; seq: number; process_code: string }>(
    db,
    'SELECT op.order_id, op.seq, p.code AS process_code FROM order_operations op JOIN processes p ON p.id = op.process_id WHERE op.id = ?',
    operationId,
  );
  if (!op) throw notFound('Operação');
  if (op.process_code === 'SEPARACAO') return { waiting_for: [], missing_materials: [] };
  const waiting = all<{ name: string }>(
    db,
    `SELECT p.name FROM order_operations x JOIN processes p ON p.id = x.process_id
     WHERE x.order_id = ? AND x.seq < ? AND p.code <> 'SEPARACAO' AND x.status <> 'CONCLUIDA' ORDER BY x.seq`,
    op.order_id, op.seq,
  );
  const missing = all<{ code: string }>(
    db,
    `SELECT i.code FROM order_materials m JOIN items i ON i.id = m.item_id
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
  events: Array<{ id: number; type: string; message: string; created_at: string; operator_name: string | null }>;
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

const automaticStep = (db: Db, code: 'SEPARACAO' | 'ENDERECAMENTO'): PlannedOperation => {
  const p = one<{ id: number; code: string; name: string }>(db, 'SELECT id, code, name FROM processes WHERE code = ?', code);
  if (!p) throw notFound(`Processo ${code}`);
  return {
    routing_step_id: null, process_id: p.id, process_code: p.code, process_name: p.name,
    workstation_id: null, workstation_name: null, std_minutes: null, instructions: null,
  };
};

/**
 * Operations an order will have: the item routing, plus Separação first (when the item consumes
 * materials) and Endereçamento last (top-level orders only), unless the routing already has them.
 */
export function planOperations(db: Db, itemId: number, topLevel: boolean): PlannedOperation[] {
  const routing: PlannedOperation[] = getRouting(db, itemId).map((step) => ({
    routing_step_id: step.id,
    process_id: step.process_id,
    process_code: step.process_code,
    process_name: step.process_name,
    workstation_id: step.workstation_id,
    workstation_name: step.workstation_name,
    std_minutes: step.std_minutes,
    instructions: step.instructions,
  }));
  const hasMaterials = getBom(db, itemId).length > 0;
  const needsSeparation = hasMaterials && !routing.some((s) => s.process_code === 'SEPARACAO');
  const needsStorage = topLevel && !routing.some((s) => s.process_code === 'ENDERECAMENTO');
  return [
    ...(needsSeparation ? [automaticStep(db, 'SEPARACAO')] : []),
    ...routing,
    ...(needsStorage ? [automaticStep(db, 'ENDERECAMENTO')] : []),
  ];
}

const isManufactured = (type: string): boolean => (MANUFACTURED_TYPES as readonly string[]).includes(type);

/** What an order would look like, without writing anything. Used by the "Nova OP" screen. */
export function previewOrder(db: Db, itemId: number, quantity: number, generateChildren = true, topLevel = true): OrderPreview {
  const item = getItemRow(db, itemId);
  const bom = getBom(db, itemId);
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
  const children = generateChildren
    ? bom
      .filter((line) => isManufactured(line.type))
      .map((line) => previewOrder(db, line.component_item_id, round(line.qty_per_unit * quantity), true, false))
    : [];
  return { item, quantity, materials, operations: planOperations(db, itemId, topLevel), children };
}

const round = (value: number): number => Math.round(value * 10000) / 10000;

function nextOrderNumber(db: Db): string {
  const year = new Date().getFullYear();
  const last = one<{ number: string }>(
    db, 'SELECT number FROM production_orders WHERE number LIKE ? ORDER BY number DESC LIMIT 1', `OP-${year}-%`,
  );
  const next = last ? Number(last.number.split('-')[2]) + 1 : 1;
  return `OP-${year}-${String(next).padStart(5, '0')}`;
}

function insertOrder(db: Db, preview: OrderPreview, input: CreateOrderInput, parentId: number | null): number {
  if (preview.operations.length === 0) {
    throw badRequest(`Item ${preview.item.code} não tem roteiro nem estrutura cadastrados.`);
  }
  const number = nextOrderNumber(db);
  const orderId = run(
    db,
    `INSERT INTO production_orders (number, item_id, quantity, status, priority, due_date, notes, parent_order_id, created_at)
     VALUES (?, ?, ?, 'ABERTA', ?, ?, ?, ?, ?)`,
    number, preview.item.id, preview.quantity, input.priority ?? 2, input.dueDate ?? null,
    parentId === null ? (input.notes ?? null) : null, parentId, nowStamp(),
  );
  const operationIds = preview.operations.map((op, index) => run(
    db,
    `INSERT INTO order_operations (order_id, seq, process_id, workstation_id, std_minutes, instructions)
     VALUES (?, ?, ?, ?, ?, ?)`,
    orderId, (index + 1) * 10, op.process_id, op.workstation_id, op.std_minutes, op.instructions,
  ));
  // Each material is consumed at the operation that came from its routing step;
  // materials without a step go to the first production (non-separation) operation.
  const byStep = new Map<number, number>();
  preview.operations.forEach((op, index) => {
    if (op.routing_step_id !== null) byStep.set(op.routing_step_id, operationIds[index] ?? 0);
  });
  const firstProductionIndex = preview.operations.findIndex((op) => op.process_code !== 'SEPARACAO');
  const fallbackOperation = firstProductionIndex >= 0 ? (operationIds[firstProductionIndex] ?? null) : null;
  preview.materials.forEach((m) => run(
    db,
    'INSERT INTO order_materials (order_id, item_id, qty_per_unit, qty_required, operation_id) VALUES (?, ?, ?, ?, ?)',
    orderId, m.item_id, m.qty_per_unit, m.qty_required,
    (m.routing_step_id !== null ? byStep.get(m.routing_step_id) : undefined) ?? fallbackOperation,
  ));
  const parentNote = parentId === null ? '' : ' (OP filha)';
  logEvent(db, { orderId, type: 'EMISSAO', message: `${number} emitida: ${preview.quantity} ${preview.item.unit} de ${preview.item.code}${parentNote}` });
  preview.children.forEach((child) => insertOrder(db, child, input, orderId));
  return orderId;
}

export function createOrder(db: Db, input: CreateOrderInput): OrderDetail {
  const item = getItemRow(db, input.itemId);
  if (!isManufactured(item.type)) throw badRequest(`Item ${item.code} é do tipo ${item.type}; só itens fabricados recebem OP.`);
  if (!item.active) throw badRequest(`Item ${item.code} está inativo.`);

  const preview = previewOrder(db, input.itemId, input.quantity, input.generateChildren !== false);
  const orderId = tx(db, () => {
    const id = insertOrder(db, preview, input, null);
    const operations = all<{ id: number }>(db, 'SELECT id FROM order_operations WHERE order_id = ? ORDER BY seq', id);
    (input.operations ?? []).forEach((assignment, index) => {
      const op = operations[index];
      if (op) assignOperation(db, op.id, assignment);
    });
    return id;
  });
  return getOrder(db, orderId);
}

const ORDER_SELECT = `
  SELECT o.id, o.number, o.item_id, i.code AS item_code, i.description AS item_description, i.unit,
         o.quantity, o.status, o.priority, o.due_date, o.notes, o.parent_order_id, parent.number AS parent_number,
         o.storage_location, o.created_at, o.started_at, o.finished_at,
         (SELECT COUNT(*) FROM order_operations x WHERE x.order_id = o.id) AS ops_total,
         (SELECT COUNT(*) FROM order_operations x WHERE x.order_id = o.id AND x.status = 'CONCLUIDA') AS ops_done,
         (SELECT p.name FROM order_operations x JOIN processes p ON p.id = x.process_id
            WHERE x.order_id = o.id AND x.status <> 'CONCLUIDA' ORDER BY x.seq LIMIT 1) AS current_process,
         (SELECT GROUP_CONCAT(opr.name, ', ') FROM operation_assignments a JOIN operators opr ON opr.id = a.operator_id
            WHERE a.operation_id = (SELECT x.id FROM order_operations x WHERE x.order_id = o.id AND x.status <> 'CONCLUIDA'
                                    ORDER BY x.seq LIMIT 1)) AS current_operators,
         (SELECT COUNT(*) FROM order_materials m WHERE m.order_id = o.id) AS materials_total,
         (SELECT COUNT(*) FROM order_materials m WHERE m.order_id = o.id AND m.qty_picked >= m.qty_required) AS materials_picked
  FROM production_orders o
  JOIN items i ON i.id = o.item_id
  LEFT JOIN production_orders parent ON parent.id = o.parent_order_id`;

const DATE_COLUMNS = { created: 'o.created_at', finished: 'o.finished_at', due: 'o.due_date' } as const;

export function listOrders(db: Db, filters: OrderFilters = {}): OrderRow[] {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filters.q) {
    where.push('(o.number LIKE ? OR i.code LIKE ? OR i.description LIKE ?)');
    params.push(`%${filters.q}%`, `%${filters.q}%`, `%${filters.q}%`);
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

export function getOrderRow(db: Db, id: number): OrderRow {
  const row = one<OrderRow>(db, `${ORDER_SELECT} WHERE o.id = ?`, id);
  if (!row) throw notFound('Ordem de produção');
  return row;
}

function getOperations(db: Db, orderId: number): OrderOperation[] {
  const ops = all<Omit<OrderOperation, 'operators' | 'waiting_for' | 'missing_materials'>>(
    db,
    `SELECT op.id, op.seq, op.process_id, p.code AS process_code, p.name AS process_name,
            op.workstation_id, w.name AS workstation_name, op.status, op.qty_done, op.std_minutes,
            op.instructions, op.started_at, op.finished_at
     FROM order_operations op JOIN processes p ON p.id = op.process_id
     LEFT JOIN workstations w ON w.id = op.workstation_id
     WHERE op.order_id = ? ORDER BY op.seq`,
    orderId,
  );
  return ops.map((op) => ({
    ...op,
    ...(op.status === 'CONCLUIDA' ? { waiting_for: [], missing_materials: [] } : operationGate(db, op.id)),
    operators: all<OrderOperation['operators'][number]>(
      db,
      `SELECT opr.id, opr.name, opr.registration, opr.shift, a.queue_position
       FROM operation_assignments a JOIN operators opr ON opr.id = a.operator_id
       WHERE a.operation_id = ? ORDER BY opr.name`,
      op.id,
    ),
  }));
}

export function getOrder(db: Db, id: number): OrderDetail {
  const row = getOrderRow(db, id);
  const materials = all<OrderMaterial>(
    db,
    `SELECT m.id, m.item_id, i.code, i.description, i.unit, i.stock, m.qty_per_unit, m.qty_required, m.qty_picked,
            opr.name AS picked_by_name, m.picked_at,
            m.operation_id, oo.seq AS operation_seq, p.name AS operation_name
     FROM order_materials m JOIN items i ON i.id = m.item_id LEFT JOIN operators opr ON opr.id = m.picked_by
     LEFT JOIN order_operations oo ON oo.id = m.operation_id
     LEFT JOIN processes p ON p.id = oo.process_id
     WHERE m.order_id = ? ORDER BY COALESCE(oo.seq, 0), m.id`,
    id,
  );
  const events = all<OrderDetail['events'][number]>(
    db,
    `SELECT e.id, e.type, e.message, e.created_at, opr.name AS operator_name
     FROM order_events e LEFT JOIN operators opr ON opr.id = e.operator_id
     WHERE e.order_id = ? ORDER BY e.id DESC`,
    id,
  );
  return { ...row, materials, operations: getOperations(db, id), children: listOrders(db, { parentId: id }), events };
}

export function updateOrderHeader(
  db: Db, id: number, input: { dueDate?: string | null; priority?: number; notes?: string | null },
): OrderDetail {
  const order = getOrderRow(db, id);
  if (order.status === 'CANCELADA') throw conflict('Ordem cancelada não pode ser alterada.');
  run(
    db,
    'UPDATE production_orders SET due_date = ?, priority = ?, notes = ? WHERE id = ?',
    input.dueDate === undefined ? order.due_date : input.dueDate,
    input.priority ?? order.priority,
    input.notes === undefined ? order.notes : input.notes,
    id,
  );
  return getOrder(db, id);
}

/** Puts material already picked for a cancelled order back into the warehouse. */
function returnPickedMaterial(db: Db, orderId: number): void {
  const picked = all<{ id: number; item_id: number; code: string; qty_picked: number }>(
    db,
    `SELECT m.id, m.item_id, i.code, m.qty_picked FROM order_materials m JOIN items i ON i.id = m.item_id
     WHERE m.order_id = ? AND m.qty_picked > 0`,
    orderId,
  );
  picked.forEach((m) => {
    run(db, 'UPDATE items SET stock = stock + ? WHERE id = ?', m.qty_picked, m.item_id);
    run(db, 'UPDATE order_materials SET qty_picked = 0 WHERE id = ?', m.id);
    logEvent(db, { orderId, type: 'DEVOLUCAO', message: `Material ${m.code}: ${m.qty_picked} devolvido ao estoque` });
  });
}

/** Cancels an order and its unfinished child orders, returning picked material. Finished orders cannot be cancelled. */
export function cancelOrder(db: Db, id: number, reason: string | null = null): OrderDetail {
  const order = getOrderRow(db, id);
  if (order.status === 'CONCLUIDA') throw conflict('Ordem concluída não pode ser cancelada.');
  if (order.status === 'CANCELADA') return getOrder(db, id);
  tx(db, () => {
    const cancelTree = (orderId: number): void => {
      run(db, "UPDATE production_orders SET status = 'CANCELADA' WHERE id = ?", orderId);
      logEvent(db, { orderId, type: 'CANCELAMENTO', message: `Ordem cancelada${reason ? `: ${reason}` : ''}` });
      returnPickedMaterial(db, orderId);
      all<{ id: number }>(
        db, "SELECT id FROM production_orders WHERE parent_order_id = ? AND status NOT IN ('CONCLUIDA','CANCELADA')", orderId,
      ).forEach((child) => cancelTree(child.id));
    };
    cancelTree(id);
  });
  return getOrder(db, id);
}
