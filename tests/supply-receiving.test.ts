import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { one, run, todayStamp } from '../server/domain/common.ts';
import { badgeAgent, seededDb, stockOf, TEST_SECRET } from './helpers.ts';

/** Seeded people: Paula (9001) PPCP, Bianca (9006) Compras, Renan (9005) Recebimento, Matheus (1002) Produção. */
const setup = async () => {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  const material = await one<{ id: number; code: string; stock: number }>(db, "SELECT id, code, stock FROM mrp.items WHERE type IN ('MATERIA_PRIMA','COMPRADO') ORDER BY code LIMIT 1");
  if (!material) throw new Error('seed sem material comprado');
  const ppcp = await badgeAgent(app, '9001');
  const supplier = (await ppcp.post('/api/suppliers').send({ name: 'Aços Brasil', active: true })).body as { id: number };
  return {
    db, app, material, supplier, ppcp,
    buyer: await badgeAgent(app, '9006'),
    dock: await badgeAgent(app, '9005'),
    shop: await badgeAgent(app, '1002'),
  };
};

type Ctx = Awaited<ReturnType<typeof setup>>;

const newOrder = async (ctx: Ctx, quantity: number) =>
  (await ctx.buyer.post('/api/purchase-orders').send({ supplierId: ctx.supplier.id, lines: [{ itemId: ctx.material.id, quantity, unitPrice: 2 }] })).body as { id: number; number: string; lines: Array<{ id: number }> };

const note = (ctx: Ctx, po: { id: number; lines: Array<{ id: number }> }, invoiceNumber: string, quantity: number) =>
  ctx.dock.post('/api/receipts').send({ purchaseOrderId: po.id, invoiceNumber, invoiceDate: todayStamp(), lines: [{ lineId: po.lines[0]!.id, quantity }] });

describe('varredura de compras', () => {
  it('grava a lista do que falta, gera OC a partir dela e fecha quando tudo virou OC', async () => {
    const ctx = await setup();
    await run(ctx.db, 'UPDATE mrp.items SET safety_stock = stock + 50 WHERE id = ?', ctx.material.id);
    const scan = (await ctx.buyer.post('/api/purchasing/scans')).body;
    expect(scan).toMatchObject({ number: 'LC-000001', status: 'ABERTA' });
    const line = scan.lines.find((l: { item_id: number }) => l.item_id === ctx.material.id);
    expect(line).toMatchObject({ purchase_order_id: null, stock: ctx.material.stock });
    // Same formula as the live suggestions: reserved + safety stock − stock − already coming.
    expect(line.suggested).toBe(line.reserved + line.safety_stock - line.stock - line.incoming);
    expect(line.safety_stock).toBe(ctx.material.stock + 50);
    expect(scan.lines.every((l: { type: string }) => ['MATERIA_PRIMA', 'COMPRADO', 'INSUMO', 'EMBALAGEM'].includes(l.type))).toBe(true);

    const result = await ctx.buyer.post(`/api/purchasing/scans/${scan.id}/order`).send({ supplierId: ctx.supplier.id, lines: [{ lineId: line.id, quantity: line.suggested }] });
    expect(result.status).toBe(201);
    expect(result.body.order.notes).toBe('Gerada da LC-000001');
    const ordered = result.body.scan.lines.find((l: { id: number }) => l.id === line.id);
    expect(ordered.purchase_order_number).toBe(result.body.order.number);
    expect((await ctx.buyer.post(`/api/purchasing/scans/${scan.id}/order`).send({ supplierId: ctx.supplier.id, lines: [{ lineId: line.id, quantity: 1 }] })).status).toBe(409);
    const others = result.body.scan.lines.filter((l: { purchase_order_id: number | null }) => l.purchase_order_id === null);
    expect(result.body.scan.status).toBe(others.length === 0 ? 'CONCLUIDA' : 'ABERTA');
  });

  it('uma varredura nova substitui a lista aberta; só Compras/PPCP rodam', async () => {
    const ctx = await setup();
    await run(ctx.db, 'UPDATE mrp.items SET safety_stock = stock + 5 WHERE id = ?', ctx.material.id);
    const first = (await ctx.buyer.post('/api/purchasing/scans')).body;
    const second = (await ctx.ppcp.post('/api/purchasing/scans')).body;
    expect(second.number).toBe('LC-000002');
    expect((await ctx.buyer.get(`/api/purchasing/scans/${first.id}`)).body.status).toBe('SUBSTITUIDA');
    expect((await ctx.buyer.post(`/api/purchasing/scans/${first.id}/order`).send({ supplierId: ctx.supplier.id, lines: [{ lineId: first.lines[0].id, quantity: 1 }] })).status).toBe(409);
    expect((await ctx.dock.post('/api/purchasing/scans')).status).toBe(403);
    expect((await ctx.shop.get('/api/purchasing/scans')).status).toBe(403);
  });
});

