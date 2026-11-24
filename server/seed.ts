import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from './db.ts';
import { one, todayStamp, tx } from './domain/common.ts';
import { pickAll, startOperation } from './domain/execution.ts';
import { createItem, setItemProcess, type ItemInput } from './domain/items.ts';
import { createOrder } from './domain/orders.ts';
import { createOperator, createWorkstation, getProcessByCode, type WorkstationKind } from './domain/resources.ts';

const WORKSTATIONS: Array<[string, WorkstationKind, string]> = [
  ['Almoxarifado', 'POSTO', 'SEPARACAO'],
  ['Triumph 2', 'MAQUINA', 'CORTE'],
  ['Laser 01', 'MAQUINA', 'CORTE'],
  ['Dobradeira 01', 'MAQUINA', 'DOBRA'],
  ['Bancada 01', 'BANCADA', 'SOLDA'],
  ['Bancada 02', 'BANCADA', 'SOLDA'],
  ['Bancada 03', 'BANCADA', 'SOLDA'],
  ['Bancada 04', 'BANCADA', 'LIXA'],
  ['Bancada 05', 'BANCADA', 'MONTAGEM'],
  ['Bancada 06', 'BANCADA', 'ACABAMENTO'],
  ['Torno CNC 01', 'MAQUINA', 'USINAGEM'],
  ['Rosqueadeira 01', 'MAQUINA', 'ROSCA'],
  ['Inspeção 01', 'POSTO', 'INSPECAO'],
  ['T1', 'CABINE', 'PINTURA'],
  ['T2', 'CABINE', 'PINTURA'],
  ['Expedição', 'POSTO', 'EMBALAGEM'],
  ['Estoque PA', 'POSTO', 'ENDERECAMENTO'],
];

const OPERATORS: Array<[string, string, number, string]> = [
  ['1001', 'Luan', 1, 'SEPARACAO'],
  ['1002', 'Matheus', 1, 'CORTE'],
  ['1003', 'João', 1, 'SOLDA'],
  ['1004', 'Veneza', 1, 'ACABAMENTO'],
  ['1005', 'Maria', 1, 'PINTURA'],
  ['1006', 'Bruna', 1, 'INSPECAO'],
  ['2001', 'Carlos', 2, 'DOBRA'],
  ['2002', 'Ana', 2, 'MONTAGEM'],
  ['2003', 'Pedro', 2, 'USINAGEM'],
  ['2004', 'Rafael', 2, 'SEPARACAO'],
  ['2005', 'Diego', 2, 'EMBALAGEM'],
  ['3001', 'Sérgio', 3, 'CORTE'],
];

const ITEMS: ItemInput[] = [
  { code: '000394', description: 'Bancada industrial 1500mm', type: 'ACABADO', unit: 'un' },
  { code: '000395', description: 'Suporte lateral soldado', type: 'FABRICADO', unit: 'un', stock: 20 },
  { code: '000396', description: 'Travessa usinada roscada', type: 'FABRICADO', unit: 'un', stock: 10 },
  { code: '000912', description: 'Chapa aço carbono 3mm', type: 'MATERIA_PRIMA', unit: 'kg', stock: 5000 },
  { code: '000959', description: 'Tinta pó P27 cinza', type: 'INSUMO', unit: 'kg', stock: 180 },
  { code: '001295', description: 'Porca sextavada M10', type: 'COMPRADO', unit: 'un', stock: 3000 },
  { code: '001296', description: 'Parafuso sextavado M10x30', type: 'COMPRADO', unit: 'un', stock: 2500 },
  { code: '001775', description: 'Caixa de madeira 1600x800', type: 'EMBALAGEM', unit: 'un', stock: 40 },
];

