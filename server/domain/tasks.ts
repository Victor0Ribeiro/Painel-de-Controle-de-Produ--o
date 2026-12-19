import type { Db } from '../db.ts';
import { all, badRequest, insert, nowStamp, one, run, tx, type SqlParam } from './common.ts';
import { assignedNotice, commentNotice, statusNotice, type TaskOutbox } from './task-notify.ts';
import { canCreate, checkAssignees, forbidden, resolveSector, taskAccess, visibleTask, type TaskViewer } from './tasks-access.ts';
import {
  TASK_STATUS_LABEL, taskCode, type TaskDetail, type TaskEvent, type TaskEventKind, type TaskItem, type TaskMeta, type TaskPerson,
  type TaskStatus, type TaskSummary, type TaskVisibility,
} from './tasks-types.ts';

/*
 * Tasks: create, list (board, mine, by scope), detail with subtasks and history, status, subtasks and comments.
 * Who may do what is in tasks-access.ts. Every change leaves a line in the task's history.
 */

const LIST_LIMIT = 500;
const MAX_ITEMS = 100;
/** The board shows finished tasks for this long; a scope shows all of them. */
const RECENT_DONE_DAYS = 30;

const SUMMARY_SELECT = `
  SELECT t.id, t.title, t.status, t.priority, t.due_date, t.start_date, t.visibility, t.sector_id, s.name AS sector_name,
         t.scope_id, sc.title AS scope_title, t.created_by, t.created_at, t.updated_at, t.done_at, t.template_id,
         (SELECT COUNT(*) FROM mrp.task_items i WHERE i.task_id = t.id)::int AS items_total,
         (SELECT COUNT(*) FROM mrp.task_items i WHERE i.task_id = t.id AND i.done_at IS NOT NULL)::int AS items_done,
         (SELECT COUNT(*) FROM mrp.task_events e WHERE e.task_id = t.id AND e.kind = 'COMENTARIO')::int AS comments
  FROM mrp.tasks t
  LEFT JOIN mrp.sectors s ON s.id = t.sector_id
  LEFT JOIN mrp.task_scopes sc ON sc.id = t.scope_id`;

type SummaryRow = Omit<TaskSummary, 'code' | 'assignees'>;

async function withAssignees(db: Db, rows: SummaryRow[]): Promise<TaskSummary[]> {
  if (rows.length === 0) return [];
  const people = await all<{ task_id: number; id: number; name: string }>(
    db,
    `SELECT a.task_id, o.id, o.name FROM mrp.task_assignees a JOIN mrp.operators o ON o.id = a.operator_id
     WHERE a.task_id IN (${rows.map(() => '?').join(', ')}) ORDER BY o.name`,
    ...rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    ...r, code: taskCode(r.id),
    assignees: people.filter((p) => p.task_id === r.id).map(({ id, name }) => ({ id, name })),
  }));
}

export interface TaskFilter {
  scopeId?: number;
  sectorId?: number;
  assigneeId?: number;
  /** Only the tasks assigned to the viewer. */
  mine?: boolean;
  status?: TaskStatus;
  q?: string;
  /** All finished tasks, not only the recent ones. */
  allDone?: boolean;
}

export async function listTasks(db: Db, v: TaskViewer, filter: TaskFilter = {}): Promise<TaskSummary[]> {
  const visible = visibleTask(v);
  const where = [visible.sql];
  const params: SqlParam[] = [...visible.params];
  const add = (sql: string, ...values: SqlParam[]) => { where.push(sql); params.push(...values); };
  if (filter.scopeId) add('t.scope_id = ?', filter.scopeId);
  if (filter.sectorId) add('t.sector_id = ?', filter.sectorId);
  if (filter.status) add('t.status = ?', filter.status);
  const assignee = filter.mine ? v.id : filter.assigneeId;
  if (assignee) add('EXISTS (SELECT 1 FROM mrp.task_assignees fa WHERE fa.task_id = t.id AND fa.operator_id = ?)', assignee);
  if (filter.q?.trim()) {
    const like = `%${filter.q.trim()}%`;
    add('(t.title ILIKE ? OR t.description ILIKE ? OR EXISTS (SELECT 1 FROM mrp.task_items qi WHERE qi.task_id = t.id AND qi.body ILIKE ?))', like, like, like);
  }
  if (!filter.allDone && !filter.scopeId) {
    add("(t.status <> 'FEITA' OR t.done_at >= ?)", nowStamp(new Date(Date.now() - RECENT_DONE_DAYS * 86_400_000)));
  }
  const rows = await all<SummaryRow>(
    db,
    `${SUMMARY_SELECT} WHERE ${where.join(' AND ')}
     ORDER BY t.priority, t.due_date IS NULL, t.due_date, t.updated_at DESC, t.id DESC LIMIT ${LIST_LIMIT}`,
    ...params,
  );
  return withAssignees(db, rows);
}

