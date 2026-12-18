import type { Db } from '../db.ts';
import { all, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';

/*
 * Personal notes (floating button): each person has their own conversations and nobody else sees them —
 * every query filters by the owner, and someone else's note answers "not found", like one that does not exist.
 */

export interface NoteThread {
  id: number;
  title: string;
  link_path: string | null;
  link_label: string | null;
  pinned: number;
  done_at: string | null;
  created_at: string;
  updated_at: string;
  /** How many messages the conversation has. */
  entries: number;
  last_body: string | null;
}

export interface NoteEntry { id: number; body: string; created_at: string }
export interface NoteThreadDetail extends Omit<NoteThread, 'entries' | 'last_body'> { entries: NoteEntry[] }

const MAX_OPEN_THREADS = 300;
const LIST_LIMIT = 200;
const ENTRY_LIMIT = 500;

const THREAD_SELECT = `
  SELECT t.id, t.title, t.link_path, t.link_label, t.pinned, t.done_at, t.created_at, t.updated_at,
         (SELECT COUNT(*) FROM mrp.note_entries e WHERE e.thread_id = t.id)::int AS entries,
         (SELECT e.body FROM mrp.note_entries e WHERE e.thread_id = t.id ORDER BY e.id DESC LIMIT 1) AS last_body
  FROM mrp.note_threads t`;

export function listThreads(db: Db, ownerId: number, filter: { done?: boolean; q?: string } = {}): Promise<NoteThread[]> {
  const where = ['t.owner_id = ?', filter.done ? 't.done_at IS NOT NULL' : 't.done_at IS NULL'];
  const params: Array<string | number> = [ownerId];
  if (filter.q?.trim()) {
    where.push('(t.title ILIKE ? OR EXISTS (SELECT 1 FROM mrp.note_entries e WHERE e.thread_id = t.id AND e.body ILIKE ?))');
    params.push(`%${filter.q.trim()}%`, `%${filter.q.trim()}%`);
  }
  const order = filter.done ? 't.done_at DESC' : 't.pinned DESC, t.updated_at DESC, t.id DESC';
  return all<NoteThread>(db, `${THREAD_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${LIST_LIMIT}`, ...params);
}

export async function openCount(db: Db, ownerId: number): Promise<number> {
  const row = await one<{ n: number }>(db, 'SELECT COUNT(*)::int AS n FROM mrp.note_threads WHERE owner_id = ? AND done_at IS NULL', ownerId);
  return Number(row?.n ?? 0);
}

async function ownThread(db: Db, ownerId: number, id: number): Promise<void> {
  if (!(await one(db, 'SELECT id FROM mrp.note_threads WHERE id = ? AND owner_id = ?', id, ownerId))) throw notFound('Anotação');
}

export async function getThread(db: Db, ownerId: number, id: number): Promise<NoteThreadDetail> {
  const thread = await one<Omit<NoteThreadDetail, 'entries'>>(
    db, 'SELECT id, title, link_path, link_label, pinned, done_at, created_at, updated_at FROM mrp.note_threads WHERE id = ? AND owner_id = ?', id, ownerId,
  );
  if (!thread) throw notFound('Anotação');
  const entries = await all<NoteEntry>(
    db, `SELECT id, body, created_at FROM mrp.note_entries WHERE thread_id = ? ORDER BY id DESC LIMIT ${ENTRY_LIMIT}`, id,
  );
  return { ...thread, entries: entries.reverse() };
}

export interface NoteThreadInput { title: string; body?: string; linkPath?: string | null; linkLabel?: string | null }

export function createThread(db: Db, ownerId: number, input: NoteThreadInput): Promise<NoteThreadDetail> {
  return tx(db, async (t) => {
    if ((await openCount(t, ownerId)) >= MAX_OPEN_THREADS) {
      throw conflict(`Você já tem ${MAX_OPEN_THREADS} anotações abertas: resolva ou apague algumas antes de criar outra.`);
    }
    const now = nowStamp();
    const link = input.linkPath?.trim() || null;
    const id = await insert(
      t, 'INSERT INTO mrp.note_threads (owner_id, title, link_path, link_label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ownerId, input.title.trim(), link, link ? input.linkLabel?.trim() || null : null, now, now,
    );
    if (input.body?.trim()) await insert(t, 'INSERT INTO mrp.note_entries (thread_id, body, created_at) VALUES (?, ?, ?)', id, input.body.trim(), now);
    return getThread(t, ownerId, id);
  });
}

export function updateThread(db: Db, ownerId: number, id: number, input: { title?: string; pinned?: boolean; done?: boolean }): Promise<NoteThreadDetail> {
  return tx(db, async (t) => {
    await ownThread(t, ownerId, id);
    const now = nowStamp();
    if (input.title !== undefined) await run(t, 'UPDATE mrp.note_threads SET title = ?, updated_at = ? WHERE id = ?', input.title.trim(), now, id);
    if (input.pinned !== undefined) await run(t, 'UPDATE mrp.note_threads SET pinned = ? WHERE id = ?', input.pinned ? 1 : 0, id);
    if (input.done !== undefined) await run(t, 'UPDATE mrp.note_threads SET done_at = ? WHERE id = ?', input.done ? now : null, id);
    return getThread(t, ownerId, id);
  });
}

export function addEntry(db: Db, ownerId: number, threadId: number, body: string): Promise<NoteEntry> {
  return tx(db, async (t) => {
    await ownThread(t, ownerId, threadId);
    const now = nowStamp();
    const id = await insert(t, 'INSERT INTO mrp.note_entries (thread_id, body, created_at) VALUES (?, ?, ?)', threadId, body.trim(), now);
    await run(t, 'UPDATE mrp.note_threads SET updated_at = ? WHERE id = ?', now, threadId);
    return { id, body: body.trim(), created_at: now };
  });
}

export function deleteEntry(db: Db, ownerId: number, threadId: number, entryId: number): Promise<void> {
  return tx(db, async (t) => {
    await ownThread(t, ownerId, threadId);
    if (!(await one(t, 'SELECT id FROM mrp.note_entries WHERE id = ? AND thread_id = ?', entryId, threadId))) throw notFound('Mensagem');
    await run(t, 'DELETE FROM mrp.note_entries WHERE id = ?', entryId);
  });
}

export function deleteThread(db: Db, ownerId: number, id: number): Promise<void> {
  return tx(db, async (t) => {
    await ownThread(t, ownerId, id);
    await run(t, 'DELETE FROM mrp.note_threads WHERE id = ?', id);
  });
}