describe('recebimento por nota', () => {
  it('nota não passa do que falta na OC (contando notas aguardando) nem repete número', async () => {
    const ctx = await setup();
    const po = await newOrder(ctx, 10);
    expect((await note(ctx, po, '900', 11)).status).toBe(400);
    const first = await note(ctx, po, '900', 6);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ number: 'REC-000001', status: 'AGUARDANDO_CONFERENCIA', purchase_order_number: po.number });
    expect((await note(ctx, po, '901', 5)).status).toBe(400);
    expect((await note(ctx, po, '900', 1)).status).toBe(409);
    const receivable = (await ctx.dock.get('/api/receipts/receivable')).body.find((o: { id: number }) => o.id === po.id);
    expect(receivable.lines[0]).toMatchObject({ pending_in_notes: 6, available: 4 });
    // Nothing enters the stock before the check.
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(ctx.material.stock);
  });

  it('conferência: entra o que chegou; faltou exige descrever a divergência; o resto fica para outra nota', async () => {
    const ctx = await setup();
    const po = await newOrder(ctx, 10);
    const receipt = (await note(ctx, po, '777', 10)).body;
    const lineId = receipt.lines[0].id;
    expect((await ctx.dock.post(`/api/receipts/${receipt.id}/check`).send({ lines: [{ lineId, checkedQty: 11 }] })).status).toBe(400);
    expect((await ctx.dock.post(`/api/receipts/${receipt.id}/check`).send({ lines: [{ lineId, checkedQty: 8 }] })).status).toBe(400);
    const checked = await ctx.dock.post(`/api/receipts/${receipt.id}/check`).send({ lines: [{ lineId, checkedQty: 8 }], notes: '2 barras amassadas, voltaram' });
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ status: 'RECEBIDA', checked_by_name: 'Renan', check_notes: '2 barras amassadas, voltaram' });
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(ctx.material.stock + 8);
    expect((await ctx.buyer.get(`/api/purchase-orders/${po.id}`)).body).toMatchObject({ status: 'PARCIAL' });
    expect((await ctx.dock.post(`/api/receipts/${receipt.id}/check`).send({ lines: [{ lineId, checkedQty: 8 }], notes: 'de novo' })).status).toBe(409);
    expect((await note(ctx, po, '778', 2)).status).toBe(201);
  });

  it('nota cancelada libera a OC; OC com nota aguardando não cancela', async () => {
    const ctx = await setup();
    const po = await newOrder(ctx, 3);
    const receipt = (await note(ctx, po, '10', 3)).body;
    expect((await ctx.buyer.post(`/api/purchase-orders/${po.id}/cancel`)).status).toBe(409);
    expect((await ctx.dock.post(`/api/receipts/${receipt.id}/cancel`).send({ reason: '' })).status).toBe(400);
    const cancelled = await ctx.dock.post(`/api/receipts/${receipt.id}/cancel`).send({ reason: 'Nota digitada errada' });
    expect(cancelled.body.status).toBe('CANCELADA');
    expect((await note(ctx, po, '10', 3)).status).toBe(201);
  });
});

