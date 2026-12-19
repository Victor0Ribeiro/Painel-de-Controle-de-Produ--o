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
  visibility: TaskVisibility;
  sector_id: number | null;
  sector_name: string | null;
  scope_id: number | null;
  scope_title: string | null;
  created_by: number | null;
  updated_at: string;
  done_at: string | null;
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
  created_at: string;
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

/** Progress of one task: done = 100, else the share of subtasks ticked. */
export function taskProgress(task: Pick<TaskSummary, 'status' | 'items_total' | 'items_done'>): number {
  if (task.status === 'FEITA') return 100;
  return task.items_total > 0 ? Math.round((task.items_done / task.items_total) * 100) : 0;
}
