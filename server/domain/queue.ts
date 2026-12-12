import type { Db } from '../db.ts';
import { all, badRequest, conflict, logEvent, notFound, one, run, tx } from './common.ts';
import type { StopReason } from './maintenance-types.ts';
import { getOperator, isShopFloor } from './resources.ts';

export interface QueueEntry {
  queue_position: number;
  operator_id: number;
  operator_name: string;
  operation_id: number;
  seq: number;
  status: string;
  started_at: string | null;
  std_minutes: number | null;
  order_id: number;
  order_number: string;
  quantity: number;
  priority: number;
  due_date: string | null;
  item_code: string;
  item_description: string;
  unit: string;
  process_code: string;
  process_name: string;
  workstation_id: number | null;
  workstation_name: string | null;
  /** Open stop of the workstation for another reason (falta de material, setup…); informative, does not block. */
  station_stop: StopReason | null;
  station_stop_id: number | null;
  co_operators: string | null;
  blocking_count: number;
  /** Closest earlier production step still open. */
  waiting_for: string | null;
  materials_pending: number;
  /** Open maintenance ticket (OM number) of a machine stopped at this step's workstation. */
  machine_down: string | null;
  ready: boolean;
}

export interface QueueSummary {
  operator_id: number;
  registration: string;
  name: string;
  shift: number | null;
  process_name: string | null;
  pending_count: number;
  in_progress_count: number;
}

export interface AssignmentInput {
  workstationId?: number | null;
  operatorIds?: number[];
}

/**
 * Readiness of an operation `op` (with process `p`): earlier production steps still open and
 * material of the step not yet picked. Separação is never blocked. Shared with the production board.
 */
// Partial reporting: a step waits only while the previous production step has produced nothing.
export const GATE_COLUMNS = `
  CASE WHEN p.code = 'SEPARACAO' THEN 0 ELSE
    (SELECT COUNT(*) FROM mrp.order_operations prev WHERE prev.id = (SELECT prev.id FROM mrp.order_operations prev JOIN mrp.processes pp ON pp.id = prev.process_id
       WHERE prev.order_id = op.order_id AND prev.seq < op.seq AND pp.code <> 'SEPARACAO' ORDER BY prev.seq DESC LIMIT 1) AND prev.qty_done <= 0) END AS blocking_count,
  CASE WHEN p.code = 'SEPARACAO' THEN NULL ELSE
    (SELECT pp.name FROM mrp.order_operations prev JOIN mrp.processes pp ON pp.id = prev.process_id
       WHERE prev.id = (SELECT prev.id FROM mrp.order_operations prev JOIN mrp.processes pp ON pp.id = prev.process_id
       WHERE prev.order_id = op.order_id AND prev.seq < op.seq AND pp.code <> 'SEPARACAO' ORDER BY prev.seq DESC LIMIT 1) AND prev.qty_done <= 0) END AS waiting_for,
  CASE WHEN p.code = 'SEPARACAO' THEN 0 ELSE
    (SELECT COUNT(*) FROM mrp.order_materials m WHERE m.operation_id = op.id AND m.qty_picked < m.qty_required) END AS materials_pending,
  (SELECT mo.number FROM mrp.maintenance_orders mo JOIN mrp.machines mm ON mm.id = mo.machine_id
     WHERE mm.workstation_id = op.workstation_id AND mo.machine_stopped = 1 AND mo.status NOT IN ('ENCERRADO','CANCELADO')
     ORDER BY mo.opened_at LIMIT 1) AS machine_down`;

