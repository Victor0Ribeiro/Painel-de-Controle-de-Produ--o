import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { nextDocNumber } from './purchasing.ts';
import { SALES_COMMITTED } from './stock.ts';
import { takeStock } from './inventory.ts';

/*
 * Shipping (phase 6): an approved sales order leaves with what is held for it (reserved at approval plus what its
 * orders produced). Partial shipments are allowed; when everything left, the sales order becomes EXPEDIDA.
 */

export interface ShippableLine {
  line_id: number; item_id: number; item_code: string; item_description: string; unit: string;
  quantity: number; shipped_qty: number;
  /** Held for this line now: can be shipped. */
  ready: number;
}

export interface ShippableOrder {
  id: number; number: string; customer_name: string; due_date: string; customer_ref: string | null;
  lines: ShippableLine[];
}

export interface Shipment {
  id: number; number: string; sales_order_id: number; sales_order_number: string; customer_name: string;
  invoice: string | null; carrier: string | null; notes: string | null; created_at: string; created_by_name: string | null;
  lines: Array<{ item_code: string; item_description: string; unit: string; quantity: number }>;
}

/** Approved sales orders with what is ready to ship per line. */
export async function shippableOrders(db: Db): Promise<ShippableOrder[]> {
  const orders = await all<Omit<ShippableOrder, 'lines'>>(
    db,
    `SELECT s.id, s.number, c.name AS customer_name, s.due_date, s.customer_ref FROM mrp.sales_orders s
     JOIN mrp.customers c ON c.id = s.customer_id WHERE s.status = 'APROVADA' ORDER BY s.due_date, s.id`,
  );
  const lines = await all<ShippableLine & { sales_order_id: number }>(
    db,
    `SELECT l.sales_order_id, l.id AS line_id, l.item_id, i.code AS item_code, i.description AS item_description, i.unit,
            l.quantity, l.shipped_qty, COALESCE(c.committed, 0) AS ready
     FROM mrp.sales_order_lines l JOIN mrp.items i ON i.id = l.item_id
     LEFT JOIN (${SALES_COMMITTED}) c ON c.line_id = l.id
     JOIN mrp.sales_orders s ON s.id = l.sales_order_id WHERE s.status = 'APROVADA' ORDER BY l.seq`,
  );
  return orders.map((o) => ({ ...o, lines: lines.filter((l) => l.sales_order_id === o.id).map(({ sales_order_id: _drop, ...l }) => l) }));
}

export interface ShipInput {
  salesOrderId: number;
  invoice?: string | null;
  carrier?: string | null;
  notes?: string | null;
  lines: Array<{ lineId: number; quantity: number }>;
}

export function shipSalesOrder(db: Db, input: ShipInput): Promise<Shipment> {
  return tx(db, async (t) => {
    const order = await one<{ status: string; number: string }>(t, 'SELECT status, number FROM mrp.sales_orders WHERE id = ? FOR UPDATE', input.salesOrderId);
    if (!order) throw notFound('Pedido de venda');
    if (order.status !== 'APROVADA') throw conflict(`Só pedido aprovado pode ser expedido (${order.number} está ${order.status.toLowerCase()}).`);
    const lines = input.lines.filter((l) => l.quantity > 0);
    if (lines.length === 0) throw badRequest('Informe a quantidade a expedir de pelo menos um item.');
    const ready = new Map((await shippableOrders(t)).find((o) => o.id === input.salesOrderId)?.lines.map((l) => [l.line_id, l]) ?? []);
    const id = await insert(
      t, 'INSERT INTO mrp.shipments (number, sales_order_id, invoice, carrier, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      await nextDocNumber(t, 'EXP'), input.salesOrderId, input.invoice?.trim() || null, input.carrier?.trim() || null,
      input.notes?.trim() || null, currentActor()?.id ?? null, nowStamp(),
    );
    for (const entry of lines) {
      const line = ready.get(entry.lineId);
      if (!line) throw badRequest('Item não pertence a este pedido.');
      if (entry.quantity > line.ready + 1e-9) {
        throw badRequest(`${line.item_code}: há ${line.ready} ${line.unit} prontos para este pedido; aguarde a produção do restante.`);
      }
      // Plates at EXPEDICAO go first, then the oldest plates, then stock without address.
      await takeStock(t, {
        itemId: line.item_id, qty: entry.quantity, type: 'EXPEDICAO', preferLocationCode: 'EXPEDICAO',
        refs: { salesOrderId: input.salesOrderId, shipmentId: id, note: order.number },
      });
      await run(t, 'UPDATE mrp.sales_order_lines SET shipped_qty = shipped_qty + ? WHERE id = ?', entry.quantity, entry.lineId);
      await run(t, 'INSERT INTO mrp.shipment_lines (shipment_id, sales_order_line_id, quantity) VALUES (?, ?, ?)', id, entry.lineId, entry.quantity);
    }
    const open = await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM mrp.sales_order_lines WHERE sales_order_id = ? AND shipped_qty < quantity', input.salesOrderId);
    if (!Number(open?.n)) await run(t, "UPDATE mrp.sales_orders SET status = 'EXPEDIDA' WHERE id = ?", input.salesOrderId);
    const [shipment] = await listShipments(t, id);
    if (!shipment) throw notFound('Expedição');
    return shipment;
  });
}

/** Shipments, newest first (or one, by id). */
export async function listShipments(db: Db, onlyId?: number): Promise<Shipment[]> {
  const rows = await all<Omit<Shipment, 'lines'>>(
    db,
    `SELECT sh.id, sh.number, sh.sales_order_id, s.number AS sales_order_number, c.name AS customer_name, sh.invoice, sh.carrier,
            sh.notes, sh.created_at, p.name AS created_by_name
     FROM mrp.shipments sh JOIN mrp.sales_orders s ON s.id = sh.sales_order_id JOIN mrp.customers c ON c.id = s.customer_id
     LEFT JOIN mrp.operators p ON p.id = sh.created_by ${onlyId ? 'WHERE sh.id = ?' : ''} ORDER BY sh.id DESC LIMIT 200`,
    ...(onlyId ? [onlyId] : []),
  );
  const lines = await all<Shipment['lines'][number] & { shipment_id: number }>(
    db,
    `SELECT sl.shipment_id, i.code AS item_code, i.description AS item_description, i.unit, sl.quantity
     FROM mrp.shipment_lines sl JOIN mrp.sales_order_lines l ON l.id = sl.sales_order_line_id JOIN mrp.items i ON i.id = l.item_id`,
  );
  return rows.map((r) => ({ ...r, lines: lines.filter((l) => l.shipment_id === r.id).map(({ shipment_id: _drop, ...l }) => l) }));
}
