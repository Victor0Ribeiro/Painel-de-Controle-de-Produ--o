import type { Db } from '../db.ts';
import { all, badRequest, insert, notFound, nowStamp, one, run, tx } from './common.ts';

export const ITEM_TYPES = ['ACABADO', 'FABRICADO', 'MATERIA_PRIMA', 'COMPRADO', 'INSUMO', 'EMBALAGEM'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/** Item types produced in-house: they have their own structure/routing and can spawn child orders. */
export const MANUFACTURED_TYPES: readonly ItemType[] = ['ACABADO', 'FABRICADO'];
const isManufacturedType = (type: ItemType): boolean => MANUFACTURED_TYPES.includes(type);

const MAX_BOM_DEPTH = 20;

export interface Item {
  id: number;
  code: string;
  description: string;
  type: ItemType;
  unit: string;
  stock: number;
  active: number;
  created_at: string;
  /** Only for produced items (ACABADO/FABRICADO); null otherwise. */
  finish: Finish | null;
  /** Paint of a PINTADA item. */
  paint_id: number | null;
}

export const FINISHES = ['PINTADA', 'ZINCADA', 'OLEADA', 'SEM'] as const;
export type Finish = (typeof FINISHES)[number];

/** Item codes are exactly 6 digits (e.g. 000394). */
export const ITEM_CODE_PATTERN = /^\d{6}$/;
const ITEM_CODE_LENGTH = 6;

export interface ItemSummary extends Item {
  bom_count: number;
  routing_count: number;
}

export interface BomLine {
  id: number;
  component_item_id: number;
  code: string;
  description: string;
  type: ItemType;
  unit: string;
  stock: number;
  qty_per_unit: number;
  position: number;
  notes: string | null;
  /** Routing step where this material is consumed (null = first production step). */
  routing_step_id: number | null;
  step_seq: number | null;
  step_process_name: string | null;
}

export interface RoutingStep {
  id: number;
  seq: number;
  process_id: number;
  process_code: string;
  process_name: string;
  workstation_id: number | null;
  workstation_name: string | null;
  std_minutes: number | null;
  instructions: string | null;
}

export interface ItemDetail extends Item {
  bom: BomLine[];
  routing: RoutingStep[];
  used_in: Array<Pick<Item, 'id' | 'code' | 'description'> & { qty_per_unit: number }>;
  paint_code: string | null;
  paint_description: string | null;
}

export interface ItemInput {
  code: string;
  description: string;
  type: ItemType;
  unit: string;
  stock?: number;
  active?: boolean;
  /** Produced items default to 'SEM' (no finish). */
  finish?: Finish | null;
  paintId?: number | null;
}

export interface BomLineInput {
  componentItemId: number;
  qtyPerUnit: number;
  notes?: string | null;
}

export interface RoutingStepInput {
  processId: number;
  workstationId?: number | null;
  stdMinutes?: number | null;
  instructions?: string | null;
}

/** A routing step together with the materials consumed in it. */
export interface ProcessStepInput extends RoutingStepInput {
  materials: BomLineInput[];
}

export interface ItemProcessInput {
  steps: ProcessStepInput[];
  /** Materials not tied to a step: consumed at the first production step. */
  unassigned: BomLineInput[];
}

export interface ExplosionNode {
  item: Pick<Item, 'id' | 'code' | 'description' | 'type' | 'unit' | 'stock'>;
  qty_per_unit: number;
  qty_total: number;
  routing: string[];
  children: ExplosionNode[];
}

export function listItems(db: Db, filters: { q?: string; type?: string; limit?: number } = {}): Promise<ItemSummary[]> {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filters.q) {
    where.push('(i.code ILIKE ? OR i.description ILIKE ?)');
    params.push(`%${filters.q}%`, `%${filters.q}%`);
  }
  if (filters.type) {
    where.push('i.type = ?');
    params.push(filters.type);
  }
  params.push(filters.limit ?? 200);
  return all<ItemSummary>(
    db,
    `SELECT i.*,
       (SELECT COUNT(*) FROM mrp.bom_lines b WHERE b.parent_item_id = i.id) AS bom_count,
       (SELECT COUNT(*) FROM mrp.routing_steps r WHERE r.item_id = i.id) AS routing_count
     FROM mrp.items i WHERE ${where.join(' AND ')}
     ORDER BY i.code LIMIT ?`,
    ...params,
  );
}

export async function getItemRow(db: Db, id: number): Promise<Item> {
  const item = await one<Item>(db, 'SELECT * FROM mrp.items WHERE id = ?', id);
  if (!item) throw notFound('Item');
  return item;
}

