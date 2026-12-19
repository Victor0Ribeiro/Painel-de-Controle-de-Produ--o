import type { Db } from '../db.ts';
import { can, type Principal } from '../permissions.ts';
import { AppError, all, badRequest, one, type SqlParam } from './common.ts';

/*
 * Who sees and who changes tasks. The rules, in one place:
 * - Create: the management (PPCP and TI, capability tasks.manage) for any sector; a sector leader only for their sector
 *   and only with people of that sector.
 * - See: a public task, everybody; a team task, the sector and the management; an "assigned only" task, nobody but
 *   whoever created it and the people assigned. The creator and the assignees always see their tasks.
 * - Manage (edit, assign, delete): the management, whoever created it, the leader of its sector.
 * - Work (status, subtasks): who manages it and the people assigned.
 * A task someone cannot see answers "not found", like one that does not exist.
 */

export interface TaskViewer {
  id: number;
  /** Shown in the phone alerts ("Paula comentou…"). */
  name: string;
  /** The sector the person belongs to. */
  sectorId: number | null;
  /** The sector the person leads, if any. */
  ledSectorId: number | null;
  /** PPCP, TI or master. */
  manager: boolean;
}

export const forbidden = (message: string): AppError => new AppError(403, message);

export async function loadViewer(db: Db, user: Principal & { id: number; ledSectorId: number | null }): Promise<TaskViewer> {
  const row = await one<{ sector_id: number | null; name: string }>(db, 'SELECT sector_id, name FROM mrp.operators WHERE id = ?', user.id);
  return { id: user.id, name: row?.name ?? '', sectorId: row?.sector_id ?? null, ledSectorId: user.ledSectorId, manager: can(user, 'tasks.manage') };
}

export const canCreate = (v: TaskViewer): boolean => v.manager || v.ledSectorId !== null;

/** SQL condition "this person sees the task" for the task alias given, with its parameters. */
export function visibleTask(v: TaskViewer, alias = 't'): { sql: string; params: SqlParam[] } {
  return {
    sql: `(${alias}.visibility = 'PUBLICA' OR ${alias}.created_by = ?
      OR EXISTS (SELECT 1 FROM mrp.task_assignees va WHERE va.task_id = ${alias}.id AND va.operator_id = ?)
      OR (${alias}.visibility = 'TIME' AND (? = 1 OR ${alias}.sector_id = ? OR ${alias}.sector_id = ?)))`,
    params: [v.id, v.id, v.manager ? 1 : 0, v.sectorId, v.ledSectorId],
  };
}

export interface TaskAccessRow { id: number; created_by: number | null; sector_id: number | null; status: string; title: string }

export const canManage = (v: TaskViewer, row: { created_by: number | null; sector_id: number | null }): boolean =>
  v.manager || row.created_by === v.id || (v.ledSectorId !== null && row.sector_id === v.ledSectorId);

/** The task if this person sees it (else "not found"), with what they may do with it. */
export async function taskAccess(db: Db, v: TaskViewer, id: number): Promise<{ row: TaskAccessRow; manage: boolean; work: boolean; assigneeIds: number[] }> {
  const visible = visibleTask(v);
  const row = await one<TaskAccessRow>(
    db, `SELECT t.id, t.created_by, t.sector_id, t.status, t.title FROM mrp.tasks t WHERE t.id = ? AND ${visible.sql}`, id, ...visible.params,
  );
  if (!row) throw new AppError(404, 'Tarefa não encontrada.');
  const assigneeIds = (await all<{ operator_id: number }>(db, 'SELECT operator_id FROM mrp.task_assignees WHERE task_id = ?', id)).map((a) => a.operator_id);
  const manage = canManage(v, row);
  return { row, manage, work: manage || assigneeIds.includes(v.id), assigneeIds };
}

/**
 * The sector a new (or edited) task or scope gets: the management chooses any (or none); a leader always gets
 * their own, and asking for another is refused.
 */
export function resolveSector(v: TaskViewer, requested: number | null | undefined, current: number | null = null): number | null {
  if (v.manager) return requested === undefined ? current : requested;
  if (v.ledSectorId === null) return current;
  if (requested !== undefined && requested !== null && requested !== v.ledSectorId) {
    throw forbidden('Como líder, você cria tarefas só para o seu setor.');
  }
  return v.ledSectorId;
}

/** Assignees must be active people; a leader assigns only people of their own sector. */
export async function checkAssignees(db: Db, v: TaskViewer, ids: number[]): Promise<Array<{ id: number; name: string }>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const people = await all<{ id: number; name: string; sector_id: number | null }>(
    db, `SELECT id, name, sector_id FROM mrp.operators WHERE active = 1 AND id IN (${unique.map(() => '?').join(', ')})`, ...unique,
  );
  if (people.length !== unique.length) throw badRequest('Escolha só pessoas ativas para a tarefa.');
  if (!v.manager) {
    const outside = people.filter((p) => p.sector_id !== v.ledSectorId);
    if (outside.length) throw badRequest(`${outside.map((p) => p.name).join(', ')} não é do seu setor: como líder, você atribui só ao seu time.`);
  }
  return people.map(({ id, name }) => ({ id, name }));
}
