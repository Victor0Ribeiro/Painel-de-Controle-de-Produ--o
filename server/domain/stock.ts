import type { Db } from '../db.ts';
import { all } from './common.ts';
import { getItemRow, type Item, type ItemType } from './items.ts';

/** Orders that still hold material: picked material is in production, unpicked is reserved. */
const OPEN = "('ABERTA','EM_SEPARACAO','EM_PRODUCAO')";

export const STOCK_SITUATIONS = ['FALTA', 'RESERVADO', 'SEPARADO', 'SEM_ESTOQUE'] as const;
export type StockSituation = (typeof STOCK_SITUATIONS)[number];

export interface StockRow {
  id: number;
  code: string;
  description: string;
  type: ItemType;
  unit: string;
  active: number;
  /** In the warehouse now (picking already took material out). */
  stock: number;
  /** Committed to open orders but not picked yet, plus finished goods held for approved sales orders. */
  reserved: number;
  /** Part of `reserved` held for approved sales orders (OV). */
  sales_reserved: number;
  /** Picked for open orders: left the warehouse, still in the plant. */
  picked: number;
  /** stock − reserved; negative means shortage. */
  available: number;
  /** stock + picked: everything physically in the plant. */
  total: number;
  /** Quantity still being produced by open orders of this item. */
  incoming: number;
  open_orders: number;
}

export interface StockFilters {
  q?: string;
  type?: string;
  situation?: StockSituation;
}

export interface StockAllocation {
  order_id: number;
  order_number: string;
  order_status: string;
  due_date: string | null;
  product_code: string;
  product_description: string;
  qty_required: number;
  qty_picked: number;
  pending: number;
  picked_by_name: string | null;
  picked_at: string | null;
}

export interface StockDetail extends StockRow {
  allocations: StockAllocation[];
  incoming_orders: Array<{ id: number; number: string; status: string; quantity: number; due_date: string | null }>;
}

const round = (value: number): number => Math.round(value * 10000) / 10000;

type RawRow = Omit<StockRow, 'available' | 'total'>;

const withTotals = (row: RawRow): StockRow => ({
  ...row,
  reserved: round(row.reserved),
  sales_reserved: round(row.sales_reserved),
  picked: round(row.picked),
  available: round(row.stock - row.reserved),
  total: round(row.stock + row.picked),
});

/**
 * Finished goods held for a line of an approved sales order: what was reserved at approval plus what its
 * orders already produced, capped at the line quantity, minus what was already shipped.
 */
export const SALES_COMMITTED = `
  SELECT l.id AS line_id, l.item_id,
         GREATEST(LEAST(l.quantity, l.reserved_qty + COALESCE((
           SELECT SUM(COALESCE(po.produced_qty, po.quantity)) FROM mrp.production_orders po
           WHERE po.sales_order_line_id = l.id AND po.status = 'CONCLUIDA'), 0)) - l.shipped_qty, 0) AS committed
  FROM mrp.sales_order_lines l JOIN mrp.sales_orders s ON s.id = l.sales_order_id
  WHERE s.status = 'APROVADA'`;

const STOCK_SELECT = `
  SELECT i.id, i.code, i.description, i.type, i.unit, i.active, i.stock,
         COALESCE((SELECT SUM(GREATEST(m.qty_required - m.qty_picked, 0)) FROM mrp.order_materials m
                   JOIN mrp.production_orders o ON o.id = m.order_id
                   WHERE m.item_id = i.id AND o.status IN ${OPEN}), 0)
         + COALESCE((SELECT SUM(c.committed) FROM (${SALES_COMMITTED}) c WHERE c.item_id = i.id), 0) AS reserved,
         COALESCE((SELECT SUM(c.committed) FROM (${SALES_COMMITTED}) c WHERE c.item_id = i.id), 0) AS sales_reserved,
         COALESCE((SELECT SUM(m.qty_picked) FROM mrp.order_materials m
                   JOIN mrp.production_orders o ON o.id = m.order_id
                   WHERE m.item_id = i.id AND o.status IN ${OPEN}), 0) AS picked,
         COALESCE((SELECT SUM(o.quantity) FROM mrp.production_orders o
                   WHERE o.item_id = i.id AND o.status IN ${OPEN}), 0) AS incoming,
         (SELECT COUNT(DISTINCT m.order_id) FROM mrp.order_materials m
            JOIN mrp.production_orders o ON o.id = m.order_id
            WHERE m.item_id = i.id AND o.status IN ${OPEN}) AS open_orders
  FROM mrp.items i`;

const MATCHES: Record<StockSituation, (row: StockRow) => boolean> = {
  FALTA: (row) => row.available < 0,
  RESERVADO: (row) => row.reserved > 0,
  SEPARADO: (row) => row.picked > 0,
  SEM_ESTOQUE: (row) => row.stock <= 0,
};

/** Stock position of every item, with reservations and picked quantities from open orders. */
export async function listStock(db: Db, filters: StockFilters = {}): Promise<StockRow[]> {
  const where: string[] = ['1 = 1'];
  const params: string[] = [];
  if (filters.q) {
    where.push('(i.code ILIKE ? OR i.description ILIKE ?)');
    params.push(`%${filters.q}%`, `%${filters.q}%`);
  }
  if (filters.type) {
    where.push('i.type = ?');
    params.push(filters.type);
  }
  const rows = (await all<RawRow>(db, `${STOCK_SELECT} WHERE ${where.join(' AND ')} ORDER BY i.code`, ...params)).map(withTotals);
  const situation = filters.situation;
  return situation ? rows.filter(MATCHES[situation]) : rows;
}

/** One item's stock plus which open orders reserve or already picked it. */
export async function getItemStock(db: Db, itemId: number): Promise<StockDetail> {
  const item: Item = await getItemRow(db, itemId);
  const [raw] = await all<RawRow>(db, `${STOCK_SELECT} WHERE i.id = ?`, item.id);
  if (!raw) throw new Error('unreachable: item exists');
  const allocations = await all<StockAllocation>(
    db,
    `SELECT o.id AS order_id, o.number AS order_number, o.status AS order_status, o.due_date,
            p.code AS product_code, p.description AS product_description,
            m.qty_required, m.qty_picked, GREATEST(m.qty_required - m.qty_picked, 0) AS pending,
            opr.name AS picked_by_name, m.picked_at
     FROM mrp.order_materials m
     JOIN mrp.production_orders o ON o.id = m.order_id
     JOIN mrp.items p ON p.id = o.item_id
     LEFT JOIN mrp.operators opr ON opr.id = m.picked_by
     WHERE m.item_id = ? AND o.status IN ${OPEN}
     ORDER BY COALESCE(o.due_date, '9999'), o.id`,
    item.id,
  );
  const incoming = await all<StockDetail['incoming_orders'][number]>(
    db,
    `SELECT id, number, status, quantity, due_date FROM mrp.production_orders
     WHERE item_id = ? AND status IN ${OPEN} ORDER BY COALESCE(due_date, '9999'), id`,
    item.id,
  );
  return { ...withTotals(raw), allocations, incoming_orders: incoming };
}
