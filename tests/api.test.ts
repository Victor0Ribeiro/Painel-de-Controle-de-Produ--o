import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { todayStamp } from '../server/domain/common.ts';
import { badgeAgent, itemId, operatorId, processId, seededDb, TEST_SECRET } from './helpers.ts';

const setup = async () => {
  const db = await seededDb();
  const api = await badgeAgent(createApp(db, { sessionSecret: TEST_SECRET }));
  return { db, api };
};

describe('API', () => {
  it('lista itens e mostra detalhe', async () => {
    const { api, db } = await setup();
    const list = await api.get('/api/items?q=chapa');
    expect(list.status).toBe(200);
    expect(list.body[0].code).toBe('000912');
    const detail = await api.get(`/api/items/${await itemId(db, '000394')}`);
    expect(detail.body.bom).toHaveLength(6);
  });

  it('valida entrada e devolve mensagem legível', async () => {
    const { api } = await setup();
    const res = await api.post('/api/items').send({ code: '', description: 'x', type: 'COMPRADO', unit: 'un' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/exatamente 6 números/);
    expect((await api.get('/api/items/abc')).status).toBe(400);
    expect((await api.get('/api/items/99999')).status).toBe(404);
  });

  it('devolve 409 para código duplicado', async () => {
    const { api } = await setup();
    const res = await api.post('/api/items').send({ code: '000912', description: 'dup', type: 'COMPRADO', unit: 'un' });
    expect(res.status).toBe(409);
  });

  it('pré-visualiza e cria OP, depois aponta operação', async () => {
    const { api, db } = await setup();
    const id = await itemId(db, '000394');
    const luan = await operatorId(db, 'Luan');
    const sergio = await operatorId(db, 'Sérgio');
    const preview = await api.get(`/api/items/${id}/order-preview?quantity=2`);
    expect(preview.body.materials[0].qty_required).toBe(40);

    const created = await api.post('/api/orders').send({ itemId: id, quantity: 2, dueDate: todayStamp(), operations: [{ operatorIds: [luan] }] });
    expect(created.status).toBe(201);
    const order = created.body;

    const cut = order.operations[1];
    expect((await api.post(`/api/operations/${cut.id}/start`).send({})).status).toBe(409); // sem material

    const chapa = order.materials.find((m: { code: string }) => m.code === '000912');
    const pick = await api.put(`/api/materials/${chapa.id}/pick`).send({ picked: true, operatorId: luan });
    expect(pick.body.status).toBe('EM_SEPARACAO');
    expect((await api.put(`/api/materials/${chapa.id}/pick`).send({ qtyPicked: 10 })).status).toBe(400);

    const assign = await api.put(`/api/operations/${cut.id}/assignment`).send({ operatorIds: [sergio] });
    expect(assign.body.operations[1].operators[0].name).toBe('Sérgio');
    const queue = await api.get(`/api/queues/${sergio}`);
    expect(queue.body).toHaveLength(1);
    expect(queue.body[0].ready).toBe(true);

    expect((await api.post(`/api/operations/${cut.id}/start`).send({})).body.status).toBe('EM_PRODUCAO');
    expect((await api.post(`/api/operations/${cut.id}/finish`).send({ qtyDone: 1 })).status).toBe(400);
    const done = await api.post(`/api/operations/${cut.id}/finish`).send({ qtyDone: 2 });
    expect(done.body.operations[1].status).toBe('CONCLUIDA');

    const all = await api.post(`/api/orders/${order.id}/pick-all`).send({ operatorId: luan });
    expect(all.body.operations[0].status).toBe('CONCLUIDA'); // separação conclui sozinha
  });

  it('salva roteiro e materiais juntos, com o vínculo de etapa', async () => {
    const { api, db } = await setup();
    const res = await api.put(`/api/items/${await itemId(db, '000396')}/process`).send({
      steps: [
        { processId: await processId(db, 'CORTE'), materials: [{ componentItemId: await itemId(db, '000912'), qtyPerUnit: 3 }] },
        { processId: await processId(db, 'ROSCA'), materials: [{ componentItemId: await itemId(db, '001296'), qtyPerUnit: 4 }] },
      ],
      unassigned: [],
    });
    expect(res.status).toBe(200);
    expect(res.body.bom.map((b: { code: string; step_seq: number }) => [b.code, b.step_seq])).toEqual([['000912', 10], ['001296', 20]]);
  });

  it('reordena fila e consulta histórico/painel', async () => {
    const { api, db } = await setup();
    const joao = await operatorId(db, 'João');
    const queue = (await api.get(`/api/queues/${joao}`)).body as Array<{ operation_id: number }>;
    const reversed = queue.map((e) => e.operation_id).reverse();
    const res = await api.put(`/api/queues/${joao}`).send({ operationIds: reversed });
    expect(res.body.map((e: { operation_id: number }) => e.operation_id)).toEqual(reversed);

    const history = await api.get(`/api/reports/history?from=${todayStamp()}&to=${todayStamp()}`);
    expect(history.body.length).toBeGreaterThan(0);
    const dash = await api.get('/api/reports/dashboard');
    expect(dash.body.orders_by_status.EM_PRODUCAO).toBe(1);
    const board = (await api.get('/api/reports/board')).body as Array<{ status: string; ready: number }>;
    expect(board[0]?.status).toBe('EM_ANDAMENTO');
    expect(board.some((t) => t.ready === 0)).toBe(true);
  });

  it('responde 404 em rota desconhecida', async () => {
    const { api } = await setup();
    expect((await api.get('/api/nada')).status).toBe(404);
  });
});
