import type { Db } from '../db.ts';
import { currentActor } from '../context.ts';
import { all, badRequest, conflict, insert, logEvent, notFound, nowStamp, one, run, tx } from './common.ts';
import { createOrder } from './orders.ts';

/*
 * Scrap and replacement (phase 4): scrap leaves the flow at once (it was reported on the step); a replacement
 * order is only issued after PPCP approves. A rejection is shown to Comercial on the sales order.
 */

export const REPLACEMENT_STATUSES = ['PENDENTE', 'APROVADA', 'REPROVADA'] as const;
export type ReplacementStatus = (typeof REPLACEMENT_STATUSES)[number];

export interface ReplacementRequest {
  id: number;
  status: ReplacementStatus;
  quantity: number;
  reason: string | null;
  created_at: string;
  created_by_name: string | null;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_note: string | null;
  order_id: number;
  order_number: string;
  process_name: string;
  item_code: string;
  item_description: string;
  unit: string;
  sales_order_id: number | null;
  sales_order_number: string | null;
  customer_name: string | null;
  replacement_order_id: number | null;
  replacement_order_number: string | null;
}

const REQUEST_SELECT = `
  SELECT r.id, r.status, r.quantity, r.reason, r.created_at, c.name AS created_by_name, r.decided_at, d.name AS decided_by_name,
         r.decision_note, r.order_id, o.number AS order_number, p.name AS process_name, i.code AS item_code,
         i.description AS item_description, i.unit, o.sales_order_id, so.number AS sales_order_number, cu.name AS customer_name,
         r.replacement_order_id, ro.number AS replacement_order_number
  FROM mrp.replacement_requests r
  JOIN mrp.production_orders o ON o.id = r.order_id
  JOIN mrp.items i ON i.id = o.item_id
  JOIN mrp.order_operations op ON op.id = r.operation_id
  JOIN mrp.processes p ON p.id = op.process_id
  LEFT JOIN mrp.sales_orders so ON so.id = o.sales_order_id
  LEFT JOIN mrp.customers cu ON cu.id = so.customer_id
  LEFT JOIN mrp.production_orders ro ON ro.id = r.replacement_order_id
  LEFT JOIN mrp.operators c ON c.id = r.created_by
  LEFT JOIN mrp.operators d ON d.id = r.decided_by`;

