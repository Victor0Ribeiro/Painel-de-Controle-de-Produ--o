import type { Db } from '../db.ts';
import { all, insert, notFound, one, run } from './common.ts';

export interface Process {
  id: number;
  code: string;
  name: string;
  sort_order: number;
}

export type WorkstationKind = 'MAQUINA' | 'BANCADA' | 'CABINE' | 'POSTO';

export interface Workstation {
  id: number;
  name: string;
  kind: WorkstationKind;
  process_id: number | null;
  process_name: string | null;
  active: number;
}

export interface Operator {
  id: number;
  registration: string;
  name: string;
  /** Null for office staff. */
  shift: number | null;
  process_id: number | null;
  process_name: string | null;
  active: number;
}

export interface WorkstationInput {
  name: string;
  kind: WorkstationKind;
  processId: number | null;
  active: boolean;
}

export function listProcesses(db: Db): Promise<Process[]> {
  return all<Process>(db, 'SELECT id, code, name, sort_order FROM mrp.processes ORDER BY sort_order');
}

export async function getProcessByCode(db: Db, code: string): Promise<Process> {
  const process = await one<Process>(db, 'SELECT id, code, name, sort_order FROM mrp.processes WHERE code = ?', code);
  if (!process) throw notFound(`Processo ${code}`);
  return process;
}

const WORKSTATION_SELECT = `
  SELECT w.id, w.name, w.kind, w.process_id, p.name AS process_name, w.active
  FROM mrp.workstations w LEFT JOIN mrp.processes p ON p.id = w.process_id`;

export function listWorkstations(db: Db, includeInactive = false): Promise<Workstation[]> {
  const where = includeInactive ? '' : 'WHERE w.active = 1';
  return all<Workstation>(db, `${WORKSTATION_SELECT} ${where} ORDER BY p.sort_order, w.name`);
}

export async function getWorkstation(db: Db, id: number): Promise<Workstation> {
  const row = await one<Workstation>(db, `${WORKSTATION_SELECT} WHERE w.id = ?`, id);
  if (!row) throw notFound('Posto de trabalho');
  return row;
}

export async function createWorkstation(db: Db, input: WorkstationInput): Promise<Workstation> {
  const id = await insert(
    db,
    'INSERT INTO mrp.workstations (name, kind, process_id, active) VALUES (?, ?, ?, ?)',
    input.name.trim(), input.kind, input.processId, input.active ? 1 : 0,
  );
  return getWorkstation(db, id);
}

export async function updateWorkstation(db: Db, id: number, input: WorkstationInput): Promise<Workstation> {
  await getWorkstation(db, id);
  await run(
    db,
    'UPDATE mrp.workstations SET name = ?, kind = ?, process_id = ?, active = ? WHERE id = ?',
    input.name.trim(), input.kind, input.processId, input.active ? 1 : 0, id,
  );
  return getWorkstation(db, id);
}

const OPERATOR_SELECT = `
  SELECT o.id, o.registration, o.name, o.shift, o.process_id, p.name AS process_name, o.active
  FROM mrp.operators o LEFT JOIN mrp.processes p ON p.id = o.process_id`;

/** SQL condition: the operator row `alias` has a shop-floor role (Produção or Logística). */
export const isShopFloor = (alias: string): string =>
  `EXISTS (SELECT 1 FROM mrp.operator_roles r WHERE r.operator_id = ${alias}.id AND r.role IN ('PRODUCAO', 'LOGISTICA'))`;

/** Shop-floor people for queues and pickers. Registration is on /api/people. */
export function listOperators(db: Db, includeInactive = false): Promise<Operator[]> {
  return all<Operator>(
    db,
    `${OPERATOR_SELECT}
     WHERE ${isShopFloor('o')}
     ${includeInactive ? '' : 'AND o.active = 1'}
     ORDER BY o.shift NULLS LAST, o.name`,
  );
}

export async function getOperator(db: Db, id: number): Promise<Operator> {
  const row = await one<Operator>(db, `${OPERATOR_SELECT} WHERE o.id = ?`, id);
  if (!row) throw notFound('Operador');
  return row;
}
