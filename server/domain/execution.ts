import type { Db } from '../db.ts';
import { all, badRequest, conflict, lockOrder, logEvent, notFound, nowStamp, one, run, tx } from './common.ts';
import { getOrder, getOrderRow, operationGate, type OrderDetail, type OrderStatus } from './orders.ts';
import { getOperator } from './resources.ts';

/*
 * Shop-floor reporting rules
 * - Production steps follow the routing: a step starts only when every earlier production step is finished.
 * - A step starts only when all material consumed in it has been picked.
 * - A step must be started before it is reported, and it is reported for the full order quantity.
 * - Picking is all-or-nothing per material and needs warehouse stock; Separação (picking) runs in
 *   parallel to production and finishes by itself when every material is picked.
 * - Only the last reported step can be reverted, so history is never rewritten in the middle.
 * Every change runs in a transaction that locks the order row, so concurrent users cannot interleave.
 */

interface OperationState {
  id: number;
  order_id: number;
  seq: number;
  status: string;
  process_code: string;
  process_name: string;
}

async function getOperationState(db: Db, operationId: number): Promise<OperationState> {
  const op = await one<OperationState>(
    db,
    `SELECT op.id, op.order_id, op.seq, op.status, p.code AS process_code, p.name AS process_name
     FROM mrp.order_operations op JOIN mrp.processes p ON p.id = op.process_id WHERE op.id = ?`,
    operationId,
  );
  if (!op) throw notFound('Operação');
  return op;
}

async function assertOrderOpen(db: Db, orderId: number): Promise<void> {
  const order = await getOrderRow(db, orderId);
  if (order.status === 'CANCELADA') throw conflict(`${order.number} está cancelada.`);
  if (order.status === 'CONCLUIDA') throw conflict(`${order.number} já está concluída.`);
}

/** Throws a readable 409 when the step cannot be reported yet. */
async function assertGate(db: Db, op: OperationState, action: string): Promise<void> {
  const gate = await operationGate(db, op.id);
  const reasons: string[] = [];
  if (gate.waiting_for.length > 0) reasons.push(`conclua antes: ${gate.waiting_for.join(', ')}`);
  if (gate.missing_materials.length > 0) reasons.push(`material ainda não separado: ${gate.missing_materials.join(', ')}`);
  if (reasons.length > 0) throw conflict(`Não é possível ${action} ${op.process_name} — ${reasons.join('; ')}.`);
}

const operatorSuffix = async (db: Db, operatorId: number | null | undefined): Promise<string> =>
  (operatorId ? ` por ${(await getOperator(db, operatorId)).name}` : '');

/**
 * Runs `fn` in a transaction that first locks the operation's order and re-reads the operation,
 * so the checks inside `fn` see committed, current data.
 */
async function withLockedOperation<T>(db: Db, operationId: number, fn: (t: Db, op: OperationState) => Promise<T>): Promise<T> {
  const { order_id: orderId } = await getOperationState(db, operationId);
  return tx(db, async (t) => {
    await lockOrder(t, orderId);
    return fn(t, await getOperationState(t, operationId));
  });
}

