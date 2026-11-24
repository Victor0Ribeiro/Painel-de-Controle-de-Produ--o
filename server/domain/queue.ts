import type { Db } from '../db.ts';
import { all, badRequest, conflict, logEvent, notFound, one, run, tx } from './common.ts';
import { getOperator } from './resources.ts';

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
  workstation_name: string | null;
  co_operators: string | null;
  blocking_count: number;
  /** Closest earlier production step still open. */
  waiting_for: string | null;
  materials_pending: number;
  ready: boolean;
}

export interface QueueSummary {
  operator_id: number;
  registration: string;
  name: string;
  shift: number;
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
export const GATE_COLUMNS = `
  CASE WHEN p.code = 'SEPARACAO' THEN 0 ELSE
    (SELECT COUNT(*) FROM order_operations prev JOIN processes pp ON pp.id = prev.process_id
       WHERE prev.order_id = op.order_id AND prev.seq < op.seq AND pp.code <> 'SEPARACAO' AND prev.status <> 'CONCLUIDA') END AS blocking_count,
  CASE WHEN p.code = 'SEPARACAO' THEN NULL ELSE
    (SELECT pp.name FROM order_operations prev JOIN processes pp ON pp.id = prev.process_id
       WHERE prev.order_id = op.order_id AND prev.seq < op.seq AND pp.code <> 'SEPARACAO' AND prev.status <> 'CONCLUIDA'
       ORDER BY prev.seq DESC LIMIT 1) END AS waiting_for,
  CASE WHEN p.code = 'SEPARACAO' THEN 0 ELSE
    (SELECT COUNT(*) FROM order_materials m WHERE m.operation_id = op.id AND m.qty_picked < m.qty_required) END AS materials_pending`;

const ACTIVE_ENTRY_SELECT = `
  SELECT a.queue_position, a.operator_id, opr.name AS operator_name,
         op.id AS operation_id, op.seq, op.status, op.started_at, op.std_minutes,
         o.id AS order_id, o.number AS order_number, o.quantity, o.priority, o.due_date,
         i.code AS item_code, i.description AS item_description, i.unit,
         p.code AS process_code, p.name AS process_name, w.name AS workstation_name,
         (SELECT GROUP_CONCAT(x.name, ', ') FROM operation_assignments a2 JOIN operators x ON x.id = a2.operator_id
            WHERE a2.operation_id = op.id AND a2.operator_id <> a.operator_id) AS co_operators,
         ${GATE_COLUMNS}
  FROM operation_assignments a
  JOIN operators opr ON opr.id = a.operator_id
  JOIN order_operations op ON op.id = a.operation_id
  JOIN production_orders o ON o.id = op.order_id
  JOIN items i ON i.id = o.item_id
  JOIN processes p ON p.id = op.process_id
  LEFT JOIN workstations w ON w.id = op.workstation_id
  WHERE op.status <> 'CONCLUIDA' AND o.status NOT IN ('CANCELADA', 'CONCLUIDA')`;

type RawEntry = Omit<QueueEntry, 'ready'>;
const withReady = (row: RawEntry): QueueEntry => ({ ...row, ready: row.blocking_count === 0 && row.materials_pending === 0 });

/** Active (not finished) operations assigned to an operator, in the operator's sequence. */
export function getQueue(db: Db, operatorId: number): QueueEntry[] {
  getOperator(db, operatorId);
  return all<RawEntry>(db, `${ACTIVE_ENTRY_SELECT} AND a.operator_id = ? ORDER BY a.queue_position`, operatorId)
    .map(withReady);
}

/** Finds queued operations across all operators by order number, item code or description. */
export function searchQueues(db: Db, q: string): QueueEntry[] {
  const like = `%${q}%`;
  return all<RawEntry>(
    db,
    `${ACTIVE_ENTRY_SELECT} AND (o.number LIKE ? OR i.code LIKE ? OR i.description LIKE ? OR opr.name LIKE ?)
     ORDER BY opr.name, a.queue_position LIMIT 200`,
    like, like, like, like,
  ).map(withReady);
}

export function listQueueSummary(db: Db): QueueSummary[] {
  return all<QueueSummary>(
    db,
    `SELECT opr.id AS operator_id, opr.registration, opr.name, opr.shift, p.name AS process_name,
       (SELECT COUNT(*) FROM operation_assignments a JOIN order_operations op ON op.id = a.operation_id
          JOIN production_orders o ON o.id = op.order_id
          WHERE a.operator_id = opr.id AND op.status = 'PENDENTE' AND o.status NOT IN ('CANCELADA','CONCLUIDA')) AS pending_count,
       (SELECT COUNT(*) FROM operation_assignments a JOIN order_operations op ON op.id = a.operation_id
          JOIN production_orders o ON o.id = op.order_id
          WHERE a.operator_id = opr.id AND op.status = 'EM_ANDAMENTO' AND o.status NOT IN ('CANCELADA','CONCLUIDA')) AS in_progress_count
     FROM operators opr LEFT JOIN processes p ON p.id = opr.process_id
     WHERE opr.active = 1 ORDER BY opr.shift, opr.name`,
  );
}

function nextQueuePosition(db: Db, operatorId: number): number {
  const row = one<{ next: number }>(
    db,
    'SELECT COALESCE(MAX(queue_position), 0) + 1 AS next FROM operation_assignments WHERE operator_id = ?',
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

export function getOperationRef(db: Db, operationId: number): OperationRef {
  const op = one<OperationRef>(
    db,
    `SELECT op.id, op.order_id, op.status, o.status AS order_status, o.number AS order_number, p.name AS process_name
     FROM order_operations op JOIN production_orders o ON o.id = op.order_id JOIN processes p ON p.id = op.process_id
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
export function assignOperation(db: Db, operationId: number, input: AssignmentInput): void {
  const op = getOperationRef(db, operationId);
  if (op.order_status === 'CANCELADA') throw conflict('Ordem cancelada não pode ser alterada.');
  const operatorIds = [...new Set(input.operatorIds ?? [])];
  operatorIds.forEach((id) => getOperator(db, id));

  tx(db, () => {
    if (input.workstationId !== undefined) {
      run(db, 'UPDATE order_operations SET workstation_id = ? WHERE id = ?', input.workstationId, operationId);
    }
    if (input.operatorIds === undefined) return;
    const current = all<{ operator_id: number }>(
      db, 'SELECT operator_id FROM operation_assignments WHERE operation_id = ?', operationId,
    ).map((row) => row.operator_id);
    current
      .filter((id) => !operatorIds.includes(id))
      .forEach((id) => run(db, 'DELETE FROM operation_assignments WHERE operation_id = ? AND operator_id = ?', operationId, id));
    operatorIds
      .filter((id) => !current.includes(id))
      .forEach((id) => run(
        db,
        'INSERT INTO operation_assignments (operation_id, operator_id, queue_position) VALUES (?, ?, ?)',
        operationId, id, nextQueuePosition(db, id),
      ));
    const names = operatorIds.map((id) => getOperator(db, id).name).join(', ') || 'ninguém';
    logEvent(db, { orderId: op.order_id, operationId, type: 'ATRIBUICAO', message: `${op.process_name}: atribuída a ${names}` });
  });
}

/** Rewrites an operator's sequence. The list must contain exactly the operator's active operations. */
export function reorderQueue(db: Db, operatorId: number, operationIds: number[]): QueueEntry[] {
  const active = getQueue(db, operatorId).map((entry) => entry.operation_id);
  const requested = new Set(operationIds);
  const sameSet = requested.size === operationIds.length
    && active.length === operationIds.length
    && active.every((id) => requested.has(id));
  if (!sameSet) throw badRequest('A nova sequência precisa conter exatamente as operações ativas do operador.');

  tx(db, () => {
    operationIds.forEach((operationId, index) => run(
      db,
      'UPDATE operation_assignments SET queue_position = ? WHERE operator_id = ? AND operation_id = ?',
      index + 1, operatorId, operationId,
    ));
  });
  return getQueue(db, operatorId);
}

/** Moves an operation from one operator's queue to the end of another's. */
export function transferOperation(db: Db, operationId: number, fromOperatorId: number, toOperatorId: number): void {
  const op = getOperationRef(db, operationId);
  const assigned = one<{ operator_id: number }>(
    db, 'SELECT operator_id FROM operation_assignments WHERE operation_id = ? AND operator_id = ?', operationId, fromOperatorId,
  );
  if (!assigned) throw badRequest('A operação não está na fila do operador de origem.');
  const from = getOperator(db, fromOperatorId);
  const to = getOperator(db, toOperatorId);

  tx(db, () => {
    run(db, 'DELETE FROM operation_assignments WHERE operation_id = ? AND operator_id = ?', operationId, fromOperatorId);
    run(
      db,
      'INSERT OR IGNORE INTO operation_assignments (operation_id, operator_id, queue_position) VALUES (?, ?, ?)',
      operationId, toOperatorId, nextQueuePosition(db, toOperatorId),
    );
    logEvent(db, {
      orderId: op.order_id, operationId, type: 'TRANSFERENCIA',
      message: `${op.process_name}: transferida de ${from.name} para ${to.name}`,
    });
  });
}
