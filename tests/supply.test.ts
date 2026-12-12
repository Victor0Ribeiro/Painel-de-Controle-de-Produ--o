import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { one, run, todayStamp } from '../server/domain/common.ts';
import { getOrder } from '../server/domain/orders.ts';
import { TEST_SECRET, badgeAgent, itemId, runOrder, seededDb, stockOf } from './helpers.ts';

const FINISHED = '000394';
const future = (days: number): string => todayStamp(new Date(Date.now() + days * 86_400_000));

async function setup() {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  const ppcp = await badgeAgent(app);
  const material = await one<{ id: number; code: string }>(db, "SELECT id, code FROM mrp.items WHERE type IN ('MATERIA_PRIMA','COMPRADO') ORDER BY code LIMIT 1");
  if (!material) throw new Error('seed sem material comprado');
  const supplier = (await ppcp.post('/api/suppliers').send({ name: 'Aços Brasil', active: true })).body;
  return { db, app, ppcp, material, supplier };
}

/** Sales order approved by PPCP with nothing in stock: production orders reserve materials. */
async function approvedOrder(ctx: Awaited<ReturnType<typeof setup>>, quantity = 2) {
  const customer = (await ctx.ppcp.post('/api/customers').send({ name: `Cliente ${Math.random()}`, active: true })).body;
  const bench = await itemId(ctx.db, FINISHED);
  const ov = (await ctx.ppcp.post('/api/sales-orders').send({ customerId: customer.id, dueDate: future(15), lines: [{ itemId: bench, quantity }] })).body;
  await ctx.ppcp.post(`/api/sales-orders/${ov.id}/send`);
  return (await ctx.ppcp.post(`/api/sales-orders/${ov.id}/approve`)).body;
}

describe('compras (fase 5)', () => {
  it('sugere comprar a falta (reservado + segurança − estoque − OC em aberto) e mostra as OVs', async () => {
    const ctx = await setup();
    await run(ctx.db, 'UPDATE mrp.items SET stock = 0 WHERE id = ?', ctx.material.id);
    await ctx.ppcp.put(`/api/purchasing/items/${ctx.material.id}`).send({ safetyStock: 5, supplierId: ctx.supplier.id });
    const ov = await approvedOrder(ctx);
    const suggestion = (await ctx.ppcp.get('/api/purchasing/suggestions')).body.find((s: { item_id: number }) => s.item_id === ctx.material.id);
    expect(suggestion).toMatchObject({ kind: 'COMPRA', safety_stock: 5, supplier_name: 'Aços Brasil' });
    expect(suggestion.suggested).toBe(suggestion.reserved + 5);
    expect(suggestion.sales_orders.map((s: { number: string }) => s.number)).toEqual([ov.number]);

    const po = await ctx.ppcp.post('/api/purchase-orders').send({
      supplierId: ctx.supplier.id, expectedDate: future(5),
      lines: [{ itemId: ctx.material.id, quantity: suggestion.suggested, unitPrice: 10, salesOrderIds: [ov.id] }],
    });
    expect(po.status).toBe(201);
    expect(po.body).toMatchObject({ number: 'OC-000001', status: 'ABERTA', total: suggestion.suggested * 10 });
    expect(po.body.lines[0].sales_orders[0].number).toBe(ov.number);
    const after = (await ctx.ppcp.get('/api/purchasing/suggestions')).body.find((s: { item_id: number }) => s.item_id === ctx.material.id);
    expect(after).toBeUndefined();
  });

  it('recebimento parcial e total (pela nota) soma no estoque; OC recebida não cancela', async () => {
    const ctx = await setup();
    const before = await stockOf(ctx.db, ctx.material.code);
    const po = (await ctx.ppcp.post('/api/purchase-orders').send({ supplierId: ctx.supplier.id, lines: [{ itemId: ctx.material.id, quantity: 10 }] })).body;
    const lineId = po.lines[0].id;
    const note = async (invoiceNumber: string, quantity: number) => ctx.ppcp.post('/api/receipts').send({ purchaseOrderId: po.id, invoiceNumber, invoiceDate: future(0), lines: [{ lineId, quantity }] });
    const first = (await note('100', 4)).body;
    await ctx.ppcp.post(`/api/receipts/${first.id}/check`).send({ lines: [{ lineId: first.lines[0].id, checkedQty: 4 }] });
    expect((await ctx.ppcp.get(`/api/purchase-orders/${po.id}`)).body.status).toBe('PARCIAL');
    expect((await note('101', 7)).status).toBe(400);
    const second = (await note('101', 6)).body;
    await ctx.ppcp.post(`/api/receipts/${second.id}/check`).send({ lines: [{ lineId: second.lines[0].id, checkedQty: 6 }] });
    expect((await ctx.ppcp.get(`/api/purchase-orders/${po.id}`)).body.status).toBe('RECEBIDA');
    expect(await stockOf(ctx.db, ctx.material.code)).toBe(before + 10);
    expect((await ctx.ppcp.post(`/api/purchase-orders/${po.id}/cancel`)).status).toBe(409);
    // The old direct receiving on the OC no longer exists: everything goes through a note.
    expect((await ctx.ppcp.post(`/api/purchase-orders/${po.id}/receive`).send({ lines: [{ lineId, quantity: 1 }] })).status).toBe(404);
  });

  it('não compra item fabricado; fabricado abaixo da segurança vira OP de origem OS', async () => {
    const ctx = await setup();
    const bench = await itemId(ctx.db, FINISHED);
    expect((await ctx.ppcp.post('/api/purchase-orders').send({ supplierId: ctx.supplier.id, lines: [{ itemId: bench, quantity: 1 }] })).status).toBe(400);
    await run(ctx.db, 'UPDATE mrp.items SET stock = 0 WHERE id = ?', bench);
    await ctx.ppcp.put(`/api/purchasing/items/${bench}`).send({ safetyStock: 100, supplierId: null });
    const s = (await ctx.ppcp.get('/api/purchasing/suggestions')).body.find((x: { item_id: number }) => x.item_id === bench);
    expect(s.kind).toBe('PRODUCAO');
    expect(s.suggested).toBe(s.reserved + 100 - s.stock - s.incoming);
    const op = (await ctx.ppcp.post('/api/purchasing/safety-orders').send({ itemId: bench, quantity: 3 })).body;
    expect((await getOrder(ctx.db, op.id)).origin).toBe('OS');
  });

  it('Produção não vê compras; Logística só consulta notas; Recebimento lança a nota mas não cria OC', async () => {
    const ctx = await setup();
    expect((await (await badgeAgent(ctx.app, '1002')).get('/api/purchase-orders')).status).toBe(403);
    const logistics = await badgeAgent(ctx.app, '1001');
    const receiving = await badgeAgent(ctx.app, '9005');
    expect((await logistics.post('/api/purchase-orders').send({ supplierId: ctx.supplier.id, lines: [{ itemId: ctx.material.id, quantity: 1 }] })).status).toBe(403);
    expect((await receiving.post('/api/purchase-orders').send({ supplierId: ctx.supplier.id, lines: [{ itemId: ctx.material.id, quantity: 1 }] })).status).toBe(403);
    const po = (await ctx.ppcp.post('/api/purchase-orders').send({ supplierId: ctx.supplier.id, lines: [{ itemId: ctx.material.id, quantity: 1 }] })).body;
    const body = { purchaseOrderId: po.id, invoiceNumber: '55', invoiceDate: future(0), lines: [{ lineId: po.lines[0].id, quantity: 1 }] };
    expect((await logistics.post('/api/receipts').send(body)).status).toBe(403);
    expect((await logistics.get('/api/receipts')).status).toBe(200);
    expect((await receiving.post('/api/receipts').send(body)).status).toBe(201);
  });
});