export function getBom(db: Db, itemId: number): Promise<BomLine[]> {
  return all<BomLine>(
    db,
    `SELECT b.id, b.component_item_id, i.code, i.description, i.type, i.unit, i.stock, b.qty_per_unit, b.position, b.notes,
            b.routing_step_id, r.seq AS step_seq, p.name AS step_process_name
     FROM mrp.bom_lines b JOIN mrp.items i ON i.id = b.component_item_id
     LEFT JOIN mrp.routing_steps r ON r.id = b.routing_step_id
     LEFT JOIN mrp.processes p ON p.id = r.process_id
     WHERE b.parent_item_id = ? ORDER BY COALESCE(r.seq, 0), b.position, i.code`,
    itemId,
  );
}

export function getRouting(db: Db, itemId: number): Promise<RoutingStep[]> {
  return all<RoutingStep>(
    db,
    `SELECT r.id, r.seq, r.process_id, p.code AS process_code, p.name AS process_name,
            r.workstation_id, w.name AS workstation_name, r.std_minutes, r.instructions
     FROM mrp.routing_steps r
     JOIN mrp.processes p ON p.id = r.process_id
     LEFT JOIN mrp.workstations w ON w.id = r.workstation_id
     WHERE r.item_id = ? ORDER BY r.seq`,
    itemId,
  );
}

export async function getItem(db: Db, id: number): Promise<ItemDetail> {
  const item = await getItemRow(db, id);
  // Independent reads: run together (the database adapter caps how many are in flight).
  const [usedIn, paint, bom, routing] = await Promise.all([
    all<ItemDetail['used_in'][number]>(
      db,
      `SELECT i.id, i.code, i.description, b.qty_per_unit
       FROM mrp.bom_lines b JOIN mrp.items i ON i.id = b.parent_item_id
       WHERE b.component_item_id = ? ORDER BY i.code`,
      id,
    ),
    item.paint_id === null ? undefined
      : one<{ code: string; description: string }>(db, 'SELECT code, description FROM mrp.paints WHERE id = ?', item.paint_id),
    getBom(db, id),
    getRouting(db, id),
  ]);
  return {
    ...item, bom, routing, used_in: usedIn,
    paint_code: paint?.code ?? null, paint_description: paint?.description ?? null,
  };
}

/**
 * Checks the code and resolves finish/paint: produced items always have a finish (default SEM)
 * and a paint exactly when painted; other items have neither.
 */
async function resolveItemInput(db: Db, input: ItemInput, current?: Item): Promise<{ code: string; finish: Finish | null; paintId: number | null }> {
  const code = input.code.trim();
  if (!ITEM_CODE_PATTERN.test(code)) throw badRequest('O código do item deve ter exatamente 6 números (ex.: 000394).');
  if (!isManufacturedType(input.type)) {
    if (input.finish && input.finish !== 'SEM') throw badRequest('Só itens fabricados ou acabados têm acabamento.');
    return { code, finish: null, paintId: null };
  }
  const finish = input.finish ?? current?.finish ?? 'SEM';
  if (finish !== 'PINTADA') return { code, finish, paintId: null };
  const paintId = input.paintId ?? null;
  if (paintId === null) throw badRequest('Escolha a tinta da peça pintada.');
  const paint = await one<{ active: number }>(db, 'SELECT active FROM mrp.paints WHERE id = ?', paintId);
  if (!paint) throw notFound('Tinta');
  if (!paint.active && paintId !== current?.paint_id) throw badRequest('Esta tinta está desativada.');
  return { code, finish, paintId };
}

export async function createItem(db: Db, input: ItemInput): Promise<ItemDetail> {
  const { code, finish, paintId } = await resolveItemInput(db, input);
  const id = await insert(
    db,
    'INSERT INTO mrp.items (code, description, type, unit, stock, active, created_at, finish, paint_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    code, input.description.trim(), input.type, input.unit.trim(),
    input.stock ?? 0, input.active === false ? 0 : 1, nowStamp(), finish, paintId,
  );
  return getItem(db, id);
}

/** Updates the registry; the balance is never changed here (only an approved stock adjustment request does). */
export async function updateItem(db: Db, id: number, input: ItemInput): Promise<ItemDetail> {
  const current = await getItemRow(db, id);
  const { code, finish, paintId } = await resolveItemInput(db, input, current);
  await run(
    db,
    'UPDATE mrp.items SET code = ?, description = ?, type = ?, unit = ?, active = ?, finish = ?, paint_id = ? WHERE id = ?',
    code, input.description.trim(), input.type, input.unit.trim(),
    input.active === false ? 0 : 1, finish, paintId, id,
  );
  return getItem(db, id);
}

/** Next free code: highest numeric code + 1, padded to 6 digits. */
export async function nextItemCode(db: Db): Promise<string> {
  const row = await one<{ max: number | null }>(db, "SELECT MAX(code::integer) AS max FROM mrp.items WHERE code ~ '^[0-9]{6}$'");
  return String((row?.max ?? 0) + 1).padStart(ITEM_CODE_LENGTH, '0');
}

