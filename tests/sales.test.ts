import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { todayStamp } from '../server/domain/common.ts';
import { TEST_SECRET, badgeAgent, itemId, seededDb } from './helpers.ts';

const COMERCIAL_BADGE = '9003';
const PRODUCAO_BADGE = '1002';
const RH_BADGE = '9002';
const FINISHED = '000394';
const COMPONENT = '000395';

const future = (days: number): string => todayStamp(new Date(Date.now() + days * 86_400_000));

async function setup() {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  const sales = await badgeAgent(app, COMERCIAL_BADGE);
  const customer = (await sales.post('/api/customers').send({ name: 'Metalúrgica Alfa', document: '12.345.678/0001-90', city: 'Joinville', active: true })).body;
  const bench = await itemId(db, FINISHED);
  const order = (lines = [{ itemId: bench, quantity: 3 }]) => ({ customerId: customer.id, customerRef: 'PC-778', dueDate: future(20), notes: 'Entrega na doca 2', lines });
  return { db, app, sales, customer, bench, order };
}

describe('clientes', () => {
  it('não deixa cadastrar o mesmo nome (sem diferenciar maiúsculas) nem o mesmo documento', async () => {
    const { sales } = await setup();
    expect((await sales.post('/api/customers').send({ name: 'METALÚRGICA ALFA', active: true })).status).toBe(409);
    const doc = await sales.post('/api/customers').send({ name: 'Outra', document: '12.345.678/0001-90', active: true });
    expect(doc.status).toBe(409);
    expect(doc.body.error).toContain('Metalúrgica Alfa');
  });

  it('documento e cidade em branco viram vazio', async () => {
    const { sales } = await setup();
    const res = await sales.post('/api/customers').send({ name: 'Beta', document: '  ', city: '', active: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ document: null, city: null, orders: 0 });
  });
});

describe('pedido de venda (OV)', () => {
  it('o Comercial lança: número OV contínuo, rascunho, com quem lançou', async () => {
    const { sales, order } = await setup();
    // The new-order form shows the next number before saving, without reserving it.
    expect((await sales.get('/api/sales-orders/next-number')).body).toEqual({ number: 'OV-000001' });
    expect((await sales.get('/api/sales-orders/next-number')).body).toEqual({ number: 'OV-000001' });
    const first = await sales.post('/api/sales-orders').send(order());
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ number: 'OV-000001', status: 'RASCUNHO', customer_name: 'Metalúrgica Alfa', created_by_name: 'Caio', lines: 1 });
    expect(first.body.items[0]).toMatchObject({ item_code: FINISHED, quantity: 3 });
    expect((await sales.post('/api/sales-orders').send(order())).body.number).toBe('OV-000002');
    expect((await sales.get('/api/sales-orders/next-number')).body).toEqual({ number: 'OV-000003' });
  });

  it('recusa item que não é produto acabado, item repetido e prazo no passado', async () => {
    const { db, sales, order, bench } = await setup();
    const component = await itemId(db, COMPONENT);
    const notFinished = await sales.post('/api/sales-orders').send(order([{ itemId: component, quantity: 1 }]));
    expect(notFinished.status).toBe(400);
    expect(notFinished.body.error).toContain('não é um produto acabado');
    expect((await sales.post('/api/sales-orders').send(order([{ itemId: bench, quantity: 1 }, { itemId: bench, quantity: 2 }]))).status).toBe(400);
    expect((await sales.post('/api/sales-orders').send({ ...order(), dueDate: '2020-01-01' })).status).toBe(400);
    expect((await sales.post('/api/sales-orders').send({ ...order(), lines: [] })).status).toBe(400);
  });

  it('edita enquanto rascunho; depois de enviada não edita mais', async () => {
    const { sales, order, bench } = await setup();
    const id = (await sales.post('/api/sales-orders').send(order())).body.id;
    const edited = await sales.put(`/api/sales-orders/${id}`).send(order([{ itemId: bench, quantity: 5 }]));
    expect(edited.body.items[0].quantity).toBe(5);

    const sent = await sales.post(`/api/sales-orders/${id}/send`);
    expect(sent.body.status).toBe('ENVIADA');
    expect(sent.body.sent_at).toBeTruthy();
    expect((await sales.put(`/api/sales-orders/${id}`).send(order())).status).toBe(409);
    expect((await sales.post(`/api/sales-orders/${id}/send`)).status).toBe(409);
  });

  it('cancela rascunho ou enviada, mas não cancela duas vezes', async () => {
    const { sales, order } = await setup();
    const id = (await sales.post('/api/sales-orders').send(order())).body.id;
    await sales.post(`/api/sales-orders/${id}/send`);
    expect((await sales.post(`/api/sales-orders/${id}/cancel`)).body.status).toBe('CANCELADA');
    expect((await sales.post(`/api/sales-orders/${id}/cancel`)).status).toBe(409);
  });

  it('lista filtra por situação', async () => {
    const { sales, order } = await setup();
    const a = (await sales.post('/api/sales-orders').send(order())).body.id;
    await sales.post('/api/sales-orders').send(order());
    await sales.post(`/api/sales-orders/${a}/send`);
    expect((await sales.get('/api/sales-orders')).body).toHaveLength(2);
    const sent = (await sales.get('/api/sales-orders?status=ENVIADA')).body;
    expect(sent.map((o: { id: number }) => o.id)).toEqual([a]);
    expect((await sales.get('/api/sales-orders?status=XYZ')).status).toBe(400);
  });

  it('cliente inativo não recebe pedido novo', async () => {
    const { sales, customer, order } = await setup();
    await sales.put(`/api/customers/${customer.id}`).send({ name: customer.name, active: false });
    expect((await sales.post('/api/sales-orders').send(order())).status).toBe(400);
  });
});

