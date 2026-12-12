import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { createPurchaseOrder, nextDocNumber, purchaseSuggestions, type PurchaseOrderDetail } from './purchasing.ts';
import type { PurchaseScan, PurchaseScanDetail, ScanLine } from './supply-types.ts';

/*
 * Purchase scan (varredura): Compras presses a button, the system checks every purchased item and
 * input against reservations, safety stock, stock and open purchases, and saves what is missing as a
 * dated list (LC-000001). OCs are created from the list's lines; each line shows the OC it became.
 * A new scan replaces the open list (status SUBSTITUIDA), so there is always one current list.
 */

const SCAN_SELECT = `
  SELECT s.id, s.number, s.status, s.created_at, c.name AS created_by_name,
         (SELECT COUNT(*) FROM mrp.purchase_scan_lines l WHERE l.scan_id = s.id) AS lines_count,
         (SELECT COUNT(*) FROM mrp.purchase_scan_lines l WHERE l.scan_id = s.id AND l.purchase_order_line_id IS NOT NULL) AS ordered_count
  FROM mrp.purchase_scans s LEFT JOIN mrp.operators c ON c.id = s.created_by`;

const SCAN_LIST_LIMIT = 30;

export const listScans = (db: Db): Promise<PurchaseScan[]> =>
  all<PurchaseScan>(db, `${SCAN_SELECT} ORDER BY s.id DESC LIMIT ${SCAN_LIST_LIMIT}`);

interface RawLine extends Omit<ScanLine, 'sales_orders'> { sales_order_ids: string }

export async function getScan(db: Db, id: number): Promise<PurchaseScanDetail> {
  const scan = await one<PurchaseScan>(db, `${SCAN_SELECT} WHERE s.id = ?`, id);
  if (!scan) throw notFound('Lista de compra');
  const raw = await all<RawLine>(
    db,
    `SELECT l.id, l.item_id, i.code, i.description, i.type, i.unit, l.stock, l.reserved, l.safety_stock, l.incoming, l.suggested,
            l.supplier_id, sp.name AS supplier_name, l.sales_order_ids, po.id AS purchase_order_id, po.number AS purchase_order_number
     FROM mrp.purchase_scan_lines l JOIN mrp.items i ON i.id = l.item_id
     LEFT JOIN mrp.suppliers sp ON sp.id = l.supplier_id
     LEFT JOIN mrp.purchase_order_lines pol ON pol.id = l.purchase_order_line_id
     LEFT JOIN mrp.purchase_orders po ON po.id = pol.purchase_order_id
     WHERE l.scan_id = ? ORDER BY sp.name NULLS LAST, i.code`,
    id,
  );
  const ids = [...new Set(raw.flatMap((l) => parseIds(l.sales_order_ids)))];
  const orders = ids.length === 0 ? [] : await all<{ id: number; number: string }>(
    db, `SELECT id, number FROM mrp.sales_orders WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids,
  );
  const lines = raw.map(({ sales_order_ids, ...line }) => ({
    ...line,
    sales_orders: parseIds(sales_order_ids).map((soId) => orders.find((o) => o.id === soId)).filter((o): o is { id: number; number: string } => !!o),
  }));
  return { ...scan, lines };
}

function parseIds(json: string): number[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((n): n is number => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

/** Runs the scan and saves the list; with nothing to buy the list is saved already CONCLUIDA (empty). */
export function runScan(db: Db): Promise<PurchaseScanDetail> {
  return tx(db, async (t) => {
    // Serializes concurrent scans: the counter row is locked until this transaction ends.
    const number = await nextDocNumber(t, 'LC');
    const toBuy = (await purchaseSuggestions(t)).filter((s) => s.kind === 'COMPRA');
    await run(t, "UPDATE mrp.purchase_scans SET status = 'SUBSTITUIDA' WHERE status = 'ABERTA'");
    const id = await insert(
      t, 'INSERT INTO mrp.purchase_scans (number, status, created_by, created_at) VALUES (?, ?, ?, ?)',
      number, toBuy.length === 0 ? 'CONCLUIDA' : 'ABERTA', currentActor()?.id ?? null, nowStamp(),
    );
    for (const s of toBuy) {
      await run(
        t,
        `INSERT INTO mrp.purchase_scan_lines (scan_id, item_id, stock, reserved, safety_stock, incoming, suggested, supplier_id, sales_order_ids)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, s.item_id, s.stock, s.reserved, s.safety_stock, s.incoming, s.suggested, s.supplier_id, JSON.stringify(s.sales_orders.map((o) => o.id)),
      );
    }
    return getScan(t, id);
  });
}

export interface ScanOrderInput {
  supplierId: number;
  expectedDate?: string | null;
  lines: Array<{ lineId: number; quantity: number; unitPrice?: number | null }>;
}

/** Creates an OC from lines of the open list; the list closes when every line became an OC. */
export function orderFromScan(db: Db, scanId: number, input: ScanOrderInput): Promise<{ scan: PurchaseScanDetail; order: PurchaseOrderDetail }> {
  return tx(db, async (t) => {
    const scan = await one<{ status: string; number: string }>(t, 'SELECT status, number FROM mrp.purchase_scans WHERE id = ? FOR UPDATE', scanId);
    if (!scan) throw notFound('Lista de compra');
    if (scan.status !== 'ABERTA') throw conflict(`A ${scan.number} não está aberta: rode uma varredura nova.`);
    if (input.lines.length === 0) throw badRequest('Escolha pelo menos um item da lista.');
    const ids = input.lines.map((l) => l.lineId);
    if (new Set(ids).size !== ids.length) throw badRequest('O mesmo item aparece mais de uma vez.');
    const chosen = await all<{ id: number; item_id: number; sales_order_ids: string; purchase_order_line_id: number | null; code: string }>(
      t,
      `SELECT l.id, l.item_id, l.sales_order_ids, l.purchase_order_line_id, i.code FROM mrp.purchase_scan_lines l JOIN mrp.items i ON i.id = l.item_id
       WHERE l.scan_id = ? AND l.id IN (${ids.map(() => '?').join(', ')})`,
      scanId, ...ids,
    );
    if (chosen.length !== ids.length) throw badRequest('Um dos itens não pertence a esta lista.');
    const done = chosen.find((l) => l.purchase_order_line_id !== null);
    if (done) throw conflict(`${done.code} já virou OC nesta lista.`);
    const lineOf = (lineId: number) => chosen.find((c) => c.id === lineId)!;
    const order = await createPurchaseOrder(t, {
      supplierId: input.supplierId,
      expectedDate: input.expectedDate ?? null,
      notes: `Gerada da ${scan.number}`,
      lines: input.lines.map((l) => ({ itemId: lineOf(l.lineId).item_id, quantity: l.quantity, unitPrice: l.unitPrice ?? null, salesOrderIds: parseIds(lineOf(l.lineId).sales_order_ids) })),
    });
    for (const poLine of order.lines) {
      const scanLine = chosen.find((c) => c.item_id === poLine.item_id);
      if (scanLine) await run(t, 'UPDATE mrp.purchase_scan_lines SET purchase_order_line_id = ? WHERE id = ?', poLine.id, scanLine.id);
    }
    const left = await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM mrp.purchase_scan_lines WHERE scan_id = ? AND purchase_order_line_id IS NULL', scanId);
    if (!Number(left?.n)) await run(t, "UPDATE mrp.purchase_scans SET status = 'CONCLUIDA' WHERE id = ?", scanId);
    return { scan: await getScan(t, scanId), order };
  });
}
