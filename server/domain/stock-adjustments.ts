import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { AppError, all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { nextDocNumber } from './purchasing.ts';
import { adjustLoose, adjustPlate, lockPlateByCode, receiveIntoPlate, storageLocation } from './inventory.ts';
import type { AdjustmentReason, AdjustmentStatus, StockAdjustment } from './supply-types.ts';

/*
 * Stock adjustment by request (AJ-000001): nobody changes a balance directly. Anyone opens a request
 * with the item, what was counted, the balance the system showed (saved automatically), the reason
 * and who asked. Compras or PPCP approves (the difference is applied to the balance) or rejects.
 * The person who asked cannot approve it (except the owner/master account).
 * With a license plate, the count is of that plate and approval corrects the plate. Without one, found stock
 * becomes a new plate at the location given (or stays without address) and a shortage comes off the balance
 * without address.
 */

const EPSILON = 1e-9;
const round = (value: number): number => Math.round(value * 10000) / 10000;

const ADJUSTMENT_SELECT = `
  SELECT a.id, a.number, a.item_id, i.code AS item_code, i.description AS item_description, i.unit,
         a.system_qty, a.counted_qty, a.counted_qty - a.system_qty AS difference, i.stock AS current_stock,
         a.reason, a.notes, a.status, a.requested_at, rb.name AS requested_by_name,
         a.decided_at, db.name AS decided_by_name, a.decision_note, a.stock_before, a.stock_after,
         lp.code AS plate_code, l.code AS location_code
  FROM mrp.stock_adjustments a JOIN mrp.items i ON i.id = a.item_id
  LEFT JOIN mrp.operators rb ON rb.id = a.requested_by LEFT JOIN mrp.operators db ON db.id = a.decided_by
  LEFT JOIN mrp.license_plates lp ON lp.id = a.plate_id LEFT JOIN mrp.locations l ON l.id = a.location_id`;

const LIST_LIMIT = 300;

const withRounding = (a: StockAdjustment): StockAdjustment => ({ ...a, difference: round(Number(a.difference)) });

export async function listAdjustments(db: Db, filter: { status?: AdjustmentStatus; mine?: number } = {}): Promise<StockAdjustment[]> {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filter.status) { where.push('a.status = ?'); params.push(filter.status); }
  if (filter.mine) { where.push('a.requested_by = ?'); params.push(filter.mine); }
  const rows = await all<StockAdjustment>(
    db, `${ADJUSTMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY CASE WHEN a.status = 'PENDENTE' THEN 0 ELSE 1 END, a.id DESC LIMIT ${LIST_LIMIT}`, ...params,
  );
  return rows.map(withRounding);
}

export async function getAdjustment(db: Db, id: number): Promise<StockAdjustment> {
  const row = await one<StockAdjustment>(db, `${ADJUSTMENT_SELECT} WHERE a.id = ?`, id);
  if (!row) throw notFound('Requisição de ajuste');
  return withRounding(row);
}

export interface AdjustmentInput {
  itemId: number;
  countedQty: number;
  reason: AdjustmentReason;
  notes: string;
  plateCode?: string | null;
  locationCode?: string | null;
}

