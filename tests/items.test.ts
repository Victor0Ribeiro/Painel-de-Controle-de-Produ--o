import { describe, expect, it } from 'vitest';
import { createItem, explode, getItem, listItems, setBom, setRouting, updateItem } from '../server/domain/items.ts';
import { emptyDb, itemId, processId, seededDb } from './helpers.ts';

describe('cadastro de itens', () => {
  it('busca itens por código ou descrição, sem diferenciar maiúsculas', async () => {
    const db = await seededDb();
    expect((await listItems(db, { q: '000912' })).map((i) => i.code)).toEqual(['000912']);
    expect((await listItems(db, { q: 'PORCA' })).map((i) => i.code)).toEqual(['001295']);
    expect((await listItems(db, { type: 'FABRICADO' })).map((i) => i.code)).toEqual(['000395', '000396']);
  });

  it('cria e atualiza item preservando o estoque quando não informado', async () => {
    const db = await emptyDb();
    const created = await createItem(db, { code: ' 777777 ', description: 'Teste', type: 'COMPRADO', unit: 'un', stock: 10 });
    expect(created.code).toBe('777777');
    const updated = await updateItem(db, created.id, { code: '777777', description: 'Teste 2', type: 'COMPRADO', unit: 'un' });
    expect(updated.description).toBe('Teste 2');
    expect(updated.stock).toBe(10);
  });

  it('rejeita código duplicado', async () => {
    const db = await emptyDb();
    await createItem(db, { code: '555555', description: 'a', type: 'COMPRADO', unit: 'un' });
    await expect(createItem(db, { code: '555555', description: 'b', type: 'COMPRADO', unit: 'un' })).rejects.toMatchObject({ code: '23505' });
  });
});

describe('estrutura (roteiro de materiais)', () => {
  it('guarda a estrutura do item 000394 conforme o exemplo', async () => {
    const db = await seededDb();
    const item = await getItem(db, await itemId(db, '000394'));
    const byCode = Object.fromEntries(item.bom.map((line) => [line.code, line.qty_per_unit]));
    expect(byCode).toEqual({ '000912': 20, '000959': 0.8, '001295': 15, '000395': 2, '000396': 1, '001775': 1 });
    expect(item.routing.map((s) => s.process_code)).toEqual(
      ['CORTE', 'DOBRA', 'SOLDA', 'LIXA', 'INSPECAO', 'PINTURA', 'MONTAGEM', 'EMBALAGEM'],
    );
    expect(item.routing.map((s) => s.seq)).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
    expect(item.bom.find((b) => b.code === '000959')?.step_process_name).toBe('Pintura');
  });

  it('mostra onde um componente é usado', async () => {
    const db = await seededDb();
    expect((await getItem(db, await itemId(db, '000395'))).used_in.map((p) => p.code)).toEqual(['000394']);
  });

  it('impede estrutura circular', async () => {
    const db = await seededDb();
    const parent = await itemId(db, '000394');
    const child = await itemId(db, '000395');
    await expect(setBom(db, child, [{ componentItemId: parent, qtyPerUnit: 1 }])).rejects.toThrow(/circular/);
    await expect(setBom(db, parent, [{ componentItemId: parent, qtyPerUnit: 1 }])).rejects.toThrow(/circular/);
  });

  it('impede componente repetido', async () => {
    const db = await seededDb();
    const comp = await itemId(db, '001295');
    await expect(setBom(db, await itemId(db, '000395'), [
      { componentItemId: comp, qtyPerUnit: 1 },
      { componentItemId: comp, qtyPerUnit: 2 },
    ])).rejects.toThrow(/repetido/);
  });

  it('substitui o roteiro renumerando as sequências', async () => {
    const db = await seededDb();
    const item = await setRouting(db, await itemId(db, '000395'), [
      { processId: await processId(db, 'CORTE') },
      { processId: await processId(db, 'PINTURA'), stdMinutes: 12 },
    ]);
    expect(item.routing.map((s) => [s.seq, s.process_code])).toEqual([[10, 'CORTE'], [20, 'PINTURA']]);
  });
});

describe('explosão multinível', () => {
  it('multiplica quantidades pelos níveis', async () => {
    const db = await seededDb();
    const tree = await explode(db, await itemId(db, '000394'), 5);
    const suporte = tree.children.find((c) => c.item.code === '000395');
    expect(tree.qty_total).toBe(5);
    expect(suporte?.qty_total).toBe(10);
    expect(suporte?.children[0]?.item.code).toBe('000912');
    expect(suporte?.children[0]?.qty_total).toBe(40);
    expect(tree.children.find((c) => c.item.code === '000912')?.qty_total).toBe(100);
  });
});