function seed(db: Db): void {
  const ws = new Map<string, number>();
  const op = new Map<string, number>();
  const item = new Map<string, number>();
  const proc = (code: string): number => getProcessByCode(db, code).id;

  tx(db, () => {
    WORKSTATIONS.forEach(([name, kind, process]) => {
      ws.set(name, createWorkstation(db, { name, kind, processId: proc(process), active: true }).id);
    });
    OPERATORS.forEach(([registration, name, shift, process]) => {
      op.set(name, createOperator(db, { registration, name, shift, processId: proc(process), active: true }).id);
    });
    ITEMS.forEach((input) => item.set(input.code, createItem(db, input).id));
    const id = (code: string): number => item.get(code) ?? 0;
    const use = (code: string, qtyPerUnit: number) => ({ componentItemId: id(code), qtyPerUnit });
    const step = (process: string, station: string, stdMinutes: number, materials: ReturnType<typeof use>[] = [], instructions?: string) => ({
      processId: proc(process), workstationId: ws.get(station) ?? null, stdMinutes, instructions: instructions ?? null, materials,
    });

    // Each material is consumed at the step where it is used on the shop floor.
    setItemProcess(db, id('000394'), {
      steps: [
        step('CORTE', 'Triumph 2', 25, [use('000912', 20)]),
        step('DOBRA', 'Dobradeira 01', 20),
        step('SOLDA', 'Bancada 01', 60, [use('000395', 2)]),
        step('LIXA', 'Bancada 06', 30),
        step('INSPECAO', 'Inspeção 01', 10, [], 'Conferir esquadro e cordões de solda'),
        step('PINTURA', 'T1', 40, [use('000959', 0.8)]),
        step('MONTAGEM', 'Bancada 05', 35, [use('000396', 1), use('001295', 15)]),
        step('EMBALAGEM', 'Expedição', 15, [use('001775', 1)]),
      ],
      unassigned: [],
    });
    setItemProcess(db, id('000395'), {
      steps: [
        step('CORTE', 'Laser 01', 8, [use('000912', 4)]),
        step('DOBRA', 'Dobradeira 01', 6),
        step('SOLDA', 'Bancada 02', 15),
      ],
      unassigned: [],
    });
    setItemProcess(db, id('000396'), {
      steps: [
        step('CORTE', 'Triumph 2', 5, [use('000912', 3)]),
        step('USINAGEM', 'Torno CNC 01', 12),
        step('ROSCA', 'Rosqueadeira 01', 6, [use('001296', 4)]),
      ],
      unassigned: [],
    });
  });

  const who = (...names: string[]): number[] => names.map((name) => op.get(name) ?? 0);
  const at = (name: string): number | null => ws.get(name) ?? null;
  const due = new Date();
  due.setDate(due.getDate() + 7);

  // Example from the requirements: separação Luan, corte Triumph 2 Matheus, solda Bancada 01 João,
  // acabamento Bancada 06 Veneza, pintura T1 Maria e João.
  const assignments = [
    { workstationId: at('Almoxarifado'), operatorIds: who('Luan') },
    { workstationId: at('Triumph 2'), operatorIds: who('Matheus') },
    { workstationId: at('Dobradeira 01'), operatorIds: who('Carlos') },
    { workstationId: at('Bancada 01'), operatorIds: who('João') },
    { workstationId: at('Bancada 06'), operatorIds: who('Veneza') },
    { workstationId: at('Inspeção 01'), operatorIds: who('Bruna') },
    { workstationId: at('T1'), operatorIds: who('Maria', 'João') },
    { workstationId: at('Bancada 05'), operatorIds: who('Ana') },
    { workstationId: at('Expedição'), operatorIds: who('Diego') },
    { workstationId: at('Estoque PA'), operatorIds: who('Diego') },
  ];
  const first = createOrder(db, {
    itemId: item.get('000394') ?? 0, quantity: 5, priority: 1, dueDate: todayStamp(due), operations: assignments,
    notes: 'Pedido de exemplo',
  });
  createOrder(db, { itemId: item.get('000394') ?? 0, quantity: 3, priority: 2, dueDate: todayStamp(due), operations: assignments });

  // Move the first order forward: material of the cut is picked and the cut is running.
  const cut = first.operations.find((o) => o.process_code === 'CORTE');
  if (cut) {
    pickAll(db, first.id, op.get('Luan') ?? null, cut.id);
    startOperation(db, cut.id, op.get('Matheus') ?? null);
  }
}

export function seedIfEmpty(db: Db): void {
  const count = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM items')?.n ?? 0;
  if (count === 0) seed(db);
}

if (process.argv[1] && import.meta.filename === process.argv[1] && process.argv.includes('--reset')) {
  const path = process.env.DB_PATH ?? join(import.meta.dirname, '..', 'data', 'mrp.db');
  rmSync(path, { force: true });
  seedIfEmpty(openDb(path));
  console.log(`Banco recriado com dados de exemplo em ${path}`);
}