/** Open tasks assigned to this person (badge on the menu and the home page). */
export async function myOpenCount(db: Db, personId: number): Promise<number> {
  const row = await one<{ n: number }>(
    db,
    `SELECT COUNT(*)::int AS n FROM mrp.tasks t JOIN mrp.task_assignees a ON a.task_id = t.id
     WHERE a.operator_id = ? AND t.status <> 'FEITA'`,
    personId,
  );
  return Number(row?.n ?? 0);
}

export async function getTask(db: Db, v: TaskViewer, id: number): Promise<TaskDetail> {
  const access = await taskAccess(db, v, id);
  const [summary] = await withAssignees(db, await all<SummaryRow>(db, `${SUMMARY_SELECT} WHERE t.id = ?`, id));
  const extra = await one<{ description: string | null; link_path: string | null; link_label: string | null; created_by_name: string | null; template_title: string | null }>(
    db,
    `SELECT t.description, t.link_path, t.link_label, o.name AS created_by_name, tt.title AS template_title
     FROM mrp.tasks t LEFT JOIN mrp.operators o ON o.id = t.created_by LEFT JOIN mrp.task_templates tt ON tt.id = t.template_id WHERE t.id = ?`,
    id,
  );
  const [items, events] = await Promise.all([
    all<TaskItem>(
      db,
      `SELECT i.id, i.body, i.done_at, o.name AS done_by_name FROM mrp.task_items i LEFT JOIN mrp.operators o ON o.id = i.done_by
       WHERE i.task_id = ? ORDER BY i.position, i.id`,
      id,
    ),
    all<TaskEvent>(
      db,
      `SELECT e.id, e.kind, e.message, o.name AS operator_name, e.created_at FROM mrp.task_events e
       LEFT JOIN mrp.operators o ON o.id = e.operator_id WHERE e.task_id = ? ORDER BY e.id`,
      id,
    ),
  ]);
  return { ...summary!, ...extra!, items, events, permissions: { manage: access.manage, work: access.work } };
}

const logTask = (db: Db, taskId: number, kind: TaskEventKind, message: string, operatorId: number | null, now = nowStamp()) =>
  run(db, 'INSERT INTO mrp.task_events (task_id, kind, message, operator_id, created_at) VALUES (?, ?, ?, ?, ?)', taskId, kind, message.slice(0, 2000), operatorId, now);

const touch = (db: Db, taskId: number, now: string) => run(db, 'UPDATE mrp.tasks SET updated_at = ? WHERE id = ?', now, taskId);

export interface TaskInput {
  title: string;
  description?: string | null;
  scopeId?: number | null;
  priority: number;
  dueDate?: string | null;
  startDate?: string | null;
  sectorId?: number | null;
  visibility: TaskVisibility;
  assigneeIds: number[];
  linkPath?: string | null;
  linkLabel?: string | null;
}

/** Scopes a leader may put tasks in: their sector's, their own and the ones without a sector. */
export const SCOPE_FOR_LEADER = '(sector_id IS NULL OR sector_id = ? OR created_by = ?)';

