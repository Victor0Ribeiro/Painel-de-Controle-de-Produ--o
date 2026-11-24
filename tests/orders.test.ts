import { describe, expect, it } from 'vitest';
import { finishOperation, pickAll, pickMaterial, reopenOperation, startOperation } from '../server/domain/execution.ts';
import { createItem, setItemProcess } from '../server/domain/items.ts';
import { cancelOrder, createOrder, getOrder, listOrders, previewOrder } from '../server/domain/orders.ts';
import { itemId, operatorId, processId, runOrder, seededDb, stockOf, workstationId } from './helpers.ts';

const newOrder = (db: ReturnType<typeof seededDb>, code = '000394', quantity = 1) =>
  createOrder(db, { itemId: itemId(db, code), quantity, generateChildren: false });
const opOf = (order: ReturnType<typeof getOrder>, code: string) => {
  const op = order.operations.find((o) => o.process_code === code);
  if (!op) throw new Error(`etapa ${code} ausente`);
  return op;
};

describe('geração de OP', () => {
  it('calcula consumo pelo valor unitário e diz em qual etapa cada material é consumido', () => {
    const db = seededDb();
    const preview = previewOrder(db, itemId(db, '000394'), 3);
    const chapa = preview.materials.find((m) => m.code === '000912');
    expect(chapa).toMatchObject({ qty_required: 60, step_process_name: 'Corte' });
    expect(preview.materials.find((m) => m.code === '000959')?.step_process_name).toBe('Pintura');
    expect(preview.materials.find((m) => m.code === '001295')?.qty_required).toBe(45);
    expect(preview.operations[0]?.process_code).toBe('SEPARACAO');
    expect(preview.operations.at(-1)?.process_code).toBe('ENDERECAMENTO');
    expect(preview.children.map((c) => [c.item.code, c.quantity])).toEqual([['000395', 6], ['000396', 3]]);
  });

  it('aponta falta de estoque', () => {
    const db = seededDb();
    const preview = previewOrder(db, itemId(db, '000394'), 100);
    expect(preview.materials.find((m) => m.code === '001775')?.shortage).toBe(60);
    expect(preview.materials.find((m) => m.code === '000912')?.shortage).toBe(0);
  });

  it('vincula cada material da OP à operação onde é consumido', () => {
    const db = seededDb();
    const order = newOrder(db);
    const consumedAt = Object.fromEntries(order.materials.map((m) => [m.code, m.operation_name]));
    expect(consumedAt).toEqual({
      '000912': 'Corte', '000395': 'Solda', '000959': 'Pintura', '000396': 'Montagem', '001295': 'Montagem', '001775': 'Embalagem',
    });
    expect(opOf(order, 'CORTE').missing_materials).toEqual(['000912']);
    expect(opOf(order, 'DOBRA').missing_materials).toEqual([]);
  });

  it('material sem etapa definida vai para a primeira etapa de produção', () => {
    const db = seededDb();
    const product = createItem(db, { code: 'T1', description: 'Teste', type: 'ACABADO', unit: 'un' });
    setItemProcess(db, product.id, {
      steps: [{ processId: processId(db, 'DOBRA'), materials: [] }, { processId: processId(db, 'SOLDA'), materials: [] }],
      unassigned: [{ componentItemId: itemId(db, '001295'), qtyPerUnit: 2 }],
    });
    const order = createOrder(db, { itemId: product.id, quantity: 1 });
    expect(order.materials[0]?.operation_name).toBe('Dobra');
  });

  it('cria OP com operações atribuídas, OPs filhas e numeração sequencial', () => {
    const db = seededDb();
    const before = listOrders(db).length;
    const order = createOrder(db, {
      itemId: itemId(db, '000394'),
      quantity: 2,
      operations: [
        { workstationId: workstationId(db, 'Almoxarifado'), operatorIds: [operatorId(db, 'Luan')] },
        { workstationId: workstationId(db, 'Triumph 2'), operatorIds: [operatorId(db, 'Matheus')] },
      ],
    });
    expect(order.number).toMatch(/^OP-\d{4}-\d{5}$/);
    expect(order.status).toBe('ABERTA');
    expect(order.operations[0]?.operators.map((o) => o.name)).toEqual(['Luan']);
    expect(order.operations[1]?.workstation_name).toBe('Triumph 2');
    expect(order.children).toHaveLength(2);
    expect(listOrders(db).length).toBe(before + 3);
  });

  it('recusa OP para item comprado', () => {
    const db = seededDb();
    expect(() => createOrder(db, { itemId: itemId(db, '001295'), quantity: 1 })).toThrow(/só itens fabricados/);
  });

  it('filtra por status, busca e data', () => {
    const db = seededDb();
    expect(listOrders(db, { status: 'EM_PRODUCAO' })).toHaveLength(1);
    expect(listOrders(db, { q: '000396' }).every((o) => o.item_code === '000396')).toBe(true);
    expect(listOrders(db, { from: '2000-01-01', to: '2000-01-02' })).toHaveLength(0);
    expect(listOrders(db, { topLevelOnly: true })).toHaveLength(2);
  });
});

