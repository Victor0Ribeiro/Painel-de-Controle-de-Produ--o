import type { Db } from '../db.ts';
import { all, todayStamp } from './common.ts';
import { GATE_COLUMNS } from './queue.ts';

export interface HistoryFilters {
  from?: string;
  to?: string;
  processId?: number;
  operatorId?: number;
  workstationId?: number;
  q?: string;
}

export interface HistoryRow {
  operation_id: number;
  order_id: number;
  order_number: string;
  item_code: string;
  item_description: string;
  quantity: number;
  qty_done: number;
  unit: string;
  process_name: string;
  workstation_name: string | null;
  operators: string | null;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  minutes: number | null;
}

/** Operations with activity (start or finish) inside the date range — "what passed through where, and when". */
export function operationHistory(db: Db, filters: HistoryFilters): HistoryRow[] {
  const where: string[] = ["op.status <> 'PENDENTE'"];
  const params: Array<string | number> = [];
  const activity = 'substr(COALESCE(op.finished_at, op.started_at), 1, 10)';
  if (filters.from) {
    where.push(`${activity} >= ?`);
    params.push(filters.from);
  }
  if (filters.to) {
    where.push(`${activity} <= ?`);
    params.push(filters.to);
  }
  if (filters.processId) {
    where.push('op.process_id = ?');
    params.push(filters.processId);
  }
  if (filters.workstationId) {
    where.push('op.workstation_id = ?');
    params.push(filters.workstationId);
  }
  if (filters.operatorId) {
    where.push('EXISTS (SELECT 1 FROM operation_assignments a WHERE a.operation_id = op.id AND a.operator_id = ?)');
    params.push(filters.operatorId);
  }
  if (filters.q) {
    where.push('(o.number LIKE ? OR i.code LIKE ? OR i.description LIKE ?)');
    params.push(`%${filters.q}%`, `%${filters.q}%`, `%${filters.q}%`);
  }
  return all<HistoryRow>(
    db,
    `SELECT op.id AS operation_id, o.id AS order_id, o.number AS order_number, i.code AS item_code,
            i.description AS item_description, o.quantity, op.qty_done, i.unit, p.name AS process_name,
            w.name AS workstation_name,
            (SELECT GROUP_CONCAT(x.name, ', ') FROM operation_assignments a JOIN operators x ON x.id = a.operator_id
               WHERE a.operation_id = op.id) AS operators,
            op.status, op.started_at, op.finished_at,
            CASE WHEN op.finished_at IS NOT NULL AND op.started_at IS NOT NULL
                 THEN ROUND((julianday(op.finished_at) - julianday(op.started_at)) * 1440, 1) END AS minutes
     FROM order_operations op
     JOIN production_orders o ON o.id = op.order_id
     JOIN items i ON i.id = o.item_id
     JOIN processes p ON p.id = op.process_id
     LEFT JOIN workstations w ON w.id = op.workstation_id
     WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(op.finished_at, op.started_at) DESC LIMIT 1000`,
    ...params,
  );
}

export interface EventRow {
  id: number;
  order_id: number;
  order_number: string;
  type: string;
  message: string;
  operator_name: string | null;
  created_at: string;
}

export function listEvents(db: Db, filters: { from?: string; to?: string; limit?: number }): EventRow[] {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filters.from) {
    where.push('substr(e.created_at, 1, 10) >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    where.push('substr(e.created_at, 1, 10) <= ?');
    params.push(filters.to);
  }
  params.push(filters.limit ?? 100);
  return all<EventRow>(
    db,
    `SELECT e.id, e.order_id, o.number AS order_number, e.type, e.message, opr.name AS operator_name, e.created_at
     FROM order_events e JOIN production_orders o ON o.id = e.order_id LEFT JOIN operators opr ON opr.id = e.operator_id
     WHERE ${where.join(' AND ')} ORDER BY e.id DESC LIMIT ?`,
    ...params,
  );
}

export interface BoardTicket {
  operation_id: number;
  process_id: number;
  seq: number;
  status: string;
  started_at: string | null;
  order_id: number;
  order_number: string;
  priority: number;
  due_date: string | null;
  quantity: number;
  item_code: string;
  item_description: string;
  unit: string;
  workstation_name: string | null;
  operators: string | null;
  process_code: string;
  blocking_count: number;
  waiting_for: string | null;
  materials_pending: number;
  ready: number;
}

