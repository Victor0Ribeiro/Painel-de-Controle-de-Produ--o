import type { Db } from '../db.ts';
import { all, nowStamp } from './common.ts';
import { notifyPeople, type PushService } from './push.ts';
import { digestMessage, sendNotices, type TaskOutbox } from './task-notify.ts';
import { generateDueTasks } from './task-templates.ts';

/*
 * The tasks' routine without a scheduler (like the preventive maintenance): when someone opens the home page or
 * the task screens, the repeating templates whose date arrived create their tasks, and — from 7 a.m. — each person
 * with a phone signed up gets one summary a day of what is late or due today. Runs at most every few minutes per
 * server; the database keeps it from doing anything twice.
 */

const JOB_INTERVAL_MS = 5 * 60_000;
/** Factory time: the summary waits for the start of the shift. */
export const DIGEST_HOUR = 7;

const lastRun = new WeakMap<Db, number>();

export interface TaskJobsResult { created: number; digests: number }

export async function runTaskJobs(db: Db, push: PushService, now = new Date()): Promise<TaskJobsResult> {
  const outbox: TaskOutbox = [];
  const stamp = nowStamp(now);
  const created = await generateDueTasks(db, stamp.slice(0, 10), outbox);
  await sendNotices(db, push, outbox);
  const digests = await sendDigests(db, push, stamp);
  return { created, digests };
}

/** The throttled run used by the routes; a failure never breaks the screen that triggered it. */
export async function maybeRunTaskJobs(db: Db, push: PushService): Promise<void> {
  const last = lastRun.get(db) ?? 0;
  if (Date.now() - last < JOB_INTERVAL_MS) return;
  lastRun.set(db, Date.now());
  await runTaskJobs(db, push).catch((error: Error) => console.warn('[tarefas] rotina:', error.message));
}

interface DueRow { operator_id: number; id: number; title: string; due_date: string }

async function sendDigests(db: Db, push: PushService, stamp: string): Promise<number> {
  if (!push.send || Number(stamp.slice(11, 13)) < DIGEST_HOUR) return 0;
  const day = stamp.slice(0, 10);
  const rows = await all<DueRow>(
    db,
    `SELECT a.operator_id, t.id, t.title, t.due_date FROM mrp.tasks t JOIN mrp.task_assignees a ON a.task_id = t.id
     WHERE t.status <> 'FEITA' AND t.due_date <= ?
       AND EXISTS (SELECT 1 FROM mrp.push_subscriptions s WHERE s.operator_id = a.operator_id)
       AND NOT EXISTS (SELECT 1 FROM mrp.task_digests d WHERE d.operator_id = a.operator_id AND d.day = ?)
     ORDER BY t.due_date, t.priority, t.id`,
    day, day,
  );
  const byPerson = new Map<number, DueRow[]>();
  for (const row of rows) byPerson.set(row.operator_id, [...(byPerson.get(row.operator_id) ?? []), row]);
  let sent = 0;
  for (const [personId, tasks] of byPerson) {
    const claimed = await all<{ operator_id: number }>(
      db, 'INSERT INTO mrp.task_digests (operator_id, day) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING operator_id', personId, day,
    );
    if (claimed.length === 0) continue;
    const message = digestMessage(tasks.filter((t) => t.due_date < day), tasks.filter((t) => t.due_date === day));
    await notifyPeople(db, push, [personId], message).catch((error: Error) => console.warn('[push] resumo:', error.message));
    sent += 1;
  }
  return sent;
}
