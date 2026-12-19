import type { Db } from '../db.ts';
import { AppError, all, badRequest, insert, nowStamp, one, run, todayStamp, tx, type SqlParam } from './common.ts';
import { assignedNotice, type TaskOutbox } from './task-notify.ts';
import { canCreate, canManage, checkAssignees, forbidden, resolveSector, type TaskViewer } from './tasks-access.ts';
import { checkScope, checkVisibility, createTask, insertTask } from './tasks.ts';
import {
  addDaysIso, describeRepeat, repeatAfter, repeatOnOrAfter, taskCode, type RepeatRule, type TaskDetail, type TaskPerson, type TaskRepeat,
  type TaskStatus, type TaskTemplate, type TaskVisibility,
} from './tasks-types.ts';

/*
 * Task templates: a mould (title, sector, people, subtasks) to create the same task again with one tap, and,
 * when it repeats, created by the system on each date. Who manages them follows the tasks' rules
 * (tasks-access.ts). A repeating template never piles up: while its previous task is not done, the date passes
 * without a new task (the open one is already late, and shows so).
 */

const MAX_ITEMS = 100;

export interface TemplateInput {
  title: string;
  description?: string | null;
  scopeId?: number | null;
  priority: number;
  dueDays?: number | null;
  sectorId?: number | null;
  visibility: TaskVisibility;
  assigneeIds: number[];
  items?: string[];
  repeat: TaskRepeat;
  weekdays?: number[];
  monthDay?: number | null;
  /** First date it may create a task (default today). */
  startsOn?: string | null;
  paused?: boolean;
}

interface TemplateRow {
  id: number; title: string; description: string | null; scope_id: number | null; scope_title: string | null; priority: number;
  due_days: number | null; sector_id: number | null; sector_name: string | null; visibility: TaskVisibility; repeat: TaskRepeat;
  weekdays: string | null; month_day: number | null; next_run: string | null; paused: number; created_by: number | null;
  created_by_name: string | null; updated_at: string; tasks_created: number;
}

const SELECT = `
  SELECT tt.id, tt.title, tt.description, tt.scope_id, sc.title AS scope_title, tt.priority, tt.due_days, tt.sector_id,
         s.name AS sector_name, tt.visibility, tt.repeat, tt.weekdays, tt.month_day, tt.next_run, tt.paused, tt.created_by,
         o.name AS created_by_name, tt.updated_at,
         (SELECT COUNT(*) FROM mrp.tasks x WHERE x.template_id = tt.id)::int AS tasks_created
  FROM mrp.task_templates tt
  LEFT JOIN mrp.task_scopes sc ON sc.id = tt.scope_id
  LEFT JOIN mrp.sectors s ON s.id = tt.sector_id
  LEFT JOIN mrp.operators o ON o.id = tt.created_by`;

/** The management sees all; a leader their sector's, their own and those without a sector; anyone else only their own. */
function visibleTemplate(v: TaskViewer): { sql: string; params: SqlParam[] } {
  if (v.manager) return { sql: 'TRUE', params: [] };
  if (v.ledSectorId !== null) return { sql: '(tt.sector_id IS NULL OR tt.sector_id = ? OR tt.created_by = ?)', params: [v.ledSectorId, v.id] };
  return { sql: 'tt.created_by = ?', params: [v.id] };
}

const parseWeekdays = (text: string | null): number[] => (text ? text.split(',').map(Number) : []);
const ruleOf = (row: { repeat: TaskRepeat; weekdays: string | null; month_day: number | null }): RepeatRule =>
  ({ repeat: row.repeat, weekdays: parseWeekdays(row.weekdays), monthDay: row.month_day });

async function hydrate(db: Db, v: TaskViewer, rows: TemplateRow[]): Promise<TaskTemplate[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(', ');
  const [people, items, last] = await Promise.all([
    all<{ template_id: number; id: number; name: string }>(
      db, `SELECT a.template_id, o.id, o.name FROM mrp.task_template_assignees a JOIN mrp.operators o ON o.id = a.operator_id
           WHERE a.template_id IN (${marks}) ORDER BY o.name`, ...ids,
    ),
    all<{ template_id: number; body: string }>(db, `SELECT template_id, body FROM mrp.task_template_items WHERE template_id IN (${marks}) ORDER BY position, id`, ...ids),
    all<{ template_id: number; id: number; status: TaskStatus }>(
      db, `SELECT DISTINCT ON (template_id) template_id, id, status FROM mrp.tasks WHERE template_id IN (${marks}) ORDER BY template_id, id DESC`, ...ids,
    ),
  ]);
  return rows.map((r) => {
    const latest = last.find((l) => l.template_id === r.id);
    return {
      ...r,
      weekdays: parseWeekdays(r.weekdays),
      paused: r.paused === 1,
      assignees: people.filter((p) => p.template_id === r.id).map(({ id, name }) => ({ id, name })),
      items: items.filter((i) => i.template_id === r.id).map((i) => i.body),
      last_task: latest ? { id: latest.id, code: taskCode(latest.id), status: latest.status } : null,
      can_manage: canManage(v, r),
    };
  });
}

