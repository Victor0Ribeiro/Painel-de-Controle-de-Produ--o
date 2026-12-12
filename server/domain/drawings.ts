import { randomUUID } from 'node:crypto';
import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { isStoragePathUnder, type FileStorage, type UploadTarget } from '../storage.ts';
import { all, badRequest, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { getItemRow } from './items.ts';

/*
 * Technical drawings of an item. Each drawing belongs to a routing process (solda, usinagem…)
 * or to the final item; every new file is a new revision (A, B, C…) and the latest is the
 * current one. Files live in the storage (see storage.ts); the database keeps the path.
 */

export const DRAWING_KINDS = ['PROCESSO', 'FINAL'] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];

/** Accepted file types and the extension stored in the path. */
export const DRAWING_FILE_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
export const MAX_DRAWING_BYTES = 20 * 1024 * 1024;

export interface DrawingRevision {
  id: number;
  revision: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  notes: string | null;
  uploaded_by_name: string | null;
  uploaded_at: string;
}

export interface Drawing {
  id: number;
  kind: DrawingKind;
  process_id: number | null;
  process_name: string | null;
  title: string;
  /** Newest first; the first one is the current revision. */
  revisions: DrawingRevision[];
}

export interface UploadRequest {
  contentType: string;
  size: number;
}

export interface RevisionInput {
  /** Existing drawing to add a revision to; omitted to create a new drawing. */
  drawingId?: number | null;
  kind?: DrawingKind;
  processId?: number | null;
  title?: string;
  path: string;
  fileName: string;
  notes?: string | null;
}

/** 0 → A, 25 → Z, 26 → AA, 27 → AB… */
export function revisionLetter(index: number): string {
  let n = index;
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return letters;
}

export async function listDrawings(db: Db, itemId: number): Promise<Drawing[]> {
  const drawings = await all<Omit<Drawing, 'revisions'> & { sort: number }>(
    db,
    `SELECT d.id, d.kind, d.process_id, p.name AS process_name, d.title,
            CASE WHEN d.kind = 'FINAL' THEN 1000000 ELSE COALESCE(p.sort_order, 0) END AS sort
     FROM mrp.drawings d LEFT JOIN mrp.processes p ON p.id = d.process_id
     WHERE d.item_id = ? ORDER BY sort, d.id`,
    itemId,
  );
  const revisions = await all<DrawingRevision & { drawing_id: number }>(
    db,
    `SELECT r.id, r.drawing_id, r.revision, r.file_name, r.content_type, r.size_bytes, r.notes, o.name AS uploaded_by_name, r.uploaded_at
     FROM mrp.drawing_revisions r JOIN mrp.drawings d ON d.id = r.drawing_id
     LEFT JOIN mrp.operators o ON o.id = r.uploaded_by
     WHERE d.item_id = ? ORDER BY r.id DESC`,
    itemId,
  );
  // Process drawings first (in routing order), the final item's drawing last.
  return drawings.map(({ sort: _sort, ...drawing }) => ({
    ...drawing,
    revisions: revisions.filter((r) => r.drawing_id === drawing.id).map(({ drawing_id: _d, ...r }) => r),
  }));
}

/** Validates the file and returns where the browser should upload it. */
export async function requestUpload(db: Db, storage: FileStorage, itemId: number, input: UploadRequest): Promise<{ path: string; upload: UploadTarget }> {
  await getItemRow(db, itemId);
  const ext = DRAWING_FILE_TYPES[input.contentType];
  if (!ext) throw badRequest('Envie um PDF ou uma imagem (PNG, JPG ou WEBP).');
  if (input.size <= 0 || input.size > MAX_DRAWING_BYTES) throw badRequest('O arquivo precisa ter até 20 MB.');
  const path = `items/${itemId}/${randomUUID()}.${ext}`;
  return { path, upload: await storage.createUpload(path, input.contentType) };
}

async function createDrawing(db: Db, itemId: number, input: RevisionInput): Promise<number> {
  const kind = input.kind;
  if (!kind) throw badRequest('Informe o tipo do desenho.');
  const processId = kind === 'PROCESSO' ? (input.processId ?? null) : null;
  if (kind === 'PROCESSO' && processId === null) throw badRequest('Escolha o processo do desenho (ex.: solda, usinagem).');
  const process = processId === null ? undefined : await one<{ name: string }>(db, 'SELECT name FROM mrp.processes WHERE id = ?', processId);
  if (processId !== null && !process) throw notFound('Processo');
  const title = input.title?.trim() || (kind === 'FINAL' ? 'Item final' : (process?.name ?? 'Desenho'));
  return insert(
    db, 'INSERT INTO mrp.drawings (item_id, kind, process_id, title, created_at) VALUES (?, ?, ?, ?, ?)',
    itemId, kind, processId, title, nowStamp(),
  );
}

