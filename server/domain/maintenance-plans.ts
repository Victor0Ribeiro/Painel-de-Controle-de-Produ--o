import type { Db, SqlParam } from '../db.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, todayStamp, tx } from './common.ts';
import { CHECK_RESULT_LABEL, CLOSED_STATUSES, type CheckResult, type MaintenancePlan, type MaintenanceStatus, type PlanType } from './maintenance-types.ts';
import { nextDocNumber } from './purchasing.ts';

/*
 * Preventive maintenance plans: "every N days" per machine. A ticket opens by itself `lead_days`
 * before the due date (at most one open per plan) with the plan's checklist; closing or cancelling
 * it schedules the next one, counted from that day.
 */

export interface PlanInput {
  machineId: number;
  title: string;
  type: PlanType;
  intervalDays: number;
  leadDays: number;
  priority: number;
  nextDue: string;
  notes?: string | null;
  active: boolean;
  items: string[];
}

const DAY_MS = 86_400_000;

/** 'YYYY-MM-DD' + n days. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const PLAN_SELECT = `
  SELECT p.id, p.machine_id, m.code AS machine_code, m.name AS machine_name, p.title, p.type, p.interval_days, p.lead_days,
         p.priority, p.next_due, p.last_done_at, p.notes, p.active,
         o.id AS open_order_id, o.number AS open_order_number,
         CASE WHEN p.active = 1 AND p.next_due < ? THEN 1 ELSE 0 END AS overdue
  FROM mrp.maintenance_plans p
  JOIN mrp.machines m ON m.id = p.machine_id
  LEFT JOIN mrp.maintenance_orders o ON o.plan_id = p.id AND o.status NOT IN ('ENCERRADO','CANCELADO')`;

async function withItems(db: Db, plans: Array<Omit<MaintenancePlan, 'items'>>): Promise<MaintenancePlan[]> {
  if (plans.length === 0) return [];
  const ids = plans.map((p) => p.id);
  const items = await all<{ plan_id: number; label: string }>(
    db, `SELECT plan_id, label FROM mrp.maintenance_plan_items WHERE plan_id IN (${ids.map(() => '?').join(',')}) ORDER BY plan_id, position`, ...ids,
  );
  return plans.map((p) => ({ ...p, items: items.filter((i) => i.plan_id === p.id).map((i) => i.label) }));
}

export async function listPlans(db: Db, filters: { machineId?: number } = {}): Promise<MaintenancePlan[]> {
  const params: SqlParam[] = [todayStamp()];
  let where = '';
  if (filters.machineId) { where = 'WHERE p.machine_id = ?'; params.push(filters.machineId); }
  const plans = await all<Omit<MaintenancePlan, 'items'>>(db, `${PLAN_SELECT} ${where} ORDER BY p.active DESC, p.next_due, m.code`, ...params);
  return withItems(db, plans);
}

export async function getPlan(db: Db, id: number): Promise<MaintenancePlan> {
  const plan = await one<Omit<MaintenancePlan, 'items'>>(db, `${PLAN_SELECT} WHERE p.id = ?`, todayStamp(), id);
  if (!plan) throw notFound('Plano de manutenção');
  return (await withItems(db, [plan]))[0]!;
}

function checkPlan(input: PlanInput): string[] {
  if (!input.title.trim()) throw badRequest('Dê um nome ao plano (ex.: Lubrificação semanal).');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.nextDue)) throw badRequest('Informe a data da próxima manutenção.');
  if (input.leadDays >= input.intervalDays) throw badRequest('A antecedência precisa ser menor que o intervalo.');
  return input.items.map((label) => label.trim()).filter(Boolean);
}

async function saveItems(db: Db, planId: number, items: string[]): Promise<void> {
  await run(db, 'DELETE FROM mrp.maintenance_plan_items WHERE plan_id = ?', planId);
  for (const [position, label] of items.entries()) {
    await run(db, 'INSERT INTO mrp.maintenance_plan_items (plan_id, position, label) VALUES (?, ?, ?)', planId, position, label);
  }
}

export async function createPlan(db: Db, input: PlanInput, createdBy: number | null): Promise<MaintenancePlan> {
  const items = checkPlan(input);
  if (!(await one(db, 'SELECT id FROM mrp.machines WHERE id = ?', input.machineId))) throw notFound('Máquina');
  const id = await tx(db, async (t) => {
    const planId = await insert(
      t,
      `INSERT INTO mrp.maintenance_plans (machine_id, title, type, interval_days, lead_days, priority, next_due, notes, active, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.machineId, input.title.trim(), input.type, input.intervalDays, input.leadDays, input.priority, input.nextDue,
      input.notes?.trim() || null, input.active ? 1 : 0, createdBy, nowStamp(),
    );
    await saveItems(t, planId, items);
    return planId;
  });
  return getPlan(db, id);
}

/** Changes apply to the next tickets; one already open keeps its checklist. */
export async function updatePlan(db: Db, id: number, input: PlanInput): Promise<MaintenancePlan> {
  const items = checkPlan(input);
  await getPlan(db, id);
  if (!(await one(db, 'SELECT id FROM mrp.machines WHERE id = ?', input.machineId))) throw notFound('Máquina');
  await tx(db, async (t) => {
    await run(
      t,
      `UPDATE mrp.maintenance_plans SET machine_id = ?, title = ?, type = ?, interval_days = ?, lead_days = ?, priority = ?, next_due = ?,
         notes = ?, active = ? WHERE id = ?`,
      input.machineId, input.title.trim(), input.type, input.intervalDays, input.leadDays, input.priority, input.nextDue,
      input.notes?.trim() || null, input.active ? 1 : 0, id,
    );
    await saveItems(t, id, items);
  });
  return getPlan(db, id);
}

