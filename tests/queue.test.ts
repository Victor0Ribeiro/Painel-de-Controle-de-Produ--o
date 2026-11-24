import { describe, expect, it } from 'vitest';
import { finishOperation } from '../server/domain/execution.ts';
import { createOrder } from '../server/domain/orders.ts';
import { assignOperation, getQueue, listQueueSummary, reorderQueue, searchQueues, transferOperation } from '../server/domain/queue.ts';
import { itemId, operatorId, seededDb } from './helpers.ts';

describe('fila sequenciada por operador', () => {
  it('ordena a fila na ordem de atribuição', () => {
    const db = seededDb();
    const queue = getQueue(db, operatorId(db, 'João'));
    // João: solda + pintura de cada uma das duas OPs de exemplo
    expect(queue.map((e) => e.process_code)).toEqual(['SOLDA', 'PINTURA', 'SOLDA', 'PINTURA']);
    expect(queue[1]?.co_operators).toBe('Maria');
    expect(queue.every((e) => e.ready === false)).toBe(true);
  });

  it('marca como pronta quando as etapas anteriores foram concluídas', () => {
    const db = seededDb();
    const matheus = getQueue(db, operatorId(db, 'Matheus'));
    expect(matheus[0]?.status).toBe('EM_ANDAMENTO');
    expect(matheus[0]?.ready).toBe(true);
    expect(matheus[1]?.ready).toBe(false);
  });

  it('reordena a sequência', () => {
    const db = seededDb();
    const joao = operatorId(db, 'João');
    const ids = getQueue(db, joao).map((e) => e.operation_id);
    const reversed = [...ids].reverse();
    expect(reorderQueue(db, joao, reversed).map((e) => e.operation_id)).toEqual(reversed);
  });

  it('recusa sequência que não bate com a fila ativa', () => {
    const db = seededDb();
    const joao = operatorId(db, 'João');
    const ids = getQueue(db, joao).map((e) => e.operation_id);
    expect(() => reorderQueue(db, joao, ids.slice(1))).toThrow(/exatamente/);
    expect(() => reorderQueue(db, joao, [ids[0] ?? 0, ...ids.slice(0, -1)])).toThrow(/exatamente/);
  });

  it('remove operações concluídas da fila', () => {
    const db = seededDb();
    const matheus = operatorId(db, 'Matheus');
    const [first] = getQueue(db, matheus);
    finishOperation(db, first?.operation_id ?? 0);
    expect(getQueue(db, matheus).map((e) => e.operation_id)).not.toContain(first?.operation_id);
  });

  it('nova atribuição vai para o fim da fila e mantém posições existentes', () => {
    const db = seededDb();
    const veneza = operatorId(db, 'Veneza');
    const order = createOrder(db, { itemId: itemId(db, '000395'), quantity: 1 });
    const solda = order.operations.find((op) => op.process_code === 'SOLDA');
    assignOperation(db, solda?.id ?? 0, { operatorIds: [veneza] });
    expect(getQueue(db, veneza).at(-1)?.operation_id).toBe(solda?.id);
    const positionBefore = getQueue(db, veneza).at(-1)?.queue_position;
    assignOperation(db, solda?.id ?? 0, { operatorIds: [veneza, operatorId(db, 'João')] });
    expect(getQueue(db, veneza).at(-1)?.queue_position).toBe(positionBefore);
  });

  it('transfere operação entre operadores', () => {
    const db = seededDb();
    const joao = operatorId(db, 'João');
    const ana = operatorId(db, 'Ana');
    const [first] = getQueue(db, joao);
    transferOperation(db, first?.operation_id ?? 0, joao, ana);
    expect(getQueue(db, joao).map((e) => e.operation_id)).not.toContain(first?.operation_id);
    expect(getQueue(db, ana).at(-1)?.operation_id).toBe(first?.operation_id);
    expect(() => transferOperation(db, first?.operation_id ?? 0, joao, ana)).toThrow(/origem/);
  });

  it('busca em todas as filas e resume por operador', () => {
    const db = seededDb();
    expect(searchQueues(db, 'Maria').every((e) => e.operator_name === 'Maria')).toBe(true);
    const summary = listQueueSummary(db).find((s) => s.name === 'João');
    expect(summary?.pending_count).toBe(4);
  });
});