describe('permissões de vendas', () => {
  it('Produção não vê pedidos; RH não vê nem lança', async () => {
    const { app, order } = await setup();
    const shop = await badgeAgent(app, PRODUCAO_BADGE);
    expect((await shop.get('/api/sales-orders')).status).toBe(403);
    const hr = await badgeAgent(app, RH_BADGE);
    expect((await hr.post('/api/sales-orders').send(order())).status).toBe(403);
    expect((await hr.post('/api/customers').send({ name: 'X', active: true })).status).toBe(403);
  });

  it('PPCP também lança pedido', async () => {
    const { app, order } = await setup();
    const ppcp = await badgeAgent(app);
    expect((await ppcp.post('/api/sales-orders').send(order())).status).toBe(201);
  });
});

describe('aprovação da OV pelo PPCP (2b-2)', () => {
  async function sent(stock = 0, quantity = 3) {
    const ctx = await setup();
    const { run } = await import('../server/domain/common.ts');
    await run(ctx.db, 'UPDATE mrp.items SET stock = ? WHERE code = ?', stock, FINISHED);
    const id = (await ctx.sales.post('/api/sales-orders').send(ctx.order([{ itemId: ctx.bench, quantity }]))).body.id;
    await ctx.sales.post(`/api/sales-orders/${id}/send`);
    return { ...ctx, id, ppcp: await badgeAgent(ctx.app) };
  }

  it('mostra o plano: reserva o que tem em estoque e produz o resto', async () => {
    const { ppcp, id } = await sent(1, 3);
    const plan = (await ppcp.get(`/api/sales-orders/${id}/approval`)).body;
    expect(plan[0]).toMatchObject({ item_code: FINISHED, quantity: 3, available: 1, reserve: 1, produce: 2 });
  });

  it('aprovar reserva o estoque e emite OP de origem OV ligada ao pedido', async () => {
    const { ppcp, id } = await sent(1, 3);
    const approved = await ppcp.post(`/api/sales-orders/${id}/approve`);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'APROVADA', decided_by_name: 'Paula' });
    expect(approved.body.items[0].reserved_qty).toBe(1);
    const top = approved.body.orders.filter((o: { parent_order_id: number | null }) => o.parent_order_id === null);
    expect(top).toHaveLength(1);
    expect(top[0]).toMatchObject({ item_code: FINISHED, quantity: 2, origin: 'OV' });

    const op = (await ppcp.get(`/api/orders/${top[0].id}`)).body;
    expect(op).toMatchObject({ sales_order_number: 'OV-000001', customer_name: 'Metalúrgica Alfa', origin: 'OV' });
    const stock = (await ppcp.get(`/api/stock?q=${FINISHED}`)).body.find((r: { code: string }) => r.code === FINISHED);
    expect(stock).toMatchObject({ stock: 1, sales_reserved: 1, available: 0 });
  });

  it('com estoque suficiente não emite OP', async () => {
    const { ppcp, id } = await sent(10, 3);
    const approved = (await ppcp.post(`/api/sales-orders/${id}/approve`)).body;
    expect(approved.orders).toHaveLength(0);
    expect(approved.items[0].reserved_qty).toBe(3);
  });

  it('reprovar exige motivo; Comercial não aprova', async () => {
    const { ppcp, sales, id } = await sent();
    expect((await sales.post(`/api/sales-orders/${id}/approve`)).status).toBe(403);
    expect((await ppcp.post(`/api/sales-orders/${id}/reject`).send({ reason: ' ' })).status).toBe(400);
    const rejected = (await ppcp.post(`/api/sales-orders/${id}/reject`).send({ reason: 'Prazo inviável' })).body;
    expect(rejected).toMatchObject({ status: 'REPROVADA', rejection_reason: 'Prazo inviável' });
    expect((await ppcp.post(`/api/sales-orders/${id}/approve`)).status).toBe(409);
  });

  it('cancelar OV aprovada cancela as OPs; depois que a produção começou, não cancela', async () => {
    const { ppcp, sales, id, db } = await sent();
    const approved = (await ppcp.post(`/api/sales-orders/${id}/approve`)).body;
    expect((await sales.post(`/api/sales-orders/${id}/cancel`)).status).toBe(403);
    const cancelled = (await ppcp.post(`/api/sales-orders/${id}/cancel`)).body;
    expect(cancelled.status).toBe('CANCELADA');
    expect(cancelled.orders.every((o: { status: string }) => o.status === 'CANCELADA')).toBe(true);
    expect(approved.orders.length).toBeGreaterThan(0);

    const other = await sent();
    const op = (await other.ppcp.post(`/api/sales-orders/${other.id}/approve`)).body.orders[0];
    const { run } = await import('../server/domain/common.ts');
    await run(other.db, "UPDATE mrp.production_orders SET status = 'EM_PRODUCAO' WHERE id = ?", op.id);
    const blocked = await other.ppcp.post(`/api/sales-orders/${other.id}/cancel`);
    expect(blocked.status).toBe(409);
    void db;
  });
});
