import { randomUUID } from 'node:crypto';
import type { Db } from '../db.ts';
import { isStoragePathUnder, type FileStorage, type UploadTarget } from '../storage.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { DRAWING_FILE_TYPES, MAX_DRAWING_BYTES } from './drawings.ts';

/*
 * Personal notes (floating button): each person has their own conversations and nobody else sees them —
 * every query filters by the owner, and someone else's note answers "not found", like one that does not exist.
 * A note may carry a checklist, and a message may carry one file (photo or PDF) kept in the file storage.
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
  checklist_total: number;
  checklist_done: number;
  attachments: number;
}

export interface NoteAttachment { id: number; file_name: string; content_type: string; size_bytes: number }
export interface NoteEntry { id: number; body: string; created_at: string; attachment: NoteAttachment | null }
export interface NoteChecklistItem { id: number; body: string; done_at: string | null }
export interface NoteThreadDetail extends Omit<NoteThread, 'entries' | 'last_body' | 'checklist_total' | 'checklist_done' | 'attachments'> {
  entries: NoteEntry[];
  checklist: NoteChecklistItem[];
}

const MAX_OPEN_THREADS = 300;
const LIST_LIMIT = 200;
const ENTRY_LIMIT = 500;
const MAX_CHECKLIST_ITEMS = 100;
const MAX_ATTACHMENTS = 50;
/** Same kinds and size as item drawings: the storage bucket only takes these. */
export const NOTE_FILE_TYPES = DRAWING_FILE_TYPES;
export const MAX_NOTE_FILE_BYTES = MAX_DRAWING_BYTES;

const THREAD_SELECT = `
  SELECT t.id, t.title, t.link_path, t.link_label, t.pinned, t.done_at, t.created_at, t.updated_at,
         (SELECT COUNT(*) FROM mrp.note_entries e WHERE e.thread_id = t.id)::int AS entries,
         (SELECT e.body FROM mrp.note_entries e WHERE e.thread_id = t.id ORDER BY e.id DESC LIMIT 1) AS last_body,
         (SELECT COUNT(*) FROM mrp.note_checklist_items c WHERE c.thread_id = t.id)::int AS checklist_total,
         (SELECT COUNT(*) FROM mrp.note_checklist_items c WHERE c.thread_id = t.id AND c.done_at IS NOT NULL)::int AS checklist_done,
         (SELECT COUNT(*) FROM mrp.note_attachments a JOIN mrp.note_entries e ON e.id = a.entry_id WHERE e.thread_id = t.id)::int AS attachments
  FROM mrp.note_threads t`;