const ACTIVE_ENTRY_SELECT = `
  SELECT a.queue_position, a.operator_id, opr.name AS operator_name,
         op.id AS operation_id, op.seq, op.status, op.started_at, op.std_minutes,
         o.id AS order_id, o.number AS order_number, o.quantity, o.priority, o.due_date,
         i.code AS item_code, i.description AS item_description, i.unit,
         p.code AS process_code, p.name AS process_name, op.workstation_id, w.name AS workstation_name,
         (SELECT s.reason FROM mrp.workstation_stops s WHERE s.workstation_id = op.workstation_id AND s.ended_at IS NULL) AS station_stop,
         (SELECT s.id FROM mrp.workstation_stops s WHERE s.workstation_id = op.workstation_id AND s.ended_at IS NULL) AS station_stop_id,
         (SELECT string_agg(x.name, ', ' ORDER BY x.name) FROM mrp.operation_assignments a2 JOIN mrp.operators x ON x.id = a2.operator_id
            WHERE a2.operation_id = op.id AND a2.operator_id <> a.operator_id) AS co_operators,
         ${GATE_COLUMNS}
  FROM mrp.operation_assignments a
  JOIN mrp.operators opr ON opr.id = a.operator_id
  JOIN mrp.order_operations op ON op.id = a.operation_id
  JOIN mrp.production_orders o ON o.id = op.order_id
  JOIN mrp.items i ON i.id = o.item_id
  JOIN mrp.processes p ON p.id = op.process_id
  LEFT JOIN mrp.workstations w ON w.id = op.workstation_id
  WHERE op.status <> 'CONCLUIDA' AND o.status NOT IN ('CANCELADA', 'CONCLUIDA')`;

type RawEntry = Omit<QueueEntry, 'ready'>;
const withReady = (row: RawEntry): QueueEntry => ({ ...row, ready: row.blocking_count === 0 && row.materials_pending === 0 && !row.machine_down });

/** Active (not finished) operations assigned to an operator, in the operator's sequence. */
export async function getQueue(db: Db, operatorId: number): Promise<QueueEntry[]> {
  await getOperator(db, operatorId);
  const rows = await all<RawEntry>(db, `${ACTIVE_ENTRY_SELECT} AND a.operator_id = ? ORDER BY a.queue_position, op.id`, operatorId);
  return rows.map(withReady);
}

/** Finds queued operations across all operators by order number, item code or description. */
export async function searchQueues(db: Db, q: string): Promise<QueueEntry[]> {
  const like = `%${q}%`;
  const rows = await all<RawEntry>(
    db,
    `${ACTIVE_ENTRY_SELECT} AND (o.number ILIKE ? OR i.code ILIKE ? OR i.description ILIKE ? OR opr.name ILIKE ?)
     ORDER BY opr.name, a.queue_position LIMIT 200`,
    like, like, like, like,
  );
  return rows.map(withReady);
}

export function listQueueSummary(db: Db): Promise<QueueSummary[]> {
  return all<QueueSummary>(
    db,
    `SELECT opr.id AS operator_id, opr.registration, opr.name, opr.shift, p.name AS process_name,
       (SELECT COUNT(*) FROM mrp.operation_assignments a JOIN mrp.order_operations op ON op.id = a.operation_id
          JOIN mrp.production_orders o ON o.id = op.order_id
          WHERE a.operator_id = opr.id AND op.status = 'PENDENTE' AND o.status NOT IN ('CANCELADA','CONCLUIDA')) AS pending_count,
       (SELECT COUNT(*) FROM mrp.operation_assignments a JOIN mrp.order_operations op ON op.id = a.operation_id
          JOIN mrp.production_orders o ON o.id = op.order_id
          WHERE a.operator_id = opr.id AND op.status = 'EM_ANDAMENTO' AND o.status NOT IN ('CANCELADA','CONCLUIDA')) AS in_progress_count
     FROM mrp.operators opr LEFT JOIN mrp.processes p ON p.id = opr.process_id
     WHERE opr.active = 1 AND ${isShopFloor('opr')} ORDER BY opr.shift NULLS LAST, opr.name`,
  );
}

async function nextQueuePosition(db: Db, operatorId: number): Promise<number> {
  const row = await one<{ next: number }>(
    db,
    'SELECT COALESCE(MAX(queue_position), 0) + 1 AS next FROM mrp.operation_assignments WHERE operator_id = ?',
    operatorId,
  );
  return row?.next ?? 1;
}

interface OperationRef {
  id: number;
  order_id: number;
  status: string;
  order_status: string;
  order_number: string;
  process_name: string;
}

export async function getOperationRef(db: Db, operationId: number): Promise<OperationRef> {
  const op = await one<OperationRef>(
    db,
    `SELECT op.id, op.order_id, op.status, o.status AS order_status, o.number AS order_number, p.name AS process_name
     FROM mrp.order_operations op JOIN mrp.production_orders o ON o.id = op.order_id JOIN mrp.processes p ON p.id = op.process_id
     WHERE op.id = ?`,
    operationId,
  );
  if (!op) throw notFound('Operação');
  return op;
}

