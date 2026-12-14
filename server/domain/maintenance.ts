import { randomUUID } from 'node:crypto';
import type { Db, SqlParam } from '../db.ts';
import { isStoragePathUnder, type FileStorage, type UploadTarget } from '../storage.ts';
import { AppError, all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import {
  CAUSE_LABEL, CLOSED_STATUSES, defaultPriority, isExternal, MAINTENANCE_STATUS_LABEL, PRIORITY_LABEL, URGENCY_LABEL,
  type Cause, type ChecklistItem, type MaintenanceDetail, type MaintenanceStatus, type MaintenanceSummary, type MaintenanceType,
  type PhotoStage, type ResourceKind, type Urgency,
} from './maintenance-types.ts';
import { nextDocNumber } from './purchasing.ts';
import { takeStock } from './inventory.ts';
import { assertChecklistDone, finishPlanCycle } from './maintenance-plans.ts';

/*
 * Ordens de manutenção (OM). Anyone opens a ticket; only the maintenance team answers it:
 * moves the status, edits it and closes it with the documentation of what was done (who, for
 * how long, when, parts, outside services, photos and cost). Closing takes the stock parts out
 * of the warehouse and adds the loss of a stopped machine (hours stopped × cost per hour).
 */

/** Who is acting: the logged-in person and whether they belong to the maintenance team. */
export interface Requester { id: number; maintenance: boolean }

export interface OpenInput {
  machineId?: number | null;
  sectorId?: number | null;
  urgency: Urgency;
  type: MaintenanceType;
  priority?: number | null;
  reportedCause: Cause;
  description: string;
}

export interface EditInput extends OpenInput {
  machineStopped?: boolean;
}

export interface CloseInput {
  solution: string;
  confirmedCause: Cause;
  workStart: string;
  workEnd: string;
  releasedAt?: string | null;
  downtimeCostPerHour?: number | null;
  workers: Array<{ operatorId: number; hours: number }>;
  resources: Array<{ kind: ResourceKind; itemId?: number | null; description?: string | null; quantity: number; unitCost?: number | null; supplier?: string | null }>;
}

export interface ListFilters {
  status?: 'abertos' | 'encerrados' | 'todos' | MaintenanceStatus;
  machineId?: number;
  openedBy?: number;
  q?: string;
}

export const PHOTO_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTOS_PER_ORDER = 30;
/** Clock difference tolerated between the phone and the server for "when" fields. */
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;
const round2 = (value: number): number => Math.round(value * 100) / 100;
const brl = (value: number): string => `R$ ${value.toFixed(2).replace('.', ',')}`;

/* ---------- time helpers ---------- */

/** Accepts "AAAA-MM-DDTHH:MM" (datetime-local) or "AAAA-MM-DD HH:MM[:SS]" and returns the stored stamp. */
export function toStamp(value: string, field: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?$/.exec(value.trim());
  if (!match) throw badRequest(`${field}: informe data e hora.`);
  return `${match[1]} ${match[2]}${match[3] ?? ':00'}`;
}

const stampMs = (stamp: string): number => Date.parse(`${stamp.replace(' ', 'T')}Z`);
export const hoursBetween = (from: string, to: string): number => (stampMs(to) - stampMs(from)) / 3_600_000;

/* ---------- reading ---------- */

const SUMMARY_SELECT = `
  SELECT o.id, o.number, o.status, o.urgency, o.type, o.priority, o.reported_cause, o.description,
         o.machine_id, m.code AS machine_code, m.name AS machine_name, o.sector_id, s.name AS sector_name,
         o.machine_stopped, o.opened_by, op.name AS opened_by_name, o.opened_at, o.started_at, o.closed_at, o.plan_id, o.due_date
  FROM mrp.maintenance_orders o
  LEFT JOIN mrp.machines m ON m.id = o.machine_id
  LEFT JOIN mrp.sectors s ON s.id = o.sector_id
  LEFT JOIN mrp.operators op ON op.id = o.opened_by`;

export function listMaintenance(db: Db, filters: ListFilters = {}): Promise<MaintenanceSummary[]> {
  const where: string[] = [];
  const params: SqlParam[] = [];
  const status = filters.status ?? 'abertos';
  if (status === 'abertos') where.push(`o.status NOT IN ('ENCERRADO','CANCELADO')`);
  else if (status === 'encerrados') where.push(`o.status IN ('ENCERRADO','CANCELADO')`);
  else if (status !== 'todos') { where.push('o.status = ?'); params.push(status); }
  if (filters.machineId) { where.push('o.machine_id = ?'); params.push(filters.machineId); }
  if (filters.openedBy) { where.push('o.opened_by = ?'); params.push(filters.openedBy); }
  if (filters.q?.trim()) {
    const like = `%${filters.q.trim().toLowerCase()}%`;
    where.push('(lower(o.number) LIKE ? OR lower(o.description) LIKE ? OR lower(COALESCE(m.name, \'\')) LIKE ? OR lower(COALESCE(m.code, \'\')) LIKE ?)');
    params.push(like, like, like, like);
  }
  // Open tickets: most urgent first; closed ones: most recent first.
  const order = status === 'abertos' ? 'o.priority, o.opened_at' : 'COALESCE(o.closed_at, o.opened_at) DESC';
  return all<MaintenanceSummary>(db, `${SUMMARY_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order}, o.id DESC LIMIT 300`, ...params);
}

export async function getMaintenance(db: Db, id: number): Promise<MaintenanceDetail> {
  const [order, workers, resources, photos, events, checklist] = await Promise.all([
    one<Omit<MaintenanceDetail, 'workers' | 'resources' | 'photos' | 'events' | 'checklist' | 'costs_visible'>>(
      db,
      `SELECT o.id, o.number, o.status, o.urgency, o.type, o.priority, o.reported_cause, o.description,
              o.machine_id, m.code AS machine_code, m.name AS machine_name, o.sector_id, s.name AS sector_name,
              o.machine_stopped, o.opened_by, op.name AS opened_by_name, o.opened_at, o.started_at, o.closed_at,
              cb.name AS closed_by_name, o.solution, o.confirmed_cause, o.work_start, o.work_end, o.released_at,
              o.downtime_hours, o.downtime_cost_per_hour, o.downtime_cost, o.external_cost, o.cancel_reason,
              m.downtime_cost_per_hour AS machine_downtime_cost_per_hour, o.plan_id, o.due_date, pl.title AS plan_title
       FROM mrp.maintenance_orders o
       LEFT JOIN mrp.maintenance_plans pl ON pl.id = o.plan_id
       LEFT JOIN mrp.machines m ON m.id = o.machine_id
       LEFT JOIN mrp.sectors s ON s.id = o.sector_id
       LEFT JOIN mrp.operators op ON op.id = o.opened_by
       LEFT JOIN mrp.operators cb ON cb.id = o.closed_by
       WHERE o.id = ?`,
      id,
    ),
    all<MaintenanceDetail['workers'][number]>(
      db,
      `SELECT w.operator_id, p.name, p.registration, w.hours FROM mrp.maintenance_workers w
       JOIN mrp.operators p ON p.id = w.operator_id WHERE w.maintenance_id = ? ORDER BY p.name`,
      id,
    ),
    all<MaintenanceDetail['resources'][number]>(
      db,
      `SELECT r.id, r.kind, r.item_id, i.code AS item_code, r.description, r.quantity, r.unit_cost, r.supplier
       FROM mrp.maintenance_resources r LEFT JOIN mrp.items i ON i.id = r.item_id WHERE r.maintenance_id = ? ORDER BY r.id`,
      id,
    ),
    all<MaintenanceDetail['photos'][number]>(
      db,
      `SELECT ph.id, ph.stage, ph.file_name, p.name AS uploaded_by_name, ph.uploaded_at
       FROM mrp.maintenance_photos ph LEFT JOIN mrp.operators p ON p.id = ph.uploaded_by WHERE ph.maintenance_id = ? ORDER BY ph.id`,
      id,
    ),
    all<MaintenanceDetail['events'][number]>(
      db,
      `SELECT e.id, e.kind, e.message, p.name AS operator_name, e.created_at
       FROM mrp.maintenance_events e LEFT JOIN mrp.operators p ON p.id = e.operator_id WHERE e.maintenance_id = ? ORDER BY e.id`,
      id,
    ),
    all<ChecklistItem>(
      db,
      `SELECT c.id, c.position, c.label, c.result, c.note, p.name AS checked_by_name, c.checked_at
       FROM mrp.maintenance_checklist c LEFT JOIN mrp.operators p ON p.id = c.checked_by WHERE c.maintenance_id = ? ORDER BY c.position, c.id`,
      id,
    ),
  ]);
  if (!order) throw notFound('Chamado de manutenção');
  return { ...order, workers, resources, photos, events, checklist, costs_visible: true };
}

/** Who only follows a ticket (not maintenance, not management) sees what was done, not what it cost. */
export function hideCosts(detail: MaintenanceDetail): MaintenanceDetail {
  return {
    ...detail,
    costs_visible: false,
    downtime_cost_per_hour: null, downtime_cost: null, external_cost: null, machine_downtime_cost_per_hour: null,
    resources: detail.resources.map((r) => ({ ...r, unit_cost: null, supplier: null })),
  };
}

/** Everyone active who can be listed as having worked on a ticket; the maintenance team first. */
export function listWorkers(db: Db): Promise<Array<{ id: number; registration: string; name: string; shift: number | null; process_id: number | null; process_name: string | null; active: number }>> {
  return all(
    db,
    `SELECT o.id, o.registration, o.name, o.shift, o.process_id,
            CASE WHEN EXISTS (SELECT 1 FROM mrp.operator_roles r WHERE r.operator_id = o.id AND r.role = 'MANUTENCAO') THEN 'Manutenção'
                 ELSE COALESCE(p.name, s.name) END AS process_name, o.active
     FROM mrp.operators o LEFT JOIN mrp.processes p ON p.id = o.process_id LEFT JOIN mrp.sectors s ON s.id = o.sector_id
     WHERE o.active = 1
     ORDER BY CASE WHEN EXISTS (SELECT 1 FROM mrp.operator_roles r WHERE r.operator_id = o.id AND r.role = 'MANUTENCAO') THEN 0 ELSE 1 END, o.name`,
  );
}

/* ---------- opening and editing ---------- */

async function logMaintenance(db: Db, id: number, kind: string, message: string, operatorId: number | null): Promise<void> {
  await run(db, 'INSERT INTO mrp.maintenance_events (maintenance_id, kind, message, operator_id, created_at) VALUES (?, ?, ?, ?, ?)',
    id, kind, message, operatorId, nowStamp());
}

/** Machine and sector of a ticket: the machine's sector is used when none is given. */
async function resolvePlace(db: Db, input: OpenInput): Promise<{ machineId: number | null; sectorId: number | null }> {
  let sectorId = input.sectorId ?? null;
  const machineId = input.machineId ?? null;
  if (machineId !== null) {
    const machine = await one<{ sector_id: number | null; active: number }>(db, 'SELECT sector_id, active FROM mrp.machines WHERE id = ?', machineId);
    if (!machine) throw notFound('Máquina');
    sectorId ??= machine.sector_id;
  }
  if (sectorId !== null && !(await one(db, 'SELECT id FROM mrp.sectors WHERE id = ?', sectorId))) throw notFound('Setor');
  if (machineId === null && sectorId === null) throw badRequest('Informe a máquina ou o setor do chamado.');
  if (!input.description.trim()) throw badRequest('Descreva o problema.');
  return { machineId, sectorId };
}

export async function openMaintenance(db: Db, input: OpenInput, requester: Requester): Promise<MaintenanceDetail> {
  const id = await tx(db, async (t) => {
    const place = await resolvePlace(t, input);
    // Only the maintenance team sets the priority; everyone else gets the one suggested by the urgency.
    const priority = requester.maintenance && input.priority ? input.priority : defaultPriority(input.urgency);
    const number = await nextDocNumber(t, 'OM');
    const created = await insert(
      t,
      `INSERT INTO mrp.maintenance_orders (number, machine_id, sector_id, urgency, type, priority, reported_cause, description,
         status, machine_stopped, opened_by, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ABERTO', ?, ?, ?)`,
      number, place.machineId, place.sectorId, input.urgency, input.type, priority, input.reportedCause, input.description.trim(),
      input.urgency === 'PAROU_PRODUCAO' ? 1 : 0, requester.id, nowStamp(),
    );
    await logMaintenance(t, created, 'ABERTURA', `Chamado aberto: ${URGENCY_LABEL[input.urgency]}.`, requester.id);
    return created;
  });
  return getMaintenance(db, id);
}

interface OrderRow { id: number; status: MaintenanceStatus; opened_by: number | null; opened_at: string; machine_stopped: number; machine_id: number | null; started_at: string | null }

async function lockOrderRow(db: Db, id: number): Promise<OrderRow> {
  const row = await one<OrderRow>(db, 'SELECT id, status, opened_by, opened_at, machine_stopped, machine_id, started_at FROM mrp.maintenance_orders WHERE id = ? FOR UPDATE', id);
  if (!row) throw notFound('Chamado de manutenção');
  return row;
}

const isClosed = (status: MaintenanceStatus): boolean => CLOSED_STATUSES.includes(status);

/** The maintenance team edits until closing; whoever opened it, only while nobody picked it up. */
export async function editMaintenance(db: Db, id: number, input: EditInput, requester: Requester): Promise<MaintenanceDetail> {
  await tx(db, async (t) => {
    const row = await lockOrderRow(t, id);
    if (isClosed(row.status)) throw conflict('Chamado encerrado não pode ser editado.');
    const owner = row.opened_by === requester.id && row.status === 'ABERTO';
    if (!requester.maintenance && !owner) throw new AppError(403, 'Só a manutenção edita o chamado depois que ele foi atendido.');
    const place = await resolvePlace(t, input);
    const priority = requester.maintenance && input.priority ? input.priority : defaultPriority(input.urgency);
    const stopped = requester.maintenance && input.machineStopped !== undefined ? (input.machineStopped ? 1 : 0) : (input.urgency === 'PAROU_PRODUCAO' ? 1 : row.machine_stopped);
    await run(
      t,
      `UPDATE mrp.maintenance_orders SET machine_id = ?, sector_id = ?, urgency = ?, type = ?, priority = ?, reported_cause = ?,
         description = ?, machine_stopped = ? WHERE id = ?`,
      place.machineId, place.sectorId, input.urgency, input.type, priority, input.reportedCause, input.description.trim(), stopped, id,
    );
    await logMaintenance(t, id, 'EDICAO', `Chamado editado (prioridade ${PRIORITY_LABEL[priority]}, ${URGENCY_LABEL[input.urgency]}).`, requester.id);
  });
  return getMaintenance(db, id);
}

/* ---------- answering ---------- */

export async function changeStatus(db: Db, id: number, status: MaintenanceStatus, note: string | null, requester: Requester): Promise<MaintenanceDetail> {
  if (status === 'ENCERRADO') throw badRequest('Para encerrar, preencha a documentação do encerramento.');
  await tx(db, async (t) => {
    const row = await lockOrderRow(t, id);
    if (isClosed(row.status)) throw conflict('Este chamado já foi encerrado.');
    if (row.status === status) return;
    if (status === 'CANCELADO' && !note?.trim()) throw badRequest('Informe o motivo do cancelamento.');
    const now = nowStamp();
    const started = row.started_at ?? (status !== 'ABERTO' && status !== 'CANCELADO' ? now : null);
    await run(
      t,
      `UPDATE mrp.maintenance_orders SET status = ?, started_at = ?, closed_at = ?, closed_by = ?, cancel_reason = ? WHERE id = ?`,
      status, started, status === 'CANCELADO' ? now : null, status === 'CANCELADO' ? requester.id : null,
      status === 'CANCELADO' ? note?.trim() ?? null : null, id,
    );
    if (status === 'CANCELADO') await finishPlanCycle(t, id, false);
    const suffix = note?.trim() ? ` — ${note.trim()}` : '';
    await logMaintenance(t, id, 'STATUS', `${MAINTENANCE_STATUS_LABEL[row.status]} → ${MAINTENANCE_STATUS_LABEL[status]}${suffix}`, requester.id);
  });
  return getMaintenance(db, id);
}

/** Maintenance answers; whoever opened the ticket may add information. */
export async function addComment(db: Db, id: number, message: string, requester: Requester): Promise<MaintenanceDetail> {
  const row = await one<OrderRow>(db, 'SELECT id, status, opened_by FROM mrp.maintenance_orders WHERE id = ?', id);
  if (!row) throw notFound('Chamado de manutenção');
  if (!requester.maintenance && row.opened_by !== requester.id) throw new AppError(403, 'Só a manutenção responde chamados.');
  if (!message.trim()) throw badRequest('Escreva o comentário.');
  await logMaintenance(db, id, 'COMENTARIO', message.trim(), requester.id);
  return getMaintenance(db, id);
}

/* ---------- photos ---------- */

async function checkPhotoAccess(db: Db, id: number, stage: PhotoStage, requester: Requester): Promise<void> {
  const row = await one<OrderRow>(db, 'SELECT id, status, opened_by FROM mrp.maintenance_orders WHERE id = ?', id);
  if (!row) throw notFound('Chamado de manutenção');
  if (row.status === 'CANCELADO' || (row.status === 'ENCERRADO')) throw conflict('Chamado encerrado não recebe fotos.');
  const allowed = requester.maintenance || (stage === 'ABERTURA' && row.opened_by === requester.id);
  if (!allowed) throw new AppError(403, stage === 'ENCERRAMENTO' ? 'Só a manutenção envia as fotos do serviço.' : 'Só quem abriu o chamado ou a manutenção envia fotos.');
  const count = (await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM mrp.maintenance_photos WHERE maintenance_id = ?', id))?.n ?? 0;
  if (Number(count) >= MAX_PHOTOS_PER_ORDER) throw badRequest(`Limite de ${MAX_PHOTOS_PER_ORDER} fotos por chamado.`);
}

export async function requestPhotoUpload(
  db: Db, storage: FileStorage, id: number, input: { contentType: string; size: number; stage: PhotoStage }, requester: Requester,
): Promise<{ path: string; upload: UploadTarget }> {
  await checkPhotoAccess(db, id, input.stage, requester);
  const ext = PHOTO_TYPES[input.contentType];
  if (!ext) throw badRequest('Envie uma foto (JPG, PNG ou WEBP).');
  if (input.size <= 0 || input.size > MAX_PHOTO_BYTES) throw badRequest('A foto precisa ter até 10 MB.');
  const path = `maintenance/${id}/${randomUUID()}.${ext}`;
  return { path, upload: await storage.createUpload(path, input.contentType) };
}

export async function addPhoto(
  db: Db, storage: FileStorage, id: number, input: { path: string; fileName: string; stage: PhotoStage }, requester: Requester,
): Promise<MaintenanceDetail> {
  await checkPhotoAccess(db, id, input.stage, requester);
  const ext = input.path.split('.').pop() ?? '';
  const contentType = Object.entries(PHOTO_TYPES).find(([, e]) => e === ext)?.[0];
  if (!isStoragePathUnder(input.path, `maintenance/${id}/`) || !contentType) throw badRequest('Foto inválida para este chamado.');
  const size = await storage.sizeOf(input.path);
  if (size === null) throw badRequest('A foto não chegou ao armazenamento. Envie de novo.');
  if (size > MAX_PHOTO_BYTES) throw badRequest('A foto precisa ter até 10 MB.');
  await run(
    db,
    `INSERT INTO mrp.maintenance_photos (maintenance_id, stage, storage_path, file_name, content_type, size_bytes, uploaded_by, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.stage, input.path, input.fileName.trim().slice(0, 200) || `foto.${ext}`, contentType, size, requester.id, nowStamp(),
  );
  return getMaintenance(db, id);
}

export async function photoUrl(db: Db, storage: FileStorage, photoId: number): Promise<string> {
  const row = await one<{ storage_path: string }>(db, 'SELECT storage_path FROM mrp.maintenance_photos WHERE id = ?', photoId);
  if (!row) throw notFound('Foto');
  return storage.createDownloadUrl(row.storage_path);
}

/* ---------- closing ---------- */

interface PreparedClose {
  workStart: string;
  workEnd: string;
  releasedAt: string | null;
  downtimeHours: number;
  ratePerHour: number | null;
  downtimeCost: number | null;
  externalCost: number;
}

/** Checks the closing documentation and computes hours stopped and costs. */
async function prepareClose(db: Db, row: OrderRow, input: CloseInput): Promise<PreparedClose> {
  if (!input.solution.trim()) throw badRequest('Descreva o que foi feito.');
  const workStart = toStamp(input.workStart, 'Início do serviço');
  const workEnd = toStamp(input.workEnd, 'Fim do serviço');
  const latest = nowStamp(new Date(Date.now() + FUTURE_TOLERANCE_MS));
  if (workEnd < workStart) throw badRequest('O fim do serviço precisa ser depois do início.');
  if (workEnd > latest) throw badRequest('O fim do serviço não pode estar no futuro.');
  if (input.workers.length === 0) throw badRequest('Informe quem trabalhou no chamado e as horas de cada um.');
  if (new Set(input.workers.map((w) => w.operatorId)).size !== input.workers.length) throw badRequest('Cada pessoa aparece uma vez só.');
  const photos = (await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM mrp.maintenance_photos WHERE maintenance_id = ? AND stage = 'ENCERRAMENTO'`, row.id))?.n ?? 0;
  if (Number(photos) === 0) throw badRequest('Envie pelo menos uma foto do serviço feito antes de encerrar.');

  let externalCost = 0;
  for (const resource of input.resources) {
    if (resource.kind === 'PECA_ESTOQUE' && !resource.itemId) throw badRequest('Escolha o item do almoxarifado.');
    if (isExternal(resource.kind)) {
      if (!resource.description?.trim()) throw badRequest('Descreva a peça ou o serviço de fora.');
      if (resource.unitCost === null || resource.unitCost === undefined) throw badRequest(`Informe o custo de "${resource.description.trim()}".`);
      externalCost += resource.quantity * resource.unitCost;
    }
  }

  let releasedAt: string | null = null;
  let downtimeHours = 0;
  let ratePerHour: number | null = null;
  if (row.machine_stopped) {
    releasedAt = input.releasedAt ? toStamp(input.releasedAt, 'Máquina liberada em') : workEnd;
    // Forms have minute precision; the ticket was opened at some second of that minute.
    if (releasedAt < row.opened_at.slice(0, 16)) throw badRequest('A máquina não pode ter sido liberada antes da abertura do chamado.');
    if (releasedAt > latest) throw badRequest('A liberação da máquina não pode estar no futuro.');
    downtimeHours = round2(Math.max(0, hoursBetween(row.opened_at, releasedAt)));
    const machineRate = row.machine_id === null ? null
      : (await one<{ rate: number | null }>(db, 'SELECT downtime_cost_per_hour AS rate FROM mrp.machines WHERE id = ?', row.machine_id))?.rate ?? null;
    ratePerHour = input.downtimeCostPerHour ?? machineRate;
  }
  const downtimeCost = ratePerHour === null ? null : round2(downtimeHours * ratePerHour);
  return { workStart, workEnd, releasedAt, downtimeHours, ratePerHour, downtimeCost, externalCost: round2(externalCost) };
}

/** Takes the stock parts out of the warehouse (refuses when there is not enough), with a history line each. */
async function takeStockParts(db: Db, maintenanceId: number, resources: CloseInput['resources']): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  for (const resource of resources) {
    if (resource.kind !== 'PECA_ESTOQUE' || !resource.itemId) continue;
    const item = await one<{ code: string; description: string; stock: number; unit: string }>(
      db, 'SELECT code, description, stock, unit FROM mrp.items WHERE id = ? FOR UPDATE', resource.itemId,
    );
    if (!item) throw notFound('Item do almoxarifado');
    if (item.stock < resource.quantity) throw conflict(`Estoque insuficiente de ${item.code} — ${item.description}: há ${item.stock} ${item.unit}.`);
    await takeStock(db, { itemId: resource.itemId, qty: resource.quantity, type: 'MANUTENCAO', refs: { maintenanceId } });
    names.set(resource.itemId, `${item.code} — ${item.description}`);
  }
  return names;
}