export function listThreads(db: Db, ownerId: number, filter: { done?: boolean; q?: string } = {}): Promise<NoteThread[]> {
  const where = ['t.owner_id = ?', filter.done ? 't.done_at IS NOT NULL' : 't.done_at IS NULL'];
  const params: Array<string | number> = [ownerId];
  if (filter.q?.trim()) {
    const like = `%${filter.q.trim()}%`;
    where.push(`(t.title ILIKE ? OR EXISTS (SELECT 1 FROM mrp.note_entries e WHERE e.thread_id = t.id AND e.body ILIKE ?)
      OR EXISTS (SELECT 1 FROM mrp.note_checklist_items c WHERE c.thread_id = t.id AND c.body ILIKE ?))`);
    params.push(like, like, like);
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

const touch = (db: Db, threadId: number, now: string) => run(db, 'UPDATE mrp.note_threads SET updated_at = ? WHERE id = ?', now, threadId);

interface EntryRow { id: number; body: string; created_at: string; att_id: number | null; file_name: string | null; content_type: string | null; size_bytes: number | null }

const toEntry = (r: EntryRow): NoteEntry => ({
  id: r.id, body: r.body, created_at: r.created_at,
  attachment: r.att_id === null ? null : { id: r.att_id, file_name: r.file_name ?? '', content_type: r.content_type ?? '', size_bytes: Number(r.size_bytes) },
});

const ENTRY_SELECT = `SELECT e.id, e.body, e.created_at, a.id AS att_id, a.file_name, a.content_type, a.size_bytes
  FROM mrp.note_entries e LEFT JOIN mrp.note_attachments a ON a.entry_id = e.id`;

export async function getThread(db: Db, ownerId: number, id: number): Promise<NoteThreadDetail> {
  const thread = await one<Omit<NoteThreadDetail, 'entries' | 'checklist'>>(
    db, 'SELECT id, title, link_path, link_label, pinned, done_at, created_at, updated_at FROM mrp.note_threads WHERE id = ? AND owner_id = ?', id, ownerId,
  );
  if (!thread) throw notFound('Anotação');
  const [entries, checklist] = await Promise.all([
    all<EntryRow>(db, `${ENTRY_SELECT} WHERE e.thread_id = ? ORDER BY e.id DESC LIMIT ${ENTRY_LIMIT}`, id),
    all<NoteChecklistItem>(db, 'SELECT id, body, done_at FROM mrp.note_checklist_items WHERE thread_id = ? ORDER BY position, id', id),
  ]);
  return { ...thread, entries: entries.reverse().map(toEntry), checklist };
}

export interface NoteThreadInput { title: string; body?: string; linkPath?: string | null; linkLabel?: string | null; checklist?: string[] }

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
    const items = (input.checklist ?? []).map((b) => b.trim()).filter(Boolean);
    for (const [position, body] of items.entries()) {
      await insert(t, 'INSERT INTO mrp.note_checklist_items (thread_id, body, position, created_at) VALUES (?, ?, ?, ?)', id, body, position + 1, now);
    }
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
    await touch(t, threadId, now);
    return { id, body: body.trim(), created_at: now, attachment: null };
  });
}

/** Deleting a message also forgets its attachment (the stored file stays, unreachable, like replaced drawings). */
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

/* ---------- checklist ---------- */

async function ownItem(db: Db, ownerId: number, threadId: number, itemId: number): Promise<void> {
  await ownThread(db, ownerId, threadId);
  if (!(await one(db, 'SELECT id FROM mrp.note_checklist_items WHERE id = ? AND thread_id = ?', itemId, threadId))) throw notFound('Item do checklist');
}

const getItem = async (db: Db, itemId: number): Promise<NoteChecklistItem> =>
  (await one<NoteChecklistItem>(db, 'SELECT id, body, done_at FROM mrp.note_checklist_items WHERE id = ?', itemId))!;

export function addChecklistItem(db: Db, ownerId: number, threadId: number, body: string): Promise<NoteChecklistItem> {
  return tx(db, async (t) => {
    await ownThread(t, ownerId, threadId);
    const stats = await one<{ n: number; last: number | null }>(
      t, 'SELECT COUNT(*)::int AS n, MAX(position) AS last FROM mrp.note_checklist_items WHERE thread_id = ?', threadId,
    );
    if (Number(stats?.n ?? 0) >= MAX_CHECKLIST_ITEMS) throw badRequest(`O checklist aceita até ${MAX_CHECKLIST_ITEMS} itens.`);
    const now = nowStamp();
    const id = await insert(
      t, 'INSERT INTO mrp.note_checklist_items (thread_id, body, position, created_at) VALUES (?, ?, ?, ?)',
      threadId, body.trim(), Number(stats?.last ?? 0) + 1, now,
    );
    await touch(t, threadId, now);
    return getItem(t, id);
  });
}

export function updateChecklistItem(
  db: Db, ownerId: number, threadId: number, itemId: number, input: { body?: string; done?: boolean },
): Promise<NoteChecklistItem> {
  return tx(db, async (t) => {
    await ownItem(t, ownerId, threadId, itemId);
    const now = nowStamp();
    if (input.body !== undefined) await run(t, 'UPDATE mrp.note_checklist_items SET body = ? WHERE id = ?', input.body.trim(), itemId);
    if (input.done !== undefined) await run(t, 'UPDATE mrp.note_checklist_items SET done_at = ? WHERE id = ?', input.done ? now : null, itemId);
    await touch(t, threadId, now);
    return getItem(t, itemId);
  });
}

