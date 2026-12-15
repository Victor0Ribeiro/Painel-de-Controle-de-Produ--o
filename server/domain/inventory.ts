import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, notFound, nowStamp, one, run } from './common.ts';
import { normalizeLocationCode } from './codes.ts';
import type { LocationKind, MovementType, PlateOrigin } from './inventory-types.ts';

/*
 * Stock by location and license plate. Every change of an item's balance goes through recordMovement,
 * which changes items.stock and writes the history line in the same transaction.
 *
 * - items.stock is the free warehouse balance: plates in storage locations that are not blocked, plus
 *   stock still without an address (the balance from before plates, until it is addressed).
 * - Plates live only in storage locations. Picking takes from plates (or the loose balance) and leaves
 *   the material at the consumption location of the step; the step consumes it when it starts.
 * - A blocked storage location (quarantine) holds plates that do not count as free stock.
 * Callers run inside a transaction (tx) and pass it as `t`.
 */

const EPSILON = 1e-9;
const round = (value: number): number => Math.round(value * 10000) / 10000;

export interface MovementRefs {
  orderId?: number | null;
  operationId?: number | null;
  orderMaterialId?: number | null;
  salesOrderId?: number | null;
  shipmentId?: number | null;
  purchaseOrderId?: number | null;
  receiptId?: number | null;
  adjustmentId?: number | null;
  maintenanceId?: number | null;
  note?: string | null;
}

interface MovementInput extends MovementRefs {
  type: MovementType;
  itemId: number;
  qty: number;
  stockDelta: number;
  plateId?: number | null;
  toPlateId?: number | null;
  fromLocationId?: number | null;
  toLocationId?: number | null;
}

