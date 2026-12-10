import { describe, expect, it } from 'vitest';
import { finishOperation } from '../server/domain/execution.ts';
import { createOrder } from '../server/domain/orders.ts';
import { assignOperation, getQueue, listQueueSummary, reorderQueue, searchQueues, transferOperation } from '../server/domain/queue.ts';
import { itemId, operatorId, seededDb } from './helpers.ts';

describe('fila sequenciada por operador', () => {
  it('ordena a fila na ordem de atribuição', async () => {
    const db = await seededDb();
    const queue = await getQueue(db, await operatorId(db, 'João'));
    // João: solda + pintura de cada uma das duas OPs de exemplo
    expect(queue.map((e) => e.process_code)).toEqual(['SOLDA', 'PINTURA', 'SOLDA', 'PINTURA']);
    expect(queue[1]?.co_operators).toBe('Maria');
    expect(queue.every((e) => e.ready === false)).toBe(true);
  });

  it('marca como pronta quando as etapas anteriores foram concluídas', async () => {
    const db = await seededDb();
    const matheus = await getQueue(db, await operatorId(db, 'Matheus'));
    expect(matheus[0]?.status).toBe('EM_ANDAMENTO');
    expect(matheus[0]?.ready).toBe(true);
    expect(matheus[1]?.ready).toBe(false);
  });

  it('reordena a sequência', async () => {
    const db = await seededDb();
    const joao = await operatorId(db, 'João');
    const reversed = (await getQueue(db, joao)).map((e) => e.operation_id).reverse();
    expect((await reorderQueue(db, joao, reversed)).map((e) => e.operation_id)).toEqual(reversed);
  });

  it('recusa sequência que não bate com a fila ativa', async () => {
    const db = await seededDb();
    const joao = await operatorId(db, 'João');
    const ids = (await getQueue(db, joao)).map((e) => e.operation_id);
    await expect(reorderQueue(db, joao, ids.slice(1))).rejects.toThrow(/exatamente/);
    await expect(reorderQueue(db, joao, [ids[0] ?? 0, ...ids.slice(0, -1)])).rejects.toThrow(/exatamente/);
  });

  it('remove operações concluídas da fila', async () => {
    const db = await seededDb();
    const matheus = await operatorId(db, 'Matheus');
    const [first] = await getQueue(db, matheus);
    await finishOperation(db, first?.operation_id ?? 0);
    expect((await getQueue(db, matheus)).map((e) => e.operation_id)).not.toContain(first?.operation_id);
  });

  it('nova atribuição vai para o fim da fila e mantém posições existentes', async () => {
    const db = await seededDb();
    const veneza = await operatorId(db, 'Veneza');
    const order = await createOrder(db, { itemId: await itemId(db, '000395'), quantity: 1 });
    const solda = order.operations.find((op) => op.process_code === 'SOLDA');
    await assignOperation(db, solda?.id ?? 0, { operatorIds: [veneza] });
    expect((await getQueue(db, veneza)).at(-1)?.operation_id).toBe(solda?.id);
    const positionBefore = (await getQueue(db, veneza)).at(-1)?.queue_position;
    await assignOperation(db, solda?.id ?? 0, { operatorIds: [veneza, await operatorId(db, 'João')] });
    expect((await getQueue(db, veneza)).at(-1)?.queue_position).toBe(positionBefore);
  });

  it('transfere operação entre operadores', async () => {
    const db = await seededDb();
    const joao = await operatorId(db, 'João');
    const ana = await operatorId(db, 'Ana');
    const [first] = await getQueue(db, joao);
    await transferOperation(db, first?.operation_id ?? 0, joao, ana);
    expect((await getQueue(db, joao)).map((e) => e.operation_id)).not.toContain(first?.operation_id);
    expect((await getQueue(db, ana)).at(-1)?.operation_id).toBe(first?.operation_id);
    await expect(transferOperation(db, first?.operation_id ?? 0, joao, ana)).rejects.toThrow(/origem/);
  });

  it('busca em todas as filas e resume por operador', async () => {
    const db = await seededDb();
    expect((await searchQueues(db, 'maria')).every((e) => e.operator_name === 'Maria')).toBe(true);
    const summary = (await listQueueSummary(db)).find((s) => s.name === 'João');
    expect(summary?.pending_count).toBe(4);
  });
});
