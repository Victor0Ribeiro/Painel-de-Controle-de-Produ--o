import { describe, expect, it } from 'vitest';
import { createItem, explode, getItem, listItems, setBom, setRouting, updateItem } from '../server/domain/items.ts';
import { emptyDb, itemId, processId, seededDb } from './helpers.ts';

describe('cadastro de itens', () => {
  it('busca itens por código ou descrição', () => {
    const db = seededDb();
    expect(listItems(db, { q: '000912' }).map((i) => i.code)).toEqual(['000912']);
    expect(listItems(db, { q: 'porca' }).map((i) => i.code)).toEqual(['001295']);
    expect(listItems(db, { type: 'FABRICADO' }).map((i) => i.code)).toEqual(['000395', '000396']);
  });

  it('cria e atualiza item preservando o estoque quando não informado', () => {
    const db = emptyDb();
    const created = createItem(db, { code: ' 777 ', description: 'Teste', type: 'COMPRADO', unit: 'un', stock: 10 });
    expect(created.code).toBe('777');
    const updated = updateItem(db, created.id, { code: '777', description: 'Teste 2', type: 'COMPRADO', unit: 'un' });
    expect(updated.description).toBe('Teste 2');
    expect(updated.stock).toBe(10);
  });

  it('rejeita código duplicado', () => {
    const db = emptyDb();
    createItem(db, { code: 'A', description: 'a', type: 'COMPRADO', unit: 'un' });
    expect(() => createItem(db, { code: 'A', description: 'b', type: 'COMPRADO', unit: 'un' })).toThrow(/UNIQUE/);
  });
});

describe('estrutura (roteiro de materiais)', () => {
  it('guarda a estrutura do item 000394 conforme o exemplo', () => {
    const db = seededDb();
    const item = getItem(db, itemId(db, '000394'));
    const byCode = Object.fromEntries(item.bom.map((line) => [line.code, line.qty_per_unit]));
    expect(byCode).toEqual({ '000912': 20, '000959': 0.8, '001295': 15, '000395': 2, '000396': 1, '001775': 1 });
    expect(item.routing.map((s) => s.process_code)).toEqual(
      ['CORTE', 'DOBRA', 'SOLDA', 'LIXA', 'INSPECAO', 'PINTURA', 'MONTAGEM', 'EMBALAGEM'],
    );
    expect(item.routing.map((s) => s.seq)).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
  });

  it('mostra onde um componente é usado', () => {
    const db = seededDb();
    expect(getItem(db, itemId(db, '000395')).used_in.map((p) => p.code)).toEqual(['000394']);
  });

  it('impede estrutura circular', () => {
    const db = seededDb();
    const parent = itemId(db, '000394');
    const child = itemId(db, '000395');
    expect(() => setBom(db, child, [{ componentItemId: parent, qtyPerUnit: 1 }])).toThrow(/circular/);
    expect(() => setBom(db, parent, [{ componentItemId: parent, qtyPerUnit: 1 }])).toThrow(/circular/);
  });

  it('impede componente repetido', () => {
    const db = seededDb();
    const comp = itemId(db, '001295');
    expect(() => setBom(db, itemId(db, '000395'), [
      { componentItemId: comp, qtyPerUnit: 1 },
      { componentItemId: comp, qtyPerUnit: 2 },
    ])).toThrow(/repetido/);
  });

  it('substitui o roteiro renumerando as sequências', () => {
    const db = seededDb();
    const item = setRouting(db, itemId(db, '000395'), [
      { processId: processId(db, 'CORTE') },
      { processId: processId(db, 'PINTURA'), stdMinutes: 12 },
    ]);
    expect(item.routing.map((s) => [s.seq, s.process_code])).toEqual([[10, 'CORTE'], [20, 'PINTURA']]);
  });
});

describe('explosão multinível', () => {
  it('multiplica quantidades pelos níveis', () => {
    const db = seededDb();
    const tree = explode(db, itemId(db, '000394'), 5);
    const suporte = tree.children.find((c) => c.item.code === '000395');
    expect(tree.qty_total).toBe(5);
    expect(suporte?.qty_total).toBe(10);
    expect(suporte?.children[0]?.item.code).toBe('000912');
    expect(suporte?.children[0]?.qty_total).toBe(40);
    expect(tree.children.find((c) => c.item.code === '000912')?.qty_total).toBe(100);
  });
});