export async function listTemplates(db: Db, v: TaskViewer): Promise<TaskTemplate[]> {
  const visible = visibleTemplate(v);
  const rows = await all<TemplateRow>(db, `${SELECT} WHERE ${visible.sql} ORDER BY tt.repeat = 'NAO', lower(tt.title)`, ...visible.params);
  return hydrate(db, v, rows);
}

export async function getTemplate(db: Db, v: TaskViewer, id: number): Promise<TaskTemplate> {
  const visible = visibleTemplate(v);
  const row = await one<TemplateRow>(db, `${SELECT} WHERE tt.id = ? AND ${visible.sql}`, id, ...visible.params);
  if (!row) throw new AppError(404, 'Modelo não encontrado.');
  return (await hydrate(db, v, [row]))[0]!;
}

/** The repetition as stored, and the first date it creates a task. */
function scheduleOf(input: TemplateInput, today: string): { weekdays: string | null; monthDay: number | null; nextRun: string | null } {
  if (input.repeat === 'NAO') return { weekdays: null, monthDay: null, nextRun: null };
  const weekdays = [...new Set(input.weekdays ?? [])].sort((a, b) => a - b);
  if (input.repeat === 'SEMANAL' && weekdays.length === 0) throw badRequest('Escolha em que dias da semana a tarefa se repete.');
  if (input.repeat === 'MENSAL' && !input.monthDay) throw badRequest('Escolha o dia do mês em que a tarefa se repete.');
  const rule: RepeatRule = { repeat: input.repeat, weekdays, monthDay: input.monthDay ?? null };
  const from = input.startsOn && input.startsOn > today ? input.startsOn : today;
  return {
    weekdays: input.repeat === 'SEMANAL' ? weekdays.join(',') : null,
    monthDay: input.repeat === 'MENSAL' ? input.monthDay ?? null : null,
    nextRun: repeatOnOrAfter(rule, from),
  };
}

async function saveChildren(t: Db, id: number, people: TaskPerson[], items: string[]): Promise<void> {
  await run(t, 'DELETE FROM mrp.task_template_assignees WHERE template_id = ?', id);
  await run(t, 'DELETE FROM mrp.task_template_items WHERE template_id = ?', id);
  for (const p of people) await run(t, 'INSERT INTO mrp.task_template_assignees (template_id, operator_id) VALUES (?, ?)', id, p.id);
  const bodies = items.map((b) => b.trim()).filter(Boolean).slice(0, MAX_ITEMS);
  for (const [index, body] of bodies.entries()) {
    await run(t, 'INSERT INTO mrp.task_template_items (template_id, body, position) VALUES (?, ?, ?)', id, body, index + 1);
  }
}