interface DuePlan {
  id: number; machine_id: number; sector_id: number | null; title: string; type: PlanType; priority: number;
  next_due: string; notes: string | null; created_by: number | null;
}

const isUniqueViolation = (error: unknown): boolean => (error as { code?: string })?.code === '23505';
const brDate = (date: string): string => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

/**
 * Opens the tickets of plans that reached their lead time. Runs when the maintenance screens load;
 * two requests at the same time cannot open the same plan twice (unique index on the open plan).
 */
export async function generateDuePreventives(db: Db): Promise<number> {
  const due = await all<DuePlan>(
    db,
    `SELECT p.id, p.machine_id, m.sector_id, p.title, p.type, p.priority, p.next_due, p.notes, p.created_by
     FROM mrp.maintenance_plans p JOIN mrp.machines m ON m.id = p.machine_id
     WHERE p.active = 1 AND m.active = 1 AND to_char(p.next_due::date - p.lead_days, 'YYYY-MM-DD') <= ?
       AND NOT EXISTS (SELECT 1 FROM mrp.maintenance_orders o WHERE o.plan_id = p.id AND o.status NOT IN ('ENCERRADO','CANCELADO'))`,
    todayStamp(),
  );
  let opened = 0;
  for (const plan of due) {
    try {
      await tx(db, (t) => openFromPlan(t, plan));
      opened += 1;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  return opened;
}

async function openFromPlan(t: Db, plan: DuePlan): Promise<void> {
  const number = await nextDocNumber(t, 'OM');
  const description = `Manutenção programada: ${plan.title}.${plan.notes ? ` ${plan.notes}` : ''}`;
  const id = await insert(
    t,
    `INSERT INTO mrp.maintenance_orders (number, machine_id, sector_id, urgency, type, priority, reported_cause, description,
       status, machine_stopped, opened_by, opened_at, plan_id, due_date)
     VALUES (?, ?, ?, 'SEGUE_PRODUZINDO', ?, ?, 'OUTRO', ?, 'ABERTO', 0, ?, ?, ?, ?)`,
    number, plan.machine_id, plan.sector_id, plan.type, plan.priority, description, plan.created_by, nowStamp(), plan.id, plan.next_due,
  );
  await run(
    t,
    `INSERT INTO mrp.maintenance_checklist (maintenance_id, position, label)
     SELECT ?, position, label FROM mrp.maintenance_plan_items WHERE plan_id = ? ORDER BY position`,
    id, plan.id,
  );
  await run(
    t, 'INSERT INTO mrp.maintenance_events (maintenance_id, kind, message, operator_id, created_at) VALUES (?, ?, ?, ?, ?)',
    id, 'ABERTURA', `Aberto automaticamente pelo plano "${plan.title}" (vence em ${brDate(plan.next_due)}).`, null, nowStamp(),
  );
}

/** Closing (done) or cancelling (skipped) a plan's ticket schedules the next one from today. */
export async function finishPlanCycle(t: Db, maintenanceId: number, done: boolean): Promise<void> {
  const order = await one<{ plan_id: number | null }>(t, 'SELECT plan_id FROM mrp.maintenance_orders WHERE id = ?', maintenanceId);
  if (!order?.plan_id) return;
  const plan = await one<{ interval_days: number }>(t, 'SELECT interval_days FROM mrp.maintenance_plans WHERE id = ? FOR UPDATE', order.plan_id);
  if (!plan) return;
  const today = todayStamp();
  await run(
    t,
    `UPDATE mrp.maintenance_plans SET next_due = ?, last_done_at = CASE WHEN ? = 1 THEN ? ELSE last_done_at END WHERE id = ?`,
    addDays(today, plan.interval_days), done ? 1 : 0, today, order.plan_id,
  );
}

/* ---------- checklist ---------- */

export async function setChecklistResult(
  db: Db, maintenanceId: number, itemId: number, input: { result: CheckResult | null; note?: string | null }, requesterId: number,
): Promise<void> {
  await tx(db, async (t) => {
    const order = await one<{ status: MaintenanceStatus }>(t, 'SELECT status FROM mrp.maintenance_orders WHERE id = ? FOR UPDATE', maintenanceId);
    if (!order) throw notFound('Chamado de manutenção');
    if (CLOSED_STATUSES.includes(order.status)) throw conflict('Chamado encerrado: o checklist não muda mais.');
    const item = await one<{ label: string }>(t, 'SELECT label FROM mrp.maintenance_checklist WHERE id = ? AND maintenance_id = ?', itemId, maintenanceId);
    if (!item) throw notFound('Item do checklist');
    if (input.result === 'PROBLEMA' && !input.note?.trim()) throw badRequest(`Descreva o problema encontrado em "${item.label}".`);
    await run(
      t, 'UPDATE mrp.maintenance_checklist SET result = ?, note = ?, checked_by = ?, checked_at = ? WHERE id = ?',
      input.result, input.note?.trim() || null, input.result ? requesterId : null, input.result ? nowStamp() : null, itemId,
    );
    if (input.result) {
      const note = input.note?.trim() ? ` — ${input.note.trim()}` : '';
      await run(
        t, 'INSERT INTO mrp.maintenance_events (maintenance_id, kind, message, operator_id, created_at) VALUES (?, ?, ?, ?, ?)',
        maintenanceId, 'EDICAO', `Checklist: ${item.label} → ${CHECK_RESULT_LABEL[input.result]}${note}`, requesterId, nowStamp(),
      );
    }
  });
}

/** Closing needs every checklist item answered. */
export async function assertChecklistDone(db: Db, maintenanceId: number): Promise<void> {
  const row = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM mrp.maintenance_checklist WHERE maintenance_id = ? AND result IS NULL', maintenanceId);
  const missing = Number(row?.n ?? 0);
  if (missing > 0) throw badRequest(`Responda todos os itens do checklist antes de encerrar (falta${missing > 1 ? 'm' : ''} ${missing}).`);
}
