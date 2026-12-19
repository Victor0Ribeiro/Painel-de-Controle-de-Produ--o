import type { Db } from '../db.ts';
import { notifyPeople, type PushMessage, type PushService } from './push.ts';
import { TASK_STATUS_LABEL, taskCode, type TaskStatus } from './tasks-types.ts';

/*
 * Phone alerts of tasks. The domain only collects them (an "outbox") while it changes a task; the route sends
 * them after the change is saved, so a rolled-back change never alerts anybody. Who gets what:
 * - assigned to a task → the people added (never whoever assigned them);
 * - a comment → whoever created the task and the people assigned, except the author;
 * - a status change → whoever created the task, unless they changed it themselves;
 * - once a day → each person with tasks late or due today (task-jobs.ts).
 */

export interface TaskNotice { to: number[]; message: PushMessage }
export type TaskOutbox = TaskNotice[];

interface TaskRef { id: number; title: string; due_date?: string | null }

const BODY_MAX = 140;
const shortText = (text: string, max = BODY_MAX): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const dayMonth = (date: string): string => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const others = (ids: Array<number | null>, actorId: number | null): number[] =>
  [...new Set(ids.filter((id): id is number => id !== null && id !== actorId))];

const message = (task: TaskRef, title: string, body: string): PushMessage => ({
  title, body: shortText(body), url: `/tarefas/${task.id}`, tag: `tarefa-${task.id}`,
});

export function assignedNotice(task: TaskRef, personIds: number[], actor: { id: number; name: string } | null): TaskNotice {
  const due = task.due_date ? ` — prazo ${dayMonth(task.due_date)}` : '';
  return {
    to: others(personIds, actor?.id ?? null),
    message: message(task, actor ? `${actor.name} te passou uma tarefa` : 'Nova tarefa para você', `${taskCode(task.id)} · ${task.title}${due}`),
  };
}

export function commentNotice(task: TaskRef, involved: Array<number | null>, actor: { id: number; name: string }, text: string): TaskNotice {
  return { to: others(involved, actor.id), message: message(task, `${actor.name} comentou em ${taskCode(task.id)}`, `${task.title}: ${text}`) };
}

export function statusNotice(
  task: TaskRef, creatorId: number | null, actor: { id: number; name: string }, from: TaskStatus, to: TaskStatus, note?: string,
): TaskNotice {
  return {
    to: others([creatorId], actor.id),
    message: message(
      task, `${taskCode(task.id)}: ${TASK_STATUS_LABEL[from]} → ${TASK_STATUS_LABEL[to]}`,
      `${actor.name} · ${task.title}${note ? ` — ${note}` : ''}`,
    ),
  };
}

const countWord = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The morning summary: what is late and what is due today. */
export function digestMessage(late: TaskRef[], today: TaskRef[]): PushMessage {
  const parts = [late.length ? countWord(late.length, 'atrasada', 'atrasadas') : '', today.length ? `${today.length} para hoje` : ''].filter(Boolean);
  const titles = [...late, ...today].slice(0, 3).map((t) => t.title).join(' · ');
  return {
    title: `Suas tarefas: ${parts.join(' e ')}`,
    body: shortText(titles),
    url: '/tarefas/minhas',
    tag: 'tarefas-do-dia',
  };
}

/** Sends what the change collected. A failure is only logged: the change itself is already saved. */
export async function sendNotices(db: Db, push: PushService, outbox: TaskOutbox): Promise<void> {
  if (!push.send) return;
  for (const notice of outbox) {
    if (notice.to.length === 0) continue;
    await notifyPeople(db, push, notice.to, notice.message).catch((error: Error) => console.warn('[push] tarefa:', error.message));
  }
}
