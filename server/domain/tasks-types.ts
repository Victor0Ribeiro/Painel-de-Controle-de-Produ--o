/*
 * Tasks (DevOps-like): shared by the server and the browser. Pure: no database here.
 * Scope → Task → Subtask. Progress always comes from the subtasks, never from a typed percentage.
 */

export const TASK_STATUSES = ['A_FAZER', 'FAZENDO', 'AGUARDANDO', 'FEITA'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { A_FAZER: 'A fazer', FAZENDO: 'Fazendo', AGUARDANDO: 'Aguardando', FEITA: 'Feita' };

/** Who sees a task besides whoever created it and the people assigned to it. */
export const TASK_VISIBILITIES = ['PUBLICA', 'TIME', 'ATRIBUIDOS'] as const;
export type TaskVisibility = (typeof TASK_VISIBILITIES)[number];
export const TASK_VISIBILITY_LABEL: Record<TaskVisibility, string> = { PUBLICA: 'Pública', TIME: 'Só o time', ATRIBUIDOS: 'Só os atribuídos' };
export const TASK_VISIBILITY_HINT: Record<TaskVisibility, string> = {
  PUBLICA: 'Todo mundo vê; só quem foi atribuído trabalha nela.',
  TIME: 'O setor da tarefa e a diretoria (PPCP e TI) veem.',
  ATRIBUIDOS: 'Só quem criou e quem foi atribuído veem.',
};

/** 1 Alta · 2 Normal · 3 Baixa — the same scale as production orders. */
export const TASK_PRIORITIES = [1, 2, 3] as const;

export const TASK_EVENT_KINDS = ['CRIADA', 'EDITADA', 'STATUS', 'ATRIBUIDA', 'SUBTAREFA', 'COMENTARIO'] as const;
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number];

export const taskCode = (id: number): string => `TF-${String(id).padStart(6, '0')}`;

export interface TaskPerson { id: number; name: string }

/** A task as listed on the board and in "my tasks". */
export interface TaskSummary {
  id: number;
  code: string;
  title: string;
  status: TaskStatus;
  priority: number;
  due_date: string | null;
  /** Planned start (timeline); empty means it starts when it was created. */
  start_date: string | null;
  visibility: TaskVisibility;
  sector_id: number | null;
  sector_name: string | null;
  scope_id: number | null;
  scope_title: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  done_at: string | null;
  /** The template it came from (by hand or by its repetition). */
  template_id: number | null;
  items_total: number;
  items_done: number;
  comments: number;
  assignees: TaskPerson[];
}

export interface TaskItem { id: number; body: string; done_at: string | null; done_by_name: string | null }
export interface TaskEvent { id: number; kind: TaskEventKind; message: string; operator_name: string | null; created_at: string }

export interface TaskDetail extends TaskSummary {
  description: string | null;
  link_path: string | null;
  link_label: string | null;
  created_by_name: string | null;
  template_title: string | null;
  items: TaskItem[];
  events: TaskEvent[];
  /** manage: edit, assign, delete. work: change the status and the subtasks. */
  permissions: { manage: boolean; work: boolean };
}

export interface TaskScope {
  id: number;
  title: string;
  description: string | null;
  sector_id: number | null;
  sector_name: string | null;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
  closed_at: string | null;
  tasks_total: number;
  tasks_done: number;
  /** 0–100: average of the tasks' progress (a finished task counts 100, otherwise its subtasks). */
  progress: number;
  can_manage: boolean;
}

export interface TaskScopeDetail extends TaskScope { tasks: TaskSummary[] }

/** What the task form offers to this person. */
export interface TaskMeta {
  canCreate: boolean;
  /** Sectors a task may belong to (a leader: only theirs). */
  sectors: Array<{ id: number; name: string }>;
  /** People who may be assigned (a leader: only their sector). */
  people: Array<{ id: number; name: string; sector_id: number | null }>;
  scopes: Array<{ id: number; title: string }>;
}

/* ---------- templates and repetition ---------- */

