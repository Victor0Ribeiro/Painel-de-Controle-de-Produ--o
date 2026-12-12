import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { badgeAgent, seededDb, TEST_SECRET } from './helpers.ts';

/* Home page numbers per area, and the blocks a TV can choose. */

async function setup() {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  return { db, app };
}

describe('página inicial (caixas por área)', () => {
  it('o PPCP recebe os números de todas as áreas que enxerga', async () => {
    const { app } = await setup();
    const home = (await (await badgeAgent(app, '9001')).get('/api/home')).body;
    expect(home).toEqual(expect.objectContaining({
      today: expect.any(String),
      vendas: expect.objectContaining({ awaiting_approval: expect.any(Number), late: expect.any(Number) }),
      compras: expect.objectContaining({ items_short: expect.any(Number), receipts_to_check: expect.any(Number) }),
      planejamento: expect.objectContaining({ open: expect.any(Number), late: expect.any(Number) }),
      producao: expect.objectContaining({ my_queue: expect.any(Number), picking_pending: expect.any(Number) }),
      qualidade: expect.objectContaining({ days: 7, rework_rate: expect.any(Number) }),
      manutencao: expect.objectContaining({ open: expect.any(Number), machines_stopped: expect.any(Number) }),
    }));
    expect(home.planejamento.open).toBeGreaterThan(0);
  });

  it('o operador não recebe números de vendas nem de compras, mas vê a própria fila', async () => {
    const { app } = await setup();
    const home = (await (await badgeAgent(app, '1002')).get('/api/home')).body;
    expect(home.vendas).toBeUndefined();
    expect(home.compras.items_short).toBeUndefined();
    expect(home.compras.po_open).toBeUndefined();
    expect(home.compras.receipts_to_check).toBeUndefined();
    expect(home.producao.my_queue).toEqual(expect.any(Number));
  });

  it('o Recebimento vê as notas a conferir, sem os números de compras', async () => {
    const { app } = await setup();
    const home = (await (await badgeAgent(app, '9005')).get('/api/home')).body;
    expect(home.compras.receipts_to_check).toEqual(expect.any(Number));
    expect(home.compras.items_short).toBeUndefined();
    expect(home.planejamento).toBeUndefined();
  });
});

describe('painel de TV: blocos escolhidos', () => {
  it('sem escolha, devolve só o painel básico', async () => {
    const { app } = await setup();
    const tv = (await (await badgeAgent(app, '1002')).get('/api/tv')).body;
    expect(Array.isArray(tv.in_progress)).toBe(true);
    expect(tv.quality).toBeUndefined();
    expect(tv.sales_pending).toBeUndefined();
  });

  it('devolve os blocos pedidos e ignora nomes desconhecidos', async () => {
    const { app } = await setup();
    const res = await (await badgeAgent(app, '1002')).get('/api/tv?blocos=qualidade,atrasos,manutencao,vendas,compras,separacao,inventado');
    expect(res.status).toBe(200);
    expect(res.body.quality).toEqual(expect.objectContaining({ today: expect.any(Object), week: expect.any(Object), top_scrap: expect.any(Array) }));
    expect(res.body.open_orders).toEqual(expect.objectContaining({ total: expect.any(Number), late: expect.any(Number) }));
    expect(res.body.open_orders.total).toBeGreaterThan(0);
    expect(Array.isArray(res.body.maintenance_open)).toBe(true);
    expect(Array.isArray(res.body.sales_pending)).toBe(true);
    expect(res.body.supply).toEqual(expect.objectContaining({ items_short: expect.any(Number), receipts: expect.any(Array), late_purchases: expect.any(Array) }));
    expect(res.body.picking.length).toBeGreaterThan(0);
    expect(res.body.picking[0].missing_lines).toEqual(expect.any(Number));
  });
});
