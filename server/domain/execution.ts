import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, lockOrder, logEvent, notFound, nowStamp, one, run, tx } from './common.ts';
import { getOrder, getOrderRow, operationGate, type OrderDetail, type OrderStatus } from './orders.ts';
import { activeReasonName } from './defect-reasons.ts';
import { openReplacementRequest } from './quality.ts';
import { getOperator } from './resources.ts';
import { consumeMaterials, pickForMaterial, reverseProduction, storageLocation, storeProduction, unconsumeMaterials, unpickMaterial, type LocationRow } from './inventory.ts';

const EPSILON = 1e-9;
const roundQty = (value: number): number => Math.round(value * 10000) / 10000;

export interface FlowStep {
  id: number;
  seq: number;
  status: string;
  process_code: string;
  process_name: string;
  /** Good pieces (first pass + recovered by rework): what goes on to the next step. */
  qty_done: number;
  qty_scrap: number;
  /** Reported as rework and still waiting for the result of the rework. */
  qty_rework_pending: number;
  /** Pieces that reached this step: the order quantity for the first step, else what the previous produced. */
  input: number;
  /** Still to report here: input − good − scrap − waiting for rework. */
  remaining: number;
}

/** Production steps of an order (Separação excluded) with what reached each one and what is left. */
export async function productionFlow(db: Db, orderId: number): Promise<FlowStep[]> {
  const order = await getOrderRow(db, orderId);
  const ops = await all<Omit<FlowStep, 'input' | 'remaining'>>(
    db,
    `SELECT op.id, op.seq, op.status, p.code AS process_code, p.name AS process_name, op.qty_done, op.qty_scrap, op.qty_rework_pending
     FROM mrp.order_operations op JOIN mrp.processes p ON p.id = op.process_id
     WHERE op.order_id = ? AND p.code <> 'SEPARACAO' ORDER BY op.seq`,
    orderId,
  );
  let input = order.quantity;
  return ops.map((op) => {
    const step = { ...op, input: roundQty(input), remaining: roundQty(Math.max(input - op.qty_done - op.qty_scrap - op.qty_rework_pending, 0)) };
    input = op.qty_done;
    return step;
  });
}

/** Closes (or reopens) steps after a report: a step is done when the previous is done and nothing is left. */
async function closeSteps(db: Db, orderId: number): Promise<void> {
  let previousClosed = true;
  for (const step of await productionFlow(db, orderId)) {
    const shouldClose: boolean = previousClosed && step.remaining <= EPSILON && step.qty_rework_pending <= EPSILON
      && (step.status !== 'PENDENTE' || step.input <= EPSILON);
    if (shouldClose && step.status !== 'CONCLUIDA') {
      const now = nowStamp();
      await run(db, "UPDATE mrp.order_operations SET status = 'CONCLUIDA', started_at = COALESCE(started_at, ?), finished_at = ? WHERE id = ?", now, now, step.id);
    } else if (!shouldClose && step.status === 'CONCLUIDA') {
      await run(db, "UPDATE mrp.order_operations SET status = 'EM_ANDAMENTO', finished_at = NULL WHERE id = ?", step.id);
    }
    previousClosed = shouldClose;
  }
}

/*
 * Shop-floor reporting rules
 * - Production steps follow the routing: a step is released once the previous production step produced
 *   something (partial reporting), and it can only report up to what reached it.
 * - Each report splits pieces into good, rework and scrap. Rework stays pending at the step until the
 *   result of the rework is reported (good → goes on to the next step, scrap → replacement request).
 * - A step closes when the previous one is closed, everything that reached it was reported and no
 *   rework is pending.
 *   The order completes when every step is closed; the last step's produced quantity goes to stock.
 * - Scrap opens a replacement request that PPCP approves or rejects (quality.ts).
 * - A step starts only when all material consumed in it has been picked (otherwise the order is blocked).
 *   Picking takes the material from license plates (or the balance without address) and leaves it at the
 *   consumption location (entry) of the step; the step consumes it when it starts (inventory.ts).
 * - The last step's good pieces need a registered storage location: when the order completes, a plate is
 *   created there for them. Separação (picking) runs in parallel and finishes when every material is picked.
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
  if (gate.waiting_for.length > 0) reasons.push(`aguardando peças de: ${gate.waiting_for.join(', ')}`);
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
    const steps = await productionFlow(db, orderId);
    const produced = roundQty(steps.at(-1)?.qty_done ?? order.quantity);
    await run(db, 'UPDATE mrp.production_orders SET produced_qty = ? WHERE id = ?', produced, orderId);
    const plates = await storeProduction(db, { orderId, itemId: order.item_id, produced, lastOperationId: steps.at(-1)?.id ?? null });
    const where = plates.length > 0 ? `, placa${plates.length > 1 ? 's' : ''} ${plates.join(', ')}` : '';
    await logEvent(db, { orderId, type: 'CONCLUSAO', message: `${order.number} concluída (+${produced} ${order.unit} em estoque${where})` });
  } else if (order.status === 'CONCLUIDA') {
    const produced = (await one<{ produced_qty: number | null }>(db, 'SELECT produced_qty FROM mrp.production_orders WHERE id = ?', orderId))?.produced_qty ?? order.quantity;
    await reverseProduction(db, { orderId, itemId: order.item_id, produced });
    await run(db, 'UPDATE mrp.production_orders SET produced_qty = NULL WHERE id = ?', orderId);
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
    await consumeMaterials(t, operationId);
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
  /** When given, must equal what is left on the step: "finish" always reports everything left as good. */
  qtyDone?: number;
  storageLocation?: string | null;
}

