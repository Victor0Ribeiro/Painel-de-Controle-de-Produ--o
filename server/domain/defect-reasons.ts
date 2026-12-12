import type { Db } from '../db.ts';
import { all, badRequest, conflict, insert, notFound, one, run } from './common.ts';

/** Why pieces were scrapped or sent to rework (Medida fora, Solda…); kept by PPCP/Engenharia. */
export interface DefectReason {
  id: number;
  name: string;
  position: number;
  active: number;
}

export interface DefectReasonInput {
  name: string;
  position?: number;
  active?: boolean;
}

export function listDefectReasons(db: Db, includeInactive = false): Promise<DefectReason[]> {
  return all<DefectReason>(
    db,
    `SELECT id, name, position, active FROM mrp.defect_reasons ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY position, name`,
  );
}

async function getReason(db: Db, id: number): Promise<DefectReason> {
  const reason = await one<DefectReason>(db, 'SELECT id, name, position, active FROM mrp.defect_reasons WHERE id = ?', id);
  if (!reason) throw notFound('Motivo');
  return reason;
}

async function assertUniqueName(db: Db, name: string, id: number): Promise<void> {
  const same = await one(db, 'SELECT id FROM mrp.defect_reasons WHERE lower(name) = lower(?) AND id <> ?', name, id);
  if (same) throw conflict(`Já existe o motivo "${name}".`);
}

export async function createDefectReason(db: Db, input: DefectReasonInput): Promise<DefectReason> {
  const name = input.name.trim();
  await assertUniqueName(db, name, 0);
  const last = await one<{ n: number }>(db, 'SELECT COALESCE(MAX(position), 0) AS n FROM mrp.defect_reasons');
  const id = await insert(
    db, 'INSERT INTO mrp.defect_reasons (name, position, active) VALUES (?, ?, ?)',
    name, input.position ?? Number(last?.n ?? 0) + 1, input.active === false ? 0 : 1,
  );
  return getReason(db, id);
}

export async function updateDefectReason(db: Db, id: number, input: DefectReasonInput): Promise<DefectReason> {
  const current = await getReason(db, id);
  const name = input.name.trim();
  await assertUniqueName(db, name, id);
  await run(
    db, 'UPDATE mrp.defect_reasons SET name = ?, position = ?, active = ? WHERE id = ?',
    name, input.position ?? current.position, input.active === false ? 0 : 1, id,
  );
  return getReason(db, id);
}

/** Name of an active reason given in a report; a missing or inactive id is refused. */
export async function activeReasonName(db: Db, id: number | null | undefined, what: 'refugo' | 'retrabalho'): Promise<string | null> {
  if (id == null) return null;
  const reason = await one<DefectReason>(db, 'SELECT id, name, position, active FROM mrp.defect_reasons WHERE id = ?', id);
  if (!reason || !reason.active) throw badRequest(`Motivo de ${what} inválido ou desativado.`);
  return reason.name;
}
