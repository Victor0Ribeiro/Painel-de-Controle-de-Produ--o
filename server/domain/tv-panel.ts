import type { Db } from '../db.ts';
import { all, nowStamp, one, todayStamp } from './common.ts';
import type { TvBlock, TvOrder, TvPanel, TvQuality, TvReason } from './maintenance-types.ts';
import { purchaseSuggestions } from './purchasing.ts';
import { qualityReport, type QualityReport } from './quality.ts';
import { listOpenStops } from './workstation-stops.ts';

/* Big screen for the factory floor: today's orders, late ones and machines stopped. */

const LIST_LIMIT = 30;

const ORDER_SELECT = `
  SELECT o.id, o.number, i.code AS item_code, i.description AS item_description, o.quantity, i.unit, o.status, o.due_date, o.priority,
         (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id AND x.status = 'CONCLUIDA') AS steps_done,
         (SELECT COUNT(*) FROM mrp.order_operations x WHERE x.order_id = o.id) AS steps_total,
         (SELECT string_agg(p.name, ', ' ORDER BY x.seq) FROM mrp.order_operations x JOIN mrp.processes p ON p.id = x.process_id
            WHERE x.order_id = o.id AND x.status = 'EM_ANDAMENTO') AS current_steps
  FROM mrp.production_orders o JOIN mrp.items i ON i.id = o.item_id`;
const OPEN = `o.status NOT IN ('CONCLUIDA','CANCELADA')`;

const QUALITY_DAYS = 7;
const TOP_REASONS = 5;
const DAY_MS = 86_400_000;

const qualityOf = (r: QualityReport): TvQuality => ({ total: r.totals.total, rework_rate: r.totals.rework_rate, scrap_rate: r.totals.scrap_rate, fpy: r.totals.fpy });
const topOf = (rows: QualityReport['scrap_reasons']): TvReason[] => rows.slice(0, TOP_REASONS).map((r) => ({ label: r.label, quantity: r.quantity, share: r.share }));

async function openOrders(db: Db, today: string): Promise<NonNullable<TvPanel['open_orders']>> {
  const row = await one<Record<string, unknown>>(
    db,
    `SELECT COUNT(*) FILTER (WHERE status = 'ABERTA') AS aberta, COUNT(*) FILTER (WHERE status = 'EM_SEPARACAO') AS em_separacao,
            COUNT(*) FILTER (WHERE status = 'EM_PRODUCAO') AS em_producao, COUNT(*) AS total, COUNT(*) FILTER (WHERE due_date < ?) AS late
     FROM mrp.production_orders WHERE status NOT IN ('CONCLUIDA','CANCELADA')`,
    today,
  );
  const n = (k: string) => Number(row?.[k] ?? 0);
  return { aberta: n('aberta'), em_separacao: n('em_separacao'), em_producao: n('em_producao'), total: n('total'), late: n('late') };
}

async function quality(db: Db, today: string): Promise<NonNullable<TvPanel['quality']>> {
  const from = todayStamp(new Date(Date.now() - (QUALITY_DAYS - 1) * DAY_MS));
  const [day, week] = await Promise.all([qualityReport(db, today, today), qualityReport(db, from, today)]);
  return { today: qualityOf(day), week: qualityOf(week), top_scrap: topOf(week.scrap_reasons), top_rework: topOf(week.rework_reasons) };
}

function maintenanceOpen(db: Db) {
  return all<NonNullable<TvPanel['maintenance_open']>[number]>(
    db,
    `SELECT mo.id, mo.number, CASE WHEN m.id IS NULL THEN NULL ELSE m.code || ' · ' || m.name END AS machine, mo.urgency, mo.status, mo.opened_at, mo.description
     FROM mrp.maintenance_orders mo LEFT JOIN mrp.machines m ON m.id = mo.machine_id
     WHERE mo.status NOT IN ('ENCERRADO','CANCELADO')
     ORDER BY CASE mo.urgency WHEN 'SEGURANCA' THEN 0 WHEN 'PAROU_PRODUCAO' THEN 1 WHEN 'PRODUCAO_REDUZIDA' THEN 2 ELSE 3 END, mo.opened_at
     LIMIT ${LIST_LIMIT}`,
  );
}

function salesPending(db: Db) {
  return all<NonNullable<TvPanel['sales_pending']>[number]>(
    db,
    `SELECT s.id, s.number, c.name AS customer_name, s.due_date, s.status FROM mrp.sales_orders s JOIN mrp.customers c ON c.id = s.customer_id
     WHERE s.status IN ('ENVIADA','APROVADA') ORDER BY s.due_date, s.id LIMIT ${LIST_LIMIT}`,
  );
}

