import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { STOP_REASON_LABEL, type StopReason, type WorkstationStop } from './maintenance-types.ts';

/*
 * Stops of a workstation that are not a machine breakdown (those are maintenance tickets):
 * missing material, missing operator, setup… One open stop per workstation; they count as
 * lost time in the OEE of the workstation's machine.
 */

const STOP_SELECT = `
  SELECT s.id, s.workstation_id, w.name AS workstation_name, s.reason, s.notes, s.started_at, s.ended_at,
         ob.name AS opened_by_name, cb.name AS closed_by_name
  FROM mrp.workstation_stops s JOIN mrp.workstations w ON w.id = s.workstation_id
  LEFT JOIN mrp.operators ob ON ob.id = s.opened_by LEFT JOIN mrp.operators cb ON cb.id = s.closed_by`;

export const listOpenStops = (db: Db): Promise<WorkstationStop[]> =>
  all<WorkstationStop>(db, `${STOP_SELECT} WHERE s.ended_at IS NULL ORDER BY s.started_at`);

/** Stops that touched the period (YYYY-MM-DD, inclusive), newest first. */
export const listStops = (db: Db, from: string, to: string): Promise<WorkstationStop[]> =>
  all<WorkstationStop>(
    db,
    `${STOP_SELECT} WHERE s.started_at <= ? AND (s.ended_at IS NULL OR s.ended_at >= ?) ORDER BY s.started_at DESC`,
    `${to} 23:59:59`, `${from} 00:00:00`,
  );

async function getStop(db: Db, id: number): Promise<WorkstationStop> {
  const stop = await one<WorkstationStop>(db, `${STOP_SELECT} WHERE s.id = ?`, id);
  if (!stop) throw notFound('Parada');
  return stop;
}

export interface StopInput {
  workstationId: number;
  reason: StopReason;
  notes?: string | null;
}

export function openStop(db: Db, input: StopInput): Promise<WorkstationStop> {
  return tx(db, async (t) => {
    const station = await one<{ name: string; active: number }>(t, 'SELECT name, active FROM mrp.workstations WHERE id = ?', input.workstationId);
    if (!station) throw notFound('Posto');
    if (!station.active) throw badRequest(`O posto ${station.name} está desativado.`);
    const notes = input.notes?.trim() || null;
    if (input.reason === 'OUTRO' && !notes) throw badRequest('Conte o que aconteceu quando o motivo é "Outro".');
    const open = await one<{ reason: StopReason }>(t, 'SELECT reason FROM mrp.workstation_stops WHERE workstation_id = ? AND ended_at IS NULL', input.workstationId);
    if (open) throw conflict(`${station.name} já está parado (${STOP_REASON_LABEL[open.reason].toLowerCase()}).`);
    const id = await insert(
      t, 'INSERT INTO mrp.workstation_stops (workstation_id, reason, notes, started_at, opened_by) VALUES (?, ?, ?, ?, ?)',
      input.workstationId, input.reason, notes, nowStamp(), currentActor()?.id ?? null,
    );
    return getStop(t, id);
  });
}

export function closeStop(db: Db, id: number): Promise<WorkstationStop> {
  return tx(db, async (t) => {
    const stop = await one<{ ended_at: string | null }>(t, 'SELECT ended_at FROM mrp.workstation_stops WHERE id = ? FOR UPDATE', id);
    if (!stop) throw notFound('Parada');
    if (stop.ended_at) throw conflict('Esta parada já foi encerrada.');
    await run(t, 'UPDATE mrp.workstation_stops SET ended_at = ?, closed_by = ? WHERE id = ?', nowStamp(), currentActor()?.id ?? null, id);
    return getStop(t, id);
  });
}

/** Start/end of each stop of a workstation that touched [periodStart, periodEnd] (open ones end at periodEnd). */
export function stopIntervals(db: Db, periodStart: string, periodEnd: string): Promise<Array<{ workstation_id: number; started_at: string; ended_at: string | null }>> {
  return all(
    db,
    'SELECT workstation_id, started_at, ended_at FROM mrp.workstation_stops WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)',
    periodEnd, periodStart,
  );
}
