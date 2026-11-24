import type { Db } from '../db.ts';
import { all, notFound, one, run } from './common.ts';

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
  shift: number;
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

export interface OperatorInput {
  registration: string;
  name: string;
  shift: number;
  processId: number | null;
  active: boolean;
}

export function listProcesses(db: Db): Process[] {
  return all<Process>(db, 'SELECT id, code, name, sort_order FROM processes ORDER BY sort_order');
}

export function getProcessByCode(db: Db, code: string): Process {
  const process = one<Process>(db, 'SELECT id, code, name, sort_order FROM processes WHERE code = ?', code);
  if (!process) throw notFound(`Processo ${code}`);
  return process;
}

const WORKSTATION_SELECT = `
  SELECT w.id, w.name, w.kind, w.process_id, p.name AS process_name, w.active
  FROM workstations w LEFT JOIN processes p ON p.id = w.process_id`;

export function listWorkstations(db: Db, includeInactive = false): Workstation[] {
  const where = includeInactive ? '' : 'WHERE w.active = 1';
  return all<Workstation>(db, `${WORKSTATION_SELECT} ${where} ORDER BY p.sort_order, w.name`);
}

export function getWorkstation(db: Db, id: number): Workstation {
  const row = one<Workstation>(db, `${WORKSTATION_SELECT} WHERE w.id = ?`, id);
  if (!row) throw notFound('Posto de trabalho');
  return row;
}

export function createWorkstation(db: Db, input: WorkstationInput): Workstation {
  const id = run(
    db,
    'INSERT INTO workstations (name, kind, process_id, active) VALUES (?, ?, ?, ?)',
    input.name.trim(), input.kind, input.processId, input.active ? 1 : 0,
  );
  return getWorkstation(db, id);
}

export function updateWorkstation(db: Db, id: number, input: WorkstationInput): Workstation {
  getWorkstation(db, id);
  run(
    db,
    'UPDATE workstations SET name = ?, kind = ?, process_id = ?, active = ? WHERE id = ?',
    input.name.trim(), input.kind, input.processId, input.active ? 1 : 0, id,
  );
  return getWorkstation(db, id);
}

const OPERATOR_SELECT = `
  SELECT o.id, o.registration, o.name, o.shift, o.process_id, p.name AS process_name, o.active
  FROM operators o LEFT JOIN processes p ON p.id = o.process_id`;

export function listOperators(db: Db, includeInactive = false): Operator[] {
  const where = includeInactive ? '' : 'WHERE o.active = 1';
  return all<Operator>(db, `${OPERATOR_SELECT} ${where} ORDER BY o.shift, o.name`);
}

export function getOperator(db: Db, id: number): Operator {
  const row = one<Operator>(db, `${OPERATOR_SELECT} WHERE o.id = ?`, id);
  if (!row) throw notFound('Operador');
  return row;
}

export function createOperator(db: Db, input: OperatorInput): Operator {
  const id = run(
    db,
    'INSERT INTO operators (registration, name, shift, process_id, active) VALUES (?, ?, ?, ?, ?)',
    input.registration.trim(), input.name.trim(), input.shift, input.processId, input.active ? 1 : 0,
  );
  return getOperator(db, id);
}

export function updateOperator(db: Db, id: number, input: OperatorInput): Operator {
  getOperator(db, id);
  run(
    db,
    'UPDATE operators SET registration = ?, name = ?, shift = ?, process_id = ?, active = ? WHERE id = ?',
    input.registration.trim(), input.name.trim(), input.shift, input.processId, input.active ? 1 : 0, id,
  );
  return getOperator(db, id);
}
