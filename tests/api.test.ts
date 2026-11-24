import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { todayStamp } from '../server/domain/common.ts';
import { itemId, operatorId, seededDb } from './helpers.ts';

const setup = () => {
  const db = seededDb();
  return { db, app: createApp(db) };
};

describe('API', () => {
  it('lista itens e mostra detalhe', async () => {
    const { app, db } = setup();
    const list = await request(app).get('/api/items?q=chapa');
    expect(list.status).toBe(200);
    expect(list.body[0].code).toBe('000912');
    const detail = await request(app).get(`/api/items/${itemId(db, '000394')}`);
    expect(detail.body.bom).toHaveLength(6);
  });

  it('valida entrada e devolve mensagem legível', async () => {
    const { app } = setup();
    const res = await request(app).post('/api/items').send({ code: '', description: 'x', type: 'COMPRADO', unit: 'un' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Código obrigatório/);
    expect((await request(app).get('/api/items/abc')).status).toBe(400);
    expect((await request(app).get('/api/items/99999')).status).toBe(404);
  });

  it('devolve 409 para código duplicado', async () => {
    const { app } = setup();
    const res = await request(app).post('/api/items').send({ code: '000912', description: 'dup', type: 'COMPRADO', unit: 'un' });
    expect(res.status).toBe(409);
  });

  it('pré-visualiza e cria OP, depois aponta operação', async () => {
    const { app, db } = setup();
    const id = itemId(db, '000394');
    const preview = await request(app).get(`/api/items/${id}/order-preview?quantity=2`);
    expect(preview.body.materials[0].qty_required).toBe(40);

    const created = await request(app).post('/api/orders').send({
      itemId: id, quantity: 2, dueDate: todayStamp(),
      operations: [{ operatorIds: [operatorId(db, 'Luan')] }],
    });
    expect(created.status).toBe(201);
    const order = created.body;

    const cut = order.operations[1];
    expect((await request(app).post(`/api/operations/${cut.id}/start`).send({})).status).toBe(409); // sem material

    const chapa = order.materials.find((m: { code: string }) => m.code === '000912');
    const pick = await request(app).put(`/api/materials/${chapa.id}/pick`).send({ picked: true, operatorId: operatorId(db, 'Luan') });
    expect(pick.body.status).toBe('EM_SEPARACAO');
    expect((await request(app).put(`/api/materials/${chapa.id}/pick`).send({ qtyPicked: 10 })).status).toBe(400);

    const assign = await request(app).put(`/api/operations/${cut.id}/assignment`).send({ operatorIds: [operatorId(db, 'Sérgio')] });
    expect(assign.body.operations[1].operators[0].name).toBe('Sérgio');
    const queue = await request(app).get(`/api/queues/${operatorId(db, 'Sérgio')}`);
    expect(queue.body).toHaveLength(1);
    expect(queue.body[0].ready).toBe(true);

    expect((await request(app).post(`/api/operations/${cut.id}/start`).send({})).body.status).toBe('EM_PRODUCAO');
    expect((await request(app).post(`/api/operations/${cut.id}/finish`).send({ qtyDone: 1 })).status).toBe(400);
    const done = await request(app).post(`/api/operations/${cut.id}/finish`).send({ qtyDone: 2 });
    expect(done.body.operations[1].status).toBe('CONCLUIDA');

    const all = await request(app).post(`/api/orders/${order.id}/pick-all`).send({ operatorId: operatorId(db, 'Luan') });
    expect(all.body.operations[0].status).toBe('CONCLUIDA'); // separação conclui sozinha
  });

  it('salva roteiro e materiais juntos, com o vínculo de etapa', async () => {
    const { app, db } = setup();
    const id = itemId(db, '000396');
    const res = await request(app).put(`/api/items/${id}/process`).send({
      steps: [
        { processId: 2, materials: [{ componentItemId: itemId(db, '000912'), qtyPerUnit: 3 }] },
        { processId: 8, materials: [{ componentItemId: itemId(db, '001296'), qtyPerUnit: 4 }] },
      ],
      unassigned: [],
    });
    expect(res.status).toBe(200);
    expect(res.body.bom.map((b: { code: string; step_seq: number }) => [b.code, b.step_seq])).toEqual([['000912', 10], ['001296', 20]]);
  });

  it('reordena fila e consulta histórico/painel', async () => {
    const { app, db } = setup();
    const joao = operatorId(db, 'João');
    const queue = (await request(app).get(`/api/queues/${joao}`)).body as Array<{ operation_id: number }>;
    const reversed = queue.map((e) => e.operation_id).reverse();
    const res = await request(app).put(`/api/queues/${joao}`).send({ operationIds: reversed });
    expect(res.body.map((e: { operation_id: number }) => e.operation_id)).toEqual(reversed);

    const history = await request(app).get(`/api/reports/history?from=${todayStamp()}&to=${todayStamp()}`);
    expect(history.body.length).toBeGreaterThan(0);
    const dash = await request(app).get('/api/reports/dashboard');
    expect(dash.body.orders_by_status.EM_PRODUCAO).toBe(1);
    const board = (await request(app).get('/api/reports/board')).body as Array<{ status: string; ready: number }>;
    expect(board[0]?.status).toBe('EM_ANDAMENTO');
    expect(board.some((t) => t.ready === 0)).toBe(true);
  });

  it('responde 404 em rota desconhecida', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/nada')).status).toBe(404);
  });
});
