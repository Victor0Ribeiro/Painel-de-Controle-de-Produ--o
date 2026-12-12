import type { Db } from '../db.ts';
import { all, nowStamp, todayStamp } from './common.ts';
import type { OeeRow } from './maintenance-types.ts';
import { stopIntervals } from './workstation-stops.ts';

/*
 * OEE per machine in a period, joining maintenance (time stopped), production reports at the
 * machine's workstation (pieces and standard minutes per piece) and quality (good / all pieces).
 *
 *   planned      = working days (Mon–Fri) × machine hours per day, only up to today
 *   downtime     = maintenance stops inside the period, scaled to the working hours of the day,
 *                  plus other stops of the machine's workstation (material, setup…), in real hours
 *   availability = (planned − downtime) / planned
 *   performance  = standard hours of the pieces made / hours it ran     (needs standard times)
 *   quality      = good pieces at first pass / all pieces reported
 */

const HOUR_MS = 3_600_000;
const stampMs = (stamp: string): number => Date.parse(`${stamp.replace(' ', 'T')}Z`);
const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits;
const ratio = (num: number, den: number): number | null => (den > 0 ? round(num / den, 4) : null);

/** Monday–Friday days between two dates (inclusive). */
export function workingDays(from: string, to: string): number {
  let days = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 24 * HOUR_MS) {
    const weekday = new Date(t).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days += 1;
  }
  return days;
}

/** Hours of [start, end] that fall inside [from, to] (stamps 'YYYY-MM-DD HH:MM:SS'). */
export function overlapHours(start: string, end: string, from: string, to: string): number {
  const a = Math.max(stampMs(start), stampMs(from));
  const b = Math.min(stampMs(end), stampMs(to));
  return b > a ? (b - a) / HOUR_MS : 0;
}

interface MachineRow { id: number; code: string; name: string; workstation_id: number | null; workstation_name: string | null; hours_per_day: number }
interface StopRow { machine_id: number; opened_at: string; released_at: string | null; closed_at: string | null; status: string }
interface ProductionRow { workstation_id: number; pieces: number; good: number; standard_hours: number; pieces_without_standard: number }

export async function machineOee(db: Db, from: string, to: string): Promise<OeeRow[]> {
  const today = todayStamp();
  const until = to < today ? to : today;
  const periodStart = `${from} 00:00:00`;
  const periodEnd = until === today ? nowStamp() : `${until} 23:59:59`;
  const [machines, stops, production, stationStops] = await Promise.all([
    all<MachineRow>(
      db,
      `SELECT m.id, m.code, m.name, m.workstation_id, w.name AS workstation_name, m.hours_per_day
       FROM mrp.machines m LEFT JOIN mrp.workstations w ON w.id = m.workstation_id WHERE m.active = 1 ORDER BY m.code`,
    ),
    all<StopRow>(
      db,
      `SELECT machine_id, opened_at, released_at, closed_at, status FROM mrp.maintenance_orders
       WHERE machine_stopped = 1 AND machine_id IS NOT NULL AND opened_at <= ?
         AND (status NOT IN ('ENCERRADO','CANCELADO') OR COALESCE(released_at, closed_at) >= ?)`,
      periodEnd, periodStart,
    ),
    all<ProductionRow>(
      db,
      `SELECT op.workstation_id, SUM(r.good + r.rework + r.scrap) AS pieces, SUM(r.good) AS good,
              SUM((r.good + r.rework + r.scrap) * COALESCE(op.std_minutes, 0)) / 60.0 AS standard_hours,
              SUM(CASE WHEN op.std_minutes IS NULL OR op.std_minutes <= 0 THEN r.good + r.rework + r.scrap ELSE 0 END) AS pieces_without_standard
       FROM mrp.operation_reports r JOIN mrp.order_operations op ON op.id = r.operation_id
       WHERE r.kind = 'PRODUCAO' AND op.workstation_id IS NOT NULL AND r.created_at >= ? AND r.created_at <= ?
       GROUP BY op.workstation_id`,
      periodStart, periodEnd,
    ),
    stopIntervals(db, periodStart, periodEnd),
  ]);
  const days = from <= until ? workingDays(from, until) : 0;
  return machines.map((m) => {
    const planned = days * m.hours_per_day;
    const stoppedCalendar = stops
      .filter((s) => s.machine_id === m.id)
      .reduce((sum, s) => sum + overlapHours(s.opened_at, s.released_at ?? s.closed_at ?? periodEnd, periodStart, periodEnd), 0);
    // A machine stopped for a whole day loses its working hours of that day, not 24 h.
    const maintenanceDowntime = stoppedCalendar * (m.hours_per_day / 24);
    // Station stops are reported during the shift, so they count as real hours.
    const otherStops = m.workstation_id === null ? 0 : stationStops
      .filter((s) => s.workstation_id === m.workstation_id)
      .reduce((sum, s) => sum + overlapHours(s.started_at, s.ended_at ?? periodEnd, periodStart, periodEnd), 0);
    const downtime = Math.min(planned, maintenanceDowntime + otherStops);
    const run = planned - downtime;
    const made = production.find((p) => p.workstation_id === m.workstation_id && m.workstation_id !== null);
    const pieces = Number(made?.pieces ?? 0);
    const good = Number(made?.good ?? 0);
    const standard = Number(made?.standard_hours ?? 0);
    const allStandard = pieces > 0 && Number(made?.pieces_without_standard ?? 0) === 0;
    const availability = ratio(run, planned);
    const performance = allStandard ? ratio(standard, run) : null;
    const quality = ratio(good, pieces);
    const oee = availability !== null && performance !== null && quality !== null ? round(availability * Math.min(performance, 1) * quality, 4) : null;
    return {
      machine_id: m.id, code: m.code, name: m.name, workstation_name: m.workstation_name,
      planned_hours: round(planned), downtime_hours: round(downtime), other_stop_hours: round(Math.min(otherStops, planned)), run_hours: round(run), standard_hours: round(standard),
      pieces, good, availability, performance, quality, oee,
    };
  });
}
