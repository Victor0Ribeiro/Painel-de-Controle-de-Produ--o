import type { Db } from '../db.ts';
import { AppError, all, insert, nowStamp, one, run, tx } from './common.ts';
import { canCreate, forbidden, resolveSector, type TaskViewer } from './tasks-access.ts';
import { listTasks } from './tasks.ts';
import { taskProgress, type TaskScope, type TaskScopeDetail, type TaskSummary } from './tasks-types.ts';

/*
 * Scopes group tasks (e.g. "Inventário anual"). A scope is seen by the management, whoever created it, its sector,
 * and anyone who sees one of its tasks; its progress counts only the tasks the viewer sees.
 * Managing a scope (rename, close, delete) follows the task rule: management, creator, leader of its sector.
 */

interface ScopeRow {
  id: number; title: string; description: string | null; sector_id: number | null; sector_name: string | null;
  created_by: number | null; created_by_name: string | null; created_at: string; closed_at: string | null;
}

const SCOPE_SELECT = `
  SELECT sc.id, sc.title, sc.description, sc.sector_id, s.name AS sector_name, sc.created_by, o.name AS created_by_name,
         sc.created_at, sc.closed_at
  FROM mrp.task_scopes sc
  LEFT JOIN mrp.sectors s ON s.id = sc.sector_id
  LEFT JOIN mrp.operators o ON o.id = sc.created_by`;

const canManageScope = (v: TaskViewer, row: { created_by: number | null; sector_id: number | null }): boolean =>
  v.manager || row.created_by === v.id || (v.ledSectorId !== null && row.sector_id === v.ledSectorId);

const ownsScope = (v: TaskViewer, row: ScopeRow): boolean =>
  canManageScope(v, row) || (row.sector_id !== null && row.sector_id === v.sectorId);

function withProgress(v: TaskViewer, row: ScopeRow, tasks: TaskSummary[]): TaskScope {
  const mine = tasks.filter((t) => t.scope_id === row.id);
  const progress = mine.length ? Math.round(mine.reduce((sum, t) => sum + taskProgress(t), 0) / mine.length) : 0;
  return {
    ...row, tasks_total: mine.length, tasks_done: mine.filter((t) => t.status === 'FEITA').length, progress,
    can_manage: canManageScope(v, row),
  };
}

export async function listScopes(db: Db, v: TaskViewer, filter: { closed?: boolean } = {}): Promise<TaskScope[]> {
  const rows = await all<ScopeRow>(db, `${SCOPE_SELECT} WHERE sc.closed_at IS ${filter.closed ? 'NOT ' : ''}NULL ORDER BY sc.updated_at DESC, sc.id DESC`);
  const tasks = (await listTasks(db, v, { allDone: true })).filter((t) => t.scope_id !== null);
  return rows
    .filter((row) => ownsScope(v, row) || tasks.some((t) => t.scope_id === row.id))
    .map((row) => withProgress(v, row, tasks));
}

export async function getScope(db: Db, v: TaskViewer, id: number): Promise<TaskScopeDetail> {
  const row = await one<ScopeRow>(db, `${SCOPE_SELECT} WHERE sc.id = ?`, id);
  const tasks = row ? await listTasks(db, v, { scopeId: id }) : [];
  if (!row || (!ownsScope(v, row) && tasks.length === 0)) throw new AppError(404, 'Escopo não encontrado.');
  return { ...withProgress(v, row, tasks), tasks };
}

export interface ScopeInput { title?: string; description?: string | null; sectorId?: number | null; closed?: boolean }

export function createScope(db: Db, v: TaskViewer, input: ScopeInput & { title: string }): Promise<TaskScopeDetail> {
  if (!canCreate(v)) throw forbidden('Só líderes de setor, PPCP e TI criam escopos.');
  return tx(db, async (t) => {
    const now = nowStamp();
    const id = await insert(
      t, 'INSERT INTO mrp.task_scopes (title, description, sector_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      input.title.trim(), input.description?.trim() || null, resolveSector(v, input.sectorId), v.id, now, now,
    );
    return getScope(t, v, id);
  });
}

export function updateScope(db: Db, v: TaskViewer, id: number, input: ScopeInput): Promise<TaskScopeDetail> {
  return tx(db, async (t) => {
    const current = await getScope(t, v, id);
    if (!current.can_manage) throw forbidden('Só quem criou o escopo, o líder do setor, PPCP ou TI mudam o escopo.');
    const now = nowStamp();
    await run(
      t, 'UPDATE mrp.task_scopes SET title = ?, description = ?, sector_id = ?, closed_at = ?, updated_at = ? WHERE id = ?',
      input.title?.trim() || current.title,
      input.description === undefined ? current.description : input.description?.trim() || null,
      resolveSector(v, input.sectorId, current.sector_id),
      input.closed === undefined ? current.closed_at : input.closed ? current.closed_at ?? now : null,
      now, id,
    );
    return getScope(t, v, id);
  });
}

/** Deleting a scope keeps its tasks (they just lose the scope). */
export function deleteScope(db: Db, v: TaskViewer, id: number): Promise<void> {
  return tx(db, async (t) => {
    const current = await getScope(t, v, id);
    if (!current.can_manage) throw forbidden('Só quem criou o escopo, o líder do setor, PPCP ou TI apagam o escopo.');
    await run(t, 'DELETE FROM mrp.task_scopes WHERE id = ?', id);
  });
}
