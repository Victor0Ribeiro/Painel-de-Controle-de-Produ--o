import type { Db, SqlParam } from '../db.ts';
import { currentActor } from '../context.ts';
import { AppError, all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import { LOCATION_CODE_PATTERN, normalizeLocationCode } from './codes.ts';
import type { Location, LocationDetail, LocationKind } from './inventory-types.ts';
import { listPlates, stagedMaterials } from './plates.ts';

/*
 * Location registry (TI): storage locations keep license plates (M01_A, SAIDA_PINTURA, QUARENTENA…);
 * consumption locations are the entries of a process or workstation (ENTRADA_PINTURA…), where picked
 * material waits and from where the step consumes it. The code is printed on labels, so it never changes;
 * kind never changes either. A location with plates or waiting material cannot be deactivated or blocked.
 */

const LOCATION_SELECT = `
  SELECT l.id, l.code, l.name, l.kind, l.process_id, p.name AS process_name, l.workstation_id, w.name AS workstation_name,
         l.blocked, l.active, l.created_at, cb.name AS created_by_name,
         CASE WHEN l.kind = 'ARMAZENAGEM'
              THEN (SELECT COUNT(*) FROM mrp.license_plates lp WHERE lp.location_id = l.id AND lp.status = 'ATIVA')
              ELSE (SELECT COUNT(*) FROM mrp.order_materials m JOIN mrp.production_orders o ON o.id = m.order_id
                    WHERE m.staged_location_id = l.id AND m.qty_picked > m.consumed_qty AND o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO'))
         END AS plates,
         CASE WHEN l.kind = 'ARMAZENAGEM'
              THEN (SELECT COUNT(DISTINCT lp.item_id) FROM mrp.license_plates lp WHERE lp.location_id = l.id AND lp.status = 'ATIVA')
              ELSE (SELECT COUNT(DISTINCT m.item_id) FROM mrp.order_materials m JOIN mrp.production_orders o ON o.id = m.order_id
                    WHERE m.staged_location_id = l.id AND m.qty_picked > m.consumed_qty AND o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO'))
         END AS items
  FROM mrp.locations l LEFT JOIN mrp.processes p ON p.id = l.process_id LEFT JOIN mrp.workstations w ON w.id = l.workstation_id
  LEFT JOIN mrp.operators cb ON cb.id = l.created_by`;

const toLocation = (row: Location): Location => ({ ...row, plates: Number(row.plates), items: Number(row.items) });

export interface LocationFilters {
  kind?: LocationKind;
  q?: string;
  includeInactive?: boolean;
}

export async function listLocations(db: Db, filters: LocationFilters = {}): Promise<Location[]> {
  const where: string[] = [];
  const params: SqlParam[] = [];
  if (!filters.includeInactive) where.push('l.active = 1');
  if (filters.kind) { where.push('l.kind = ?'); params.push(filters.kind); }
  const q = filters.q?.trim();
  if (q) { where.push('(l.code ILIKE ? OR l.name ILIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const rows = await all<Location>(
    db, `${LOCATION_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY l.kind, l.code`, ...params,
  );
  return rows.map(toLocation);
}

async function getLocationRow(db: Db, id: number): Promise<Location> {
  const row = await one<Location>(db, `${LOCATION_SELECT} WHERE l.id = ?`, id);
  if (!row) throw notFound('Endereço');
  return toLocation(row);
}

export async function getLocation(db: Db, code: string): Promise<LocationDetail> {
  const row = await one<Location>(db, `${LOCATION_SELECT} WHERE l.code = ?`, normalizeLocationCode(code));
  if (!row) throw notFound(`Endereço ${normalizeLocationCode(code)}`);
  const location = toLocation(row);
  const [plate_list, staged] = await Promise.all([
    location.kind === 'ARMAZENAGEM' ? listPlates(db, { locationId: location.id }) : Promise.resolve([]),
    location.kind === 'CONSUMO' ? stagedMaterials(db, { locationId: location.id }) : Promise.resolve([]),
  ]);
  return { ...location, plate_list, staged };
}

export interface LocationInput {
  code: string;
  name: string;
  kind: LocationKind;
  processId?: number | null;
  workstationId?: number | null;
  blocked?: boolean;
}

export interface LocationUpdate {
  name?: string;
  processId?: number | null;
  workstationId?: number | null;
  blocked?: boolean;
  active?: boolean;
}

/** Who may register which kind (TI by default): checked here so the route stays one line. */
export type CanManage = (kind: LocationKind) => boolean;

function assertCanManage(canManage: CanManage, kind: LocationKind): void {
  if (!canManage(kind)) {
    throw new AppError(403, kind === 'CONSUMO' ? 'Sem permissão para cadastrar endereços de consumo.' : 'Sem permissão para cadastrar endereços de armazenagem.');
  }
}

/** Consumption needs a process; the workstation (optional) must be of that process. */
async function checkFeeds(db: Db, processId: number | null | undefined, workstationId: number | null | undefined): Promise<void> {
  if (!processId) throw badRequest('Endereço de consumo precisa do processo que ele abastece.');
  if (!(await one(db, 'SELECT id FROM mrp.processes WHERE id = ?', processId))) throw notFound('Processo');
  if (!workstationId) return;
  const ws = await one<{ process_id: number | null }>(db, 'SELECT process_id FROM mrp.workstations WHERE id = ?', workstationId);
  if (!ws) throw notFound('Posto');
  if (ws.process_id !== null && ws.process_id !== processId) throw badRequest('O posto escolhido é de outro processo.');
}

export async function createLocation(db: Db, input: LocationInput, canManage: CanManage): Promise<Location> {
  assertCanManage(canManage, input.kind);
  const code = normalizeLocationCode(input.code);
  if (!LOCATION_CODE_PATTERN.test(code)) {
    throw badRequest('Código do endereço: 2 a 30 letras, números, "_" ou "-", com pelo menos uma letra (ex.: M01_A).');
  }
  const name = input.name.trim();
  if (!name) throw badRequest('Dê um nome ao endereço (ex.: Montagem, prateleira 1, andar A).');
  if (input.kind === 'CONSUMO') await checkFeeds(db, input.processId, input.workstationId);
  if (await one(db, 'SELECT id FROM mrp.locations WHERE code = ?', code)) throw conflict(`Já existe o endereço ${code}.`);
  const id = await insert(
    db,
    `INSERT INTO mrp.locations (code, name, kind, process_id, workstation_id, blocked, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    code, name, input.kind, input.kind === 'CONSUMO' ? input.processId ?? null : null,
    input.kind === 'CONSUMO' ? input.workstationId ?? null : null,
    input.kind === 'ARMAZENAGEM' && input.blocked ? 1 : 0, currentActor()?.id ?? null, nowStamp(),
  );
  return getLocationRow(db, id);
}

export function updateLocation(db: Db, id: number, input: LocationUpdate, canManage: CanManage): Promise<Location> {
  return tx(db, async (t) => {
    const current = await one<{ kind: LocationKind; blocked: number; active: number; process_id: number | null; workstation_id: number | null }>(
      t, 'SELECT kind, blocked, active, process_id, workstation_id FROM mrp.locations WHERE id = ? FOR UPDATE', id,
    );
    if (!current) throw notFound('Endereço');
    assertCanManage(canManage, current.kind);
    const location = await getLocationRow(t, id);
    const name = input.name === undefined ? location.name : input.name.trim();
    if (!name) throw badRequest('Dê um nome ao endereço.');
    const busy = location.plates > 0;
    const what = current.kind === 'ARMAZENAGEM' ? `${location.plates} placa(s)` : `material separado de ${location.plates} OP(s)`;
    const blocked = current.kind === 'ARMAZENAGEM' && input.blocked !== undefined ? (input.blocked ? 1 : 0) : current.blocked;
    const active = input.active === undefined ? current.active : (input.active ? 1 : 0);
    if (busy && blocked !== current.blocked) throw conflict(`${location.code} tem ${what}: transfira antes de bloquear ou liberar (ou mova as placas para a QUARENTENA).`);
    if (busy && active === 0 && current.active === 1) throw conflict(`${location.code} tem ${what}: esvazie antes de desativar.`);
    let processId = current.process_id;
    let workstationId = current.workstation_id;
    if (current.kind === 'CONSUMO' && (input.processId !== undefined || input.workstationId !== undefined)) {
      processId = input.processId === undefined ? current.process_id : input.processId;
      workstationId = input.workstationId === undefined ? current.workstation_id : input.workstationId;
      await checkFeeds(t, processId, workstationId);
      if (busy && (processId !== current.process_id || workstationId !== current.workstation_id)) {
        throw conflict(`${location.code} tem ${what} esperando: só mude o processo/posto quando estiver vazio.`);
      }
    }
    await run(
      t, 'UPDATE mrp.locations SET name = ?, blocked = ?, active = ?, process_id = ?, workstation_id = ? WHERE id = ?',
      name, blocked, active, processId, workstationId, id,
    );
    return getLocationRow(t, id);
  });
}

/** Locations for the label sheet, in the order asked. */
export async function locationsForLabels(db: Db, ids: number[]): Promise<Location[]> {
  if (ids.length === 0) return [];
  const rows = await all<Location>(db, `${LOCATION_SELECT} WHERE l.id IN (${ids.map(() => '?').join(', ')})`, ...ids);
  const byId = new Map(rows.map((row) => [row.id, toLocation(row)]));
  return ids.map((id) => byId.get(id)).filter((row): row is Location => row !== undefined);
}
