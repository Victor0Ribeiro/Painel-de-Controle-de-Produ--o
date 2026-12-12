import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { run } from '../server/domain/common.ts';
import { finishOperation, pickAll, reportOperation, reportRework, reopenOperation } from '../server/domain/execution.ts';
import { createOrder, getOrder, type OrderDetail } from '../server/domain/orders.ts';
import { approveReplacement, listReplacements, qualityReport, rejectReplacement } from '../server/domain/quality.ts';
import { todayStamp } from '../server/domain/common.ts';
import { TEST_SECRET, badgeAgent, itemId, seededDb, stockOf } from './helpers.ts';

const COMPONENT = '000395';
const opOf = (order: OrderDetail, code: string) => {
  const op = order.operations.find((o) => o.process_code === code);
  if (!op) throw new Error(`sem etapa ${code}`);
  return op;
};

async function component(qty = 10) {
  const db = await seededDb();
  await run(db, 'UPDATE mrp.items SET stock = 1000');
  const order = await createOrder(db, { itemId: await itemId(db, COMPONENT), quantity: qty, generateChildren: false });
  await pickAll(db, order.id);
  return { db, order: await getOrder(db, order.id) };
}

describe('apontamento parcial (fase 3)', () => {
  it('libera a etapa seguinte com apontamento parcial e limita ao que chegou', async () => {
    const { db, order } = await component(10);
    const [first, second] = order.operations.filter((o) => o.process_code !== 'SEPARACAO');
    if (!first || !second) throw new Error('roteiro curto');
    await expect(reportOperation(db, second.id, { good: 1 })).rejects.toThrow(/aguardando peças/);
    await reportOperation(db, first.id, { good: 4 });
    const after = await getOrder(db, order.id);
    expect(after.operations.find((o) => o.id === first.id)).toMatchObject({ status: 'EM_ANDAMENTO', qty_done: 4, qty_remaining: 6 });
    await expect(reportOperation(db, second.id, { good: 5 })).rejects.toThrow(/só há 4/);
    await reportOperation(db, second.id, { good: 3, rework: 1 });
    const later = await getOrder(db, order.id);
    // Rework is not produced yet: it waits at the step, which stays open.
    expect(later.operations.find((o) => o.id === second.id)).toMatchObject({ qty_done: 3, qty_rework: 1, qty_rework_pending: 1, qty_remaining: 0, status: 'EM_ANDAMENTO' });
  });

  it('retrabalho fica pendente na etapa; o resultado libera as boas e manda o refugo para reposição', async () => {
    const { db, order } = await component(10);
    const steps = order.operations.filter((o) => o.process_code !== 'SEPARACAO');
    const [first, second] = steps;
    if (!first || !second) throw new Error('roteiro curto');

    await reportOperation(db, first.id, { good: 6, rework: 4 });
    let now = await getOrder(db, order.id);
    expect(now.operations.find((o) => o.id === first.id)).toMatchObject({ qty_done: 6, qty_rework_pending: 4, qty_remaining: 0, status: 'EM_ANDAMENTO' });
    // Only the 6 good pieces reached the next step.
    expect(now.operations.find((o) => o.id === second.id)).toMatchObject({ qty_input: 6 });
    // "Concluir" does not swallow pending rework.
    await expect(finishOperation(db, first.id)).rejects.toThrow(/aguardando retrabalho/);
    await expect(reportRework(db, first.id, { good: 5 })).rejects.toThrow(/só há 4/);
    await expect(reportRework(db, first.id, {})).rejects.toThrow(/Informe/);

    await reportRework(db, first.id, { good: 3, notes: 'rebarba' });
    now = await getOrder(db, order.id);
    expect(now.operations.find((o) => o.id === first.id)).toMatchObject({ qty_done: 9, qty_rework_pending: 1, status: 'EM_ANDAMENTO' });
    expect(now.operations.find((o) => o.id === second.id)).toMatchObject({ qty_input: 9 });

    await reportRework(db, first.id, { scrap: 1, notes: 'sem conserto' });
    now = await getOrder(db, order.id);
    expect(now.operations.find((o) => o.id === first.id)).toMatchObject({ qty_done: 9, qty_scrap: 1, qty_rework_pending: 0, status: 'CONCLUIDA' });
    await expect(reportRework(db, first.id, { good: 1 })).rejects.toThrow(/Não há peças aguardando retrabalho/);
    const replacements = await listReplacements(db, { status: 'PENDENTE' });
    expect(replacements.map((r) => r.quantity)).toEqual([1]);

    // Each piece counted once: 6 first-pass good, 3 reworked and recovered, 1 lost after rework.
    const today = todayStamp();
    const quality = await qualityReport(db, today, today);
    expect(quality.totals).toMatchObject({ good: 6, rework: 3, scrap: 1 });

    // Everything after the first step is good; the order completes with 9 in stock.
    const before = await stockOf(db, COMPONENT);
    for (const step of steps.slice(1)) await reportOperation(db, step.id, { good: 9, storageLocation: 'A-01-01' });
    const done = await getOrder(db, order.id);
    expect(done.status).toBe('CONCLUIDA');
    expect(await stockOf(db, COMPONENT)).toBe(before + 9);
  });

  it('conclui a OP com o que sobrou depois do refugo e põe só isso no estoque', async () => {
    const { db, order } = await component(10);
    const before = await stockOf(db, COMPONENT);
    const steps = order.operations.filter((o) => o.process_code !== 'SEPARACAO');
    for (const [index, step] of steps.entries()) {
      await reportOperation(db, step.id, index === 0 ? { good: 8, scrap: 2, notes: 'trinca' } : { good: 8, storageLocation: 'A-01-01' });
    }
    const done = await getOrder(db, order.id);
    expect(done.status).toBe('CONCLUIDA');
    expect(await stockOf(db, COMPONENT)).toBe(before + 8);
    const pending = await listReplacements(db, { status: 'PENDENTE' });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ quantity: 2, reason: 'trinca', order_number: done.number });
  });

  it('PPCP aprova a reposição (OP de origem OR) ou reprova com motivo', async () => {
    const { db, order } = await component(10);
    const first = order.operations.filter((o) => o.process_code !== 'SEPARACAO')[0];
    if (!first) throw new Error('sem etapa');
    await reportOperation(db, first.id, { good: 5, scrap: 2 });
    await reportOperation(db, first.id, { good: 2, scrap: 1 });
    const [a, b] = await listReplacements(db, { status: 'PENDENTE' });
    if (!a || !b) throw new Error('faltam pedidos');
    const approved = await approveReplacement(db, a.id, null);
    expect(approved.status).toBe('APROVADA');
    const replacement = await getOrder(db, approved.replacement_order_id ?? 0);
    expect(replacement).toMatchObject({ origin: 'OR', quantity: a.quantity, priority: 1 });
    await expect(rejectReplacement(db, b.id, '')).rejects.toThrow(/motivo/);
    expect((await rejectReplacement(db, b.id, 'Cliente aceita menos')).decision_note).toBe('Cliente aceita menos');
    await expect(approveReplacement(db, b.id, null)).rejects.toThrow(/já foi decidido/);
  });

  it('estorno apaga os apontamentos e o pedido de reposição pendente', async () => {
    const { db, order } = await component(10);
    const first = order.operations.filter((o) => o.process_code !== 'SEPARACAO')[0];
    if (!first) throw new Error('sem etapa');
    await reportOperation(db, first.id, { good: 5, scrap: 1 });
    await reopenOperation(db, first.id);
    expect(opOf(await getOrder(db, order.id), first.process_code)).toMatchObject({ status: 'PENDENTE', qty_done: 0, qty_scrap: 0 });
    expect(await listReplacements(db)).toHaveLength(0);
  });

  it('indicadores: retrabalho, refugo e FPY por processo', async () => {
    const { db, order } = await component(10);
    const first = order.operations.filter((o) => o.process_code !== 'SEPARACAO')[0];
    if (!first) throw new Error('sem etapa');
    await reportOperation(db, first.id, { good: 7, rework: 2, scrap: 1 });
    const report = await qualityReport(db, todayStamp(), todayStamp());
    expect(report.totals).toMatchObject({ good: 7, rework: 2, scrap: 1, total: 10, fpy: 0.7, scrap_rate: 0.1, rework_rate: 0.2 });
    expect(report.by_process[0]).toMatchObject({ key: first.process_code, total: 10 });
  });

  it('API: Produção aponta pelo QR; só o PPCP decide a reposição', async () => {
    const { db, order } = await component(4);
    const app = createApp(db, { sessionSecret: TEST_SECRET });
    const shop = await badgeAgent(app, '1002');
    const first = order.operations.filter((o) => o.process_code !== 'SEPARACAO')[0];
    if (!first) throw new Error('sem etapa');
    const view = await shop.get(`/api/operations/${first.id}`);
    expect(view.body.order.number).toBe(order.number);
    // Scrap needs a reason from the list.
    expect((await shop.post(`/api/operations/${first.id}/report`).send({ good: 3, scrap: 1 })).status).toBe(400);
    const [reason] = (await shop.get('/api/defect-reasons')).body;
    const res = await shop.post(`/api/operations/${first.id}/report`).send({ good: 3, scrap: 1, scrapReasonId: reason.id });
    expect(res.status).toBe(200);
    const [request] = (await shop.get('/api/replacements?status=PENDENTE')).body;
    expect((await shop.post(`/api/replacements/${request.id}/approve`)).status).toBe(403);
    expect((await (await badgeAgent(app)).post(`/api/replacements/${request.id}/approve`)).status).toBe(200);
  });
});