/** Derives the order status from its operations and picking; adjusts stock of the produced item on completion. */
export async function recomputeOrderStatus(db: Db, orderId: number): Promise<OrderStatus> {
  const order = await getOrderRow(db, orderId);
  if (order.status === 'CANCELADA') return order.status;
  const ops = await all<{ status: string; process_code: string }>(
    db,
    `SELECT op.status, p.code AS process_code FROM mrp.order_operations op JOIN mrp.processes p ON p.id = op.process_id
     WHERE op.order_id = ? ORDER BY op.seq`,
    orderId,
  );
  const separation = ops.find((op) => op.process_code === 'SEPARACAO');
  const productionStarted = ops.some((op) => op.process_code !== 'SEPARACAO' && op.status !== 'PENDENTE');
  const separationStarted = !!separation && separation.status !== 'PENDENTE';

  let next: OrderStatus = 'ABERTA';
  if (ops.length > 0 && ops.every((op) => op.status === 'CONCLUIDA')) next = 'CONCLUIDA';
  else if (productionStarted) next = 'EM_PRODUCAO';
  else if (separationStarted) next = 'EM_SEPARACAO';

  if (next === order.status) return next;
  const now = nowStamp();
  await run(
    db,
    'UPDATE mrp.production_orders SET status = ?, started_at = COALESCE(started_at, ?), finished_at = ? WHERE id = ?',
    next, next === 'ABERTA' ? null : now, next === 'CONCLUIDA' ? now : null, orderId,
  );
  if (next === 'CONCLUIDA') {
    await run(db, 'UPDATE mrp.items SET stock = stock + ? WHERE id = ?', order.quantity, order.item_id);
    await logEvent(db, { orderId, type: 'CONCLUSAO', message: `${order.number} concluída (+${order.quantity} ${order.unit} em estoque)` });
  } else if (order.status === 'CONCLUIDA') {
    await run(db, 'UPDATE mrp.items SET stock = stock - ? WHERE id = ?', order.quantity, order.item_id);
    await logEvent(db, { orderId, type: 'REABERTURA', message: `${order.number} reaberta` });
  }
  return next;
}

/** Separação follows the picking: pending → in progress (something picked) → done (everything picked). */
async function syncSeparation(db: Db, orderId: number): Promise<void> {
  const counts = await one<{ total: number; picked: number }>(
    db,
    `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN qty_picked >= qty_required THEN 1 ELSE 0 END), 0) AS picked
     FROM mrp.order_materials WHERE order_id = ?`,
    orderId,
  );
  const total = counts?.total ?? 0;
  const picked = counts?.picked ?? 0;
  const status = total > 0 && picked === total ? 'CONCLUIDA' : picked > 0 ? 'EM_ANDAMENTO' : 'PENDENTE';
  const now = nowStamp();
  const order = await getOrderRow(db, orderId);
  await run(
    db,
    `UPDATE mrp.order_operations SET status = ?,
       started_at = CASE WHEN ? = 'PENDENTE' THEN NULL ELSE COALESCE(started_at, ?) END,
       finished_at = CASE WHEN ? = 'CONCLUIDA' THEN COALESCE(finished_at, ?) ELSE NULL END,
       qty_done = ?
     WHERE order_id = ? AND process_id = (SELECT id FROM mrp.processes WHERE code = 'SEPARACAO')`,
    status, status, now, status, now, status === 'CONCLUIDA' ? order.quantity : 0, orderId,
  );
}

export async function startOperation(db: Db, operationId: number, operatorId: number | null = null): Promise<OrderDetail> {
  const orderId = await withLockedOperation(db, operationId, async (t, op) => {
    await assertOrderOpen(t, op.order_id);
    if (op.process_code === 'SEPARACAO') throw badRequest('A separação é apontada material a material, no almoxarifado.');
    if (op.status !== 'PENDENTE') throw conflict(`${op.process_name} já está ${op.status === 'CONCLUIDA' ? 'concluída' : 'em andamento'}.`);
    await assertGate(t, op, 'iniciar');
    await run(t, "UPDATE mrp.order_operations SET status = 'EM_ANDAMENTO', started_at = ? WHERE id = ?", nowStamp(), operationId);
    await logEvent(t, {
      orderId: op.order_id, operationId, operatorId, type: 'INICIO',
      message: `${op.process_name} iniciada${await operatorSuffix(t, operatorId)}`,
    });
    await recomputeOrderStatus(t, op.order_id);
    return op.order_id;
  });
  return getOrder(db, orderId);
}

export interface FinishInput {
  operatorId?: number | null;
  /** Must equal the order quantity when given: reporting is always for the full quantity. */
  qtyDone?: number;
  storageLocation?: string | null;
}

