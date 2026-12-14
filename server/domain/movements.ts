import type { Db, SqlParam } from '../db.ts';
import { all } from './common.ts';
import type { Movement, MovementType } from './inventory-types.ts';

/** Stock history: every change of balance, plate or location, with who did it and the document behind it. */

const MOVEMENT_SELECT = `
  SELECT mv.id, mv.created_at, mv.type, mv.item_id, i.code AS item_code, i.description AS item_description, i.unit,
         mv.qty, mv.stock_delta, mv.stock_after, p.code AS plate_code, tp.code AS to_plate_code,
         fl.code AS from_location_code, tl.code AS to_location_code,
         COALESCE(o.number, so.number,
                  CASE WHEN r.id IS NOT NULL THEN 'NF ' || r.invoice_number || ' (' || r.number || ')' END,
                  a.number, mo.number, po.number) AS document,
         mv.order_id, opr.name AS person_name, mv.note
  FROM mrp.stock_movements mv JOIN mrp.items i ON i.id = mv.item_id
  LEFT JOIN mrp.license_plates p ON p.id = mv.plate_id
  LEFT JOIN mrp.license_plates tp ON tp.id = mv.to_plate_id
  LEFT JOIN mrp.locations fl ON fl.id = mv.from_location_id
  LEFT JOIN mrp.locations tl ON tl.id = mv.to_location_id
  LEFT JOIN mrp.production_orders o ON o.id = mv.order_id
  LEFT JOIN mrp.sales_orders so ON so.id = mv.sales_order_id
  LEFT JOIN mrp.receipts r ON r.id = mv.receipt_id
  LEFT JOIN mrp.stock_adjustments a ON a.id = mv.adjustment_id
  LEFT JOIN mrp.maintenance_orders mo ON mo.id = mv.maintenance_id
  LEFT JOIN mrp.purchase_orders po ON po.id = mv.purchase_order_id
  LEFT JOIN mrp.operators opr ON opr.id = mv.person_id`;

export interface MovementFilters {
  itemId?: number;
  /** Item code or description. */
  q?: string;
  plateCode?: string;
  locationCode?: string;
  type?: MovementType;
  orderId?: number;
  /** Dates YYYY-MM-DD, inclusive. */
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 2000;

/** Newest first. */
export async function listMovements(db: Db, filters: MovementFilters = {}): Promise<Movement[]> {
  const where: string[] = ['1 = 1'];
  const params: SqlParam[] = [];
  if (filters.itemId) { where.push('mv.item_id = ?'); params.push(filters.itemId); }
  if (filters.q?.trim()) {
    // Item, any document number (OP, OV, NF, AJ, OM, OC) or who did it.
    const fields = ['i.code', 'i.description', 'o.number', 'so.number', 'r.number', 'r.invoice_number', 'a.number', 'mo.number', 'po.number', 'opr.name'];
    where.push(`(${fields.map((f) => `${f} ILIKE ?`).join(' OR ')})`);
    params.push(...fields.map(() => `%${filters.q?.trim()}%`));
  }
  if (filters.plateCode?.trim()) {
    const code = filters.plateCode.replace(/\D/g, '');
    where.push('(p.code = ? OR tp.code = ?)');
    params.push(code, code);
  }
  if (filters.locationCode?.trim()) {
    const code = filters.locationCode.trim().toUpperCase();
    where.push('(fl.code = ? OR tl.code = ?)');
    params.push(code, code);
  }
  if (filters.type) { where.push('mv.type = ?'); params.push(filters.type); }
  if (filters.orderId) { where.push('mv.order_id = ?'); params.push(filters.orderId); }
  if (filters.from) { where.push('mv.created_at >= ?'); params.push(filters.from); }
  if (filters.to) { where.push('mv.created_at < ?'); params.push(`${filters.to} 99`); }
  const limit = Math.min(Math.max(filters.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(filters.offset ?? 0, 0);
  const rows = await all<Movement>(
    db, `${MOVEMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY mv.id DESC LIMIT ${limit} OFFSET ${offset}`, ...params,
  );
  return rows.map((row) => ({ ...row, qty: Number(row.qty), stock_delta: Number(row.stock_delta), stock_after: Number(row.stock_after) }));
}