/** The only place that changes items.stock: applies the delta (never below zero) and writes the history line. */
export async function recordMovement(t: Db, m: MovementInput): Promise<void> {
  const qty = round(m.qty);
  if (qty <= EPSILON) return;
  const delta = round(m.stockDelta);
  let after: number;
  if (Math.abs(delta) > EPSILON) {
    const rows = await all<{ stock: number }>(
      t, 'UPDATE mrp.items SET stock = ROUND((stock + ?)::numeric, 4)::double precision WHERE id = ? AND stock + ? > ? RETURNING stock', delta, m.itemId, delta, -EPSILON,
    );
    if (rows.length === 0) {
      const item = await one<{ code: string; stock: number; unit: string }>(t, 'SELECT code, stock, unit FROM mrp.items WHERE id = ?', m.itemId);
      throw conflict(`Estoque insuficiente de ${item?.code ?? 'item'}: há ${round(item?.stock ?? 0)} ${item?.unit ?? ''} livres.`);
    }
    after = rows[0]!.stock;
  } else {
    after = (await one<{ stock: number }>(t, 'SELECT stock FROM mrp.items WHERE id = ?', m.itemId))?.stock ?? 0;
  }
  await run(
    t,
    `INSERT INTO mrp.stock_movements (created_at, type, item_id, qty, plate_id, to_plate_id, from_location_id, to_location_id,
       stock_delta, stock_after, order_id, operation_id, order_material_id, sales_order_id, shipment_id, purchase_order_id,
       receipt_id, adjustment_id, maintenance_id, person_id, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    nowStamp(), m.type, m.itemId, qty, m.plateId ?? null, m.toPlateId ?? null, m.fromLocationId ?? null, m.toLocationId ?? null,
    delta, round(after), m.orderId ?? null, m.operationId ?? null, m.orderMaterialId ?? null, m.salesOrderId ?? null,
    m.shipmentId ?? null, m.purchaseOrderId ?? null, m.receiptId ?? null, m.adjustmentId ?? null, m.maintenanceId ?? null,
    currentActor()?.id ?? null, m.note?.trim() || null,
  );
}

/* ---------- Locations ---------- */

export interface LocationRow {
  id: number;
  code: string;
  name: string;
  kind: LocationKind;
  process_id: number | null;
  workstation_id: number | null;
  blocked: number;
  active: number;
}

const LOCATION_COLUMNS = 'id, code, name, kind, process_id, workstation_id, blocked, active';

/** True when plates at this location count as free stock. */
const countsAsFree = (location: Pick<LocationRow, 'kind' | 'blocked'>): boolean => location.kind === 'ARMAZENAGEM' && !location.blocked;

export async function locationByCode(t: Db, code: string): Promise<LocationRow> {
  const normalized = normalizeLocationCode(code);
  const row = await one<LocationRow>(t, `SELECT ${LOCATION_COLUMNS} FROM mrp.locations WHERE code = ?`, normalized);
  if (!row) throw notFound(`Endereço ${normalized}`);
  return row;
}

async function locationById(t: Db, id: number): Promise<LocationRow> {
  const row = await one<LocationRow>(t, `SELECT ${LOCATION_COLUMNS} FROM mrp.locations WHERE id = ?`, id);
  if (!row) throw notFound('Endereço');
  return row;
}

/** An active storage location (where plates are kept). */
export async function storageLocation(t: Db, code: string): Promise<LocationRow> {
  const location = await locationByCode(t, code);
  if (location.kind !== 'ARMAZENAGEM') throw badRequest(`${location.code} é endereço de consumo (entrada de posto): placas ficam só em endereços de armazenagem.`);
  if (!location.active) throw badRequest(`O endereço ${location.code} está desativado.`);
  return location;
}

/**
 * Consumption location that feeds a step: the one tied to the step's workstation, else the one of its process.
 * Without one the material cannot be picked: the order stays blocked until TI registers it.
 */
export async function consumptionLocationFor(t: Db, operationId: number): Promise<LocationRow> {
  const op = await one<{ process_id: number; workstation_id: number | null; process_name: string }>(
    t,
    `SELECT op.process_id, op.workstation_id, p.name AS process_name FROM mrp.order_operations op
     JOIN mrp.processes p ON p.id = op.process_id WHERE op.id = ?`,
    operationId,
  );
  if (!op) throw notFound('Etapa');
  const location = await one<LocationRow>(
    t,
    `SELECT ${LOCATION_COLUMNS} FROM mrp.locations
     WHERE kind = 'CONSUMO' AND active = 1 AND process_id = ? AND (workstation_id IS NULL OR workstation_id = ?)
     ORDER BY workstation_id NULLS LAST, id LIMIT 1`,
    op.process_id, op.workstation_id,
  );
  if (!location) throw conflict(`Não há endereço de consumo (entrada) para ${op.process_name}: a TI precisa cadastrar em Endereços antes de separar.`);
  return location;
}

/* ---------- Plates ---------- */

export interface PlateState {
  id: number;
  code: string;
  item_id: number;
  item_code: string;
  unit: string;
  qty: number;
  initial_qty: number;
  status: 'ATIVA' | 'ENCERRADA';
  origin: PlateOrigin;
  order_id: number | null;
  location_id: number;
  location_code: string;
  kind: LocationKind;
  blocked: number;
}

const PLATE_STATE = `
  SELECT p.id, p.code, p.item_id, i.code AS item_code, i.unit, p.qty, p.initial_qty, p.status, p.origin, p.order_id,
         p.location_id, l.code AS location_code, l.kind, l.blocked
  FROM mrp.license_plates p JOIN mrp.items i ON i.id = p.item_id JOIN mrp.locations l ON l.id = p.location_id`;

/** Locks and returns a plate by its 11 digits. */
export async function lockPlateByCode(t: Db, code: string): Promise<PlateState> {
  const digits = code.replace(/\D/g, '');
  const plate = await one<PlateState>(t, `${PLATE_STATE} WHERE p.code = ? FOR UPDATE OF p`, digits);
  if (!plate) throw notFound(`Placa ${digits}`);
  return plate;
}

async function lockPlate(t: Db, id: number): Promise<PlateState> {
  const plate = await one<PlateState>(t, `${PLATE_STATE} WHERE p.id = ? FOR UPDATE OF p`, id);
  if (!plate) throw notFound('Placa');
  return plate;
}

interface NewPlate {
  itemId: number;
  qty: number;
  locationId: number;
  origin: PlateOrigin;
  orderId?: number | null;
  receiptId?: number | null;
  parentPlateId?: number | null;
}

async function createPlate(t: Db, plate: NewPlate): Promise<{ id: number; code: string }> {
  const [row] = await all<{ id: number; code: string }>(
    t,
    `INSERT INTO mrp.license_plates (item_id, qty, initial_qty, location_id, origin, order_id, receipt_id, parent_plate_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, code`,
    plate.itemId, round(plate.qty), round(plate.qty), plate.locationId, plate.origin, plate.orderId ?? null, plate.receiptId ?? null,
    plate.parentPlateId ?? null, currentActor()?.id ?? null, nowStamp(),
  );
  if (!row) throw new Error('unreachable: insert returned no row');
  return row;
}

async function setPlateQty(t: Db, plateId: number, qty: number): Promise<void> {
  const value = round(qty);
  if (value <= EPSILON) {
    await run(t, "UPDATE mrp.license_plates SET qty = 0, status = 'ENCERRADA', closed_at = ? WHERE id = ?", nowStamp(), plateId);
  } else {
    await run(t, "UPDATE mrp.license_plates SET qty = ?, status = 'ATIVA', closed_at = NULL WHERE id = ?", value, plateId);
  }
}

/** New stock comes in as a plate at a storage location (receipt, production, found stock). */
export async function receiveIntoPlate(
  t: Db,
  input: { type: MovementType; itemId: number; qty: number; location: LocationRow; origin: PlateOrigin; refs?: MovementRefs },
): Promise<{ id: number; code: string }> {
  if (input.location.kind !== 'ARMAZENAGEM') throw badRequest(`${input.location.code} não é endereço de armazenagem.`);
  const plate = await createPlate(t, {
    itemId: input.itemId, qty: input.qty, locationId: input.location.id, origin: input.origin,
    orderId: input.refs?.orderId, receiptId: input.refs?.receiptId,
  });
  await recordMovement(t, {
    ...input.refs, type: input.type, itemId: input.itemId, qty: input.qty, plateId: plate.id, toLocationId: input.location.id,
    stockDelta: countsAsFree(input.location) ? input.qty : 0,
  });
  return plate;
}

/** Stock that comes in without an address (only when no location was given, as before plates). */
export async function receiveLoose(t: Db, input: { type: MovementType; itemId: number; qty: number; refs?: MovementRefs }): Promise<void> {
  await recordMovement(t, { ...input.refs, type: input.type, itemId: input.itemId, qty: input.qty, stockDelta: input.qty });
}

/** Free stock of an item that is not on any plate (balance from before plates). */
export async function looseQty(t: Db, itemId: number): Promise<number> {
  const row = await one<{ loose: number }>(
    t,
    `SELECT i.stock - COALESCE((SELECT SUM(p.qty) FROM mrp.license_plates p JOIN mrp.locations l ON l.id = p.location_id
                                WHERE p.item_id = i.id AND p.status = 'ATIVA' AND l.kind = 'ARMAZENAGEM' AND l.blocked = 0), 0) AS loose
     FROM mrp.items i WHERE i.id = ?`,
    itemId,
  );
  return round(Math.max(row?.loose ?? 0, 0));
}

export interface Taken {
  plateId: number | null;
  plateCode: string | null;
  locationId: number | null;
  locationCode: string | null;
  qty: number;
}

export interface TakeInput {
  itemId: number;
  qty: number;
  type: MovementType;
  /** Take from this plate only. */
  plateCode?: string | null;
  /** With a plate: take what it has when it has less than asked. */
  allowPartial?: boolean;
  /** Without a plate: plates at this location go first (e.g. EXPEDICAO when shipping). */
  preferLocationCode?: string | null;
  /** Take only from the balance without plate, as much as there is up to `qty` (picking step by step). */
  looseOnly?: boolean;
  toLocationId?: number | null;
  refs?: MovementRefs;
}

/**
 * Takes material out of the free stock: from the given plate, or from plates oldest first and then the
 * balance without address. Fails (nothing taken) when there is not enough.
 */
export async function takeStock(t: Db, input: TakeInput): Promise<Taken[]> {
  const wanted = round(input.qty);
  if (wanted <= EPSILON) return [];
  const item = await one<{ code: string; unit: string; stock: number }>(t, 'SELECT code, unit, stock FROM mrp.items WHERE id = ? FOR UPDATE', input.itemId);
  if (!item) throw notFound('Item');
  const pieces = input.plateCode
    ? await fromPlate(t, input, item.code)
    : input.looseOnly ? await fromLoose(t, input, item) : await fromFreeStock(t, input, item);
  for (const piece of pieces) {
    if (piece.plateId !== null) {
      const plate = await lockPlate(t, piece.plateId);
      await setPlateQty(t, plate.id, plate.qty - piece.qty);
    }
    await recordMovement(t, {
      ...input.refs, type: input.type, itemId: input.itemId, qty: piece.qty, plateId: piece.plateId,
      fromLocationId: piece.locationId, toLocationId: input.toLocationId ?? null, stockDelta: -piece.qty,
    });
  }
  return pieces;
}

async function fromPlate(t: Db, input: TakeInput, itemCode: string): Promise<Taken[]> {
  const plate = await lockPlateByCode(t, input.plateCode ?? '');
  if (plate.item_id !== input.itemId) throw badRequest(`A placa ${plate.code} é de ${plate.item_code}, não de ${itemCode}.`);
  if (plate.status !== 'ATIVA' || plate.qty <= EPSILON) throw conflict(`A placa ${plate.code} está vazia (encerrada).`);
  if (!countsAsFree(plate)) throw conflict(`A placa ${plate.code} está em ${plate.location_code}, que está bloqueado: libere antes de usar.`);
  const wanted = round(input.qty);
  if (plate.qty < wanted - EPSILON && !input.allowPartial) {
    throw conflict(`A placa ${plate.code} tem ${round(plate.qty)} ${plate.unit}; precisa de ${wanted}.`);
  }
  return [{ plateId: plate.id, plateCode: plate.code, locationId: plate.location_id, locationCode: plate.location_code, qty: round(Math.min(plate.qty, wanted)) }];
}

async function fromLoose(t: Db, input: TakeInput, item: { code: string; unit: string }): Promise<Taken[]> {
  const loose = await looseQty(t, input.itemId);
  if (loose <= EPSILON) throw conflict(`${item.code} não tem saldo sem placa: leia a placa de onde o material sai.`);
  return [{ plateId: null, plateCode: null, locationId: null, locationCode: null, qty: round(Math.min(loose, input.qty)) }];
}

async function fromFreeStock(t: Db, input: TakeInput, item: { code: string; unit: string; stock: number }): Promise<Taken[]> {
  const wanted = round(input.qty);
  if (item.stock < wanted - EPSILON) throw conflict(`Estoque insuficiente de ${item.code}: há ${round(item.stock)} ${item.unit}, precisa de ${wanted}.`);
  const plates = await availablePlates(t, input.itemId, input.preferLocationCode ?? null);
  const pieces: Taken[] = [];
  let left = wanted;
  for (const plate of plates) {
    if (left <= EPSILON) break;
    const qty = round(Math.min(plate.qty, left));
    pieces.push({ plateId: plate.id, plateCode: plate.code, locationId: plate.location_id, locationCode: plate.location_code, qty });
    left = round(left - qty);
  }
  if (left > EPSILON) pieces.push({ plateId: null, plateCode: null, locationId: null, locationCode: null, qty: left });
  return pieces;
}

/** Plates with free stock of an item, oldest first (a preferred location first). Locked for the caller's transaction. */
async function availablePlates(t: Db, itemId: number, preferLocationCode: string | null): Promise<PlateState[]> {
  return all<PlateState>(
    t,
    `${PLATE_STATE} WHERE p.item_id = ? AND p.status = 'ATIVA' AND p.qty > 0 AND l.kind = 'ARMAZENAGEM' AND l.blocked = 0
     ORDER BY CASE WHEN l.code = ? THEN 0 ELSE 1 END, p.created_at, p.id FOR UPDATE OF p`,
    itemId, preferLocationCode ?? '',
  );
}

/** Preview of takeStock without changing anything: where the picker should go. */
export async function previewTake(t: Db, itemId: number, qty: number): Promise<Array<{ plate_code: string | null; location_code: string | null; qty: number }>> {
  const plates = await all<{ code: string; qty: number; location_code: string }>(
    t,
    `SELECT p.code, p.qty, l.code AS location_code FROM mrp.license_plates p JOIN mrp.locations l ON l.id = p.location_id
     WHERE p.item_id = ? AND p.status = 'ATIVA' AND p.qty > 0 AND l.kind = 'ARMAZENAGEM' AND l.blocked = 0
     ORDER BY p.created_at, p.id`,
    itemId,
  );
  const sources: Array<{ plate_code: string | null; location_code: string | null; qty: number }> = [];
  let left = round(qty);
  for (const plate of plates) {
    if (left <= EPSILON) break;
    const take = round(Math.min(plate.qty, left));
    sources.push({ plate_code: plate.code, location_code: plate.location_code, qty: take });
    left = round(left - take);
  }
  if (left > EPSILON) {
    const loose = await looseQty(t, itemId);
    if (loose > EPSILON) sources.push({ plate_code: null, location_code: null, qty: round(Math.min(loose, left)) });
  }
  return sources;
}

/** Puts material back where it came from: into its plate (reopened when it had been emptied) or the loose balance. */
export async function returnStock(
  t: Db,
  input: { type: MovementType; itemId: number; qty: number; plateId: number | null; fromLocationId?: number | null; refs?: MovementRefs },
): Promise<void> {
  const qty = round(input.qty);
  if (qty <= EPSILON) return;
  if (input.plateId === null) {
    await recordMovement(t, { ...input.refs, type: input.type, itemId: input.itemId, qty, fromLocationId: input.fromLocationId ?? null, stockDelta: qty });
    return;
  }
  const plate = await lockPlate(t, input.plateId);
  await setPlateQty(t, plate.id, (plate.status === 'ATIVA' ? plate.qty : 0) + qty);
  await recordMovement(t, {
    ...input.refs, type: input.type, itemId: input.itemId, qty, plateId: plate.id,
    fromLocationId: input.fromLocationId ?? null, toLocationId: plate.location_id, stockDelta: countsAsFree(plate) ? qty : 0,
  });
}

/** Approved adjustment of one plate: the difference counted − shown goes on the plate (and on the free stock). */
export async function adjustPlate(t: Db, plateId: number, difference: number, refs: MovementRefs): Promise<void> {
  const plate = await lockPlate(t, plateId);
  const current = plate.status === 'ATIVA' ? plate.qty : 0;
  const next = round(current + difference);
  if (next < -EPSILON) throw conflict(`A placa ${plate.code} ficaria negativa (${next}): reprove e peça uma contagem nova.`);
  await setPlateQty(t, plate.id, next);
  await recordMovement(t, {
    ...refs, type: 'AJUSTE', itemId: plate.item_id, qty: Math.abs(difference), plateId: plate.id,
    fromLocationId: difference < 0 ? plate.location_id : null, toLocationId: difference > 0 ? plate.location_id : null,
    stockDelta: countsAsFree(plate) ? difference : 0,
  });
}

/** Approved adjustment of the balance without address (a shortage only up to what is loose). */
export async function adjustLoose(t: Db, itemId: number, difference: number, refs: MovementRefs): Promise<void> {
  if (difference < 0) {
    const loose = await looseQty(t, itemId);
    if (-difference > loose + EPSILON) throw conflict(`Só há ${loose} sem endereço: para tirar de uma placa, peça o ajuste informando a placa.`);
  }
  await recordMovement(t, { ...refs, type: 'AJUSTE', itemId, qty: Math.abs(difference), stockDelta: difference });
}

/* ---------- Plate handling (screen "Placas") ---------- */

/** Moves a whole plate, or part of it as a new plate, to another storage location. */
export async function transferPlate(t: Db, code: string, toLocationCode: string, qty?: number | null): Promise<{ code: string; new_code: string | null }> {
  const plate = await lockPlateByCode(t, code);
  if (plate.status !== 'ATIVA') throw conflict(`A placa ${plate.code} está encerrada.`);
  const target = await storageLocation(t, toLocationCode);
  if (target.id === plate.location_id) throw badRequest(`A placa ${plate.code} já está em ${target.code}.`);
  const moved = qty === undefined || qty === null ? plate.qty : round(qty);
  if (moved <= EPSILON) throw badRequest('Informe uma quantidade maior que zero.');
  if (moved > plate.qty + EPSILON) throw badRequest(`A placa ${plate.code} tem ${round(plate.qty)} ${plate.unit}.`);
  const delta = (countsAsFree(target) ? moved : 0) - (countsAsFree(plate) ? moved : 0);
  if (moved >= plate.qty - EPSILON) {
    await run(t, 'UPDATE mrp.license_plates SET location_id = ? WHERE id = ?', target.id, plate.id);
    await recordMovement(t, {
      type: 'TRANSFERENCIA', itemId: plate.item_id, qty: moved, plateId: plate.id, fromLocationId: plate.location_id, toLocationId: target.id, stockDelta: delta,
    });
    return { code: plate.code, new_code: null };
  }
  const child = await createPlate(t, { itemId: plate.item_id, qty: moved, locationId: target.id, origin: 'DIVISAO', parentPlateId: plate.id, orderId: plate.order_id });
  await setPlateQty(t, plate.id, plate.qty - moved);
  await recordMovement(t, {
    type: 'TRANSFERENCIA', itemId: plate.item_id, qty: moved, plateId: plate.id, toPlateId: child.id,
    fromLocationId: plate.location_id, toLocationId: target.id, stockDelta: delta,
  });
  return { code: plate.code, new_code: child.code };
}

/** Splits part of a plate into a new plate at the same location (a new label for part of the box). */
export async function splitPlate(t: Db, code: string, qty: number): Promise<{ code: string; new_code: string }> {
  const plate = await lockPlateByCode(t, code);
  if (plate.status !== 'ATIVA') throw conflict(`A placa ${plate.code} está encerrada.`);
  const part = round(qty);
  if (part <= EPSILON || part >= plate.qty - EPSILON) throw badRequest(`Para dividir, informe menos que o total da placa (${round(plate.qty)} ${plate.unit}).`);
  const child = await createPlate(t, { itemId: plate.item_id, qty: part, locationId: plate.location_id, origin: 'DIVISAO', parentPlateId: plate.id, orderId: plate.order_id });
  await setPlateQty(t, plate.id, plate.qty - part);
  await recordMovement(t, {
    type: 'DIVISAO', itemId: plate.item_id, qty: part, plateId: plate.id, toPlateId: child.id,
    fromLocationId: plate.location_id, toLocationId: plate.location_id, stockDelta: 0,
  });
  return { code: plate.code, new_code: child.code };
}

/** Puts part of the balance without address on a new plate at a storage location (the first inventory). */
export async function addressLoose(t: Db, input: { itemId: number; qty: number; locationCode: string; note?: string | null }): Promise<{ code: string }> {
  const item = await one<{ code: string; unit: string }>(t, 'SELECT code, unit FROM mrp.items WHERE id = ? FOR UPDATE', input.itemId);
  if (!item) throw notFound('Item');
  const qty = round(input.qty);
  if (qty <= EPSILON) throw badRequest('Informe uma quantidade maior que zero.');
  const loose = await looseQty(t, input.itemId);
  if (qty > loose + EPSILON) throw conflict(`${item.code} tem ${loose} ${item.unit} sem endereço; para mais que isso, peça um ajuste de estoque.`);
  const location = await storageLocation(t, input.locationCode);
  const plate = await createPlate(t, { itemId: input.itemId, qty, locationId: location.id, origin: 'ENDERECAMENTO' });
  await recordMovement(t, {
    type: 'ENDERECAMENTO', itemId: input.itemId, qty, plateId: plate.id, toLocationId: location.id,
    stockDelta: countsAsFree(location) ? 0 : -qty, note: input.note,
  });
  return { code: plate.code };
}

/* ---------- Production orders ---------- */

/** Material of a step leaves its consumption location when the step starts. */
export async function consumeMaterials(t: Db, operationId: number): Promise<void> {
  const materials = await all<{ id: number; order_id: number; item_id: number; qty_picked: number; consumed_qty: number; staged_location_id: number | null }>(
    t, 'SELECT id, order_id, item_id, qty_picked, consumed_qty, staged_location_id FROM mrp.order_materials WHERE operation_id = ?', operationId,
  );
  for (const m of materials) {
    const qty = round(m.qty_picked - m.consumed_qty);
    if (qty <= EPSILON) continue;
    await recordMovement(t, {
      type: 'CONSUMO', itemId: m.item_id, qty, fromLocationId: m.staged_location_id, stockDelta: 0,
      orderId: m.order_id, operationId, orderMaterialId: m.id,
    });
    await run(t, 'UPDATE mrp.order_materials SET consumed_qty = qty_picked, consumed_at = ? WHERE id = ?', nowStamp(), m.id);
  }
}

/** A reverted step gives its consumed material back to the entry of the step. */
export async function unconsumeMaterials(t: Db, operationId: number): Promise<void> {
  const materials = await all<{ id: number; order_id: number; item_id: number; consumed_qty: number; staged_location_id: number | null }>(
    t, 'SELECT id, order_id, item_id, consumed_qty, staged_location_id FROM mrp.order_materials WHERE operation_id = ? AND consumed_qty > 0', operationId,
  );
  for (const m of materials) {
    await recordMovement(t, {
      type: 'ESTORNO_CONSUMO', itemId: m.item_id, qty: m.consumed_qty, toLocationId: m.staged_location_id, stockDelta: 0,
      orderId: m.order_id, operationId, orderMaterialId: m.id,
    });
    await run(t, 'UPDATE mrp.order_materials SET consumed_qty = 0, consumed_at = NULL WHERE id = ?', m.id);
  }
}

/** What was picked for a material and not given back yet, per source plate (null = balance without address). */
export async function pickedSources(t: Db, orderMaterialId: number): Promise<Array<{ plate_id: number | null; qty: number }>> {
  const rows = await all<{ plate_id: number | null; qty: number }>(
    t,
    `SELECT plate_id, SUM(CASE WHEN type = 'SEPARACAO' THEN qty ELSE -qty END) AS qty
     FROM mrp.stock_movements WHERE order_material_id = ? AND type IN ('SEPARACAO', 'DEVOLUCAO')
     GROUP BY plate_id`,
    orderMaterialId,
  );
  return rows.map((r) => ({ plate_id: r.plate_id, qty: round(Number(r.qty)) })).filter((r) => r.qty > EPSILON);
}

export interface MaterialForPick {
  id: number;
  order_id: number;
  item_id: number;
  qty_required: number;
  qty_picked: number;
  operation_id: number | null;
  staged_location_id: number | null;
}

/**
 * Picks what is still missing of a material (from one plate, or plates oldest first) and leaves it at the
 * consumption location of the step that uses it. With a plate it may pick only part (what the plate has).
 */
export async function pickForMaterial(t: Db, m: MaterialForPick, plateCode?: string | null, looseOnly = false): Promise<{ taken: Taken[]; destination: LocationRow }> {
  const left = round(m.qty_required - m.qty_picked);
  if (m.operation_id === null) throw conflict('Este material não está ligado a nenhuma etapa da OP.');
  const destination = await consumptionLocationFor(t, m.operation_id);
  if (left <= EPSILON) return { taken: [], destination };
  const taken = await takeStock(t, {
    itemId: m.item_id, qty: left, type: 'SEPARACAO', plateCode: plateCode ?? null, allowPartial: Boolean(plateCode), looseOnly: !plateCode && looseOnly,
    toLocationId: destination.id, refs: { orderId: m.order_id, operationId: m.operation_id, orderMaterialId: m.id },
  });
  const qty = round(taken.reduce((sum, piece) => sum + piece.qty, 0));
  await run(t, 'UPDATE mrp.order_materials SET qty_picked = ROUND((qty_picked + ?)::numeric, 4)::double precision, staged_location_id = ? WHERE id = ?', qty, destination.id, m.id);
  return { taken, destination };
}

/**
 * Gives back what was picked for a material (to the plates it came from) and clears the picking.
 * Material picked before plates existed goes back to the balance without address. Returns the quantity.
 */
export async function unpickMaterial(t: Db, m: { id: number; order_id: number; item_id: number; qty_picked: number; staged_location_id: number | null }): Promise<number> {
  let given = 0;
  for (const source of await pickedSources(t, m.id)) {
    await returnStock(t, {
      type: 'DEVOLUCAO', itemId: m.item_id, qty: source.qty, plateId: source.plate_id, fromLocationId: m.staged_location_id,
      refs: { orderId: m.order_id, orderMaterialId: m.id },
    });
    given = round(given + source.qty);
  }
  const legacy = round(m.qty_picked - given);
  if (legacy > EPSILON) {
    await returnStock(t, { type: 'DEVOLUCAO', itemId: m.item_id, qty: legacy, plateId: null, refs: { orderId: m.order_id, orderMaterialId: m.id } });
    given = round(given + legacy);
  }
  await run(t, 'UPDATE mrp.order_materials SET qty_picked = 0, picked_by = NULL, picked_at = NULL, staged_location_id = NULL WHERE id = ?', m.id);
  return given;
}

/** Finished goods enter stock when the order completes: one plate per location reported at the last step. */
export async function storeProduction(
  t: Db,
  input: { orderId: number; itemId: number; produced: number; lastOperationId: number | null },
): Promise<string[]> {
  const groups = input.lastOperationId === null ? [] : await all<{ location_id: number | null; good: number }>(
    t, 'SELECT location_id, SUM(good) AS good FROM mrp.operation_reports WHERE operation_id = ? AND good > 0 GROUP BY location_id ORDER BY location_id NULLS LAST', input.lastOperationId,
  );
  const codes: string[] = [];
  let left = round(input.produced);
  for (const group of groups) {
    if (group.location_id === null || left <= EPSILON) continue;
    const qty = round(Math.min(Number(group.good), left));
    const location = await locationById(t, group.location_id);
    const plate = await receiveIntoPlate(t, { type: 'PRODUCAO', itemId: input.itemId, qty, location, origin: 'PRODUCAO', refs: { orderId: input.orderId } });
    codes.push(plate.code);
    left = round(left - qty);
  }
  if (left > EPSILON) await receiveLoose(t, { type: 'PRODUCAO', itemId: input.itemId, qty: left, refs: { orderId: input.orderId, note: 'Sem endereço informado' } });
  return codes;
}

/** Reopening a finished order takes its goods back out; refused when a plate of it was already used or split. */
export async function reverseProduction(t: Db, input: { orderId: number; itemId: number; produced: number }): Promise<void> {
  const plates = await all<{ id: number; code: string; qty: number; initial_qty: number; status: string; location_id: number; kind: LocationKind; blocked: number; children: number }>(
    t,
    `SELECT p.id, p.code, p.qty, p.initial_qty, p.status, p.location_id, l.kind, l.blocked,
            (SELECT COUNT(*) FROM mrp.license_plates c WHERE c.parent_plate_id = p.id) AS children
     FROM mrp.license_plates p JOIN mrp.locations l ON l.id = p.location_id
     WHERE p.order_id = ? AND p.origin = 'PRODUCAO' ORDER BY p.id FOR UPDATE OF p`,
    input.orderId,
  );
  const used = plates.find((p) => p.status !== 'ATIVA' || Math.abs(p.qty - p.initial_qty) > EPSILON || Number(p.children) > 0);
  if (used) throw conflict(`A placa ${used.code} desta OP já foi usada (separada, expedida, ajustada ou dividida): não dá para reabrir a OP.`);
  let left = round(input.produced);
  for (const plate of plates) {
    await setPlateQty(t, plate.id, 0);
    await recordMovement(t, {
      type: 'ESTORNO_PRODUCAO', itemId: input.itemId, qty: plate.qty, plateId: plate.id, fromLocationId: plate.location_id,
      stockDelta: countsAsFree(plate) ? -plate.qty : 0, orderId: input.orderId,
    });
    left = round(left - plate.qty);
  }
  if (left > EPSILON) await recordMovement(t, { type: 'ESTORNO_PRODUCAO', itemId: input.itemId, qty: left, stockDelta: -left, orderId: input.orderId });
}