describe('regras de apontamento', () => {
  it('não inicia a etapa sem o material dela separado', () => {
    const db = seededDb();
    const order = newOrder(db);
    expect(() => startOperation(db, opOf(order, 'CORTE').id)).toThrow(/material ainda não separado: 000912/);
  });

  it('não pula etapas', () => {
    const db = seededDb();
    const order = newOrder(db);
    pickAll(db, order.id);
    expect(() => startOperation(db, opOf(order, 'DOBRA').id)).toThrow(/conclua antes: Corte/);
    expect(opOf(getOrder(db, order.id), 'PINTURA').waiting_for).toEqual(['Corte', 'Dobra', 'Solda', 'Lixa', 'Inspeção da qualidade']);
  });

  it('precisa iniciar antes de apontar', () => {
    const db = seededDb();
    const order = newOrder(db);
    pickAll(db, order.id);
    expect(() => finishOperation(db, opOf(order, 'CORTE').id)).toThrow(/Inicie Corte antes de apontar/);
  });

  it('aponta somente a quantidade total', () => {
    const db = seededDb();
    const order = newOrder(db, '000394', 4);
    const cut = opOf(order, 'CORTE');
    pickAll(db, order.id, null, cut.id);
    startOperation(db, cut.id);
    expect(() => finishOperation(db, cut.id, { qtyDone: 2 })).toThrow(/quantidade total da OP \(4 un\)/);
    const done = finishOperation(db, cut.id, { qtyDone: 4 });
    expect(opOf(done, 'CORTE')).toMatchObject({ status: 'CONCLUIDA', qty_done: 4 });
  });

  it('separação é inteira e exige saldo em estoque', () => {
    const db = seededDb();
    const order = newOrder(db, '000394', 50); // caixa: precisa 50, estoque 40
    const box = order.materials.find((m) => m.code === '001775');
    expect(() => pickMaterial(db, box?.id ?? 0, { picked: true })).toThrow(/Estoque insuficiente de 001775/);
    const chapaBefore = stockOf(db, '000912');
    expect(() => pickAll(db, order.id)).toThrow(/001775/);
    expect(stockOf(db, '000912')).toBe(chapaBefore); // nada foi separado
  });

  it('separação baixa o estoque e conclui sozinha quando tudo foi separado', () => {
    const db = seededDb();
    const order = newOrder(db, '000395', 2);
    const before = stockOf(db, '000912');
    const picked = pickAll(db, order.id, operatorId(db, 'Luan'));
    expect(stockOf(db, '000912')).toBe(before - 8);
    expect(opOf(picked, 'SEPARACAO').status).toBe('CONCLUIDA');
    expect(() => startOperation(db, opOf(picked, 'SEPARACAO').id)).toThrow(/material a material/);
  });

  it('desfaz a separação só enquanto a etapa não começou', () => {
    const db = seededDb();
    const order = newOrder(db);
    const cut = opOf(order, 'CORTE');
    const chapa = order.materials.find((m) => m.code === '000912');
    const before = stockOf(db, '000912');
    pickMaterial(db, chapa?.id ?? 0, { picked: true });
    pickMaterial(db, chapa?.id ?? 0, { picked: false });
    expect(stockOf(db, '000912')).toBe(before);
    pickMaterial(db, chapa?.id ?? 0, { picked: true });
    startOperation(db, cut.id);
    expect(() => pickMaterial(db, chapa?.id ?? 0, { picked: false })).toThrow(/já começou/);
  });

  it('percorre a OP até o endereçamento e soma no estoque', () => {
    const db = seededDb();
    const order = newOrder(db, '000394', 2);
    const stockBefore = stockOf(db, '000394');
    runOrder(db, order.id, 'ENDERECAMENTO');
    const storage = opOf(getOrder(db, order.id), 'ENDERECAMENTO');
    startOperation(db, storage.id);
    expect(() => finishOperation(db, storage.id)).toThrow(/endereço/);
    const done = finishOperation(db, storage.id, { storageLocation: 'A-03-02' });
    expect(done.status).toBe('CONCLUIDA');
    expect(done.storage_location).toBe('A-03-02');
    expect(stockOf(db, '000394')).toBe(stockBefore + 2);
  });

  it('estorna somente a última etapa apontada', () => {
    const db = seededDb();
    const order = newOrder(db);
    runOrder(db, order.id, 'SOLDA'); // corte e dobra concluídas
    expect(() => reopenOperation(db, opOf(order, 'CORTE').id)).toThrow(/Estorne antes as etapas seguintes: Dobra/);
    expect(opOf(reopenOperation(db, opOf(order, 'DOBRA').id), 'DOBRA').status).toBe('PENDENTE');
    expect(() => reopenOperation(db, opOf(order, 'SEPARACAO').id)).toThrow(/almoxarifado/);
  });

  it('estorno reabre a OP concluída e devolve o estoque produzido', () => {
    const db = seededDb();
    const order = newOrder(db, '000395', 4);
    const before = stockOf(db, '000395');
    runOrder(db, order.id);
    expect(getOrder(db, order.id).status).toBe('CONCLUIDA');
    expect(stockOf(db, '000395')).toBe(before + 4);
    const reopened = reopenOperation(db, opOf(order, 'ENDERECAMENTO').id);
    expect(reopened.status).toBe('EM_PRODUCAO');
    expect(stockOf(db, '000395')).toBe(before);
  });

  it('cancelamento propaga para OPs filhas, devolve material e bloqueia apontamentos', () => {
    const db = seededDb();
    const order = createOrder(db, { itemId: itemId(db, '000394'), quantity: 1 });
    const before = stockOf(db, '000912');
    pickAll(db, order.id, null, opOf(order, 'CORTE').id);
    const cancelled = cancelOrder(db, order.id, 'teste');
    expect(cancelled.status).toBe('CANCELADA');
    expect(cancelled.children.every((c) => c.status === 'CANCELADA')).toBe(true);
    expect(stockOf(db, '000912')).toBe(before);
    expect(() => startOperation(db, opOf(order, 'CORTE').id)).toThrow(/cancelada/);
  });
});
