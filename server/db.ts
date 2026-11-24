import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = DatabaseSync;

export const PROCESS_CODES = [
  'SEPARACAO', 'CORTE', 'DOBRA', 'SOLDA', 'LIXA', 'ACABAMENTO', 'USINAGEM', 'ROSCA',
  'INSPECAO', 'PINTURA', 'MONTAGEM', 'EMBALAGEM', 'ENDERECAMENTO',
] as const;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS processes (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS workstations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('MAQUINA','BANCADA','CABINE','POSTO')),
  process_id INTEGER REFERENCES processes(id),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS operators (
  id INTEGER PRIMARY KEY,
  registration TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  shift INTEGER NOT NULL CHECK (shift IN (1,2,3)),
  process_id INTEGER REFERENCES processes(id),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ACABADO','FABRICADO','MATERIA_PRIMA','COMPRADO','INSUMO','EMBALAGEM')),
  unit TEXT NOT NULL,
  stock REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bom_lines (
  id INTEGER PRIMARY KEY,
  parent_item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  component_item_id INTEGER NOT NULL REFERENCES items(id),
  qty_per_unit REAL NOT NULL CHECK (qty_per_unit > 0),
  position INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  routing_step_id INTEGER REFERENCES routing_steps(id) ON DELETE SET NULL,
  UNIQUE (parent_item_id, component_item_id)
);

CREATE TABLE IF NOT EXISTS routing_steps (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  process_id INTEGER NOT NULL REFERENCES processes(id),
  workstation_id INTEGER REFERENCES workstations(id),
  std_minutes REAL,
  instructions TEXT,
  UNIQUE (item_id, seq)
);

CREATE TABLE IF NOT EXISTS production_orders (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  quantity REAL NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('ABERTA','EM_SEPARACAO','EM_PRODUCAO','CONCLUIDA','CANCELADA')),
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority IN (1,2,3)),
  due_date TEXT,
  notes TEXT,
  parent_order_id INTEGER REFERENCES production_orders(id),
  storage_location TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS order_materials (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty_per_unit REAL NOT NULL,
  qty_required REAL NOT NULL,
  qty_picked REAL NOT NULL DEFAULT 0,
  picked_by INTEGER REFERENCES operators(id),
  picked_at TEXT,
  operation_id INTEGER REFERENCES order_operations(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS order_operations (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  process_id INTEGER NOT NULL REFERENCES processes(id),
  workstation_id INTEGER REFERENCES workstations(id),
  status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE','EM_ANDAMENTO','CONCLUIDA')),
  qty_done REAL NOT NULL DEFAULT 0,
  std_minutes REAL,
  instructions TEXT,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (order_id, seq)
);

CREATE TABLE IF NOT EXISTS operation_assignments (
  operation_id INTEGER NOT NULL REFERENCES order_operations(id) ON DELETE CASCADE,
  operator_id INTEGER NOT NULL REFERENCES operators(id),
  queue_position INTEGER NOT NULL,
  PRIMARY KEY (operation_id, operator_id)
);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  operation_id INTEGER REFERENCES order_operations(id) ON DELETE SET NULL,
  operator_id INTEGER REFERENCES operators(id),
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON production_orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON production_orders(created_at);
CREATE INDEX IF NOT EXISTS idx_ops_order ON order_operations(order_id);
CREATE INDEX IF NOT EXISTS idx_ops_finished ON order_operations(finished_at);
CREATE INDEX IF NOT EXISTS idx_assign_operator ON operation_assignments(operator_id, queue_position);
CREATE INDEX IF NOT EXISTS idx_events_created ON order_events(created_at);
`;

const PROCESS_NAMES: Record<(typeof PROCESS_CODES)[number], string> = {
  SEPARACAO: 'Separação',
  CORTE: 'Corte',
  DOBRA: 'Dobra',
  SOLDA: 'Solda',
  LIXA: 'Lixa',
  ACABAMENTO: 'Acabamento',
  USINAGEM: 'Usinagem',
  ROSCA: 'Rosca',
  INSPECAO: 'Inspeção da qualidade',
  PINTURA: 'Pintura',
  MONTAGEM: 'Montagem',
  EMBALAGEM: 'Embalagem',
  ENDERECAMENTO: 'Endereçamento',
};

/** Columns added after the first release; existing databases get them on open. */
const MIGRATIONS: Array<{ table: string; column: string; ddl: string; backfill?: string }> = [
  { table: 'bom_lines', column: 'routing_step_id', ddl: 'INTEGER REFERENCES routing_steps(id) ON DELETE SET NULL' },
  {
    table: 'order_materials',
    column: 'operation_id',
    ddl: 'INTEGER REFERENCES order_operations(id) ON DELETE SET NULL',
    // Orders created before materials were tied to steps: consume at the first production step.
    backfill: `UPDATE order_materials SET operation_id = (
                 SELECT x.id FROM order_operations x JOIN processes p ON p.id = x.process_id
                 WHERE x.order_id = order_materials.order_id AND p.code <> 'SEPARACAO' ORDER BY x.seq LIMIT 1)
               WHERE operation_id IS NULL`,
  },
];

function migrate(db: Db): void {
  for (const { table, column, ddl, backfill } of MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (columns.some((c) => c.name === column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    if (backfill) db.exec(backfill);
  }
}

/** Opens (or creates) the database, applies the schema and ensures the fixed process list exists. */
export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  db.exec('CREATE INDEX IF NOT EXISTS idx_materials_operation ON order_materials(operation_id);');
  const insert = db.prepare('INSERT OR IGNORE INTO processes (code, name, sort_order) VALUES (?, ?, ?)');
  PROCESS_CODES.forEach((code, index) => insert.run(code, PROCESS_NAMES[code], (index + 1) * 10));
  return db;
}
