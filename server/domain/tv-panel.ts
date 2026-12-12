import type { Db } from '../db.ts';
import { all, nowStamp, one, todayStamp } from './common.ts';
import type { TvOrder, TvPanel } from './maintenance-types.ts';
import { listOpenStops } from './workstation-stops.ts';

/* Big screen for the factory floor: today's orders, late ones and machines stopped. */

const LIST_LIMIT = 30;

const ORDER_SELECT = `
  SELECT o.id, o.number, i.code AS item_code, i.description AS item_description, o.quantity, i.unit, o.status, o.due_date, o.priority,
         (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id AND x.status = 'CONCLUIDA') AS steps_done,
         (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id) AS steps_total,
         (SELECT string_agg(p.name, ', ' ORDER BY x.seq) FROM mrp.order_operations x JOIN mrp.processes p ON p.id = x.process_id
            WHERE x.order_id = o.id AND x.status = 'EM_ANDAMENTO') AS current_steps
  FROM mrp.production_orders o JOIN mrp.items i ON i.id = o.item_id`;
const OPEN = `o.status NOT IN ('CONCLUIDA','CANCELADA')`;

export async function tvPanel(db: Db): Promise<TvPanel> {
  const today = todayStamp();
  const [inProgress, dueToday, late, stopped, counts, stations] = await Promise.all([
    all<TvOrder>(db, `${ORDER_SELECT} WHERE o.status = 'EM_PRODUCAO' ORDER BY o.priority, o.due_date NULLS LAST, o.id LIMIT ${LIST_LIMIT}`),
    all<TvOrder>(db, `${ORDER_SELECT} WHERE ${OPEN} AND o.due_date = ? ORDER BY o.priority, o.id LIMIT ${LIST_LIMIT}`, today),
    all<TvOrder>(db, `${ORDER_SELECT} WHERE ${OPEN} AND o.due_date < ? ORDER BY o.due_date, o.priority LIMIT ${LIST_LIMIT}`, today),
    all<TvPanel['stopped_machines'][number]>(
      db,
      `SELECT m.id AS machine_id, m.code, m.name, w.name AS workstation_name, mo.number AS order_number, mo.opened_at, mo.urgency
       FROM mrp.maintenance_orders mo JOIN mrp.machines m ON m.id = mo.machine_id LEFT JOIN mrp.workstations w ON w.id = m.workstation_id
       WHERE mo.machine_stopped = 1 AND mo.status NOT IN ('ENCERRADO','CANCELADO') ORDER BY mo.opened_at`,
    ),
    one<{ urgent: number; overdue: number; finished: number }>(
      db,
      `SELECT
         (SELECT COUNT(*) FROM mrp.maintenance_orders WHERE status NOT IN ('ENCERRADO','CANCELADO') AND urgency IN ('PAROU_PRODUCAO','SEGURANCA')) AS urgent,
         (SELECT COUNT(*) FROM mrp.maintenance_orders WHERE status NOT IN ('ENCERRADO','CANCELADO') AND plan_id IS NOT NULL AND due_date < ?) AS overdue,
         (SELECT COUNT(*) FROM mrp.production_orders WHERE status = 'CONCLUIDA' AND finished_at >= ?) AS finished`,
      today, `${today} 00:00:00`,
    ),
    listOpenStops(db),
  ]);
  return {
    now: nowStamp(), today, in_progress: inProgress, due_today: dueToday, late, stopped_machines: stopped, stopped_stations: stations,
    urgent_maintenance: Number(counts?.urgent ?? 0), overdue_preventives: Number(counts?.overdue ?? 0), finished_today: Number(counts?.finished ?? 0),
  };
}
