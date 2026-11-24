import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { cancelOrder, createOrder, listOrders } from '../server/domain/orders.ts';
import { getItemStock, listStock } from '../server/domain/stock.ts';
import { itemId, seededDb } from './helpers.ts';

/*
 * Seed: OP-00001 (5× 000394) com a chapa do corte separada (100 kg); OP-00004 (3× 000394) e as
 * OPs filhas (000395 ×10 e ×6, 000396 ×5 e ×3) em aberto, sem separação.
 * Estoque inicial: 000395 = 20, 000396 = 10.
 */
const row = (db: ReturnType<typeof seededDb>, code: string) => {
  const found = listStock(db).find((r) => r.code === code);
  if (!found) throw new Error(`item ${code} fora da lista`);
  return found;
};

/** Big order that consumes more fabricated components than there is in stock. */
const createShortage = (db: ReturnType<typeof seededDb>) =>
  createOrder(db, { itemId: itemId(db, '000394'), quantity: 10, generateChildren: false });

describe('monitoramento de estoque', () => {
  it('calcula estoque, reservado, separado, disponível e total', () => {
    const db = seededDb();
    const chapa = row(db, '000912');
    // reservado: OP4 60 + OP2 40 + OP3 15 + OP5 24 + OP6 9 = 148; separado: OP1 100 kg
    expect(chapa).toMatchObject({ stock: 4900, reserved: 148, picked: 100, available: 4752, total: 5000 });
    expect(chapa.open_orders).toBe(6);
  });

  it('mostra quanto ainda vai ser produzido de itens fabricados', () => {
    const db = seededDb();
    expect(row(db, '000395')).toMatchObject({ stock: 20, reserved: 16, available: 4, incoming: 16 });
    expect(row(db, '000394').incoming).toBe(8);
    expect(row(db, '000912').incoming).toBe(0);
  });

  it('filtra por nome, código, tipo e situação', () => {
    const db = seededDb();
    expect(listStock(db, { q: 'chapa' }).map((r) => r.code)).toEqual(['000912']);
    expect(listStock(db, { q: '0012' }).map((r) => r.code)).toEqual(['001295', '001296']);
    expect(listStock(db, { type: 'COMPRADO' }).map((r) => r.code)).toEqual(['001295', '001296']);
    expect(listStock(db, { situation: 'FALTA' })).toEqual([]);
    createShortage(db); // 000395: 16 + 20 reservados > 20 em estoque; 000396: 8 + 10 > 10
    expect(listStock(db, { situation: 'FALTA' }).map((r) => r.code)).toEqual(['000395', '000396']);
    expect(listStock(db, { situation: 'SEPARADO' }).every((r) => r.picked > 0)).toBe(true);
    expect(listStock(db, { situation: 'RESERVADO' }).every((r) => r.reserved > 0)).toBe(true);
  });

  it('detalha as OPs que reservam ou já separaram o item', () => {
    const db = seededDb();
    const detail = getItemStock(db, itemId(db, '000912'));
    expect(detail.allocations).toHaveLength(6);
    const first = detail.allocations.find((a) => a.qty_picked > 0);
    expect(first).toMatchObject({ qty_required: 100, qty_picked: 100, pending: 0, product_code: '000394' });
    expect(detail.allocations.filter((a) => a.pending > 0)).toHaveLength(5);
    expect(getItemStock(db, itemId(db, '000395')).incoming_orders.map((o) => o.quantity)).toEqual([10, 6]);
  });

  it('cancelar a OP devolve ao estoque o material já separado', () => {
    const db = seededDb();
    const first = listOrders(db).find((o) => o.number.endsWith('00001'));
    cancelOrder(db, first?.id ?? 0, 'teste');
    const chapa = row(db, '000912');
    expect(chapa.stock).toBe(5000);
    expect(chapa.picked).toBe(0);
    expect(chapa.reserved).toBe(148 - 40 - 15); // filhas da OP1 também canceladas
  });

  it('expõe a lista e o detalhe pela API', async () => {
    const db = seededDb();
    createShortage(db);
    const app = createApp(db);
    const list = await request(app).get('/api/stock?situation=FALTA');
    expect(list.status).toBe(200);
    expect(list.body.map((r: { code: string }) => r.code)).toEqual(['000395', '000396']);
    const detail = await request(app).get(`/api/stock/${itemId(db, '000912')}`);
    expect(detail.body.allocations).toHaveLength(7); // 6 do seed + a OP criada para gerar falta
    expect((await request(app).get('/api/stock?situation=XYZ')).status).toBe(400);
  });
});