async function supply(db: Db, today: string): Promise<NonNullable<TvPanel['supply']>> {
  const [short, receipts, latePurchases] = await Promise.all([
    purchaseSuggestions(db),
    all<NonNullable<TvPanel['supply']>['receipts'][number]>(
      db,
      `SELECT r.id, r.number, s.name AS supplier_name, r.invoice_number, r.created_at FROM mrp.receipts r JOIN mrp.suppliers s ON s.id = r.supplier_id
       WHERE r.status = 'AGUARDANDO_CONFERENCIA' ORDER BY r.id LIMIT ${LIST_LIMIT}`,
    ),
    all<NonNullable<TvPanel['supply']>['late_purchases'][number]>(
      db,
      `SELECT p.id, p.number, s.name AS supplier_name, p.expected_date FROM mrp.purchase_orders p JOIN mrp.suppliers s ON s.id = p.supplier_id
       WHERE p.status IN ('ABERTA','PARCIAL') AND p.expected_date < ? ORDER BY p.expected_date LIMIT ${LIST_LIMIT}`,
      today,
    ),
  ]);
  return { items_short: short.length, receipts, late_purchases: latePurchases };
}

function picking(db: Db) {
  return all<NonNullable<TvPanel['picking']>[number]>(
    db,
    `SELECT o.id, o.number, i.code AS item_code, i.description AS item_description, o.due_date, COUNT(*) AS missing_lines
     FROM mrp.order_materials m JOIN mrp.production_orders o ON o.id = m.order_id JOIN mrp.items i ON i.id = o.item_id
     WHERE m.qty_picked < m.qty_required AND o.status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO')
     GROUP BY o.id, i.code, i.description ORDER BY o.priority, o.due_date NULLS LAST, o.id LIMIT ${LIST_LIMIT}`,
  );
}

const none = Promise.resolve(undefined);

/** The base panel always; the extra blocks only when asked (each is a few more queries). */
export async function tvPanel(db: Db, blocks: readonly TvBlock[] = []): Promise<TvPanel> {
  const want = (b: TvBlock) => blocks.includes(b);
  const today = todayStamp();
  const [base, open_orders, qualityBlock, maintenance_open, sales_pending, supplyBlock, pickingBlock] = await Promise.all([
    basePanel(db),
    want('atrasos') ? openOrders(db, today) : none,
    want('qualidade') ? quality(db, today) : none,
    want('manutencao') ? maintenanceOpen(db) : none,
    want('vendas') ? salesPending(db) : none,
    want('compras') ? supply(db, today) : none,
    want('separacao') ? picking(db) : none,
  ]);
  return {
    ...base, open_orders, quality: qualityBlock, maintenance_open, sales_pending, supply: supplyBlock,
    picking: pickingBlock?.map((p) => ({ ...p, missing_lines: Number(p.missing_lines) })),
  };
}

async function basePanel(db: Db): Promise<TvPanel> {
  const today = todayStamp();
  const [inProgress, dueToday, late, stopped, counts, stations] = await Promise.all([
    all<TvOrder>(db, `${ORDER_SELECT} WHERE o.status = 'EM_PRODUCAO' ORDER BY o.priority, o.due_date NULLS LAST, o.id LIMIT ${LIST_LIMIT}`),
    all<TvOrder>(db, `${ORDER_SELECT} WHERE ${OPEN} AND o.due_date = ? ORDER BY o.priority, o.id LIMIT ${LIST_LIMIT}`, today),
    all<TvOrder>(db, `${ORDER_SELECT} WHERE ${OPEN} AND o.due_date < ? ORDER BY o.due_date, o.priority LIMIT ${LIST_LIMIT}`, today),
    all<TvPanel['stopped_machines'][number]>(
      db,
      `SELECT m.id AS machine_id, m.code, m.name, w.name AS workstation_name, mo.number AS order_number, mo.opened_at, mo.urgency
       FROM mrp.maintenance_orders mo JOIN mrp.machines m ON m.id = mo.machine_id LEFT JOIN mrp.workstations w ON w.id = m.workstation_id
       WHERE mo.machine_stopped = 1 AND mo.status NOT IN ('ENCERRADO','CANCELADO') ORDER BY mo.opened_at`,
    ),
    one<{ urgent: number; overdue: number; finished: number }>(
      db,
      `SELECT
         (SELECT COUNT(*) FROM mrp.maintenance_orders WHERE status NOT IN ('ENCERRADO','CANCELADO') AND urgency IN ('PAROU_PRODUCAO','SEGURANCA')) AS urgent,
         (SELECT COUNT(*) FROM mrp.maintenance_orders WHERE status NOT IN ('ENCERRADO','CANCELADO') AND plan_id IS NOT NULL AND due_date < ?) AS overdue,
         (SELECT COUNT(*) FROM mrp.production_orders WHERE status = 'CONCLUIDA' AND finished_at >= ?) AS finished`,
      today, `${today} 00:00:00`,
    ),
    listOpenStops(db),
  ]);
  return {
    now: nowStamp(), today, in_progress: inProgress, due_today: dueToday, late, stopped_machines: stopped, stopped_stations: stations,
    urgent_maintenance: Number(counts?.urgent ?? 0), overdue_preventives: Number(counts?.overdue ?? 0), finished_today: Number(counts?.finished ?? 0),
  };
}
