import type { Db } from '../db.ts';
import { can, type Capability, type Principal } from '../permissions.ts';
import { one, todayStamp } from './common.ts';
import { purchaseSuggestions } from './purchasing.ts';
import { qualityReport } from './quality.ts';

/*
 * Numbers of the home page, one block per area of the menu. Each block is computed only when the
 * person can see that area's screens: nobody receives numbers their profile does not show.
 */

export interface HomeSummary {
  today: string;
  vendas?: { drafts: number; awaiting_approval: number; to_ship: number; late: number };
  compras?: { items_short?: number; po_open?: number; po_late?: number; receipts_to_check?: number; adjustments_pending: number };
  planejamento?: { open: number; in_production: number; late: number; replacements_pending: number };
  producao?: { my_queue?: number; steps_in_progress: number; steps_today: number; picking_pending: number; stations_stopped: number };
  qualidade?: { days: number; total: number; rework_rate: number; scrap_rate: number; fpy: number; top_scrap_reason: string | null };
  manutencao?: { open: number; urgent: number; machines_stopped: number; preventives_overdue: number };
  /** Tasks assigned to the person. */
  tarefas?: { open: number; late: number; waiting: number };
}

const QUALITY_DAYS = 7;
const DAY_MS = 86_400_000;
const OPEN_ORDER = `status NOT IN ('CONCLUIDA','CANCELADA')`;
const OPEN_TICKET = `status NOT IN ('ENCERRADO','CANCELADO')`;

/** Several counts in one round trip. */
async function counts<K extends string>(db: Db, selects: Record<K, string>, ...params: Array<string | number>): Promise<Record<K, number>> {
  const sql = `SELECT ${Object.entries(selects).map(([k, q]) => `(${q}) AS ${k}`).join(', ')}`;
  const row = await one<Record<string, unknown>>(db, sql, ...params);
  return Object.fromEntries(Object.keys(selects).map((k) => [k, Number(row?.[k] ?? 0)])) as Record<K, number>;
}

function sales(db: Db, today: string) {
  return counts(db, {
    drafts: `SELECT COUNT(*) FROM mrp.sales_orders WHERE status = 'RASCUNHO'`,
    awaiting_approval: `SELECT COUNT(*) FROM mrp.sales_orders WHERE status = 'ENVIADA'`,
    to_ship: `SELECT COUNT(*) FROM mrp.sales_orders WHERE status = 'APROVADA'`,
    late: `SELECT COUNT(*) FROM mrp.sales_orders WHERE status IN ('ENVIADA','APROVADA') AND due_date < ?`,
  }, today);
}

async function supply(db: Db, user: Principal, today: string): Promise<NonNullable<HomeSummary['compras']>> {
  const purchases = can(user, 'purchases.read');
  const receiving = can(user, 'receiving.read');
  const [base, short] = await Promise.all([
    counts(db, {
      po_open: `SELECT COUNT(*) FROM mrp.purchase_orders WHERE status IN ('ABERTA','PARCIAL')`,
      po_late: `SELECT COUNT(*) FROM mrp.purchase_orders WHERE status IN ('ABERTA','PARCIAL') AND expected_date < ?`,
      receipts_to_check: `SELECT COUNT(*) FROM mrp.receipts WHERE status = 'AGUARDANDO_CONFERENCIA'`,
      adjustments_pending: `SELECT COUNT(*) FROM mrp.stock_adjustments WHERE status = 'PENDENTE'`,
    }, today),
    purchases ? purchaseSuggestions(db) : Promise.resolve(null),
  ]);
  return {
    ...(purchases ? { items_short: short?.length ?? 0, po_open: base.po_open, po_late: base.po_late } : {}),
    ...(receiving ? { receipts_to_check: base.receipts_to_check } : {}),
    adjustments_pending: base.adjustments_pending,
  };
}

function planning(db: Db, today: string) {
  return counts(db, {
    open: `SELECT COUNT(*) FROM mrp.production_orders WHERE ${OPEN_ORDER}`,
    in_production: `SELECT COUNT(*) FROM mrp.production_orders WHERE status = 'EM_PRODUCAO'`,
    late: `SELECT COUNT(*) FROM mrp.production_orders WHERE ${OPEN_ORDER} AND due_date < ?`,
    replacements_pending: `SELECT COUNT(*) FROM mrp.replacement_requests WHERE status = 'PENDENTE'`,
  }, today);
}