export interface ReportInput {
  operatorId?: number | null;
  good?: number;
  rework?: number;
  scrap?: number;
  notes?: string | null;
  /** Why pieces were scrapped / sent to rework (defect_reasons); the API requires them when there is scrap / rework. */
  scrapReasonId?: number | null;
  reworkReasonId?: number | null;
  storageLocation?: string | null;
  /** Set by the phone for each report; a report sent again (after the connection dropped) is ignored. */
  clientKey?: string | null;
}

/** True when this phone report already reached the server (the retry of an offline report). */
async function alreadyReported(t: Db, clientKey: string | null | undefined): Promise<boolean> {
  if (!clientKey) return false;
  return (await one(t, 'SELECT id FROM mrp.operation_reports WHERE client_key = ?', clientKey)) !== undefined;
}

/** Records one report on a started step: validates the quantities, updates totals, closes steps, opens replacement for scrap. */
async function applyReport(t: Db, op: OperationState, input: ReportInput): Promise<void> {
  const good = roundQty(input.good ?? 0);
  const rework = roundQty(input.rework ?? 0);
  const scrap = roundQty(input.scrap ?? 0);
  const total = roundQty(good + rework + scrap);
  if (good < 0 || rework < 0 || scrap < 0) throw badRequest('Quantidades não podem ser negativas.');
  if (total <= 0) throw badRequest('Informe quantas peças ficaram boas, foram retrabalhadas ou refugadas.');
  const order = await getOrderRow(t, op.order_id);
  const step = (await productionFlow(t, op.order_id)).find((s) => s.id === op.id);
  if (!step) throw notFound('Etapa');
  if (total > step.remaining + EPSILON) {
    throw badRequest(`${op.process_name}: só há ${step.remaining} ${order.unit} para apontar (chegaram ${step.input}, já apontadas ${roundQty(step.qty_done + step.qty_scrap)}).`);
  }
  const scrapReason = scrap > 0 ? await activeReasonName(t, input.scrapReasonId, 'refugo') : null;
  const reworkReason = rework > 0 ? await activeReasonName(t, input.reworkReasonId, 'retrabalho') : null;
  if (rework > 0 && op.process_code === 'ENDERECAMENTO') throw badRequest('O endereçamento não tem retrabalho: aponte boas ou refugo.');
  const location = await lastStepLocation(t, op, step, good, input.storageLocation);
  await run(
    t,
    `UPDATE mrp.order_operations SET qty_done = qty_done + ?, qty_rework = qty_rework + ?, qty_rework_pending = qty_rework_pending + ?,
       qty_scrap = qty_scrap + ? WHERE id = ?`,
    good, rework, rework, scrap, op.id,
  );
  const actorId = currentActor()?.id ?? null;
  const reportId = await insert(
    t,
    `INSERT INTO mrp.operation_reports (operation_id, order_id, operator_id, good, rework, scrap, notes, created_at, person_id, client_key, scrap_reason_id, rework_reason_id, location_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    op.id, op.order_id, input.operatorId ?? actorId, good, rework, scrap, input.notes?.trim() || null, nowStamp(), actorId, input.clientKey ?? null,
    scrapReason ? input.scrapReasonId ?? null : null, reworkReason ? input.reworkReasonId ?? null : null, location?.id ?? null,
  );
  const parts = [
    good && `${good} boas`,
    rework && `${rework} para retrabalho${reworkReason ? ` (${reworkReason})` : ''}`,
    scrap && `${scrap} refugo${scrapReason ? ` (${scrapReason})` : ''}`,
  ].filter(Boolean).join(', ');
  const where = location ? ` (endereço ${location.code})` : '';
  await logEvent(t, {
    orderId: op.order_id, operationId: op.id, operatorId: input.operatorId ?? null, type: 'FIM',
    message: `${op.process_name} apontada: ${parts} ${order.unit}${await operatorSuffix(t, input.operatorId)}${where}`,
  });
  if (scrap > 0) await openReplacementRequest(t, { orderId: op.order_id, operationId: op.id, reportId, quantity: scrap, reason: reasonText(scrapReason, input.notes) });
  await closeSteps(t, op.order_id);
  await recomputeOrderStatus(t, op.order_id);
}

/**
 * The last step's good pieces go to a registered storage location (the plate is created there when the order
 * completes). Other steps ignore the location. Also kept on the order for the label and the export.
 */
async function lastStepLocation(t: Db, op: OperationState, step: FlowStep, good: number, code: string | null | undefined): Promise<LocationRow | null> {
  const steps = await productionFlow(t, op.order_id);
  if (steps.at(-1)?.id !== step.id || good <= 0) return null;
  const value = code?.trim() ?? '';
  if (value === '') throw badRequest(`${op.process_name} é a última etapa: informe o endereço de armazenagem (ex.: M01_A) onde as peças vão ficar.`);
  const location = await storageLocation(t, value);
  await run(t, 'UPDATE mrp.production_orders SET storage_location = ? WHERE id = ?', location.code, op.order_id);
  return location;
}

/** Reason shown on the replacement request: the chosen reason plus the operator's note. */
const reasonText = (reason: string | null, notes: string | null | undefined): string | null =>
  [reason, notes?.trim()].filter(Boolean).join(' — ') || null;

export interface ReworkInput {
  operatorId?: number | null;
  good?: number;
  scrap?: number;
  notes?: string | null;
  scrapReasonId?: number | null;
  /** Last step: where the recovered pieces are stored. */
  storageLocation?: string | null;
}

/**
 * Result of pending rework at a step: recovered pieces go on to the next step, the rest is scrap
 * (replacement request). Whatever is not reported stays pending.
 */
export async function reportRework(db: Db, operationId: number, input: ReworkInput): Promise<OrderDetail> {
  const orderId = await withLockedOperation(db, operationId, async (t, op) => {
    await assertOrderOpen(t, op.order_id);
    const good = roundQty(input.good ?? 0);
    const scrap = roundQty(input.scrap ?? 0);
    if (good < 0 || scrap < 0) throw badRequest('Quantidades não podem ser negativas.');
    if (good + scrap <= 0) throw badRequest('Informe quantas peças ficaram boas e quantas foram refugadas no retrabalho.');
    const scrapReason = scrap > 0 ? await activeReasonName(t, input.scrapReasonId, 'refugo') : null;
    const step = (await productionFlow(t, op.order_id)).find((s) => s.id === op.id);
    if (!step) throw notFound('Etapa');
    const order = await getOrderRow(t, op.order_id);
    if (step.qty_rework_pending <= EPSILON) throw conflict(`Não há peças aguardando retrabalho em ${op.process_name}.`);
    if (good + scrap > step.qty_rework_pending + EPSILON) {
      throw badRequest(`${op.process_name}: só há ${step.qty_rework_pending} ${order.unit} aguardando retrabalho.`);
    }
    const location = await lastStepLocation(t, op, step, good, input.storageLocation);
    await run(
      t,
      'UPDATE mrp.order_operations SET qty_done = qty_done + ?, qty_scrap = qty_scrap + ?, qty_rework_pending = qty_rework_pending - ? WHERE id = ?',
      good, scrap, roundQty(good + scrap), op.id,
    );
    const actorId = currentActor()?.id ?? null;
    const reportId = await insert(
      t,
      `INSERT INTO mrp.operation_reports (operation_id, order_id, operator_id, good, rework, scrap, notes, created_at, person_id, kind, scrap_reason_id, location_id)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'RETRABALHO', ?, ?)`,
      op.id, op.order_id, input.operatorId ?? actorId, good, scrap, input.notes?.trim() || null, nowStamp(), actorId, scrapReason ? input.scrapReasonId ?? null : null,
      location?.id ?? null,
    );
    const parts = [good && `${good} recuperadas`, scrap && `${scrap} refugadas${scrapReason ? ` (${scrapReason})` : ''}`].filter(Boolean).join(', ');
    await logEvent(t, {
      orderId: op.order_id, operationId: op.id, operatorId: input.operatorId ?? null, type: 'FIM',
      message: `Retrabalho em ${op.process_name}: ${parts} ${order.unit}${await operatorSuffix(t, input.operatorId)}`,
    });
    if (scrap > 0) await openReplacementRequest(t, { orderId: op.order_id, operationId: op.id, reportId, quantity: scrap, reason: reasonText(scrapReason, input.notes) ?? 'Refugo no retrabalho' });
    await closeSteps(t, op.order_id);
    await recomputeOrderStatus(t, op.order_id);
    return op.order_id;
  });
  return getOrder(db, orderId);
}

/** Starts the step if still pending (after the gate check), inside the caller's lock. */
async function ensureStarted(t: Db, op: OperationState, operatorId: number | null): Promise<void> {
  if (op.status !== 'PENDENTE') return;
  await assertGate(t, op, 'iniciar');
  await run(t, "UPDATE mrp.order_operations SET status = 'EM_ANDAMENTO', started_at = ? WHERE id = ?", nowStamp(), op.id);
  await consumeMaterials(t, op.id);
  await logEvent(t, { orderId: op.order_id, operationId: op.id, operatorId, type: 'INICIO', message: `${op.process_name} iniciada${await operatorSuffix(t, operatorId)}` });
}

/** Partial report from the shop floor (QR of the step): starts the step if needed. */
export async function reportOperation(db: Db, operationId: number, input: ReportInput): Promise<OrderDetail> {
  const orderId = await withLockedOperation(db, operationId, async (t, op) => {
    if (await alreadyReported(t, input.clientKey)) return op.order_id;
    await assertOrderOpen(t, op.order_id);
    if (op.process_code === 'SEPARACAO') throw badRequest('A separação é apontada material a material, no almoxarifado.');
    if (op.status === 'CONCLUIDA') throw conflict(`${op.process_name} já está concluída.`);
    await ensureStarted(t, op, input.operatorId ?? null);
    await assertGate(t, op, 'apontar');
    await applyReport(t, op, input);
    return op.order_id;
  });
  return getOrder(db, orderId);
}

export async function finishOperation(db: Db, operationId: number, input: FinishInput = {}): Promise<OrderDetail> {
  const orderId = await withLockedOperation(db, operationId, async (t, op) => {
    await assertOrderOpen(t, op.order_id);
    if (op.process_code === 'SEPARACAO') throw badRequest('A separação conclui sozinha quando todos os materiais forem separados.');
    if (op.status === 'CONCLUIDA') throw conflict(`${op.process_name} já está concluída.`);
    if (op.status !== 'EM_ANDAMENTO') throw conflict(`Inicie ${op.process_name} antes de apontar.`);
    const order = await getOrderRow(t, op.order_id);
    await assertGate(t, op, 'apontar');
    const step = (await productionFlow(t, op.order_id)).find((s) => s.id === op.id);
    const left = step?.remaining ?? 0;
    if (input.qtyDone !== undefined && Math.abs(input.qtyDone - left) > EPSILON) {
      throw badRequest(`"Concluir" aponta a quantidade total da OP (${left} ${order.unit}) que falta na etapa; para apontar só uma parte, use o apontamento parcial.`);
    }
    if (left <= EPSILON && (step?.qty_rework_pending ?? 0) > EPSILON) {
      throw conflict(`${op.process_name}: há ${step?.qty_rework_pending} ${order.unit} aguardando retrabalho; aponte o resultado do retrabalho.`);
    }
    if (left <= EPSILON) throw conflict(`Nada a apontar em ${op.process_name}: aguarde as peças da etapa anterior.`);
    await applyReport(t, op, { operatorId: input.operatorId ?? null, good: left, storageLocation: input.storageLocation });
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
    const decided = await one<{ n: number }>(t, "SELECT COUNT(*) AS n FROM mrp.replacement_requests WHERE operation_id = ? AND status <> 'PENDENTE'", operationId);
    if (Number(decided?.n)) throw conflict(`${op.process_name} tem reposição de refugo já decidida pelo PPCP; não é possível estornar.`);
    await run(t, 'DELETE FROM mrp.replacement_requests WHERE operation_id = ?', operationId);
    await run(t, 'DELETE FROM mrp.operation_reports WHERE operation_id = ?', operationId);
    await run(t, "UPDATE mrp.order_operations SET status = 'PENDENTE', qty_done = 0, qty_rework = 0, qty_rework_pending = 0, qty_scrap = 0, started_at = NULL, finished_at = NULL WHERE id = ?", operationId);
    await unconsumeMaterials(t, operationId);
    await logEvent(t, {
      orderId: op.order_id, operationId, operatorId, type: 'ESTORNO',
      message: `${op.process_name} estornada${await operatorSuffix(t, operatorId)}`,
    });
    await closeSteps(t, op.order_id);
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
  consumed_qty: number;
  operation_id: number | null;
  staged_location_id: number | null;
  operation_status: string | null;
  operation_name: string | null;
}

const MATERIAL_SELECT = `
  SELECT m.id, m.order_id, m.item_id, i.code, i.unit, i.stock, m.qty_required, m.qty_picked, m.consumed_qty,
         m.operation_id, m.staged_location_id, oo.status AS operation_status, p.name AS operation_name
  FROM mrp.order_materials m JOIN mrp.items i ON i.id = m.item_id
  LEFT JOIN mrp.order_operations oo ON oo.id = m.operation_id
  LEFT JOIN mrp.processes p ON p.id = oo.process_id`;

async function getMaterial(db: Db, materialId: number): Promise<MaterialState> {
  const material = await one<MaterialState>(db, `${MATERIAL_SELECT} WHERE m.id = ?`, materialId);
  if (!material) throw notFound('Material');
  return material;
}

/**
 * Picks (picked = true) or un-picks a material. Without a plate it picks everything missing (plates oldest
 * first); with a plate it takes what that plate has, up to what is missing; with `loose` only the balance
 * without plate (as much as there is).
 */
export async function pickMaterial(db: Db, materialId: number, input: { picked: boolean; operatorId?: number | null; plateCode?: string | null; loose?: boolean }): Promise<OrderDetail> {
  const { order_id: orderId } = await getMaterial(db, materialId);
  const operatorId = input.operatorId ?? null;
  await tx(db, async (t) => {
    await lockOrder(t, orderId);
    await assertOrderOpen(t, orderId);
    const material = await getMaterial(t, materialId);
    if (input.picked) await applyPick(t, material, operatorId, input.plateCode ?? null, input.loose ?? false);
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

async function applyPick(db: Db, material: MaterialState, operatorId: number | null, plateCode: string | null = null, looseOnly = false): Promise<void> {
  if (material.qty_required - material.qty_picked <= EPSILON) return;
  if (material.operation_status && material.operation_status !== 'PENDENTE') {
    throw conflict(`${material.operation_name ?? 'A etapa'} já começou; o material dela não pode mais ser separado.`);
  }
  const { taken, destination } = await pickForMaterial(db, material, plateCode, looseOnly);
  const qty = roundQty(taken.reduce((sum, piece) => sum + piece.qty, 0));
  await run(db, 'UPDATE mrp.order_materials SET picked_by = ?, picked_at = ? WHERE id = ?', operatorId, nowStamp(), material.id);
  const from = taken.map((piece) => (piece.plateCode ? `placa ${piece.plateCode} (${piece.locationCode})` : 'saldo sem endereço')).join(', ');
  await logEvent(db, {
    orderId: material.order_id, operatorId, type: 'SEPARACAO',
    message: `Material ${material.code}: ${qty} ${material.unit} separado${material.operation_name ? ` para ${material.operation_name}` : ''} — de ${from} para ${destination.code}${await operatorSuffix(db, operatorId)}`,
  });
}

async function applyUnpick(db: Db, material: MaterialState, operatorId: number | null): Promise<void> {
  if (material.qty_picked <= 0) return;
  if ((material.operation_status && material.operation_status !== 'PENDENTE') || material.consumed_qty > EPSILON) {
    throw conflict(`${material.operation_name ?? 'A etapa'} já começou; não é possível desfazer a separação de ${material.code}.`);
  }
  const given = await unpickMaterial(db, material);
  await logEvent(db, {
    orderId: material.order_id, operatorId, type: 'DEVOLUCAO',
    message: `Separação de ${material.code} desfeita: ${given} ${material.unit} de volta para a placa de origem${await operatorSuffix(db, operatorId)}`,
  });
}