/** True when `ancestorId` appears in the structure below `itemId` (or is the item itself). */
async function containsInStructure(db: Db, itemId: number, ancestorId: number, depth = 0): Promise<boolean> {
  if (itemId === ancestorId) return true;
  if (depth > MAX_BOM_DEPTH) return true;
  const children = await all<{ component_item_id: number }>(
    db, 'SELECT component_item_id FROM mrp.bom_lines WHERE parent_item_id = ?', itemId,
  );
  for (const child of children) {
    if (await containsInStructure(db, child.component_item_id, ancestorId, depth + 1)) return true;
  }
  return false;
}

/** Rejects repeated components and components that would make the structure circular. */
async function validateBomLines(db: Db, itemId: number, lines: BomLineInput[]): Promise<void> {
  const seen = new Set<number>();
  for (const line of lines) {
    const component = await getItemRow(db, line.componentItemId);
    if (seen.has(line.componentItemId)) throw badRequest(`Componente ${component.code} repetido na estrutura.`);
    seen.add(line.componentItemId);
    if (await containsInStructure(db, line.componentItemId, itemId)) {
      throw badRequest(`Componente ${component.code} criaria uma estrutura circular.`);
    }
  }
}

const INSERT_STEP = 'INSERT INTO mrp.routing_steps (item_id, seq, process_id, workstation_id, std_minutes, instructions) VALUES (?, ?, ?, ?, ?, ?)';
const INSERT_LINE = 'INSERT INTO mrp.bom_lines (parent_item_id, component_item_id, qty_per_unit, position, notes, routing_step_id) VALUES (?, ?, ?, ?, ?, ?)';

/**
 * Saves routing and structure together: each step lists the materials consumed in it.
 * Done atomically so material ↔ step links never point to a deleted step.
 */
export async function setItemProcess(db: Db, itemId: number, input: ItemProcessInput): Promise<ItemDetail> {
  await getItemRow(db, itemId);
  await validateBomLines(db, itemId, [...input.steps.flatMap((s) => s.materials), ...input.unassigned]);
  return tx(db, async (t) => {
    await run(t, 'DELETE FROM mrp.bom_lines WHERE parent_item_id = ?', itemId);
    await run(t, 'DELETE FROM mrp.routing_steps WHERE item_id = ?', itemId);
    let position = 0;
    const insertLine = (line: BomLineInput, stepId: number | null) =>
      run(t, INSERT_LINE, itemId, line.componentItemId, line.qtyPerUnit, position++, line.notes ?? null, stepId);
    for (const [index, step] of input.steps.entries()) {
      const stepId = await insert(
        t, INSERT_STEP,
        itemId, (index + 1) * 10, step.processId, step.workstationId ?? null, step.stdMinutes ?? null, step.instructions ?? null,
      );
      for (const line of step.materials) await insertLine(line, stepId);
    }
    for (const line of input.unassigned) await insertLine(line, null);
    return getItem(t, itemId);
  });
}

export async function setBom(db: Db, itemId: number, lines: BomLineInput[]): Promise<ItemDetail> {
  await getItemRow(db, itemId);
  await validateBomLines(db, itemId, lines);
  return tx(db, async (t) => {
    await run(t, 'DELETE FROM mrp.bom_lines WHERE parent_item_id = ?', itemId);
    for (const [index, line] of lines.entries()) {
      await run(t, INSERT_LINE, itemId, line.componentItemId, line.qtyPerUnit, index, line.notes ?? null, null);
    }
    return getItem(t, itemId);
  });
}

export async function setRouting(db: Db, itemId: number, steps: RoutingStepInput[]): Promise<ItemDetail> {
  await getItemRow(db, itemId);
  return tx(db, async (t) => {
    await run(t, 'DELETE FROM mrp.routing_steps WHERE item_id = ?', itemId);
    for (const [index, step] of steps.entries()) {
      await run(
        t, INSERT_STEP,
        itemId, (index + 1) * 10, step.processId, step.workstationId ?? null, step.stdMinutes ?? null, step.instructions ?? null,
      );
    }
    return getItem(t, itemId);
  });
}

/** Multi-level structure explosion: quantities are multiplied down the tree. */
export async function explode(db: Db, itemId: number, quantity: number): Promise<ExplosionNode> {
  const build = async (id: number, qtyPerUnit: number, qtyTotal: number, depth: number): Promise<ExplosionNode> => {
    const item = await getItemRow(db, id);
    const children: ExplosionNode[] = [];
    if (depth < MAX_BOM_DEPTH) {
      for (const line of await getBom(db, id)) {
        children.push(await build(line.component_item_id, line.qty_per_unit, line.qty_per_unit * qtyTotal, depth + 1));
      }
    }
    return {
      item: { id: item.id, code: item.code, description: item.description, type: item.type, unit: item.unit, stock: item.stock },
      qty_per_unit: qtyPerUnit,
      qty_total: qtyTotal,
      routing: (await getRouting(db, id)).map((step) => step.process_name),
      children,
    };
  };
  return build(itemId, 1, quantity, 0);
}