export async function closeMaintenance(db: Db, id: number, input: CloseInput, requester: Requester): Promise<MaintenanceDetail> {
  if (!requester.maintenance) throw new AppError(403, 'Só a manutenção encerra chamados.');
  await tx(db, async (t) => {
    const row = await lockOrderRow(t, id);
    if (isClosed(row.status)) throw conflict('Este chamado já foi encerrado.');
    await assertChecklistDone(t, id);
    const close = await prepareClose(t, row, input);
    for (const worker of input.workers) {
      if (!(await one(t, 'SELECT id FROM mrp.operators WHERE id = ?', worker.operatorId))) throw notFound('Colaborador');
      await run(t, 'INSERT INTO mrp.maintenance_workers (maintenance_id, operator_id, hours) VALUES (?, ?, ?)', id, worker.operatorId, worker.hours);
    }
    const stockNames = await takeStockParts(t, id, input.resources);
    for (const resource of input.resources) {
      const description = resource.kind === 'PECA_ESTOQUE' ? (stockNames.get(resource.itemId ?? 0) ?? 'Peça') : (resource.description ?? '').trim();
      await run(
        t,
        `INSERT INTO mrp.maintenance_resources (maintenance_id, kind, item_id, description, quantity, unit_cost, supplier) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        id, resource.kind, resource.kind === 'PECA_ESTOQUE' ? resource.itemId ?? null : null, description, resource.quantity,
        isExternal(resource.kind) ? resource.unitCost ?? null : null, resource.supplier?.trim() || null,
      );
    }
    const now = nowStamp();
    await run(
      t,
      `UPDATE mrp.maintenance_orders SET status = 'ENCERRADO', started_at = COALESCE(started_at, ?), closed_at = ?, closed_by = ?,
         solution = ?, confirmed_cause = ?, work_start = ?, work_end = ?, released_at = ?, downtime_hours = ?,
         downtime_cost_per_hour = ?, downtime_cost = ?, external_cost = ? WHERE id = ?`,
      close.workStart, now, requester.id, input.solution.trim(), input.confirmedCause, close.workStart, close.workEnd, close.releasedAt,
      close.downtimeHours, close.ratePerHour, close.downtimeCost, close.externalCost, id,
    );
    await finishPlanCycle(t, id, true);
    const loss = close.downtimeCost ? `, prejuízo da parada ${brl(close.downtimeCost)}` : '';
    await logMaintenance(t, id, 'ENCERRAMENTO', `Encerrado. Causa: ${CAUSE_LABEL[input.confirmedCause]}. Custo externo ${brl(close.externalCost)}${loss}.`, requester.id);
  });
  return getMaintenance(db, id);
}
