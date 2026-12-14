import { describe, expect, it } from 'vitest';
import type { Db } from '../server/db.ts';
import { finishOperation, pickAll, pickMaterial, reopenOperation, startOperation } from '../server/domain/execution.ts';
import { createItem, setItemProcess } from '../server/domain/items.ts';
import { cancelOrder, createOrder, getOrder, listOrders, previewOrder, type OrderDetail } from '../server/domain/orders.ts';
import { itemId, operatorId, processId, runOrder, seededDb, stockOf, workstationId } from './helpers.ts';

const newOrder = async (db: Db, code = '000394', quantity = 1) =>
  createOrder(db, { itemId: await itemId(db, code), quantity, generateChildren: false });
const opOf = (order: OrderDetail, code: string) => {
  const op = order.operations.find((o) => o.process_code === code);
  if (!op) throw new Error(`etapa ${code} ausente`);
  return op;
};

describe('geração de OP', () => {
  it('calcula consumo pelo valor unitário e diz em qual etapa cada material é consumido', async () => {
    const db = await seededDb();
    const preview = await previewOrder(db, await itemId(db, '000394'), 3);
    expect(preview.materials.find((m) => m.code === '000912')).toMatchObject({ qty_required: 60, step_process_name: 'Corte' });
    expect(preview.materials.find((m) => m.code === '000959')?.step_process_name).toBe('Pintura');
    expect(preview.materials.find((m) => m.code === '001295')?.qty_required).toBe(45);
    expect(preview.operations[0]?.process_code).toBe('SEPARACAO');
    expect(preview.operations.at(-1)?.process_code).toBe('ENDERECAMENTO');
    expect(preview.children.map((c) => [c.item.code, c.quantity])).toEqual([['000395', 6], ['000396', 3]]);
  });

  it('aponta falta de estoque', async () => {
    const db = await seededDb();
    const preview = await previewOrder(db, await itemId(db, '000394'), 100);
    expect(preview.materials.find((m) => m.code === '001775')?.shortage).toBe(60);
    expect(preview.materials.find((m) => m.code === '000912')?.shortage).toBe(0);
  });

  it('vincula cada material da OP à operação onde é consumido', async () => {
    const db = await seededDb();
    const order = await newOrder(db);
    const consumedAt = Object.fromEntries(order.materials.map((m) => [m.code, m.operation_name]));
    expect(consumedAt).toEqual({
      '000912': 'Corte', '000395': 'Solda', '000959': 'Pintura', '000396': 'Montagem', '001295': 'Montagem', '001775': 'Embalagem',
    });
    expect(opOf(order, 'CORTE').missing_materials).toEqual(['000912']);
    expect(opOf(order, 'DOBRA').missing_materials).toEqual([]);
  });

  it('material sem etapa definida vai para a primeira etapa de produção', async () => {
    const db = await seededDb();
    const product = await createItem(db, { code: '888888', description: 'Teste', type: 'ACABADO', unit: 'un' });
    await setItemProcess(db, product.id, {
      steps: [{ processId: await processId(db, 'DOBRA'), materials: [] }, { processId: await processId(db, 'SOLDA'), materials: [] }],
      unassigned: [{ componentItemId: await itemId(db, '001295'), qtyPerUnit: 2 }],
    });
    const order = await createOrder(db, { itemId: product.id, quantity: 1 });
    expect(order.materials[0]?.operation_name).toBe('Dobra');
  });

  it('cria OP com operações atribuídas, OPs filhas e numeração sequencial', async () => {
    const db = await seededDb();
    const before = (await listOrders(db)).length;
    const order = await createOrder(db, {
      itemId: await itemId(db, '000394'),
      quantity: 2,
      operations: [
        { workstationId: await workstationId(db, 'Almoxarifado'), operatorIds: [await operatorId(db, 'Luan')] },
        { workstationId: await workstationId(db, 'Triumph 2'), operatorIds: [await operatorId(db, 'Matheus')] },
      ],
    });
    expect(order.number).toBe("OP-000007");
    expect(order.status).toBe('ABERTA');
    expect(order.operations[0]?.operators.map((o) => o.name)).toEqual(['Luan']);
    expect(order.operations[1]?.workstation_name).toBe('Triumph 2');
    expect(order.children.map((c) => c.number.slice(-5)).sort()).toEqual(['00008', '00009']);
    expect((await listOrders(db)).length).toBe(before + 3);
  });

  it('numera sem repetir mesmo com emissões simultâneas', async () => {
    const db = await seededDb();
    const item = await itemId(db, '000395');
    const orders = await Promise.all([1, 2, 3].map(() => createOrder(db, { itemId: item, quantity: 1 })));
    expect(new Set(orders.map((o) => o.number)).size).toBe(3);
  });

  it('recusa OP para item comprado', async () => {
    const db = await seededDb();
    await expect(createOrder(db, { itemId: await itemId(db, '001295'), quantity: 1 })).rejects.toThrow(/só itens fabricados/);
  });

  it('filtra por status, busca e data', async () => {
    const db = await seededDb();
    expect(await listOrders(db, { status: 'EM_PRODUCAO' })).toHaveLength(1);
    expect((await listOrders(db, { q: '000396' })).every((o) => o.item_code === '000396')).toBe(true);
    expect(await listOrders(db, { from: '2000-01-01', to: '2000-01-02' })).toHaveLength(0);
    expect(await listOrders(db, { topLevelOnly: true })).toHaveLength(2);
  });
});