/** Unfinished operations of active orders, for the production line board (one lane per process). */
export function productionBoard(db: Db): BoardTicket[] {
  return all<BoardTicket>(
    db,
    `SELECT op.id AS operation_id, op.process_id, op.seq, op.status, op.started_at,
            o.id AS order_id, o.number AS order_number, o.priority, o.due_date, o.quantity,
            i.code AS item_code, i.description AS item_description, i.unit, w.name AS workstation_name,
            (SELECT GROUP_CONCAT(x.name, ', ') FROM operation_assignments a JOIN operators x ON x.id = a.operator_id
               WHERE a.operation_id = op.id) AS operators,
            p.code AS process_code,
            ${GATE_COLUMNS}
     FROM order_operations op
     JOIN processes p ON p.id = op.process_id
     JOIN production_orders o ON o.id = op.order_id
     JOIN items i ON i.id = o.item_id
     LEFT JOIN workstations w ON w.id = op.workstation_id
     WHERE op.status <> 'CONCLUIDA' AND o.status NOT IN ('CONCLUIDA', 'CANCELADA')`,
  ).map((t) => ({ ...t, ready: t.blocking_count === 0 && t.materials_pending === 0 ? 1 : 0 }))
    .sort((a, b) => (a.status === 'EM_ANDAMENTO' ? 0 : 1) - (b.status === 'EM_ANDAMENTO' ? 0 : 1)
      || b.ready - a.ready || a.priority - b.priority
      || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || a.order_id - b.order_id);
}

export interface Dashboard {
  today: string;
  orders_by_status: Record<string, number>;
  late_orders: Array<{ id: number; number: string; item_code: string; item_description: string; due_date: string; status: string }>;
  load_by_process: Array<{ process_id: number; process_code: string; process_name: string; pending: number; in_progress: number }>;
  active_operations: Array<{ order_id: number; order_number: string; item_code: string; process_name: string; workstation_name: string | null; operators: string | null; started_at: string }>;
  finished_today: number;
  picking_pending: number;
  recent_events: EventRow[];
}

export function dashboard(db: Db): Dashboard {
  const today = todayStamp();
  const statusRows = all<{ status: string; n: number }>(db, 'SELECT status, COUNT(*) AS n FROM production_orders GROUP BY status');
  return {
    today,
    orders_by_status: Object.fromEntries(statusRows.map((row) => [row.status, row.n])),
    late_orders: all(
      db,
      `SELECT o.id, o.number, i.code AS item_code, i.description AS item_description, o.due_date, o.status
       FROM production_orders o JOIN items i ON i.id = o.item_id
       WHERE o.due_date < ? AND o.status NOT IN ('CONCLUIDA','CANCELADA') ORDER BY o.due_date LIMIT 20`,
      today,
    ),
    load_by_process: all(
      db,
      `SELECT p.id AS process_id, p.code AS process_code, p.name AS process_name,
              SUM(CASE WHEN op.status = 'PENDENTE' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN op.status = 'EM_ANDAMENTO' THEN 1 ELSE 0 END) AS in_progress
       FROM processes p
       LEFT JOIN order_operations op ON op.process_id = p.id AND op.status <> 'CONCLUIDA'
         AND op.order_id IN (SELECT id FROM production_orders WHERE status NOT IN ('CONCLUIDA','CANCELADA'))
       GROUP BY p.id ORDER BY p.sort_order`,
    ),
    active_operations: all(
      db,
      `SELECT o.id AS order_id, o.number AS order_number, i.code AS item_code, p.name AS process_name,
              w.name AS workstation_name,
              (SELECT GROUP_CONCAT(x.name, ', ') FROM operation_assignments a JOIN operators x ON x.id = a.operator_id
                 WHERE a.operation_id = op.id) AS operators,
              op.started_at
       FROM order_operations op JOIN production_orders o ON o.id = op.order_id JOIN items i ON i.id = o.item_id
       JOIN processes p ON p.id = op.process_id LEFT JOIN workstations w ON w.id = op.workstation_id
       WHERE op.status = 'EM_ANDAMENTO' AND o.status NOT IN ('CANCELADA') ORDER BY op.started_at`,
    ),
    finished_today: all<{ n: number }>(
      db, 'SELECT COUNT(*) AS n FROM order_operations WHERE substr(finished_at, 1, 10) = ?', today,
    )[0]?.n ?? 0,
    picking_pending: all<{ n: number }>(
      db,
      `SELECT COUNT(DISTINCT m.order_id) AS n FROM order_materials m JOIN production_orders o ON o.id = m.order_id
       WHERE m.qty_picked < m.qty_required AND o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO')`,
    )[0]?.n ?? 0,
    recent_events: listEvents(db, { limit: 15 }),
  };
}