export async function finishOperation(db: Db, operationId: number, input: FinishInput = {}): Promise<OrderDetail> {
  const orderId = await withLockedOperation(db, operationId, async (t, op) => {
    await assertOrderOpen(t, op.order_id);
    if (op.process_code === 'SEPARACAO') throw badRequest('A separação conclui sozinha quando todos os materiais forem separados.');
    if (op.status === 'CONCLUIDA') throw conflict(`${op.process_name} já está concluída.`);
    if (op.status !== 'EM_ANDAMENTO') throw conflict(`Inicie ${op.process_name} antes de apontar.`);
    const order = await getOrderRow(t, op.order_id);
    if (input.qtyDone !== undefined && input.qtyDone !== order.quantity) {
      throw badRequest(`O apontamento é sempre da quantidade total da OP (${order.quantity} ${order.unit}).`);
    }
    await assertGate(t, op, 'apontar');
    const location = input.storageLocation?.trim() ?? '';
    if (op.process_code === 'ENDERECAMENTO' && location === '') {
      throw badRequest('Informe o endereço de armazenagem para concluir o endereçamento.');
    }
    await run(t, "UPDATE mrp.order_operations SET status = 'CONCLUIDA', qty_done = ?, finished_at = ? WHERE id = ?", order.quantity, nowStamp(), operationId);
    if (op.process_code === 'ENDERECAMENTO') {
      await run(t, 'UPDATE mrp.production_orders SET storage_location = ? WHERE id = ?', location, op.order_id);
    }
    const where = location ? ` (endereço ${location})` : '';
    await logEvent(t, {
      orderId: op.order_id, operationId, operatorId: input.operatorId ?? null, type: 'FIM',
      message: `${op.process_name} apontada: ${order.quantity} ${order.unit}${await operatorSuffix(t, input.operatorId)}${where}`,
    });
    await recomputeOrderStatus(t, op.order_id);
    return op.order_id;
  });
  return getOrder(db, orderId);
}

/** Puts the most recent production step back to PENDENTE. Steps after it must still be pending. */
export async function reopenOperation(db: Db, operationId: number, operatorId: number | null = null): Promise<OrderDetail> {
  const orderId = await withLockedOperation(db, operationId, async (t, op) => {
    const order = await getOrderRow(t, op.order_id);
    if (order.status === 'CANCELADA') throw conflict(`${order.number} está cancelada.`);
    if (op.process_code === 'SEPARACAO') throw badRequest('Para estornar a separação, desfaça a separação dos materiais no almoxarifado.');
    if (op.status === 'PENDENTE') return op.order_id;
    const later = await all<{ name: string }>(
      t,
      `SELECT p.name FROM mrp.order_operations x JOIN mrp.processes p ON p.id = x.process_id
       WHERE x.order_id = ? AND x.seq > ? AND p.code <> 'SEPARACAO' AND x.status <> 'PENDENTE' ORDER BY x.seq DESC`,
      op.order_id, op.seq,
    );
    if (later.length > 0) throw conflict(`Estorne antes as etapas seguintes: ${later.map((l) => l.name).join(', ')}.`);
    await run(t, "UPDATE mrp.order_operations SET status = 'PENDENTE', qty_done = 0, started_at = NULL, finished_at = NULL WHERE id = ?", operationId);
    await logEvent(t, {
      orderId: op.order_id, operationId, operatorId, type: 'ESTORNO',
      message: `${op.process_name} estornada${await operatorSuffix(t, operatorId)}`,
    });
    await recomputeOrderStatus(t, op.order_id);
    return op.order_id;
  });
  return getOrder(db, orderId);
}

interface MaterialState {
  id: number;
  order_id: number;
  item_id: number;
  code: string;
  unit: string;
  stock: number;
  qty_required: number;
  qty_picked: number;
  operation_status: string | null;
  operation_name: string | null;
}

const MATERIAL_SELECT = `
  SELECT m.id, m.order_id, m.item_id, i.code, i.unit, i.stock, m.qty_required, m.qty_picked,
         oo.status AS operation_status, p.name AS operation_name
  FROM mrp.order_materials m JOIN mrp.items i ON i.id = m.item_id
  LEFT JOIN mrp.order_operations oo ON oo.id = m.operation_id
  LEFT JOIN mrp.processes p ON p.id = oo.process_id`;

async function getMaterial(db: Db, materialId: number): Promise<MaterialState> {
  const material = await one<MaterialState>(db, `${MATERIAL_SELECT} WHERE m.id = ?`, materialId);
  if (!material) throw notFound('Material');
  return material;
}