describe('ajuste de estoque por requisição', () => {
  it('qualquer um pede; grava o saldo do sistema e quem pediu; Compras aprova e aplica a diferença', async () => {
    const ctx = await setup();
    const request = await ctx.shop.post('/api/stock-adjustments').send({ itemId: ctx.material.id, countedQty: ctx.material.stock - 3, reason: 'PERDA_AVARIA', notes: '3 chapas riscadas' });
    expect(request.status).toBe(201);
    expect(request.body).toMatchObject({ number: 'AJ-000001', status: 'PENDENTE', system_qty: ctx.material.stock, difference: -3, requested_by_name: 'Matheus' });
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(ctx.material.stock);
    expect((await ctx.shop.post('/api/stock-adjustments').send({ itemId: ctx.material.id, countedQty: 1, reason: 'OUTRO', notes: 'x' })).status).toBe(409);
    expect((await ctx.shop.post(`/api/stock-adjustments/${request.body.id}/approve`)).status).toBe(403);

    // The balance moved after the count (a receipt came in): approval applies the difference, not the count.
    await run(ctx.db, 'UPDATE mrp.items SET stock = stock + 10 WHERE id = ?', ctx.material.id);
    const approved = await ctx.buyer.post(`/api/stock-adjustments/${request.body.id}/approve`).send({ note: 'ok' });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'APROVADO', decided_by_name: 'Bianca', stock_before: ctx.material.stock + 10, stock_after: ctx.material.stock + 7 });
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(ctx.material.stock + 7);
  });

  it('não ajusta sem diferença nem sem motivo; quem pediu não decide; reprovar exige motivo', async () => {
    const ctx = await setup();
    const base = { itemId: ctx.material.id, reason: 'INVENTARIO' };
    expect((await ctx.buyer.post('/api/stock-adjustments').send({ ...base, countedQty: ctx.material.stock, notes: 'contagem' })).status).toBe(400);
    expect((await ctx.buyer.post('/api/stock-adjustments').send({ ...base, countedQty: 1, notes: '' })).status).toBe(400);
    const own = (await ctx.buyer.post('/api/stock-adjustments').send({ ...base, countedQty: ctx.material.stock + 4, notes: 'contagem de sexta' })).body;
    expect((await ctx.buyer.post(`/api/stock-adjustments/${own.id}/approve`)).status).toBe(403);
    expect((await ctx.ppcp.post(`/api/stock-adjustments/${own.id}/reject`).send({ note: '' })).status).toBe(400);
    const rejected = await ctx.ppcp.post(`/api/stock-adjustments/${own.id}/reject`).send({ note: 'Recontar com o líder' });
    expect(rejected.body).toMatchObject({ status: 'REPROVADO', decision_note: 'Recontar com o líder' });
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(ctx.material.stock);
  });

  it('quem não decide vê só as próprias requisições; o cadastro do item não muda mais o saldo', async () => {
    const ctx = await setup();
    await ctx.buyer.post('/api/stock-adjustments').send({ itemId: ctx.material.id, countedQty: 0, reason: 'INVENTARIO', notes: 'zerado' });
    expect((await ctx.shop.get('/api/stock-adjustments')).body).toHaveLength(0);
    expect((await ctx.ppcp.get('/api/stock-adjustments?status=PENDENTE')).body).toHaveLength(1);
    const item = (await ctx.ppcp.get(`/api/items/${ctx.material.id}`)).body;
    await ctx.ppcp.put(`/api/items/${ctx.material.id}`).send({ code: item.code, description: item.description, type: item.type, unit: item.unit, stock: 99999 });
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(ctx.material.stock);
    const created = await ctx.ppcp.post('/api/items').send({ code: '888888', description: 'Novo insumo', type: 'INSUMO', unit: 'un', stock: 50 });
    expect(created.status).toBe(201);
    expect(await stockOf(ctx.db, '888888')).toBe(0);
  });
});