/** Records an uploaded file as a new drawing or as the next revision of an existing one. */
export async function addRevision(db: Db, storage: FileStorage, itemId: number, input: RevisionInput): Promise<Drawing[]> {
  await getItemRow(db, itemId);
  const ext = input.path.split('.').pop() ?? '';
  const contentType = Object.entries(DRAWING_FILE_TYPES).find(([, e]) => e === ext)?.[0];
  if (!isStoragePathUnder(input.path, `items/${itemId}/`) || !contentType) throw badRequest('Arquivo inválido para este item.');
  const size = await storage.sizeOf(input.path);
  if (size === null) throw badRequest('O arquivo não chegou ao armazenamento. Envie de novo.');
  if (size > MAX_DRAWING_BYTES) throw badRequest('O arquivo precisa ter até 20 MB.');

  await tx(db, async (t) => {
    let drawingId = input.drawingId ?? null;
    if (drawingId !== null) {
      const drawing = await one<{ item_id: number }>(t, 'SELECT item_id FROM mrp.drawings WHERE id = ? FOR UPDATE', drawingId);
      if (!drawing || drawing.item_id !== itemId) throw notFound('Desenho');
    } else {
      drawingId = await createDrawing(t, itemId, input);
    }
    const count = (await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM mrp.drawing_revisions WHERE drawing_id = ?', drawingId))?.n ?? 0;
    await run(
      t,
      `INSERT INTO mrp.drawing_revisions (drawing_id, revision, storage_path, file_name, content_type, size_bytes, notes, uploaded_by, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      drawingId, revisionLetter(Number(count)), input.path, input.fileName.trim().slice(0, 200) || `desenho.${ext}`,
      contentType, size, input.notes?.trim() || null, currentActor()?.id ?? null, nowStamp(),
    );
  });
  return listDrawings(db, itemId);
}

export async function revisionUrl(db: Db, storage: FileStorage, revisionId: number): Promise<string> {
  const row = await one<{ storage_path: string }>(db, 'SELECT storage_path FROM mrp.drawing_revisions WHERE id = ?', revisionId);
  if (!row) throw notFound('Revisão do desenho');
  return storage.createDownloadUrl(row.storage_path);
}

/** Remembers, on a new production order, the current revision of each drawing of its item. */
export async function snapshotOrderDrawings(db: Db, orderId: number, itemId: number): Promise<void> {
  await run(
    db,
    `INSERT INTO mrp.order_drawing_revisions (order_id, drawing_revision_id)
     SELECT ?, (SELECT r.id FROM mrp.drawing_revisions r WHERE r.drawing_id = d.id ORDER BY r.id DESC LIMIT 1)
     FROM mrp.drawings d
     WHERE d.item_id = ? AND EXISTS (SELECT 1 FROM mrp.drawing_revisions r WHERE r.drawing_id = d.id)`,
    orderId, itemId,
  );
}

export interface OrderDrawing {
  revision_id: number;
  drawing_id: number;
  kind: DrawingKind;
  title: string;
  revision: string;
  file_name: string;
  content_type: string;
}

/** Drawing revisions recorded when the order was created (process drawings first, final last). */
export function orderDrawings(db: Db, orderId: number): Promise<OrderDrawing[]> {
  return all<OrderDrawing>(
    db,
    `SELECT r.id AS revision_id, d.id AS drawing_id, d.kind, d.title, r.revision, r.file_name, r.content_type
     FROM mrp.order_drawing_revisions x
     JOIN mrp.drawing_revisions r ON r.id = x.drawing_revision_id
     JOIN mrp.drawings d ON d.id = r.drawing_id
     LEFT JOIN mrp.processes p ON p.id = d.process_id
     WHERE x.order_id = ?
     ORDER BY CASE WHEN d.kind = 'FINAL' THEN 1000000 ELSE COALESCE(p.sort_order, 0) END, d.id`,
    orderId,
  );
}
