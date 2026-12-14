import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { nextDocNumber } from './purchasing.ts';
import type { ReceivableOrder, Receipt, ReceiptDetail, ReceiptStatus } from './supply-types.ts';
import { receiveIntoPlate, storageLocation } from './inventory.ts';

/*
 * Receiving (Recebimento). Every entry of purchased material goes through a supplier note:
 *  1. the note is entered against an open OC (same supplier, OC items only, never more than is
 *     still to come, counting other notes waiting for the check) → AGUARDANDO_CONFERENCIA;
 *  2. the dock counts what physically arrived and confirms → RECEBIDA: the counted quantity enters
 *     the stock and the OC line; less than the note requires a note about the difference.
 */

const EPSILON = 1e-9;
const round = (value: number): number => Math.round(value * 10000) / 10000;
const blankToNull = (value: string | null | undefined): string | null => value?.trim() || null;

const RECEIPT_SELECT = `
  SELECT r.id, r.number, r.purchase_order_id, po.number AS purchase_order_number, r.supplier_id, s.name AS supplier_name,
         r.invoice_number, r.invoice_series, r.invoice_date, r.status, r.notes, r.created_at, cb.name AS created_by_name,
         r.checked_at, kb.name AS checked_by_name, r.check_notes,
         (SELECT SUM(l.invoice_qty * l.unit_price) FROM mrp.receipt_lines l WHERE l.receipt_id = r.id) AS total,
         (SELECT COUNT(*) FROM mrp.receipt_lines l WHERE l.receipt_id = r.id) AS lines_count
  FROM mrp.receipts r JOIN mrp.purchase_orders po ON po.id = r.purchase_order_id JOIN mrp.suppliers s ON s.id = r.supplier_id
  LEFT JOIN mrp.operators cb ON cb.id = r.created_by LEFT JOIN mrp.operators kb ON kb.id = r.checked_by`;

const RECEIPT_LIST_LIMIT = 200;

export function listReceipts(db: Db, status?: ReceiptStatus): Promise<Receipt[]> {
  return status
    ? all<Receipt>(db, `${RECEIPT_SELECT} WHERE r.status = ? ORDER BY r.id DESC LIMIT ${RECEIPT_LIST_LIMIT}`, status)
    : all<Receipt>(db, `${RECEIPT_SELECT} ORDER BY r.id DESC LIMIT ${RECEIPT_LIST_LIMIT}`);
}

export async function getReceipt(db: Db, id: number): Promise<ReceiptDetail> {
  const receipt = await one<Receipt>(db, `${RECEIPT_SELECT} WHERE r.id = ?`, id);
  if (!receipt) throw notFound('Nota de entrada');
  const lines = await all<ReceiptDetail['lines'][number]>(
    db,
    `SELECT l.id, l.purchase_order_line_id, l.item_id, i.code AS item_code, i.description AS item_description, i.unit,
            l.invoice_qty, l.unit_price, l.checked_qty, pol.quantity AS ordered_qty, pol.received_qty
     FROM mrp.receipt_lines l JOIN mrp.items i ON i.id = l.item_id JOIN mrp.purchase_order_lines pol ON pol.id = l.purchase_order_line_id
     WHERE l.receipt_id = ? ORDER BY pol.seq`,
    id,
  );
  const plates = await all<ReceiptDetail['plates'][number]>(
    db,
    `SELECT p.code, i.code AS item_code, i.description AS item_description, i.unit, p.initial_qty AS qty, l.code AS location_code
     FROM mrp.license_plates p JOIN mrp.items i ON i.id = p.item_id JOIN mrp.locations l ON l.id = p.location_id
     WHERE p.receipt_id = ? AND p.origin = 'RECEBIMENTO' ORDER BY p.id`,
    id,
  );
  return { ...receipt, lines, plates };
}

/** Quantity of an OC line already on notes waiting for the check (not in stock yet). */
const PENDING_IN_NOTES = `
  COALESCE((SELECT SUM(rl.invoice_qty) FROM mrp.receipt_lines rl JOIN mrp.receipts rr ON rr.id = rl.receipt_id
            WHERE rl.purchase_order_line_id = l.id AND rr.status = 'AGUARDANDO_CONFERENCIA'), 0)`;

/** OCs still expecting goods, with what each line can still take on a new note. */
export async function receivableOrders(db: Db): Promise<ReceivableOrder[]> {
  const orders = await all<Omit<ReceivableOrder, 'lines'>>(
    db,
    `SELECT p.id, p.number, p.supplier_id, s.name AS supplier_name, p.expected_date
     FROM mrp.purchase_orders p JOIN mrp.suppliers s ON s.id = p.supplier_id
     WHERE p.status IN ('ABERTA','PARCIAL') ORDER BY p.expected_date NULLS LAST, p.id`,
  );
  if (orders.length === 0) return [];
  const lines = await all<ReceivableOrder['lines'][number] & { purchase_order_id: number }>(
    db,
    `SELECT l.purchase_order_id, l.id, l.item_id, i.code AS item_code, i.description AS item_description, i.unit,
            l.quantity, l.received_qty, ${PENDING_IN_NOTES} AS pending_in_notes, 0 AS available, l.unit_price
     FROM mrp.purchase_order_lines l JOIN mrp.items i ON i.id = l.item_id
     WHERE l.purchase_order_id IN (${orders.map(() => '?').join(', ')}) ORDER BY l.seq`,
    ...orders.map((o) => o.id),
  );
  return orders.map((o) => ({
    ...o,
    lines: lines.filter((l) => l.purchase_order_id === o.id).map(({ purchase_order_id: _po, ...l }) => ({
      ...l, pending_in_notes: round(Number(l.pending_in_notes)), available: round(Math.max(l.quantity - l.received_qty - Number(l.pending_in_notes), 0)),
    })),
  }));
}

