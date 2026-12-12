import type { Db } from '../db.ts';
import { all, badRequest, notFound, one, run, todayStamp } from './common.ts';
import type { StopReason } from './maintenance-types.ts';

/*
 * Load of each workstation: the standard hours of the steps still open there
 * (pieces left × minutes per piece), and how many working days that is at the
 * workstation's hours per day. Shows where the bottleneck is before promising a date.
 */

export interface CapacityStep {
  operation_id: number;
  order_id: number;
  order_number: string;
  item_code: string;
  item_description: string;
  process_name: string;
  status: string;
  priority: number;
  due_date: string | null;
  remaining: number;
  unit: string;
  std_minutes: number | null;
  hours: number;
}

export interface WorkstationLoad {
  workstation_id: number | null;
  workstation_name: string;
  kind: string | null;
  hours_per_day: number;
  steps: number;
  /** Steps with no standard time: their hours are unknown and not counted. */
  steps_without_time: number;
  hours: number;
  days: number;
  late_steps: number;
  next_due: string | null;
  open_stop: StopReason | null;
  queue: CapacityStep[];
}

const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits;
const DEFAULT_HOURS_PER_DAY = 8;
/** Steps listed per workstation; the totals always count all of them. */
const QUEUE_LIMIT = 50;

interface StepRow extends CapacityStep { workstation_id: number | null }

export async function workstationLoad(db: Db): Promise<WorkstationLoad[]> {
  const today = todayStamp();
  const [stations, steps] = await Promise.all([
    all<{ id: number; name: string; kind: string; hours_per_day: number; open_stop: StopReason | null }>(
      db,
      `SELECT w.id, w.name, w.kind, w.hours_per_day,
              (SELECT s.reason FROM mrp.workstation_stops s WHERE s.workstation_id = w.id AND s.ended_at IS NULL) AS open_stop
       FROM mrp.workstations w WHERE w.active = 1 ORDER BY w.name`,
    ),
    // Pieces left at a step: what the order asks for minus what was already reported there.
    all<StepRow>(
      db,
      `SELECT op.id AS operation_id, op.workstation_id, o.id AS order_id, o.number AS order_number, i.code AS item_code,
              i.description AS item_description, p.name AS process_name, op.status, o.priority, o.due_date, i.unit, op.std_minutes,
              GREATEST(o.quantity - op.qty_done - op.qty_scrap, 0) AS remaining, 0 AS hours
       FROM mrp.order_operations op
       JOIN mrp.production_orders o ON o.id = op.order_id
       JOIN mrp.items i ON i.id = o.item_id
       JOIN mrp.processes p ON p.id = op.process_id
       WHERE op.status <> 'CONCLUIDA' AND o.status NOT IN ('CANCELADA','CONCLUIDA') AND p.code <> 'SEPARACAO'
       ORDER BY o.priority, o.due_date NULLS LAST, o.id, op.seq`,
    ),
  ]);
  const withHours = steps.map((s) => {
    const remaining = Number(s.remaining);
    const minutes = s.std_minutes != null && s.std_minutes > 0 ? Number(s.std_minutes) : null;
    return { ...s, remaining, std_minutes: minutes, hours: minutes === null ? 0 : round((remaining * minutes) / 60) };
  });
  const summarize = (id: number | null, name: string, kind: string | null, hoursPerDay: number, openStop: StopReason | null): WorkstationLoad => {
    const mine = withHours.filter((s) => s.workstation_id === id);
    const hours = round(mine.reduce((sum, s) => sum + s.hours, 0));
    const dues = mine.map((s) => s.due_date).filter((d): d is string => !!d).sort();
    return {
      workstation_id: id, workstation_name: name, kind, hours_per_day: hoursPerDay,
      steps: mine.length, steps_without_time: mine.filter((s) => s.std_minutes === null).length,
      hours, days: round(hours / hoursPerDay, 1), late_steps: mine.filter((s) => s.due_date !== null && s.due_date < today).length,
      next_due: dues[0] ?? null, open_stop: openStop,
      queue: mine.slice(0, QUEUE_LIMIT).map(({ workstation_id: _ws, ...step }) => step),
    };
  };
  const rows = stations.map((w) => summarize(w.id, w.name, w.kind, Number(w.hours_per_day) || DEFAULT_HOURS_PER_DAY, w.open_stop));
  const unassigned = summarize(null, 'Sem posto definido', null, DEFAULT_HOURS_PER_DAY, null);
  if (unassigned.steps > 0) rows.push(unassigned);
  return rows.sort((a, b) => b.days - a.days || b.steps - a.steps || a.workstation_name.localeCompare(b.workstation_name));
}

/** Working hours per day of a workstation (capacity in days). */
export async function setWorkstationHours(db: Db, id: number, hoursPerDay: number): Promise<void> {
  if (!(hoursPerDay > 0 && hoursPerDay <= 24)) throw badRequest('Horas por dia entre 0 e 24.');
  const found = await one(db, 'SELECT id FROM mrp.workstations WHERE id = ?', id);
  if (!found) throw notFound('Posto');
  await run(db, 'UPDATE mrp.workstations SET hours_per_day = ? WHERE id = ?', hoursPerDay, id);
}