describe('regras de apontamento', () => {
  it('não inicia a etapa sem o material dela separado', async () => {
    const db = await seededDb();
    const order = await newOrder(db);
    await expect(startOperation(db, opOf(order, 'CORTE').id)).rejects.toThrow(/material ainda não separado: 000912/);
  });

  it('não pula etapas', async () => {
    const db = await seededDb();
    const order = await newOrder(db);
    await pickAll(db, order.id);
    await expect(startOperation(db, opOf(order, 'DOBRA').id)).rejects.toThrow(/aguardando peças de: Corte/);
    expect(opOf(await getOrder(db, order.id), 'PINTURA').waiting_for).toEqual(['Inspeção da qualidade']);
  });

  it('precisa iniciar antes de apontar', async () => {
    const db = await seededDb();
    const order = await newOrder(db);
    await pickAll(db, order.id);
    await expect(finishOperation(db, opOf(order, 'CORTE').id)).rejects.toThrow(/Inicie Corte antes de apontar/);
  });

  it('aponta somente a quantidade total', async () => {
    const db = await seededDb();
    const order = await newOrder(db, '000394', 4);
    const cut = opOf(order, 'CORTE');
    await pickAll(db, order.id, null, cut.id);
    await startOperation(db, cut.id);
    await expect(finishOperation(db, cut.id, { qtyDone: 2 })).rejects.toThrow(/quantidade total da OP \(4 un\)/);
    const done = await finishOperation(db, cut.id, { qtyDone: 4 });
    expect(opOf(done, 'CORTE')).toMatchObject({ status: 'CONCLUIDA', qty_done: 4 });
  });

  it('separação é inteira e exige saldo em estoque', async () => {
    const db = await seededDb();
    const order = await newOrder(db, '000394', 50); // caixa: precisa 50, estoque 40
    const box = order.materials.find((m) => m.code === '001775');
    await expect(pickMaterial(db, box?.id ?? 0, { picked: true })).rejects.toThrow(/Estoque insuficiente de 001775/);
    const chapaBefore = await stockOf(db, '000912');
    await expect(pickAll(db, order.id)).rejects.toThrow(/001775/);
    expect(await stockOf(db, '000912')).toBe(chapaBefore); // nada foi separado
  });

  it('separação baixa o estoque e conclui sozinha quando tudo foi separado', async () => {
    const db = await seededDb();
    const order = await newOrder(db, '000395', 2);
    const before = await stockOf(db, '000912');
    const picked = await pickAll(db, order.id, await operatorId(db, 'Luan'));
    expect(await stockOf(db, '000912')).toBe(before - 8);
    expect(opOf(picked, 'SEPARACAO').status).toBe('CONCLUIDA');
    await expect(startOperation(db, opOf(picked, 'SEPARACAO').id)).rejects.toThrow(/material a material/);
  });

  it('desfaz a separação só enquanto a etapa não começou', async () => {
    const db = await seededDb();
    const order = await newOrder(db);
    const cut = opOf(order, 'CORTE');
    const chapa = order.materials.find((m) => m.code === '000912');
    const before = await stockOf(db, '000912');
    await pickMaterial(db, chapa?.id ?? 0, { picked: true });
    await pickMaterial(db, chapa?.id ?? 0, { picked: false });
    expect(await stockOf(db, '000912')).toBe(before);
    await pickMaterial(db, chapa?.id ?? 0, { picked: true });
    await startOperation(db, cut.id);
    await expect(pickMaterial(db, chapa?.id ?? 0, { picked: false })).rejects.toThrow(/já começou/);
  });

  it('percorre a OP até o endereçamento e soma no estoque', async () => {
    const db = await seededDb();
    const order = await newOrder(db, '000394', 2);
    const stockBefore = await stockOf(db, '000394');
    await runOrder(db, order.id, 'ENDERECAMENTO');
    const storage = opOf(await getOrder(db, order.id), 'ENDERECAMENTO');
    await startOperation(db, storage.id);
    await expect(finishOperation(db, storage.id)).rejects.toThrow(/endereço/);
    await expect(finishOperation(db, storage.id, { storageLocation: 'A-03-02' })).rejects.toThrow(/Endereço A-03-02/);
    await expect(finishOperation(db, storage.id, { storageLocation: 'ENTRADA_PINTURA' })).rejects.toThrow(/consumo/);
    const done = await finishOperation(db, storage.id, { storageLocation: 'almox' });
    expect(done.status).toBe('CONCLUIDA');
    expect(done.storage_location).toBe('ALMOX');
    expect(done.plates).toEqual([expect.objectContaining({ qty: 2, location_code: 'ALMOX', status: 'ATIVA' })]);
    expect(await stockOf(db, '000394')).toBe(stockBefore + 2);
  });

  it('estorna somente a última etapa apontada', async () => {
    const db = await seededDb();
    const order = await newOrder(db);
    await runOrder(db, order.id, 'SOLDA'); // corte e dobra concluídas
    await expect(reopenOperation(db, opOf(order, 'CORTE').id)).rejects.toThrow(/Estorne antes as etapas seguintes: Dobra/);
    expect(opOf(await reopenOperation(db, opOf(order, 'DOBRA').id), 'DOBRA').status).toBe('PENDENTE');
    await expect(reopenOperation(db, opOf(order, 'SEPARACAO').id)).rejects.toThrow(/almoxarifado/);
  });

  it('estorno reabre a OP concluída e devolve o estoque produzido', async () => {
    const db = await seededDb();
    const order = await newOrder(db, '000395', 4);
    const before = await stockOf(db, '000395');
    await runOrder(db, order.id);
    expect((await getOrder(db, order.id)).status).toBe('CONCLUIDA');
    expect(await stockOf(db, '000395')).toBe(before + 4);
    const reopened = await reopenOperation(db, opOf(order, 'ENDERECAMENTO').id);
    expect(reopened.status).toBe('EM_PRODUCAO');
    expect(await stockOf(db, '000395')).toBe(before);
  });

  it('cancelamento propaga para OPs filhas, devolve material e bloqueia apontamentos', async () => {
    const db = await seededDb();
    const order = await createOrder(db, { itemId: await itemId(db, '000394'), quantity: 1 });
    const before = await stockOf(db, '000912');
    await pickAll(db, order.id, null, opOf(order, 'CORTE').id);
    const cancelled = await cancelOrder(db, order.id, 'teste');
    expect(cancelled.status).toBe('CANCELADA');
    expect(cancelled.children.every((c) => c.status === 'CANCELADA')).toBe(true);
    expect(await stockOf(db, '000912')).toBe(before);
    await expect(startOperation(db, opOf(order, 'CORTE').id)).rejects.toThrow(/cancelada/);
  });
});