export async function checkScope(db: Db, v: TaskViewer, scopeId: number | null | undefined): Promise<void> {
  if (!scopeId) return;
  const scope = await one<{ closed_at: string | null }>(
    db, `SELECT closed_at FROM mrp.task_scopes WHERE id = ? ${v.manager ? '' : `AND ${SCOPE_FOR_LEADER}`}`, scopeId, ...(v.manager ? [] : [v.ledSectorId, v.id]),
  );
  if (!scope) throw badRequest('Escopo não encontrado.');
  if (scope.closed_at) throw badRequest('Este escopo está encerrado: reabra-o para pôr tarefas nele.');
}

export function checkVisibility(visibility: TaskVisibility, sectorId: number | null): void {
  if (visibility === 'TIME' && sectorId === null) throw badRequest('Escolha o setor: uma tarefa "só do time" precisa de um time.');
}

function checkDates(start: string | null | undefined, due: string | null | undefined): void {
  if (start && due && start > due) throw badRequest('O início não pode ser depois do prazo.');
}

const names = (people: TaskPerson[]) => people.map((p) => p.name).join(', ');

/** A task as it is stored; permissions were checked by whoever calls insertTask. */
export interface NewTask {
  scopeId: number | null;
  title: string;
  description: string | null;
  priority: number;
  dueDate: string | null;
  startDate: string | null;
  sectorId: number | null;
  visibility: TaskVisibility;
  linkPath: string | null;
  linkLabel: string | null;
  templateId?: number | null;
  /** The date of a repeating template this task is for (one task per date). */
  occurrence?: string | null;
  createdBy: number | null;
}