async function production(db: Db, user: Principal & { id: number }, today: string): Promise<NonNullable<HomeSummary['producao']>> {
  const { my_queue: myQueue, ...rest } = await counts(db, {
    my_queue: `SELECT COUNT(*) FROM mrp.operation_assignments a JOIN mrp.order_operations op ON op.id = a.operation_id
               JOIN mrp.production_orders o ON o.id = op.order_id
               WHERE a.operator_id = ? AND op.status <> 'CONCLUIDA' AND o.${OPEN_ORDER}`,
    steps_in_progress: `SELECT COUNT(*) FROM mrp.order_operations WHERE status = 'EM_ANDAMENTO'`,
    steps_today: `SELECT COUNT(*) FROM mrp.order_operations WHERE substr(finished_at, 1, 10) = ?`,
    picking_pending: `SELECT COUNT(DISTINCT m.order_id) FROM mrp.order_materials m JOIN mrp.production_orders o ON o.id = m.order_id
                      WHERE m.qty_picked < m.qty_required AND o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO')`,
    stations_stopped: `SELECT COUNT(*) FROM mrp.workstation_stops WHERE ended_at IS NULL`,
  }, user.id, today);
  return can(user, 'production.report') ? { my_queue: myQueue, ...rest } : rest;
}

async function quality(db: Db, today: string): Promise<NonNullable<HomeSummary['qualidade']>> {
  const from = todayStamp(new Date(Date.now() - (QUALITY_DAYS - 1) * DAY_MS));
  const report = await qualityReport(db, from, today);
  const { total, rework_rate, scrap_rate, fpy } = report.totals;
  return { days: QUALITY_DAYS, total, rework_rate, scrap_rate, fpy, top_scrap_reason: report.scrap_reasons.find((r) => r.key !== '-')?.label ?? null };
}

function maintenance(db: Db, today: string) {
  return counts(db, {
    open: `SELECT COUNT(*) FROM mrp.maintenance_orders WHERE ${OPEN_TICKET}`,
    urgent: `SELECT COUNT(*) FROM mrp.maintenance_orders WHERE ${OPEN_TICKET} AND urgency IN ('PAROU_PRODUCAO','SEGURANCA')`,
    machines_stopped: `SELECT COUNT(DISTINCT machine_id) FROM mrp.maintenance_orders WHERE ${OPEN_TICKET} AND machine_stopped = 1`,
    preventives_overdue: `SELECT COUNT(*) FROM mrp.maintenance_orders WHERE ${OPEN_TICKET} AND plan_id IS NOT NULL AND due_date < ?`,
  }, today);
}

/** The person's own tasks (assigned to them), not yet done. */
function tasks(db: Db, userId: number, today: string) {
  const mine = `FROM mrp.tasks t JOIN mrp.task_assignees a ON a.task_id = t.id WHERE a.operator_id = ? AND t.status <> 'FEITA'`;
  return counts(db, {
    open: `SELECT COUNT(*) ${mine}`,
    late: `SELECT COUNT(*) ${mine} AND t.due_date < ?`,
    waiting: `SELECT COUNT(*) ${mine} AND t.status = 'AGUARDANDO'`,
  }, userId, userId, today, userId);
}

const skip = Promise.resolve(undefined);

/** Builds only the blocks this person may see; independent blocks are read together. */
export async function homeSummary(db: Db, user: Principal & { id: number }): Promise<HomeSummary> {
  const today = todayStamp();
  const any = (...caps: Capability[]) => caps.some((c) => can(user, c));
  const [vendas, compras, planejamento, producao, qualidade, manutencao, tarefas] = await Promise.all([
    any('sales.read') ? sales(db, today) : skip,
    supply(db, user, today),
    any('orders.read') ? planning(db, today) : skip,
    any('production.report', 'production.board', 'picking') ? production(db, user, today) : skip,
    any('quality.read') ? quality(db, today) : skip,
    maintenance(db, today),
    tasks(db, user.id, today),
  ]);
  return { today, vendas, compras, planejamento, producao, qualidade, manutencao, tarefas };
}
