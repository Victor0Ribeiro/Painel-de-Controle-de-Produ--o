import type { Db } from '../db.ts';
import { all, badRequest, one } from './common.ts';
import { hoursBetween, listMaintenance } from './maintenance.ts';
import type { CountRow, MachineRanking, MaintenanceReport } from './maintenance-types.ts';

/*
 * Maintenance indicators for a period: how long tickets take, which machines break the most,
 * causes, costs (outside parts/services and the loss of stopped machines) and technicians.
 * "Opened" counts tickets opened in the period; "closed" and the times use tickets closed in it.
 */

const MAX_MACHINES = 10;
const OLDEST_OPEN = 5;
const round1 = (value: number): number => Math.round(value * 10) / 10;
const average = (values: number[]): number | null => (values.length ? round1(values.reduce((a, b) => a + b, 0) / values.length) : null);

interface ClosedRow {
  opened_at: string;
  started_at: string | null;
  closed_at: string;
  work_start: string | null;
  work_end: string | null;
  downtime_hours: number | null;
  downtime_cost: number | null;
  external_cost: number | null;
}

const groupCount = (db: Db, column: string, from: string, to: string): Promise<CountRow[]> =>
  all<CountRow>(
    db,
    `SELECT ${column} AS key, COUNT(*) AS count FROM mrp.maintenance_orders o LEFT JOIN mrp.sectors s ON s.id = o.sector_id
     WHERE o.opened_at >= ? AND o.opened_at < ? AND o.status <> 'CANCELADO'
     GROUP BY 1 ORDER BY 2 DESC, 1`,
    from, to,
  );

async function machineRanking(db: Db, from: string, to: string, periodHours: number): Promise<MachineRanking[]> {
  const rows = await all<Omit<MachineRanking, 'mtbf_hours'>>(
    db,
    `SELECT m.id AS machine_id, m.code, m.name, s.name AS sector_name,
            COUNT(*) FILTER (WHERE o.type = 'CORRETIVA') AS failures,
            COALESCE(SUM(o.downtime_hours), 0) AS downtime_hours,
            COALESCE(SUM(COALESCE(o.external_cost, 0) + COALESCE(o.downtime_cost, 0)), 0) AS cost
     FROM mrp.maintenance_orders o
     JOIN mrp.machines m ON m.id = o.machine_id
     LEFT JOIN mrp.sectors s ON s.id = m.sector_id
     WHERE o.opened_at >= ? AND o.opened_at < ? AND o.status <> 'CANCELADO'
     GROUP BY m.id, m.code, m.name, s.name
     ORDER BY failures DESC, downtime_hours DESC, cost DESC
     LIMIT ${MAX_MACHINES}`,
    from, to,
  );
  return rows.map((row) => ({
    ...row,
    failures: Number(row.failures),
    downtime_hours: round1(Number(row.downtime_hours)),
    cost: Math.round(Number(row.cost) * 100) / 100,
    mtbf_hours: Number(row.failures) > 0 ? round1(periodHours / Number(row.failures)) : null,
  }));
}

export async function maintenanceReport(db: Db, fromDate: string, toDate: string): Promise<MaintenanceReport> {
  if (toDate < fromDate) throw badRequest('A data final precisa ser depois da inicial.');
  const from = `${fromDate} 00:00:00`;
  const to = `${toDate} 23:59:60`;
  const periodHours = hoursBetween(from, `${toDate} 23:59:59`);

  const [openByStatus, stopped, opened, closedRows, machines, byCause, byType, byUrgency, bySector, technicians, oldest] = await Promise.all([
    all<CountRow>(db, `SELECT status AS key, COUNT(*) AS count FROM mrp.maintenance_orders WHERE status NOT IN ('ENCERRADO','CANCELADO') GROUP BY status ORDER BY 2 DESC`),
    one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM mrp.maintenance_orders WHERE machine_stopped = 1 AND status NOT IN ('ENCERRADO','CANCELADO')`),
    one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM mrp.maintenance_orders WHERE opened_at >= ? AND opened_at < ? AND status <> 'CANCELADO'`, from, to),
    all<ClosedRow>(
      db,
      `SELECT opened_at, started_at, closed_at, work_start, work_end, downtime_hours, downtime_cost, external_cost
       FROM mrp.maintenance_orders WHERE status = 'ENCERRADO' AND closed_at >= ? AND closed_at < ?`,
      from, to,
    ),
    machineRanking(db, from, to, periodHours),
    groupCount(db, 'COALESCE(o.confirmed_cause, o.reported_cause)', from, to),
    groupCount(db, 'o.type', from, to),
    groupCount(db, 'o.urgency', from, to),
    groupCount(db, `COALESCE(s.name, 'Sem setor')`, from, to),
    all<MaintenanceReport['technicians'][number]>(
      db,
      `SELECT p.id AS operator_id, p.name, COUNT(*) AS orders, SUM(w.hours) AS hours
       FROM mrp.maintenance_workers w JOIN mrp.maintenance_orders o ON o.id = w.maintenance_id JOIN mrp.operators p ON p.id = w.operator_id
       WHERE o.closed_at >= ? AND o.closed_at < ? GROUP BY p.id, p.name ORDER BY hours DESC`,
      from, to,
    ),
    listMaintenance(db, { status: 'abertos' }),
  ]);

  const labor = await one<{ hours: number | null }>(
    db,
    `SELECT SUM(w.hours) AS hours FROM mrp.maintenance_workers w JOIN mrp.maintenance_orders o ON o.id = w.maintenance_id
     WHERE o.closed_at >= ? AND o.closed_at < ?`,
    from, to,
  );
  const sum = (pick: (row: ClosedRow) => number | null): number => closedRows.reduce((total, row) => total + (pick(row) ?? 0), 0);
  const openNow = openByStatus.reduce((total, row) => total + Number(row.count), 0);

  return {
    from: fromDate,
    to: toDate,
    open_now: openNow,
    open_by_status: openByStatus.map((row) => ({ ...row, count: Number(row.count) })),
    stopped_now: Number(stopped?.n ?? 0),
    opened: Number(opened?.n ?? 0),
    closed: closedRows.length,
    avg_resolution_hours: average(closedRows.map((row) => hoursBetween(row.opened_at, row.closed_at))),
    avg_first_response_hours: average(closedRows.filter((row) => row.started_at).map((row) => hoursBetween(row.opened_at, row.started_at ?? row.opened_at))),
    avg_repair_hours: average(closedRows.filter((row) => row.work_start && row.work_end).map((row) => hoursBetween(row.work_start ?? '', row.work_end ?? ''))),
    labor_hours: round1(Number(labor?.hours ?? 0)),
    downtime_hours: round1(sum((row) => row.downtime_hours)),
    downtime_cost: Math.round(sum((row) => row.downtime_cost) * 100) / 100,
    external_cost: Math.round(sum((row) => row.external_cost) * 100) / 100,
    machines,
    by_cause: byCause.map((row) => ({ ...row, count: Number(row.count) })),
    by_type: byType.map((row) => ({ ...row, count: Number(row.count) })),
    by_urgency: byUrgency.map((row) => ({ ...row, count: Number(row.count) })),
    by_sector: bySector.map((row) => ({ ...row, count: Number(row.count) })),
    technicians: technicians.map((row) => ({ ...row, orders: Number(row.orders), hours: round1(Number(row.hours)) })),
    oldest_open: [...oldest].sort((a, b) => a.opened_at.localeCompare(b.opened_at)).slice(0, OLDEST_OPEN),
  };
}