/** Picks (picked = true) or un-picks a material. Always the full required quantity. */
export async function pickMaterial(db: Db, materialId: number, input: { picked: boolean; operatorId?: number | null }): Promise<OrderDetail> {
  const { order_id: orderId } = await getMaterial(db, materialId);
  const operatorId = input.operatorId ?? null;
  await tx(db, async (t) => {
    await lockOrder(t, orderId);
    await assertOrderOpen(t, orderId);
    const material = await getMaterial(t, materialId);
    if (input.picked) await applyPick(t, material, operatorId);
    else await applyUnpick(t, material, operatorId);
    await syncSeparation(t, orderId);
    await recomputeOrderStatus(t, orderId);
  });
  return getOrder(db, orderId);
}

/** Picks every pending material of the order (or of one operation). All or nothing. */
export async function pickAll(db: Db, orderId: number, operatorId: number | null = null, operationId: number | null = null): Promise<OrderDetail> {
  await tx(db, async (t) => {
    await lockOrder(t, orderId);
    await assertOrderOpen(t, orderId);
    const pending = await all<MaterialState>(
      t,
      `${MATERIAL_SELECT} WHERE m.order_id = ? AND m.qty_picked < m.qty_required ${operationId ? 'AND m.operation_id = ?' : ''} ORDER BY m.id`,
      ...(operationId ? [orderId, operationId] : [orderId]),
    );
    const short = pending.filter((m) => m.stock < m.qty_required - m.qty_picked);
    if (short.length > 0) {
      throw conflict(`Estoque insuficiente para separar: ${short.map((m) => `${m.code} (há ${m.stock}, precisa ${m.qty_required} ${m.unit})`).join('; ')}.`);
    }
    for (const material of pending) await applyPick(t, material, operatorId);
    await syncSeparation(t, orderId);
    await recomputeOrderStatus(t, orderId);
  });
  return getOrder(db, orderId);
}

async function applyPick(db: Db, material: MaterialState, operatorId: number | null): Promise<void> {
  const delta = material.qty_required - material.qty_picked;
  if (delta <= 0) return;
  // Atomic: the stock only goes down if there is enough of it, even with concurrent pickers.
  const updated = await all<{ stock: number }>(
    db, 'UPDATE mrp.items SET stock = stock - ? WHERE id = ? AND stock >= ? RETURNING stock', delta, material.item_id, delta,
  );
  if (updated.length === 0) {
    const current = await one<{ stock: number }>(db, 'SELECT stock FROM mrp.items WHERE id = ?', material.item_id);
    throw conflict(`Estoque insuficiente de ${material.code}: há ${current?.stock ?? 0} ${material.unit}, a OP precisa de ${delta} ${material.unit}.`);
  }
  await run(db, 'UPDATE mrp.order_materials SET qty_picked = qty_required, picked_by = ?, picked_at = ? WHERE id = ?', operatorId, nowStamp(), material.id);
  await logEvent(db, {
    orderId: material.order_id, operatorId, type: 'SEPARACAO',
    message: `Material ${material.code}: ${material.qty_required} ${material.unit} separado${material.operation_name ? ` para ${material.operation_name}` : ''}${await operatorSuffix(db, operatorId)}`,
  });
}

async function applyUnpick(db: Db, material: MaterialState, operatorId: number | null): Promise<void> {
  if (material.qty_picked <= 0) return;
  if (material.operation_status && material.operation_status !== 'PENDENTE') {
    throw conflict(`${material.operation_name ?? 'A etapa'} já começou; não é possível desfazer a separação de ${material.code}.`);
  }
  await run(db, 'UPDATE mrp.order_materials SET qty_picked = 0, picked_by = NULL, picked_at = NULL WHERE id = ?', material.id);
  await run(db, 'UPDATE mrp.items SET stock = stock + ? WHERE id = ?', material.qty_picked, material.item_id);
  await logEvent(db, {
    orderId: material.order_id, operatorId, type: 'DEVOLUCAO',
    message: `Separação de ${material.code} desfeita: ${material.qty_picked} ${material.unit} de volta ao estoque${await operatorSuffix(db, operatorId)}`,
  });
}
