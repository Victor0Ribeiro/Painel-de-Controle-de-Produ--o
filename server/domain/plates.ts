import type { Db, SqlParam } from '../db.ts';
import { all, badRequest, notFound, one, tx } from './common.ts';
import { PLATE_CODE_LENGTH, isValidCode } from './codes.ts';
import { addressLoose, consumptionLocationFor, previewTake, splitPlate, transferPlate } from './inventory.ts';
import type { PickingSource, Plate, PlateDetail, StagedMaterial } from './inventory-types.ts';
import { listMovements } from './movements.ts';

/** Queries and screen actions for license plates ("Placas"). The moves themselves are in inventory.ts. */

const PLATE_SELECT = `
  SELECT p.id, p.code, p.item_id, i.code AS item_code, i.description AS item_description, i.unit,
         p.qty, p.initial_qty, p.status, p.origin, p.location_id, l.code AS location_code, l.name AS location_name,
         l.blocked AS location_blocked, p.order_id, o.number AS order_number, p.receipt_id, r.number AS receipt_number,
         s.name AS supplier_name, pp.code AS parent_code, p.created_at, cb.name AS created_by_name, p.closed_at
  FROM mrp.license_plates p JOIN mrp.items i ON i.id = p.item_id JOIN mrp.locations l ON l.id = p.location_id
  LEFT JOIN mrp.production_orders o ON o.id = p.order_id
  LEFT JOIN mrp.receipts r ON r.id = p.receipt_id
  LEFT JOIN mrp.suppliers s ON s.id = r.supplier_id
  LEFT JOIN mrp.license_plates pp ON pp.id = p.parent_plate_id
  LEFT JOIN mrp.operators cb ON cb.id = p.created_by`;

export interface PlateFilters {
  itemId?: number;
  locationId?: number;
  /** Plate digits, item code or description, location code. */
  q?: string;
  /** Default: only active plates. */
  includeClosed?: boolean;
  limit?: number;
}

const LIST_LIMIT = 500;

export async function listPlates(db: Db, filters: PlateFilters = {}): Promise<Plate[]> {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (!filters.includeClosed) where.push("p.status = 'ATIVA'");
  if (filters.itemId) { where.push('p.item_id = ?'); params.push(filters.itemId); }
  if (filters.locationId) { where.push('p.location_id = ?'); params.push(filters.locationId); }
  const q = filters.q?.trim();
  if (q) {
    where.push('(p.code LIKE ? OR i.code ILIKE ? OR i.description ILIKE ? OR l.code ILIKE ?)');
    params.push(`%${q.replace(/\s/g, '')}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const limit = Math.min(filters.limit ?? LIST_LIMIT, LIST_LIMIT);
  return all<Plate>(
    db,
    `${PLATE_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY l.code, i.code, p.created_at LIMIT ${limit}`,
    ...params,
  );
}

/** One plate with its history (also of the plates split from it) and what was split off. */
export async function getPlate(db: Db, code: string): Promise<PlateDetail> {
  const digits = code.replace(/\D/g, '');
  if (!isValidCode(digits, PLATE_CODE_LENGTH)) throw badRequest('Placa inválida: são 11 dígitos e o último confere os outros.');
  const plate = await one<Plate>(db, `${PLATE_SELECT} WHERE p.code = ?`, digits);
  if (!plate) throw notFound(`Placa ${digits}`);
  const [movements, children] = await Promise.all([
    listMovements(db, { plateCode: digits, limit: 300 }),
    all<PlateDetail['children'][number]>(
      db,
      `SELECT c.code, c.qty, c.status, l.code AS location_code FROM mrp.license_plates c JOIN mrp.locations l ON l.id = c.location_id
       WHERE c.parent_plate_id = ? ORDER BY c.id`,
      plate.id,
    ),
  ]);
  return { ...plate, movements, children };
}

/** Picked for open orders and not consumed yet, by consumption location. */
export async function stagedMaterials(db: Db, filters: { itemId?: number; locationId?: number } = {}): Promise<StagedMaterial[]> {
  const where = ["o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO')", 'm.qty_picked - m.consumed_qty > 0'];
  const params: SqlParam[] = [];
  if (filters.itemId) { where.push('m.item_id = ?'); params.push(filters.itemId); }
  if (filters.locationId) { where.push('m.staged_location_id = ?'); params.push(filters.locationId); }
  return all<StagedMaterial>(
    db,
    `SELECT m.id AS order_material_id, o.id AS order_id, o.number AS order_number, i.code AS item_code, i.description AS item_description,
            i.unit, m.qty_picked - m.consumed_qty AS qty, l.code AS location_code, p.name AS step_name, m.picked_at
     FROM mrp.order_materials m JOIN mrp.production_orders o ON o.id = m.order_id JOIN mrp.items i ON i.id = m.item_id
     LEFT JOIN mrp.locations l ON l.id = m.staged_location_id
     LEFT JOIN mrp.order_operations oo ON oo.id = m.operation_id LEFT JOIN mrp.processes p ON p.id = oo.process_id
     WHERE ${where.join(' AND ')} ORDER BY l.code NULLS LAST, o.number, i.code`,
    ...params,
  );
}

/** For the picking screen: where to take each missing material from (oldest plates first) and where it goes. */
export async function pickingSources(db: Db, orderId: number): Promise<PickingSource[]> {
  const materials = await all<{ id: number; item_id: number; missing: number; operation_id: number | null }>(
    db,
    'SELECT id, item_id, qty_required - qty_picked AS missing, operation_id FROM mrp.order_materials WHERE order_id = ? AND qty_picked < qty_required ORDER BY id',
    orderId,
  );
  return Promise.all(materials.map(async (m) => {
    let destination_code: string | null = null;
    let destination_missing: string | null = null;
    if (m.operation_id === null) destination_missing = 'Material sem etapa na OP.';
    else {
      try {
        destination_code = (await consumptionLocationFor(db, m.operation_id)).code;
      } catch (error) {
        destination_missing = error instanceof Error ? error.message : String(error);
      }
    }
    return { order_material_id: m.id, destination_code, destination_missing, sources: await previewTake(db, m.item_id, Number(m.missing)) };
  }));
}

export const transfer = (db: Db, code: string, toLocation: string, qty?: number | null) =>
  tx(db, (t) => transferPlate(t, code, toLocation, qty));

export const split = (db: Db, code: string, qty: number) => tx(db, (t) => splitPlate(t, code, qty));

export const address = (db: Db, input: { itemId: number; qty: number; locationCode: string; note?: string | null }) =>
  tx(db, (t) => addressLoose(t, input));