/** NAO: a template only; SEMANAL: on the weekdays chosen; MENSAL: on a day of the month (the last one in shorter months). */
export const TASK_REPEATS = ['NAO', 'SEMANAL', 'MENSAL'] as const;
export type TaskRepeat = (typeof TASK_REPEATS)[number];
/** 0 = Sunday … 6 = Saturday, as Date.getDay(). */
export const WEEKDAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'] as const;
export const WORKDAYS = [1, 2, 3, 4, 5];

export interface RepeatRule { repeat: TaskRepeat; weekdays: number[]; monthDay: number | null }

const noon = (date: string): Date => new Date(`${date}T12:00:00Z`);
const iso = (d: Date): string => d.toISOString().slice(0, 10);

export function addDaysIso(date: string, days: number): string {
  const d = noon(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

const MONTHS_AHEAD = 13;

/** First date on or after `from` the rule falls on; null when the rule never repeats. */
export function repeatOnOrAfter(rule: RepeatRule, from: string): string | null {
  if (rule.repeat === 'SEMANAL') {
    if (rule.weekdays.length === 0) return null;
    for (let i = 0; i < 7; i += 1) {
      const day = addDaysIso(from, i);
      if (rule.weekdays.includes(noon(day).getUTCDay())) return day;
    }
    return null;
  }
  if (rule.repeat === 'MENSAL' && rule.monthDay) {
    const start = noon(from);
    for (let k = 0; k < MONTHS_AHEAD; k += 1) {
      const year = start.getUTCFullYear();
      const month = start.getUTCMonth() + k;
      const last = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate();
      const day = iso(new Date(Date.UTC(year, month, Math.min(rule.monthDay, last), 12)));
      if (day >= from) return day;
    }
  }
  return null;
}

/** The next date strictly after `date`. */
export const repeatAfter = (rule: RepeatRule, date: string): string | null => repeatOnOrAfter(rule, addDaysIso(date, 1));

const listPt = (words: string[]): string => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} e ${words[words.length - 1]}`);

/** The rule in words: "Todo dia útil", "Toda seg e qui", "Todo dia 10 do mês". */
export function describeRepeat(rule: RepeatRule): string {
  if (rule.repeat === 'SEMANAL') {
    const days = [...new Set(rule.weekdays)].sort((a, b) => a - b);
    if (days.length === 7) return 'Todo dia';
    if (days.join() === WORKDAYS.join()) return 'Todo dia útil';
    return `Toda ${listPt(days.map((d) => WEEKDAY_SHORT[d]!))}`;
  }
  if (rule.repeat === 'MENSAL' && rule.monthDay) {
    return rule.monthDay >= 29 ? `Todo dia ${rule.monthDay} do mês (ou o último dia)` : `Todo dia ${rule.monthDay} do mês`;
  }
  return 'Não repete';
}

export interface TaskTemplate {
  id: number;
  title: string;
  description: string | null;
  scope_id: number | null;
  scope_title: string | null;
  priority: number;
  /** Due date of each task: this many days after its date; null = no due date. */
  due_days: number | null;
  sector_id: number | null;
  sector_name: string | null;
  visibility: TaskVisibility;
  repeat: TaskRepeat;
  weekdays: number[];
  month_day: number | null;
  /** The next date a task is created (repeating templates). */
  next_run: string | null;
  paused: boolean;
  created_by: number | null;
  created_by_name: string | null;
  updated_at: string;
  assignees: TaskPerson[];
  items: string[];
  /** The newest task made from it. */
  last_task: { id: number; code: string; status: TaskStatus } | null;
  tasks_created: number;
  can_manage: boolean;
}

/** Progress of one task: done = 100, else the share of subtasks ticked. */
export function taskProgress(task: Pick<TaskSummary, 'status' | 'items_total' | 'items_done'>): number {
  if (task.status === 'FEITA') return 100;
  return task.items_total > 0 ? Math.round((task.items_done / task.items_total) * 100) : 0;
}