describe('expedição (fase 6)', () => {
  it('expede o que está reservado/produzido, parcial e depois total; OV fica EXPEDIDA', async () => {
    const ctx = await setup();
    const bench = await itemId(ctx.db, FINISHED);
    await run(ctx.db, 'UPDATE mrp.items SET stock = 1 WHERE id = ?', bench);
    await run(ctx.db, "UPDATE mrp.items SET stock = 1000 WHERE type <> 'ACABADO'");
    const ov = await approvedOrder(ctx, 3);
    const line = ov.items[0];
    let ready = (await ctx.ppcp.get('/api/shipping/ready')).body.find((o: { id: number }) => o.id === ov.id);
    expect(ready.lines[0]).toMatchObject({ quantity: 3, ready: 1 });
    expect((await ctx.ppcp.post('/api/shipping/shipments').send({ salesOrderId: ov.id, lines: [{ lineId: line.id, quantity: 2 }] })).status).toBe(400);
    const first = (await ctx.ppcp.post('/api/shipping/shipments').send({ salesOrderId: ov.id, invoice: 'NF 123', lines: [{ lineId: line.id, quantity: 1 }] })).body;
    expect(first).toMatchObject({ number: 'EXP-000001', invoice: 'NF 123' });

    // produce the rest: the top-level order of the sales order (children first)
    const tops = ov.orders.filter((o: { parent_order_id: number | null }) => o.parent_order_id === null);
    const all = ov.orders.slice().reverse();
    for (const o of all) await runOrder(ctx.db, o.id);
    void tops;
    ready = (await ctx.ppcp.get('/api/shipping/ready')).body.find((o: { id: number }) => o.id === ov.id);
    expect(ready.lines[0]).toMatchObject({ shipped_qty: 1, ready: 2 });
    await ctx.ppcp.post('/api/shipping/shipments').send({ salesOrderId: ov.id, lines: [{ lineId: line.id, quantity: 2 }] });
    const done = (await ctx.ppcp.get(`/api/sales-orders/${ov.id}`)).body;
    expect(done.status).toBe('EXPEDIDA');
    expect(await stockOf(ctx.db, FINISHED)).toBe(0);
  });

  it('Comercial vê mas não expede', async () => {
    const ctx = await setup();
    const sales = await badgeAgent(ctx.app, '9003');
    expect((await sales.get('/api/shipping/ready')).status).toBe(200);
    expect((await sales.post('/api/shipping/shipments').send({ salesOrderId: 1, lines: [{ lineId: 1, quantity: 1 }] })).status).toBe(403);
  });
});
