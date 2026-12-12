import { createDb, type Db } from './db.ts';
import { one, run, todayStamp, tx } from './domain/common.ts';
import { pickAll, startOperation } from './domain/execution.ts';
import { createItem, setItemProcess, type ItemInput } from './domain/items.ts';
import { createOrder } from './domain/orders.ts';
import { createPaint } from './domain/paints.ts';
import { createMachine } from './domain/machines.ts';
import { createPerson } from './domain/people.ts';
import { createWorkstation, getProcessByCode, type WorkstationKind } from './domain/resources.ts';
import type { Role } from './permissions.ts';
import { runMigrations } from './migrate.ts';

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

/** The example finished bench is painted with P27; the other produced items have no finish. */
const PAINTED_ITEM = '000394';

/** Office examples logging in by badge too (registration, name, sector, roles). */
const STAFF: Array<[string, string, string, Role[]]> = [
  ['9001', 'Paula', 'PPCP', ['PPCP']],
  ['9002', 'Rita', 'Administrativo', ['RH']],
  ['9003', 'Caio', 'Comercial', ['COMERCIAL']],
  ['9004', 'Marcos', 'Manutenção', ['MANUTENCAO']],
  ['9005', 'Renan', 'Recebimento', ['RECEBIMENTO']],
  ['9006', 'Bianca', 'Compras', ['COMPRAS']],
];

/** Example machines of the maintenance registry: code, name, manufacturer, workstation, loss per hour stopped (R$). */
const MACHINES: Array<[string, string, string, string, number]> = [
  ['MAQ-001', 'Laser de corte', 'Trumpf', 'Laser 01', 450],
  ['MAQ-002', 'Puncionadeira Triumph', 'Triumph', 'Triumph 2', 300],
  ['MAQ-003', 'Dobradeira hidráulica', 'Newton', 'Dobradeira 01', 250],
  ['MAQ-004', 'Torno CNC', 'Romi', 'Torno CNC 01', 200],
];

/**
 * Provisional PIN of every example person: the system asks them to replace it at login.
 * Example data only — real people get their PIN from PPCP, RH or TI.
 */
export const SEED_PIN = '1234';

async function seedMasterData(db: Db): Promise<{ ws: Map<string, number>; op: Map<string, number>; item: Map<string, number> }> {
  const ws = new Map<string, number>();
  const op = new Map<string, number>();
  const item = new Map<string, number>();
  const proc = async (code: string): Promise<number> => (await getProcessByCode(db, code)).id;

  for (const [name, kind, process] of WORKSTATIONS) {
    ws.set(name, (await createWorkstation(db, { name, kind, processId: await proc(process), active: true })).id);
  }
  const sectorId = async (name: string): Promise<number | null> =>
    (await one<{ id: number }>(db, 'SELECT id FROM mrp.sectors WHERE name = ?', name))?.id ?? null;
  const secret = { pin: SEED_PIN };
  for (const [registration, name, shift, process] of OPERATORS) {
    const logistics = process === 'SEPARACAO';
    const person = await createPerson(db, {
      registration, name, shift, processId: await proc(process), email: null, active: true,
      sectorId: await sectorId(logistics ? 'Logística' : 'Produção'), roles: [logistics ? 'LOGISTICA' : 'PRODUCAO'],
    }, secret);
    op.set(name, person.id);
  }
  for (const [registration, name, sector, roles] of STAFF) {
    await createPerson(db, { registration, name, shift: null, processId: null, email: null, active: true, sectorId: await sectorId(sector), roles }, secret);
  }
  // Example people use the shared demo PIN as their own, so they are not forced to replace it.
  await run(db, 'UPDATE mrp.operators SET must_change_secret = 0');
  const production = await sectorId('Produção');
  for (const [code, name, manufacturer, station, cost] of MACHINES) {
    await createMachine(db, { code, name, manufacturer, sectorId: production, workstationId: ws.get(station) ?? null, downtimeCostPerHour: cost, active: true });
  }
  const p27 = await createPaint(db, { code: 'P27', description: 'Tinta pó cinza de alta dureza', active: true });
  for (const input of ITEMS) {
    const painted = input.code === PAINTED_ITEM ? { finish: 'PINTADA' as const, paintId: p27.id } : {};
    item.set(input.code, (await createItem(db, { ...input, ...painted })).id);
  }

  const id = (code: string): number => item.get(code) ?? 0;
  const use = (code: string, qtyPerUnit: number) => ({ componentItemId: id(code), qtyPerUnit });
  const step = async (process: string, station: string, stdMinutes: number, materials: ReturnType<typeof use>[] = [], instructions?: string) => ({
    processId: await proc(process), workstationId: ws.get(station) ?? null, stdMinutes, instructions: instructions ?? null, materials,
  });

  // Each material is consumed at the step where it is used on the shop floor.
  await setItemProcess(db, id('000394'), {
    steps: [
      await step('CORTE', 'Triumph 2', 25, [use('000912', 20)]),
      await step('DOBRA', 'Dobradeira 01', 20),
      await step('SOLDA', 'Bancada 01', 60, [use('000395', 2)]),
      await step('LIXA', 'Bancada 06', 30),
      await step('INSPECAO', 'Inspeção 01', 10, [], 'Conferir esquadro e cordões de solda'),
      await step('PINTURA', 'T1', 40, [use('000959', 0.8)]),
      await step('MONTAGEM', 'Bancada 05', 35, [use('000396', 1), use('001295', 15)]),
      await step('EMBALAGEM', 'Expedição', 15, [use('001775', 1)]),
    ],
    unassigned: [],
  });
  await setItemProcess(db, id('000395'), {
    steps: [
      await step('CORTE', 'Laser 01', 8, [use('000912', 4)]),
      await step('DOBRA', 'Dobradeira 01', 6),
      await step('SOLDA', 'Bancada 02', 15),
    ],
    unassigned: [],
  });
  await setItemProcess(db, id('000396'), {
    steps: [
      await step('CORTE', 'Triumph 2', 5, [use('000912', 3)]),
      await step('USINAGEM', 'Torno CNC 01', 12),
      await step('ROSCA', 'Rosqueadeira 01', 6, [use('001296', 4)]),
    ],
    unassigned: [],
  });
  return { ws, op, item };
}

async function seed(db: Db): Promise<void> {
  const { ws, op, item } = await tx(db, (t) => seedMasterData(t));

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
  const first = await createOrder(db, {
    itemId: item.get('000394') ?? 0, quantity: 5, priority: 1, dueDate: todayStamp(due), operations: assignments,
    notes: 'Pedido de exemplo',
  });
  await createOrder(db, { itemId: item.get('000394') ?? 0, quantity: 3, priority: 2, dueDate: todayStamp(due), operations: assignments });

  // Move the first order forward: material of the cut is picked and the cut is running.
  const cut = first.operations.find((o) => o.process_code === 'CORTE');
  if (cut) {
    await pickAll(db, first.id, op.get('Luan') ?? null, cut.id);
    await startOperation(db, cut.id, op.get('Matheus') ?? null);
  }
}

/** Fills an empty database with the example data; does nothing when items already exist. */
export async function seedIfEmpty(db: Db): Promise<boolean> {
  const count = (await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM mrp.items'))?.n ?? 0;
  if (count > 0) return false;
  await seed(db);
  return true;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const db = await createDb();
  try {
    await runMigrations(db);
    console.log((await seedIfEmpty(db)) ? 'Dados de exemplo criados.' : 'O banco já tem itens; nada foi alterado.');
  } finally {
    await db.close();
  }
}