export async function openReplacementRequest(
  db: Db, input: { orderId: number; operationId: number; reportId: number; quantity: number; reason: string | null },
): Promise<void> {
  await insert(
    db,
    `INSERT INTO mrp.replacement_requests (order_id, operation_id, report_id, quantity, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    input.orderId, input.operationId, input.reportId, input.quantity, input.reason?.trim() || null, currentActor()?.id ?? null, nowStamp(),
  );
}

export function listReplacements(db: Db, filter: { status?: ReplacementStatus; salesOrderId?: number } = {}): Promise<ReplacementRequest[]> {
  const where: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (filter.status) { where.push('r.status = ?'); params.push(filter.status); }
  if (filter.salesOrderId) { where.push('o.sales_order_id = ?'); params.push(filter.salesOrderId); }
  return all<ReplacementRequest>(db, `${REQUEST_SELECT} WHERE ${where.join(' AND ')} ORDER BY r.id DESC`, ...params);
}

async function getReplacement(db: Db, id: number): Promise<ReplacementRequest> {
  const request = await one<ReplacementRequest>(db, `${REQUEST_SELECT} WHERE r.id = ?`, id);
  if (!request) throw notFound('Pedido de reposição');
  return request;
}

async function lockPending(db: Db, id: number): Promise<ReplacementRequest> {
  const row = await one<{ status: string }>(db, 'SELECT status FROM mrp.replacement_requests WHERE id = ? FOR UPDATE', id);
  if (!row) throw notFound('Pedido de reposição');
  if (row.status !== 'PENDENTE') throw conflict('Este pedido de reposição já foi decidido.');
  return getReplacement(db, id);
}

/** PPCP approves: a replacement order (origin OR) for the scrapped quantity, tied to the same sales order. */
export function approveReplacement(db: Db, id: number, note: string | null): Promise<ReplacementRequest> {
  return tx(db, async (t) => {
    const request = await lockPending(t, id);
    const source = await one<{ item_id: number; due_date: string | null; priority: number; sales_order_id: number | null; sales_order_line_id: number | null }>(
      t, 'SELECT item_id, due_date, priority, sales_order_id, sales_order_line_id FROM mrp.production_orders WHERE id = ?', request.order_id,
    );
    if (!source) throw notFound('Ordem de produção');
    const replacement = await createOrder(t, {
      itemId: source.item_id, quantity: request.quantity, dueDate: source.due_date, priority: 1,
      notes: `Reposição de refugo da ${request.order_number} (${request.process_name})${request.sales_order_number ? ` · ${request.sales_order_number}` : ''}`,
      generateChildren: true, origin: 'OR', salesOrderId: source.sales_order_id,
      salesOrderLineId: source.sales_order_line_id, sourceOrderId: request.order_id,
    });
    await run(
      t, "UPDATE mrp.replacement_requests SET status = 'APROVADA', decided_by = ?, decided_at = ?, decision_note = ?, replacement_order_id = ? WHERE id = ?",
      currentActor()?.id ?? null, nowStamp(), note?.trim() || null, replacement.id, id,
    );
    await logEvent(t, { orderId: request.order_id, type: 'REPOSICAO', message: `Reposição aprovada: ${replacement.number} com ${request.quantity} ${request.unit}` });
    return getReplacement(t, id);
  });
}

export async function rejectReplacement(db: Db, id: number, note: string): Promise<ReplacementRequest> {
  if (!note.trim()) throw badRequest('Informe o motivo para o Comercial.');
  return tx(db, async (t) => {
    const request = await lockPending(t, id);
    await run(
      t, "UPDATE mrp.replacement_requests SET status = 'REPROVADA', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?",
      currentActor()?.id ?? null, nowStamp(), note.trim(), id,
    );
    await logEvent(t, { orderId: request.order_id, type: 'REPOSICAO', message: `Reposição de ${request.quantity} ${request.unit} reprovada: ${note.trim()}` });
    return getReplacement(t, id);
  });
}

/* ---------- indicators ---------- */

export interface QualityTotals {
  good: number;
  rework: number;
  scrap: number;
  total: number;
  /** rework / total, scrap / total, good / total (first pass yield), 0–1. */
  rework_rate: number;
  scrap_rate: number;
  fpy: number;
}

export interface QualityRow extends QualityTotals { key: string; label: string }

/** One bar of a Pareto chart: pieces for the reason, its share and the running share (largest first). */
export interface ParetoRow { key: string; label: string; quantity: number; share: number; cumulative: number }

export interface QualityReport {
  totals: QualityTotals;
  by_process: QualityRow[];
  by_person: QualityRow[];
  by_item: QualityRow[];
  /** Pieces scrapped / sent to rework per reason (reports from before reasons existed count as "Sem motivo"). */
  scrap_reasons: ParetoRow[];
  rework_reasons: ParetoRow[];
}

export function pareto(rows: Array<{ key: string; label: string; quantity: number }>): ParetoRow[] {
  const sorted = rows.map((r) => ({ ...r, quantity: Number(r.quantity) || 0 })).filter((r) => r.quantity > 0)
    .sort((a, b) => b.quantity - a.quantity || a.label.localeCompare(b.label));
  const total = sorted.reduce((sum, r) => sum + r.quantity, 0);
  let running = 0;
  return sorted.map((r) => {
    running += r.quantity;
    return { ...r, share: rate(r.quantity, total), cumulative: rate(running, total) };
  });
}

const rate = (part: number, total: number): number => (total > 0 ? Math.round((part / total) * 10000) / 10000 : 0);

function withRates(row: { good: number; rework: number; scrap: number }): QualityTotals {
  const good = Number(row.good) || 0;
  const rework = Number(row.rework) || 0;
  const scrap = Number(row.scrap) || 0;
  const total = good + rework + scrap;
  return { good, rework, scrap, total, rework_rate: rate(rework, total), scrap_rate: rate(scrap, total), fpy: rate(good, total) };
}

/** Good / rework / scrap from the shop-floor reports in a date range (YYYY-MM-DD, inclusive). */
export async function qualityReport(db: Db, from: string, to: string): Promise<QualityReport> {
  const range = `r.created_at >= ? AND r.created_at < ?`;
  const end = `${to} 99`;
  // Rework results (kind RETRABALHO) do not add pieces: recovered ones were already counted as rework,
  // and pieces lost after rework move from rework to scrap. So every piece is counted once.
  const sums = `SUM(CASE WHEN r.kind = 'RETRABALHO' THEN 0 ELSE r.good END) AS good,
    SUM(CASE WHEN r.kind = 'RETRABALHO' THEN -r.scrap ELSE r.rework END) AS rework, SUM(r.scrap) AS scrap`;
  const grouped = async (keySql: string, labelSql: string, joins: string): Promise<QualityRow[]> =>
    (await all<{ key: string; label: string; good: number; rework: number; scrap: number }>(
      db,
      `SELECT ${keySql} AS key, ${labelSql} AS label, ${sums} FROM mrp.operation_reports r ${joins}
       WHERE ${range} GROUP BY 1, 2 ORDER BY 2`,
      from, end,
    )).map((row) => ({ key: String(row.key), label: row.label, ...withRates(row) }));
  const totals = async () => (await all<{ good: number; rework: number; scrap: number }>(db, `SELECT ${sums} FROM mrp.operation_reports r WHERE ${range}`, from, end))[0];
  const byReason = async (column: 'scrap_reason_id' | 'rework_reason_id', quantity: string, extra: string) => pareto(await all<{ key: string; label: string; quantity: number }>(
    db,
    `SELECT COALESCE(CAST(d.id AS text), '-') AS key, COALESCE(d.name, 'Sem motivo') AS label, SUM(${quantity}) AS quantity
     FROM mrp.operation_reports r LEFT JOIN mrp.defect_reasons d ON d.id = r.${column}
     WHERE ${range} ${extra} GROUP BY 1, 2`,
    from, end,
  ));
  // Independent reads: run together (the database adapter caps how many are in flight).
  const [total, byProcess, byPerson, byItem, scrapReasons, reworkReasons] = await Promise.all([
    totals(),
    grouped('p.code', 'p.name', 'JOIN mrp.order_operations op ON op.id = r.operation_id JOIN mrp.processes p ON p.id = op.process_id'),
    grouped("COALESCE(CAST(r.operator_id AS text), '-')", "COALESCE(opr.name, 'Sem pessoa')", 'LEFT JOIN mrp.operators opr ON opr.id = r.operator_id'),
    grouped('i.code', "i.code || ' ' || i.description", 'JOIN mrp.production_orders o ON o.id = r.order_id JOIN mrp.items i ON i.id = o.item_id'),
    byReason('scrap_reason_id', 'r.scrap', 'AND r.scrap > 0'),
    // Rework is counted when the piece is sent to rework (production reports), not again at its result.
    byReason('rework_reason_id', 'r.rework', "AND r.kind = 'PRODUCAO' AND r.rework > 0"),
  ]);
  return {
    totals: withRates(total ?? { good: 0, rework: 0, scrap: 0 }),
    by_process: byProcess,
    by_person: byPerson,
    by_item: byItem,
    scrap_reasons: scrapReasons,
    rework_reasons: reworkReasons,
  };
}