/**
 * Sets workstation and operators of an operation. Operators that stay keep their queue position;
 * newly added operators get the operation appended to the end of their queue.
 */
export async function assignOperation(db: Db, operationId: number, input: AssignmentInput): Promise<void> {
  const op = await getOperationRef(db, operationId);
  if (op.order_status === 'CANCELADA') throw conflict('Ordem cancelada não pode ser alterada.');
  const operatorIds = [...new Set(input.operatorIds ?? [])];
  const operators: Array<{ name: string }> = [];
  for (const id of operatorIds) operators.push(await getOperator(db, id));

  await tx(db, async (t) => {
    if (input.workstationId !== undefined) {
      await run(t, 'UPDATE mrp.order_operations SET workstation_id = ? WHERE id = ?', input.workstationId, operationId);
    }
    if (input.operatorIds === undefined) return;
    const current = (await all<{ operator_id: number }>(
      t, 'SELECT operator_id FROM mrp.operation_assignments WHERE operation_id = ?', operationId,
    )).map((row) => row.operator_id);
    for (const id of current.filter((c) => !operatorIds.includes(c))) {
      await run(t, 'DELETE FROM mrp.operation_assignments WHERE operation_id = ? AND operator_id = ?', operationId, id);
    }
    for (const id of operatorIds.filter((o) => !current.includes(o))) {
      await run(
        t,
        'INSERT INTO mrp.operation_assignments (operation_id, operator_id, queue_position) VALUES (?, ?, ?)',
        operationId, id, await nextQueuePosition(t, id),
      );
    }
    const names = operators.map((o) => o.name).join(', ') || 'ninguém';
    await logEvent(t, { orderId: op.order_id, operationId, type: 'ATRIBUICAO', message: `${op.process_name}: atribuída a ${names}` });
  });
}

/** Rewrites an operator's sequence. The list must contain exactly the operator's active operations. */
export async function reorderQueue(db: Db, operatorId: number, operationIds: number[]): Promise<QueueEntry[]> {
  const active = (await getQueue(db, operatorId)).map((entry) => entry.operation_id);
  const requested = new Set(operationIds);
  const sameSet = requested.size === operationIds.length
    && active.length === operationIds.length
    && active.every((id) => requested.has(id));
  if (!sameSet) throw badRequest('A nova sequência precisa conter exatamente as operações ativas do operador.');

  await tx(db, async (t) => {
    for (const [index, operationId] of operationIds.entries()) {
      await run(
        t,
        'UPDATE mrp.operation_assignments SET queue_position = ? WHERE operator_id = ? AND operation_id = ?',
        index + 1, operatorId, operationId,
      );
    }
  });
  return getQueue(db, operatorId);
}

/** Moves an operation from one operator's queue to the end of another's. */
export async function transferOperation(db: Db, operationId: number, fromOperatorId: number, toOperatorId: number): Promise<void> {
  const op = await getOperationRef(db, operationId);
  const assigned = await one<{ operator_id: number }>(
    db, 'SELECT operator_id FROM mrp.operation_assignments WHERE operation_id = ? AND operator_id = ?', operationId, fromOperatorId,
  );
  if (!assigned) throw badRequest('A operação não está na fila do operador de origem.');
  const from = await getOperator(db, fromOperatorId);
  const to = await getOperator(db, toOperatorId);

  await tx(db, async (t) => {
    await run(t, 'DELETE FROM mrp.operation_assignments WHERE operation_id = ? AND operator_id = ?', operationId, fromOperatorId);
    await run(
      t,
      `INSERT INTO mrp.operation_assignments (operation_id, operator_id, queue_position) VALUES (?, ?, ?)
       ON CONFLICT (operation_id, operator_id) DO NOTHING`,
      operationId, toOperatorId, await nextQueuePosition(t, toOperatorId),
    );
    await logEvent(t, {
      orderId: op.order_id, operationId, type: 'TRANSFERENCIA',
      message: `${op.process_name}: transferida de ${from.name} para ${to.name}`,
    });
  });
}
