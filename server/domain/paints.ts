import type { Db } from '../db.ts';
import { all, badRequest, insert, notFound, one, run } from './common.ts';

/** Paint used on painted items: short code (e.g. P27) and a description. */
export interface Paint {
  id: number;
  code: string;
  description: string;
  active: number;
  /** Items currently using this paint. */
  items: number;
}

export interface PaintInput {
  code: string;
  description: string;
  active: boolean;
}

const PAINT_SELECT = `
  SELECT p.id, p.code, p.description, p.active, (SELECT COUNT(*) FROM mrp.items i WHERE i.paint_id = p.id) AS items
  FROM mrp.paints p`;

/** Codes are stored upper-case without spaces, so "p27" and "P27" are the same paint. */
const normalizeCode = (code: string): string => code.trim().toUpperCase();

export function listPaints(db: Db): Promise<Paint[]> {
  return all<Paint>(db, `${PAINT_SELECT} ORDER BY p.active DESC, p.code`);
}

export async function getPaint(db: Db, id: number): Promise<Paint> {
  const paint = await one<Paint>(db, `${PAINT_SELECT} WHERE p.id = ?`, id);
  if (!paint) throw notFound('Tinta');
  return paint;
}

export async function createPaint(db: Db, input: PaintInput): Promise<Paint> {
  const id = await insert(
    db, 'INSERT INTO mrp.paints (code, description, active) VALUES (?, ?, ?)',
    normalizeCode(input.code), input.description.trim(), input.active ? 1 : 0,
  );
  return getPaint(db, id);
}

export async function updatePaint(db: Db, id: number, input: PaintInput): Promise<Paint> {
  const current = await getPaint(db, id);
  if (!input.active && current.items > 0 && current.active) {
    throw badRequest(`A tinta ${current.code} está em ${current.items} item(ns); troque a tinta deles antes de desativar.`);
  }
  await run(
    db, 'UPDATE mrp.paints SET code = ?, description = ?, active = ? WHERE id = ?',
    normalizeCode(input.code), input.description.trim(), input.active ? 1 : 0, id,
  );
  return getPaint(db, id);
}