export interface ReceiptInput {
  purchaseOrderId: number;
  invoiceNumber: string;
  invoiceSeries?: string | null;
  invoiceDate: string;
  notes?: string | null;
  lines: Array<{ lineId: number; quantity: number; unitPrice?: number | null }>;
}

/** Enters a supplier note against an OC; nothing goes into stock until the check. */
export function createReceipt(db: Db, input: ReceiptInput): Promise<ReceiptDetail> {
  return tx(db, async (t) => {
    const po = await one<{ id: number; number: string; status: string; supplier_id: number }>(
      t, 'SELECT id, number, status, supplier_id FROM mrp.purchase_orders WHERE id = ? FOR UPDATE', input.purchaseOrderId,
    );
    if (!po) throw notFound('Ordem de compra');
    if (po.status !== 'ABERTA' && po.status !== 'PARCIAL') throw conflict(`A ${po.number} está ${po.status.toLowerCase()}: não recebe mais nada.`);
    const lines = input.lines.filter((l) => l.quantity > 0);
    if (lines.length === 0) throw badRequest('Informe a quantidade da nota de pelo menos um item.');
    const ids = lines.map((l) => l.lineId);
    if (new Set(ids).size !== ids.length) throw badRequest('O mesmo item aparece mais de uma vez na nota.');
    const invoiceNumber = input.invoiceNumber.trim();
    const series = blankToNull(input.invoiceSeries) ?? '1';
    const same = await one<{ number: string }>(
      t, "SELECT number FROM mrp.receipts WHERE supplier_id = ? AND lower(invoice_number) = lower(?) AND lower(invoice_series) = lower(?) AND status <> 'CANCELADA'",
      po.supplier_id, invoiceNumber, series,
    );
    if (same) throw conflict(`A nota ${invoiceNumber} série ${series} deste fornecedor já foi lançada (${same.number}).`);
    const id = await insert(
      t,
      `INSERT INTO mrp.receipts (number, purchase_order_id, supplier_id, invoice_number, invoice_series, invoice_date, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      await nextDocNumber(t, 'REC'), po.id, po.supplier_id, invoiceNumber, series, input.invoiceDate, blankToNull(input.notes), currentActor()?.id ?? null, nowStamp(),
    );
    for (const entry of lines) {
      const line = await one<{ id: number; item_id: number; code: string; quantity: number; received_qty: number; pending: number; unit_price: number | null }>(
        t,
        `SELECT l.id, l.item_id, i.code, l.quantity, l.received_qty, ${PENDING_IN_NOTES} AS pending, l.unit_price
         FROM mrp.purchase_order_lines l JOIN mrp.items i ON i.id = l.item_id WHERE l.id = ? AND l.purchase_order_id = ?`,
        entry.lineId, po.id,
      );
      if (!line) throw badRequest(`Um dos itens não pertence à ${po.number}.`);
      const available = round(line.quantity - line.received_qty - Number(line.pending));
      if (entry.quantity > available + EPSILON) {
        throw badRequest(`${line.code}: a ${po.number} só espera mais ${Math.max(available, 0)} (contando notas aguardando conferência).`);
      }
      await run(
        t, 'INSERT INTO mrp.receipt_lines (receipt_id, purchase_order_line_id, item_id, invoice_qty, unit_price) VALUES (?, ?, ?, ?, ?)',
        id, line.id, line.item_id, entry.quantity, entry.unitPrice ?? line.unit_price,
      );
    }
    return getReceipt(t, id);
  });
}

export interface CheckInput {
  lines: Array<{ lineId: number; checkedQty: number }>;
  notes?: string | null;
  /** Storage location where the goods are put (one plate per line); default RECEBIMENTO. */
  locationCode?: string | null;
}

const DEFAULT_RECEIVING_LOCATION = 'RECEBIMENTO';

/** Physical check at the dock: the counted quantity enters the stock (one plate per line, at the chosen location) and the OC. */
export function checkReceipt(db: Db, id: number, input: CheckInput): Promise<ReceiptDetail> {
  return tx(db, async (t) => {
    const receipt = await one<{ number: string; status: ReceiptStatus; purchase_order_id: number }>(
      t, 'SELECT number, status, purchase_order_id FROM mrp.receipts WHERE id = ? FOR UPDATE', id,
    );
    if (!receipt) throw notFound('Nota de entrada');
    if (receipt.status !== 'AGUARDANDO_CONFERENCIA') throw conflict(`A ${receipt.number} já foi ${receipt.status === 'RECEBIDA' ? 'conferida' : 'cancelada'}.`);
    await one(t, 'SELECT id FROM mrp.purchase_orders WHERE id = ? FOR UPDATE', receipt.purchase_order_id);
    const lines = await all<{ id: number; purchase_order_line_id: number; item_id: number; invoice_qty: number; code: string; quantity: number; received_qty: number }>(
      t,
      `SELECT l.id, l.purchase_order_line_id, l.item_id, l.invoice_qty, i.code, pol.quantity, pol.received_qty
       FROM mrp.receipt_lines l JOIN mrp.items i ON i.id = l.item_id JOIN mrp.purchase_order_lines pol ON pol.id = l.purchase_order_line_id
       WHERE l.receipt_id = ?`,
      id,
    );
    let short = false;
    for (const line of lines) {
      const entry = input.lines.find((e) => e.lineId === line.id);
      if (!entry) throw badRequest(`Informe quanto chegou de ${line.code} (pode ser 0).`);
      const counted = round(entry.checkedQty);
      if (counted < 0) throw badRequest('Quantidade conferida não pode ser negativa.');
      if (counted > line.invoice_qty + EPSILON) throw badRequest(`${line.code}: conferido (${counted}) maior que a nota (${line.invoice_qty}). Lance outra nota para o excedente.`);
      if (counted > line.quantity - line.received_qty + EPSILON) throw badRequest(`${line.code}: a OC só espera mais ${round(line.quantity - line.received_qty)}.`);
      if (counted < line.invoice_qty - EPSILON) short = true;
    }
    const notes = blankToNull(input.notes);
    if (short && !notes) throw badRequest('Chegou menos do que a nota: descreva a divergência.');
    const location = await storageLocation(t, input.locationCode?.trim() || DEFAULT_RECEIVING_LOCATION);
    for (const line of lines) {
      const counted = round(input.lines.find((e) => e.lineId === line.id)!.checkedQty);
      await run(t, 'UPDATE mrp.receipt_lines SET checked_qty = ? WHERE id = ?', counted, line.id);
      if (counted <= 0) continue;
      await run(t, 'UPDATE mrp.purchase_order_lines SET received_qty = received_qty + ? WHERE id = ?', counted, line.purchase_order_line_id);
      await receiveIntoPlate(t, {
        type: 'RECEBIMENTO', itemId: line.item_id, qty: counted, location, origin: 'RECEBIMENTO',
        refs: { receiptId: id, purchaseOrderId: receipt.purchase_order_id },
      });
    }
    await run(
      t, "UPDATE mrp.receipts SET status = 'RECEBIDA', checked_by = ?, checked_at = ?, check_notes = ?, location_id = ? WHERE id = ?",
      currentActor()?.id ?? null, nowStamp(), notes, location.id, id,
    );
    await refreshPurchaseStatus(t, receipt.purchase_order_id);
    return getReceipt(t, id);
  });
}

/** OC status from its lines: everything received → RECEBIDA, something → PARCIAL. */
async function refreshPurchaseStatus(t: Db, purchaseOrderId: number): Promise<void> {
  const row = await one<{ pending: number; received: number }>(
    t,
    `SELECT COUNT(*) FILTER (WHERE received_qty < quantity - ${EPSILON}) AS pending, COUNT(*) FILTER (WHERE received_qty > 0) AS received
     FROM mrp.purchase_order_lines WHERE purchase_order_id = ?`,
    purchaseOrderId,
  );
  const done = !Number(row?.pending);
  const status = done ? 'RECEBIDA' : Number(row?.received) ? 'PARCIAL' : 'ABERTA';
  await run(t, 'UPDATE mrp.purchase_orders SET status = ?, closed_at = ? WHERE id = ?', status, done ? nowStamp() : null, purchaseOrderId);
}

/** A note entered by mistake, before the check. */
export function cancelReceipt(db: Db, id: number, reason: string): Promise<ReceiptDetail> {
  return tx(db, async (t) => {
    const receipt = await one<{ number: string; status: ReceiptStatus }>(t, 'SELECT number, status FROM mrp.receipts WHERE id = ? FOR UPDATE', id);
    if (!receipt) throw notFound('Nota de entrada');
    if (receipt.status !== 'AGUARDANDO_CONFERENCIA') throw conflict(`Só nota aguardando conferência pode ser cancelada (${receipt.number} está ${receipt.status === 'RECEBIDA' ? 'recebida' : 'cancelada'}).`);
    if (!reason.trim()) throw badRequest('Informe o motivo do cancelamento.');
    await run(t, "UPDATE mrp.receipts SET status = 'CANCELADA', check_notes = ?, checked_by = ?, checked_at = ? WHERE id = ?", reason.trim(), currentActor()?.id ?? null, nowStamp(), id);
    return getReceipt(t, id);
  });
}