export function requestAdjustment(db: Db, input: AdjustmentInput): Promise<StockAdjustment> {
  return tx(db, async (t) => {
    const plate = input.plateCode?.trim() ? await lockPlateByCode(t, input.plateCode) : null;
    const itemId = plate?.item_id ?? input.itemId;
    const item = await one<{ code: string; stock: number; active: number }>(t, 'SELECT code, stock, active FROM mrp.items WHERE id = ? FOR UPDATE', itemId);
    if (!item) throw notFound('Item');
    if (!item.active) throw badRequest(`O item ${item.code} está desativado.`);
    const notes = input.notes.trim();
    if (!notes) throw badRequest('Explique o motivo do ajuste.');
    const counted = round(input.countedQty);
    if (counted < 0) throw badRequest('A quantidade contada não pode ser negativa.');
    const shown = plate ? (plate.status === 'ATIVA' ? round(plate.qty) : 0) : item.stock;
    const what = plate ? `a placa ${plate.code}` : 'o sistema';
    if (Math.abs(counted - shown) < EPSILON) throw badRequest(`O físico bate com ${what} (${shown}): não há o que ajustar.`);
    const location = !plate && input.locationCode?.trim() ? await storageLocation(t, input.locationCode) : null;
    const pending = await one<{ number: string }>(t, "SELECT number FROM mrp.stock_adjustments WHERE item_id = ? AND status = 'PENDENTE'", itemId);
    if (pending) throw conflict(`Já existe a ${pending.number} pendente para ${item.code}. Aguarde a decisão.`);
    const id = await insert(
      t,
      `INSERT INTO mrp.stock_adjustments (number, item_id, system_qty, counted_qty, reason, notes, requested_by, requested_at, plate_id, location_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      await nextDocNumber(t, 'AJ'), itemId, shown, counted, input.reason, notes, currentActor()?.id ?? null, nowStamp(),
      plate?.id ?? null, location?.id ?? null,
    );
    return getAdjustment(t, id);
  });
}

interface PendingAdjustment {
  number: string;
  item_id: number;
  system_qty: number;
  counted_qty: number;
  requested_by: number | null;
  plate_id: number | null;
  location_id: number | null;
  location_code: string | null;
}

async function lockPending(t: Db, id: number): Promise<PendingAdjustment> {
  const row = await one<PendingAdjustment & { status: AdjustmentStatus }>(
    t,
    `SELECT a.number, a.status, a.item_id, a.system_qty, a.counted_qty, a.requested_by, a.plate_id, a.location_id, l.code AS location_code
     FROM mrp.stock_adjustments a LEFT JOIN mrp.locations l ON l.id = a.location_id WHERE a.id = ? FOR UPDATE OF a`,
    id,
  );
  if (!row) throw notFound('Requisição de ajuste');
  if (row.status !== 'PENDENTE') throw conflict(`A ${row.number} já foi ${row.status === 'APROVADO' ? 'aprovada' : 'reprovada'}.`);
  return row;
}

/** Whoever asked cannot decide their own request, unless it is the owner (master) account. */
async function assertNotOwnRequest(t: Db, requestedBy: number | null): Promise<void> {
  const actor = currentActor();
  if (!actor || requestedBy === null || actor.id !== requestedBy) return;
  const master = await one<{ is_master: number }>(t, 'SELECT is_master FROM mrp.operators WHERE id = ?', actor.id);
  if (master?.is_master !== 1) throw new AppError(403, 'Quem pediu o ajuste não pode aprovar ou reprovar o próprio pedido.');
}

/**
 * Applies the difference counted − shown-at-request to the balance now. Using the difference (not the
 * count) keeps movements made after the count (picking, receiving) in the balance.
 */
export function approveAdjustment(db: Db, id: number, note: string | null): Promise<StockAdjustment> {
  return tx(db, async (t) => {
    const request = await lockPending(t, id);
    await assertNotOwnRequest(t, request.requested_by);
    const item = await one<{ code: string; stock: number }>(t, 'SELECT code, stock FROM mrp.items WHERE id = ? FOR UPDATE', request.item_id);
    if (!item) throw notFound('Item');
    const difference = round(request.counted_qty - request.system_qty);
    if (round(item.stock + difference) < -EPSILON) {
      throw conflict(`${item.code}: o saldo mudou desde a contagem e ficaria negativo (${round(item.stock + difference)}). Reprove e peça uma contagem nova.`);
    }
    await applyDifference(t, request, difference, id);
    const after = (await one<{ stock: number }>(t, 'SELECT stock FROM mrp.items WHERE id = ?', request.item_id))?.stock ?? item.stock;
    await run(
      t, "UPDATE mrp.stock_adjustments SET status = 'APROVADO', decided_by = ?, decided_at = ?, decision_note = ?, stock_before = ?, stock_after = ? WHERE id = ?",
      currentActor()?.id ?? null, nowStamp(), note?.trim() || null, item.stock, after, id,
    );
    return getAdjustment(t, id);
  });
}

/** Plate → the plate is corrected; found stock with a location → new plate there; else the balance without address. */
async function applyDifference(t: Db, request: PendingAdjustment, difference: number, adjustmentId: number): Promise<void> {
  const refs = { adjustmentId, note: request.number };
  if (request.plate_id !== null) {
    await adjustPlate(t, request.plate_id, difference, refs);
  } else if (difference > 0 && request.location_code) {
    const location = await storageLocation(t, request.location_code);
    await receiveIntoPlate(t, { type: 'AJUSTE', itemId: request.item_id, qty: difference, location, origin: 'AJUSTE', refs });
  } else {
    await adjustLoose(t, request.item_id, difference, refs);
  }
}

export function rejectAdjustment(db: Db, id: number, note: string): Promise<StockAdjustment> {
  return tx(db, async (t) => {
    const request = await lockPending(t, id);
    await assertNotOwnRequest(t, request.requested_by);
    if (!note.trim()) throw badRequest('Informe o motivo da reprovação.');
    await run(
      t, "UPDATE mrp.stock_adjustments SET status = 'REPROVADO', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?",
      currentActor()?.id ?? null, nowStamp(), note.trim(), id,
    );
    return getAdjustment(t, id);
  });
}