/** Inserts a task with its people and subtasks and the first lines of its history. */
export async function insertTask(t: Db, task: NewTask, people: TaskPerson[], itemBodies: string[], createdMessage: string, actorId: number | null): Promise<number> {
  const now = nowStamp();
  const id = await insert(
    t,
    `INSERT INTO mrp.tasks (scope_id, title, description, priority, due_date, start_date, sector_id, visibility, link_path, link_label,
       template_id, occurrence, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    task.scopeId, task.title, task.description, task.priority, task.dueDate, task.startDate, task.sectorId, task.visibility,
    task.linkPath, task.linkPath ? task.linkLabel : null, task.templateId ?? null, task.occurrence ?? null, task.createdBy, now, now,
  );
  for (const p of people) await run(t, 'INSERT INTO mrp.task_assignees (task_id, operator_id) VALUES (?, ?)', id, p.id);
  const items = itemBodies.map((b) => b.trim()).filter(Boolean).slice(0, MAX_ITEMS);
  for (const [index, body] of items.entries()) {
    await run(t, 'INSERT INTO mrp.task_items (task_id, body, position, created_at) VALUES (?, ?, ?, ?)', id, body, index + 1, now);
  }
  await logTask(t, id, 'CRIADA', createdMessage, actorId, now);
  if (people.length) await logTask(t, id, 'ATRIBUIDA', `Atribuída a ${names(people)}`, actorId, now);
  return id;
}

export function createTask(
  db: Db, v: TaskViewer, input: TaskInput & { items?: string[]; templateId?: number | null }, outbox?: TaskOutbox,
): Promise<TaskDetail> {
  if (!canCreate(v)) throw forbidden('Só líderes de setor, PPCP e TI criam tarefas.');
  return tx(db, async (t) => {
    const sectorId = resolveSector(v, input.sectorId);
    checkVisibility(input.visibility, sectorId);
    checkDates(input.startDate, input.dueDate);
    await checkScope(t, v, input.scopeId);
    const people = await checkAssignees(t, v, input.assigneeIds);
    const templateId = input.templateId
      ? (await one<{ id: number }>(t, 'SELECT id FROM mrp.task_templates WHERE id = ?', input.templateId))?.id ?? null
      : null;
    const id = await insertTask(t, {
      scopeId: input.scopeId ?? null, title: input.title.trim(), description: input.description?.trim() || null, priority: input.priority,
      dueDate: input.dueDate || null, startDate: input.startDate || null, sectorId, visibility: input.visibility,
      linkPath: input.linkPath?.trim() || null, linkLabel: input.linkLabel?.trim() || null, templateId, createdBy: v.id,
    }, people, input.items ?? [], 'Criou a tarefa', v.id);
    outbox?.push(assignedNotice({ id, title: input.title.trim(), due_date: input.dueDate }, people.map((p) => p.id), v));
    return getTask(t, v, id);
  });
}

interface StoredTask {
  title: string; description: string | null; scope_id: number | null; priority: number; due_date: string | null; start_date: string | null;
  sector_id: number | null; visibility: TaskVisibility; link_path: string | null; link_label: string | null;
}

/** Which fields an edit changes, in words for the history. */
function changedFields(before: StoredTask, after: StoredTask): string[] {
  const labels: Array<[keyof StoredTask, string]> = [
    ['title', 'título'], ['description', 'descrição'], ['scope_id', 'escopo'], ['priority', 'prioridade'], ['due_date', 'prazo'], ['start_date', 'início'],
    ['sector_id', 'setor'], ['visibility', 'visibilidade'], ['link_path', 'tela ligada'],
  ];
  return labels.filter(([key]) => (before[key] ?? null) !== (after[key] ?? null)).map(([, label]) => label);
}

export function updateTask(db: Db, v: TaskViewer, id: number, input: TaskInput, outbox?: TaskOutbox): Promise<TaskDetail> {
  return tx(db, async (t) => {
    const access = await taskAccess(t, v, id);
    if (!access.manage) throw forbidden('Só quem criou a tarefa, o líder do setor, PPCP ou TI editam a tarefa.');
    const before = (await one<StoredTask>(
      t, 'SELECT title, description, scope_id, priority, due_date, start_date, sector_id, visibility, link_path, link_label FROM mrp.tasks WHERE id = ?', id,
    ))!;
    const sectorId = resolveSector(v, input.sectorId, before.sector_id);
    checkVisibility(input.visibility, sectorId);
    checkDates(input.startDate, input.dueDate);
    if ((input.scopeId ?? null) !== before.scope_id) await checkScope(t, v, input.scopeId);
    const people = await checkAssignees(t, v, input.assigneeIds);
    const link = input.linkPath === undefined ? before.link_path : input.linkPath?.trim() || null;
    const after: StoredTask = {
      title: input.title.trim(), description: input.description?.trim() || null, scope_id: input.scopeId ?? null, priority: input.priority,
      due_date: input.dueDate || null, start_date: input.startDate || null, sector_id: sectorId, visibility: input.visibility, link_path: link,
      link_label: link ? (input.linkLabel === undefined ? before.link_label : input.linkLabel?.trim() || null) : null,
    };
    const now = nowStamp();
    await run(
      t,
      `UPDATE mrp.tasks SET title = ?, description = ?, scope_id = ?, priority = ?, due_date = ?, start_date = ?, sector_id = ?, visibility = ?,
       link_path = ?, link_label = ?, updated_at = ? WHERE id = ?`,
      after.title, after.description, after.scope_id, after.priority, after.due_date, after.start_date, after.sector_id, after.visibility,
      after.link_path, after.link_label, now, id,
    );
    const changed = changedFields(before, after);
    if (changed.length) await logTask(t, id, 'EDITADA', `Alterou ${changed.join(', ')}`, v.id, now);
    const added = await reassign(t, v, id, access.assigneeIds, people, now);
    if (added.length) outbox?.push(assignedNotice({ id, title: after.title, due_date: after.due_date }, added.map((p) => p.id), v));
    return getTask(t, v, id);
  });
}

/** Applies the new list of people and returns who was added. */
async function reassign(db: Db, v: TaskViewer, id: number, currentIds: number[], people: TaskPerson[], now: string): Promise<TaskPerson[]> {
  const added = people.filter((p) => !currentIds.includes(p.id));
  const removedIds = currentIds.filter((cid) => !people.some((p) => p.id === cid));
  if (!added.length && !removedIds.length) return [];
  const removed = removedIds.length
    ? await all<TaskPerson>(db, `SELECT id, name FROM mrp.operators WHERE id IN (${removedIds.map(() => '?').join(', ')}) ORDER BY name`, ...removedIds)
    : [];
  for (const rid of removedIds) await run(db, 'DELETE FROM mrp.task_assignees WHERE task_id = ? AND operator_id = ?', id, rid);
  for (const p of added) await run(db, 'INSERT INTO mrp.task_assignees (task_id, operator_id) VALUES (?, ?)', id, p.id);
  const parts = [added.length ? `Atribuída a ${names(added)}` : '', removed.length ? `tirou ${names(removed)}` : ''].filter(Boolean);
  await logTask(db, id, 'ATRIBUIDA', parts.join('; '), v.id, now);
  return added;
}

export function setStatus(db: Db, v: TaskViewer, id: number, input: { status: TaskStatus; note?: string }, outbox?: TaskOutbox): Promise<TaskDetail> {
  return tx(db, async (t) => {
    const access = await taskAccess(t, v, id);
    if (!access.work) throw forbidden('Só quem foi atribuído (ou quem gere a tarefa) muda a situação dela.');
    const from = access.row.status as TaskStatus;
    if (from !== input.status) {
      const now = nowStamp();
      await run(t, 'UPDATE mrp.tasks SET status = ?, done_at = ?, updated_at = ? WHERE id = ?', input.status, input.status === 'FEITA' ? now : null, now, id);
      const note = input.note?.trim();
      await logTask(t, id, 'STATUS', `${TASK_STATUS_LABEL[from]} → ${TASK_STATUS_LABEL[input.status]}${note ? ` — ${note}` : ''}`, v.id, now);
      outbox?.push(statusNotice(access.row, access.row.created_by, v, from, input.status, note));
    }
    return getTask(t, v, id);
  });
}

export function deleteTask(db: Db, v: TaskViewer, id: number): Promise<void> {
  return tx(db, async (t) => {
    const access = await taskAccess(t, v, id);
    if (!access.manage) throw forbidden('Só quem criou a tarefa, o líder do setor, PPCP ou TI apagam a tarefa.');
    await run(t, 'DELETE FROM mrp.tasks WHERE id = ?', id);
  });
}

/* ---------- subtasks ---------- */

async function workAccess(db: Db, v: TaskViewer, id: number): Promise<void> {
  const access = await taskAccess(db, v, id);
  if (!access.work) throw forbidden('Só quem foi atribuído (ou quem gere a tarefa) mexe nas subtarefas.');
}

const getItem = async (db: Db, itemId: number): Promise<TaskItem> => (await one<TaskItem>(
  db, 'SELECT i.id, i.body, i.done_at, o.name AS done_by_name FROM mrp.task_items i LEFT JOIN mrp.operators o ON o.id = i.done_by WHERE i.id = ?', itemId,
))!;

async function itemOf(db: Db, taskId: number, itemId: number): Promise<{ body: string; done_at: string | null }> {
  const item = await one<{ body: string; done_at: string | null }>(db, 'SELECT body, done_at FROM mrp.task_items WHERE id = ? AND task_id = ?', itemId, taskId);
  if (!item) throw badRequest('Subtarefa não encontrada nesta tarefa.');
  return item;
}

export function addItem(db: Db, v: TaskViewer, taskId: number, body: string): Promise<TaskItem> {
  return tx(db, async (t) => {
    await workAccess(t, v, taskId);
    const stats = await one<{ n: number; last: number | null }>(t, 'SELECT COUNT(*)::int AS n, MAX(position) AS last FROM mrp.task_items WHERE task_id = ?', taskId);
    if (Number(stats?.n ?? 0) >= MAX_ITEMS) throw badRequest(`Uma tarefa aceita até ${MAX_ITEMS} subtarefas.`);
    const now = nowStamp();
    const id = await insert(t, 'INSERT INTO mrp.task_items (task_id, body, position, created_at) VALUES (?, ?, ?, ?)', taskId, body.trim(), Number(stats?.last ?? 0) + 1, now);
    await logTask(t, taskId, 'SUBTAREFA', `Adicionou: ${body.trim()}`, v.id, now);
    await touch(t, taskId, now);
    return getItem(t, id);
  });
}

export function updateItem(db: Db, v: TaskViewer, taskId: number, itemId: number, input: { body?: string; done?: boolean }): Promise<TaskItem> {
  return tx(db, async (t) => {
    await workAccess(t, v, taskId);
    const item = await itemOf(t, taskId, itemId);
    const now = nowStamp();
    if (input.body !== undefined && input.body.trim() !== item.body) {
      await run(t, 'UPDATE mrp.task_items SET body = ? WHERE id = ?', input.body.trim(), itemId);
      await logTask(t, taskId, 'SUBTAREFA', `Renomeou "${item.body}" para "${input.body.trim()}"`, v.id, now);
    }
    if (input.done !== undefined && input.done !== (item.done_at !== null)) {
      await run(t, 'UPDATE mrp.task_items SET done_at = ?, done_by = ? WHERE id = ?', input.done ? now : null, input.done ? v.id : null, itemId);
      await logTask(t, taskId, 'SUBTAREFA', `${input.done ? 'Concluiu' : 'Reabriu'}: ${input.body?.trim() || item.body}`, v.id, now);
    }
    await touch(t, taskId, now);
    return getItem(t, itemId);
  });
}

export function deleteItem(db: Db, v: TaskViewer, taskId: number, itemId: number): Promise<void> {
  return tx(db, async (t) => {
    await workAccess(t, v, taskId);
    const item = await itemOf(t, taskId, itemId);
    const now = nowStamp();
    await run(t, 'DELETE FROM mrp.task_items WHERE id = ?', itemId);
    await logTask(t, taskId, 'SUBTAREFA', `Apagou: ${item.body}`, v.id, now);
    await touch(t, taskId, now);
  });
}

/** Anyone who sees the task may comment on it. */
export function addComment(db: Db, v: TaskViewer, taskId: number, message: string, outbox?: TaskOutbox): Promise<TaskEvent> {
  return tx(db, async (t) => {
    const access = await taskAccess(t, v, taskId);
    const now = nowStamp();
    await logTask(t, taskId, 'COMENTARIO', message.trim(), v.id, now);
    outbox?.push(commentNotice(access.row, [access.row.created_by, ...access.assigneeIds], v, message.trim()));
    await touch(t, taskId, now);
    return (await one<TaskEvent>(
      t,
      `SELECT e.id, e.kind, e.message, o.name AS operator_name, e.created_at FROM mrp.task_events e
       LEFT JOIN mrp.operators o ON o.id = e.operator_id WHERE e.task_id = ? ORDER BY e.id DESC LIMIT 1`,
      taskId,
    ))!;
  });
}

/* ---------- form options ---------- */

export async function taskMeta(db: Db, v: TaskViewer): Promise<TaskMeta> {
  const allowed = canCreate(v);
  const sectorFilter = v.manager ? '' : 'WHERE id = ?';
  const sectorParams = v.manager ? [] : [v.ledSectorId];
  const [sectors, people, scopes] = await Promise.all([
    allowed ? all<{ id: number; name: string }>(db, `SELECT id, name FROM mrp.sectors ${sectorFilter} ORDER BY name`, ...sectorParams) : [],
    allowed
      ? all<{ id: number; name: string; sector_id: number | null }>(
        db, `SELECT id, name, sector_id FROM mrp.operators WHERE active = 1 AND is_master = 0 ${v.manager ? '' : 'AND sector_id = ?'} ORDER BY name`, ...sectorParams,
      )
      : [],
    allowed
      ? all<{ id: number; title: string }>(
        db, `SELECT id, title FROM mrp.task_scopes WHERE closed_at IS NULL ${v.manager ? '' : `AND ${SCOPE_FOR_LEADER}`} ORDER BY title`,
        ...(v.manager ? [] : [v.ledSectorId, v.id]),
      )
      : [],
  ]);
  return { canCreate: allowed, sectors, people, scopes };
}