export function deleteChecklistItem(db: Db, ownerId: number, threadId: number, itemId: number): Promise<void> {
  return tx(db, async (t) => {
    await ownItem(t, ownerId, threadId, itemId);
    await run(t, 'DELETE FROM mrp.note_checklist_items WHERE id = ?', itemId);
  });
}

/* ---------- attachments ---------- */

const tooBig = () => badRequest(`O arquivo precisa ter até ${MAX_NOTE_FILE_BYTES / 1024 / 1024} MB.`);

async function checkAttachmentRoom(db: Db, ownerId: number, threadId: number): Promise<void> {
  await ownThread(db, ownerId, threadId);
  const row = await one<{ n: number }>(
    db, 'SELECT COUNT(*)::int AS n FROM mrp.note_attachments a JOIN mrp.note_entries e ON e.id = a.entry_id WHERE e.thread_id = ?', threadId,
  );
  if (Number(row?.n ?? 0) >= MAX_ATTACHMENTS) throw badRequest(`Cada anotação aceita até ${MAX_ATTACHMENTS} anexos.`);
}

export async function requestAttachmentUpload(
  db: Db, storage: FileStorage, ownerId: number, threadId: number, input: { contentType: string; size: number },
): Promise<{ path: string; upload: UploadTarget }> {
  await checkAttachmentRoom(db, ownerId, threadId);
  const ext = NOTE_FILE_TYPES[input.contentType];
  if (!ext) throw badRequest('Anexe uma foto (JPG, PNG ou WEBP) ou um PDF.');
  if (input.size > MAX_NOTE_FILE_BYTES) throw tooBig();
  const path = `notes/${threadId}/${randomUUID()}.${ext}`;
  return { path, upload: await storage.createUpload(path, input.contentType) };
}

export async function addAttachment(
  db: Db, storage: FileStorage, ownerId: number, threadId: number, input: { path: string; fileName: string; body?: string },
): Promise<NoteEntry> {
  await checkAttachmentRoom(db, ownerId, threadId);
  const ext = input.path.split('.').pop() ?? '';
  const contentType = Object.entries(NOTE_FILE_TYPES).find(([, e]) => e === ext)?.[0];
  if (!isStoragePathUnder(input.path, `notes/${threadId}/`) || !contentType) throw badRequest('Arquivo inválido para esta anotação.');
  const size = await storage.sizeOf(input.path);
  if (size === null || size <= 0) throw badRequest('O arquivo não chegou ao armazenamento. Envie de novo.');
  if (size > MAX_NOTE_FILE_BYTES) throw tooBig();
  const fileName = input.fileName.trim().slice(0, 200) || `anexo.${ext}`;
  return tx(db, async (t) => {
    const now = nowStamp();
    const entryId = await insert(t, 'INSERT INTO mrp.note_entries (thread_id, body, created_at) VALUES (?, ?, ?)', threadId, input.body?.trim() || fileName, now);
    await insert(
      t, 'INSERT INTO mrp.note_attachments (entry_id, storage_path, file_name, content_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      entryId, input.path, fileName, contentType, size, now,
    );
    await touch(t, threadId, now);
    return toEntry((await one<EntryRow>(t, `${ENTRY_SELECT} WHERE e.id = ?`, entryId))!);
  });
}

/** Short-lived link to the file, only for the note's owner. */
export async function attachmentUrl(db: Db, storage: FileStorage, ownerId: number, attachmentId: number): Promise<string> {
  const row = await one<{ storage_path: string }>(
    db,
    `SELECT a.storage_path FROM mrp.note_attachments a JOIN mrp.note_entries e ON e.id = a.entry_id
     JOIN mrp.note_threads t ON t.id = e.thread_id WHERE a.id = ? AND t.owner_id = ?`,
    attachmentId, ownerId,
  );
  if (!row) throw notFound('Anexo');
  return storage.createDownloadUrl(row.storage_path);
}