export function createTemplate(db: Db, v: TaskViewer, input: TemplateInput): Promise<TaskTemplate> {
  if (!canCreate(v)) throw forbidden('Só líderes de setor, PPCP e TI criam modelos de tarefa.');
  return tx(db, async (t) => {
    const sectorId = resolveSector(v, input.sectorId);
    checkVisibility(input.visibility, sectorId);
    await checkScope(t, v, input.scopeId);
    const people = await checkAssignees(t, v, input.assigneeIds);
    const schedule = scheduleOf(input, todayStamp());
    const now = nowStamp();
    const id = await insert(
      t,
      `INSERT INTO mrp.task_templates (title, description, scope_id, priority, due_days, sector_id, visibility, repeat, weekdays, month_day,
         next_run, paused, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.title.trim(), input.description?.trim() || null, input.scopeId ?? null, input.priority, input.dueDays ?? null, sectorId,
      input.visibility, input.repeat, schedule.weekdays, schedule.monthDay, schedule.nextRun, input.paused ? 1 : 0, v.id, now, now,
    );
    await saveChildren(t, id, people, input.items ?? []);
    return getTemplate(t, v, id);
  });
}

async function manageable(db: Db, v: TaskViewer, id: number): Promise<TaskTemplate> {
  const template = await getTemplate(db, v, id);
  if (!template.can_manage) throw forbidden('Só quem criou o modelo, o líder do setor, PPCP ou TI mexem nele.');
  return template;
}

export function updateTemplate(db: Db, v: TaskViewer, id: number, input: TemplateInput): Promise<TaskTemplate> {
  return tx(db, async (t) => {
    const before = await manageable(t, v, id);
    const sectorId = resolveSector(v, input.sectorId, before.sector_id);
    checkVisibility(input.visibility, sectorId);
    if ((input.scopeId ?? null) !== before.scope_id) await checkScope(t, v, input.scopeId);
    const people = await checkAssignees(t, v, input.assigneeIds);
    const schedule = scheduleOf(input, todayStamp());
    await run(
      t,
      `UPDATE mrp.task_templates SET title = ?, description = ?, scope_id = ?, priority = ?, due_days = ?, sector_id = ?, visibility = ?,
         repeat = ?, weekdays = ?, month_day = ?, next_run = ?, paused = ?, updated_at = ? WHERE id = ?`,
      input.title.trim(), input.description?.trim() || null, input.scopeId ?? null, input.priority, input.dueDays ?? null, sectorId,
      input.visibility, input.repeat, schedule.weekdays, schedule.monthDay, schedule.nextRun, input.paused ? 1 : 0, nowStamp(), id,
    );
    await saveChildren(t, id, people, input.items ?? []);
    return getTemplate(t, v, id);
  });
}

/** Tasks already made from it stay, without the link to the template. */
export function deleteTemplate(db: Db, v: TaskViewer, id: number): Promise<void> {
  return tx(db, async (t) => {
    await manageable(t, v, id);
    await run(t, 'DELETE FROM mrp.task_templates WHERE id = ?', id);
  });
}

/** "Create now": a task from the template, by this person and with their permissions, due as the template says. */
export async function runTemplate(db: Db, v: TaskViewer, id: number, outbox?: TaskOutbox): Promise<TaskDetail> {
  const template = await getTemplate(db, v, id);
  const today = todayStamp();
  return createTask(db, v, {
    title: template.title, description: template.description, scopeId: template.scope_id, priority: template.priority,
    dueDate: template.due_days === null ? null : addDaysIso(today, template.due_days), sectorId: template.sector_id,
    visibility: template.visibility, assigneeIds: template.assignees.map((a) => a.id), items: template.items, templateId: id,
  }, outbox);
}

/* ---------- repetition ---------- */

interface DueTemplate {
  id: number; title: string; description: string | null; scope_id: number | null; priority: number; due_days: number | null;
  sector_id: number | null; visibility: TaskVisibility; repeat: TaskRepeat; weekdays: string | null; month_day: number | null;
  next_run: string; created_by: number | null;
}

const isUniqueViolation = (error: unknown): boolean => (error as { code?: string })?.code === '23505';

/** The last date of the rule on or before `today`, starting at the stored next date (days nobody opened the app). */
function latestOccurrence(rule: RepeatRule, nextRun: string, today: string): string {
  let occurrence = nextRun;
  for (let next = repeatAfter(rule, occurrence); next && next <= today; next = repeatAfter(rule, occurrence)) occurrence = next;
  return occurrence;
}

/**
 * Creates the tasks of repeating templates whose date arrived. Runs when task screens and the home page load
 * (task-jobs.ts); the row lock and the unique (template, date) index keep two requests from doing it twice.
 * Returns how many tasks were created.
 */
export async function generateDueTasks(db: Db, today = todayStamp(), outbox?: TaskOutbox): Promise<number> {
  const due = await all<{ id: number }>(
    db, "SELECT id FROM mrp.task_templates WHERE repeat <> 'NAO' AND paused = 0 AND next_run <= ?", today,
  );
  let created = 0;
  for (const { id } of due) {
    try {
      if (await tx(db, (t) => createOccurrence(t, id, today, outbox))) created += 1;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  return created;
}

async function createOccurrence(t: Db, templateId: number, today: string, outbox?: TaskOutbox): Promise<boolean> {
  const tpl = await one<DueTemplate>(
    t,
    `SELECT id, title, description, scope_id, priority, due_days, sector_id, visibility, repeat, weekdays, month_day, next_run, created_by
     FROM mrp.task_templates WHERE id = ? AND repeat <> 'NAO' AND paused = 0 FOR UPDATE`,
    templateId,
  );
  if (!tpl || tpl.next_run > today) return false;
  const rule = ruleOf(tpl);
  const occurrence = latestOccurrence(rule, tpl.next_run, today);
  await run(t, 'UPDATE mrp.task_templates SET next_run = ? WHERE id = ?', repeatAfter(rule, today) ?? addDaysIso(today, 1), tpl.id);
  const open = await one<{ id: number }>(t, "SELECT id FROM mrp.tasks WHERE template_id = ? AND status <> 'FEITA' LIMIT 1", tpl.id);
  if (open) return false;
  const people = await all<TaskPerson>(
    t,
    `SELECT o.id, o.name FROM mrp.task_template_assignees a JOIN mrp.operators o ON o.id = a.operator_id
     WHERE a.template_id = ? AND o.active = 1 ORDER BY o.name`,
    tpl.id,
  );
  const items = (await all<{ body: string }>(t, 'SELECT body FROM mrp.task_template_items WHERE template_id = ? ORDER BY position, id', tpl.id)).map((i) => i.body);
  const dueDate = tpl.due_days === null ? null : addDaysIso(occurrence, tpl.due_days);
  const id = await insertTask(t, {
    scopeId: tpl.scope_id, title: tpl.title, description: tpl.description, priority: tpl.priority, dueDate, startDate: occurrence,
    sectorId: tpl.sector_id, visibility: tpl.visibility, linkPath: null, linkLabel: null, templateId: tpl.id, occurrence,
    createdBy: tpl.created_by,
  }, people, items, `Criada pela repetição do modelo "${tpl.title}" (${describeRepeat(rule).toLowerCase()})`, null);
  outbox?.push(assignedNotice({ id, title: tpl.title, due_date: dueDate }, people.map((p) => p.id), null));
  return true;
}
