import type { Db } from '../db.ts';
import { all, badRequest, notFound, nowStamp, one, run, tx } from './common.ts';

export const ITEM_TYPES = ['ACABADO', 'FABRICADO', 'MATERIA_PRIMA', 'COMPRADO', 'INSUMO', 'EMBALAGEM'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/** Item types produced in-house: they have their own structure/routing and can spawn child orders. */
export const MANUFACTURED_TYPES: readonly ItemType[] = ['ACABADO', 'FABRICADO'];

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
}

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
}

export interface ItemInput {
  code: string;
  description: string;
  type: ItemType;
  unit: string;
  stock?: number;
  active?: boolean;
}

export interface BomLineInput {
  componentItemId: number;
  qtyPerUnit: number;
  notes?: string | null;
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

export interface RoutingStepInput {
  processId: number;
  workstationId?: number | null;
  stdMinutes?: number | null;
  instructions?: string | null;
}

export interface ExplosionNode {
  item: Pick<Item, 'id' | 'code' | 'description' | 'type' | 'unit' | 'stock'>;
  qty_per_unit: number;
  qty_total: number;
  routing: string[];
  children: ExplosionNode[];
}

export function listItems(db: Db, filters: { q?: string; type?: string; limit?: number } = {}): ItemSummary[] {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filters.q) {
    where.push('(i.code LIKE ? OR i.description LIKE ?)');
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
       (SELECT COUNT(*) FROM bom_lines b WHERE b.parent_item_id = i.id) AS bom_count,
       (SELECT COUNT(*) FROM routing_steps r WHERE r.item_id = i.id) AS routing_count
     FROM items i WHERE ${where.join(' AND ')}
     ORDER BY i.code LIMIT ?`,
    ...params,
  );
}

export function getItemRow(db: Db, id: number): Item {
  const item = one<Item>(db, 'SELECT * FROM items WHERE id = ?', id);
  if (!item) throw notFound('Item');
  return item;
}

export function getBom(db: Db, itemId: number): BomLine[] {
  return all<BomLine>(
    db,
    `SELECT b.id, b.component_item_id, i.code, i.description, i.type, i.unit, i.stock, b.qty_per_unit, b.position, b.notes,
            b.routing_step_id, r.seq AS step_seq, p.name AS step_process_name
     FROM bom_lines b JOIN items i ON i.id = b.component_item_id
     LEFT JOIN routing_steps r ON r.id = b.routing_step_id
     LEFT JOIN processes p ON p.id = r.process_id
     WHERE b.parent_item_id = ? ORDER BY COALESCE(r.seq, 0), b.position, i.code`,
    itemId,
  );
}

export function getRouting(db: Db, itemId: number): RoutingStep[] {
  return all<RoutingStep>(
    db,
    `SELECT r.id, r.seq, r.process_id, p.code AS process_code, p.name AS process_name,
            r.workstation_id, w.name AS workstation_name, r.std_minutes, r.instructions
     FROM routing_steps r
     JOIN processes p ON p.id = r.process_id
     LEFT JOIN workstations w ON w.id = r.workstation_id
     WHERE r.item_id = ? ORDER BY r.seq`,
    itemId,
  );
}

export function getItem(db: Db, id: number): ItemDetail {
  const item = getItemRow(db, id);
  const usedIn = all<ItemDetail['used_in'][number]>(
    db,
    `SELECT i.id, i.code, i.description, b.qty_per_unit
     FROM bom_lines b JOIN items i ON i.id = b.parent_item_id
     WHERE b.component_item_id = ? ORDER BY i.code`,
    id,
  );
  return { ...item, bom: getBom(db, id), routing: getRouting(db, id), used_in: usedIn };
}

export function createItem(db: Db, input: ItemInput): ItemDetail {
  const id = run(
    db,
    'INSERT INTO items (code, description, type, unit, stock, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    input.code.trim(), input.description.trim(), input.type, input.unit.trim(),
    input.stock ?? 0, input.active === false ? 0 : 1, nowStamp(),
  );
  return getItem(db, id);
}

export function updateItem(db: Db, id: number, input: ItemInput): ItemDetail {
  const current = getItemRow(db, id);
  run(
    db,
    'UPDATE items SET code = ?, description = ?, type = ?, unit = ?, stock = ?, active = ? WHERE id = ?',
    input.code.trim(), input.description.trim(), input.type, input.unit.trim(),
    input.stock ?? current.stock, input.active === false ? 0 : 1, id,
  );
  return getItem(db, id);
}

/** True when `ancestorId` appears in the structure below `itemId` (or is the item itself). */
function containsInStructure(db: Db, itemId: number, ancestorId: number, depth = 0): boolean {
  if (itemId === ancestorId) return true;
  if (depth > MAX_BOM_DEPTH) return true;
  const children = all<{ component_item_id: number }>(
    db, 'SELECT component_item_id FROM bom_lines WHERE parent_item_id = ?', itemId,
  );
  return children.some((child) => containsInStructure(db, child.component_item_id, ancestorId, depth + 1));
}

/** Rejects repeated components and components that would make the structure circular. */
function validateBomLines(db: Db, itemId: number, lines: BomLineInput[]): void {
  const seen = new Set<number>();
  for (const line of lines) {
    const component = getItemRow(db, line.componentItemId);
    if (seen.has(line.componentItemId)) throw badRequest(`Componente ${component.code} repetido na estrutura.`);
    seen.add(line.componentItemId);
    if (containsInStructure(db, line.componentItemId, itemId)) {
      throw badRequest(`Componente ${component.code} criaria uma estrutura circular.`);
    }
  }
}

/**
 * Saves routing and structure together: each step lists the materials consumed in it.
 * Done atomically so material ↔ step links never point to a deleted step.
 */
export function setItemProcess(db: Db, itemId: number, input: ItemProcessInput): ItemDetail {
  getItemRow(db, itemId);
  const allLines = [...input.steps.flatMap((s) => s.materials), ...input.unassigned];
  validateBomLines(db, itemId, allLines);
  return tx(db, () => {
    run(db, 'DELETE FROM bom_lines WHERE parent_item_id = ?', itemId);
    run(db, 'DELETE FROM routing_steps WHERE item_id = ?', itemId);
    let position = 0;
    const insertLine = (line: BomLineInput, stepId: number | null) => run(
      db,
      'INSERT INTO bom_lines (parent_item_id, component_item_id, qty_per_unit, position, notes, routing_step_id) VALUES (?, ?, ?, ?, ?, ?)',
      itemId, line.componentItemId, line.qtyPerUnit, position++, line.notes ?? null, stepId,
    );
    input.steps.forEach((step, index) => {
      const stepId = run(
        db,
        'INSERT INTO routing_steps (item_id, seq, process_id, workstation_id, std_minutes, instructions) VALUES (?, ?, ?, ?, ?, ?)',
        itemId, (index + 1) * 10, step.processId, step.workstationId ?? null, step.stdMinutes ?? null, step.instructions ?? null,
      );
      step.materials.forEach((line) => insertLine(line, stepId));
    });
    input.unassigned.forEach((line) => insertLine(line, null));
    return getItem(db, itemId);
  });
}

export function setBom(db: Db, itemId: number, lines: BomLineInput[]): ItemDetail {
  getItemRow(db, itemId);
  validateBomLines(db, itemId, lines);
  return tx(db, () => {
    run(db, 'DELETE FROM bom_lines WHERE parent_item_id = ?', itemId);
    lines.forEach((line, index) => {
      run(
        db,
        'INSERT INTO bom_lines (parent_item_id, component_item_id, qty_per_unit, position, notes) VALUES (?, ?, ?, ?, ?)',
        itemId, line.componentItemId, line.qtyPerUnit, index, line.notes ?? null,
      );
    });
    return getItem(db, itemId);
  });
}

export function setRouting(db: Db, itemId: number, steps: RoutingStepInput[]): ItemDetail {
  getItemRow(db, itemId);
  return tx(db, () => {
    run(db, 'DELETE FROM routing_steps WHERE item_id = ?', itemId);
    steps.forEach((step, index) => {
      run(
        db,
        'INSERT INTO routing_steps (item_id, seq, process_id, workstation_id, std_minutes, instructions) VALUES (?, ?, ?, ?, ?, ?)',
        itemId, (index + 1) * 10, step.processId, step.workstationId ?? null, step.stdMinutes ?? null, step.instructions ?? null,
      );
    });
    return getItem(db, itemId);
  });
}

/** Multi-level structure explosion: quantities are multiplied down the tree. */
export function explode(db: Db, itemId: number, quantity: number): ExplosionNode {
  const build = (id: number, qtyPerUnit: number, qtyTotal: number, depth: number): ExplosionNode => {
    const item = getItemRow(db, id);
    const children = depth >= MAX_BOM_DEPTH
      ? []
      : getBom(db, id).map((line) => build(line.component_item_id, line.qty_per_unit, line.qty_per_unit * qtyTotal, depth + 1));
    return {
      item: { id: item.id, code: item.code, description: item.description, type: item.type, unit: item.unit, stock: item.stock },
      qty_per_unit: qtyPerUnit,
      qty_total: qtyTotal,
      routing: getRouting(db, id).map((step) => step.process_name),
      children,
    };
  };
  return build(itemId, 1, quantity, 0);
}
