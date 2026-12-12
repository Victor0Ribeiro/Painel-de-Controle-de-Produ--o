import type { Db } from '../db.ts';
import { all, badRequest, insert, notFound, nowStamp, one, run } from './common.ts';
import type { CriticalPart, Machine, MachinePart } from './maintenance-types.ts';

/*
 * Machines and equipment of the maintenance team, each one "addressed" to a sector and,
 * optionally, to a workstation (bancada/posto) of the production line.
 */

export interface MachineInput {
  code: string;
  name: string;
  manufacturer?: string | null;
  model?: string | null;
  serialNumber?: string | null;
  sectorId?: number | null;
  workstationId?: number | null;
  downtimeCostPerHour?: number | null;
  /** Hours available per working day (OEE base); default 8. */
  hoursPerDay?: number | null;
  notes?: string | null;
  active: boolean;
}

export const DEFAULT_HOURS_PER_DAY = 8;

const blankToNull = (value: string | null | undefined): string | null => value?.trim() || null;

const MACHINE_SELECT = `
  SELECT m.id, m.code, m.name, m.manufacturer, m.model, m.serial_number, m.sector_id, s.name AS sector_name,
         m.workstation_id, w.name AS workstation_name, m.downtime_cost_per_hour, m.hours_per_day, m.notes, m.active,
         (SELECT COUNT(*) FROM mrp.maintenance_orders o WHERE o.machine_id = m.id AND o.status NOT IN ('ENCERRADO','CANCELADO')) AS open_orders,
         CASE WHEN EXISTS (SELECT 1 FROM mrp.maintenance_orders o WHERE o.machine_id = m.id AND o.machine_stopped = 1
                           AND o.status NOT IN ('ENCERRADO','CANCELADO')) THEN 1 ELSE 0 END AS stopped
  FROM mrp.machines m
  LEFT JOIN mrp.sectors s ON s.id = m.sector_id
  LEFT JOIN mrp.workstations w ON w.id = m.workstation_id`;

export function listMachines(db: Db, options: { activeOnly?: boolean } = {}): Promise<Machine[]> {
  return all<Machine>(db, `${MACHINE_SELECT} ${options.activeOnly ? 'WHERE m.active = 1' : ''} ORDER BY m.code`);
}

export async function getMachine(db: Db, id: number): Promise<Machine> {
  const machine = await one<Machine>(db, `${MACHINE_SELECT} WHERE m.id = ?`, id);
  if (!machine) throw notFound('Máquina');
  return machine;
}

async function checkAddress(db: Db, input: MachineInput): Promise<void> {
  if (input.sectorId && !(await one(db, 'SELECT id FROM mrp.sectors WHERE id = ?', input.sectorId))) throw notFound('Setor');
  if (input.workstationId && !(await one(db, 'SELECT id FROM mrp.workstations WHERE id = ?', input.workstationId))) throw notFound('Bancada/posto');
  if (!input.code.trim() || !input.name.trim()) throw badRequest('Informe o código (patrimônio) e o nome da máquina.');
}

const values = (input: MachineInput) => [
  input.code.trim(), input.name.trim(), blankToNull(input.manufacturer), blankToNull(input.model), blankToNull(input.serialNumber),
  input.sectorId ?? null, input.workstationId ?? null, input.downtimeCostPerHour ?? null, input.hoursPerDay ?? DEFAULT_HOURS_PER_DAY, blankToNull(input.notes), input.active ? 1 : 0,
];

export async function createMachine(db: Db, input: MachineInput): Promise<Machine> {
  await checkAddress(db, input);
  const id = await insert(
    db,
    `INSERT INTO mrp.machines (code, name, manufacturer, model, serial_number, sector_id, workstation_id, downtime_cost_per_hour, hours_per_day, notes, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ...values(input), nowStamp(),
  );
  return getMachine(db, id);
}

export async function updateMachine(db: Db, id: number, input: MachineInput): Promise<Machine> {
  await getMachine(db, id);
  await checkAddress(db, input);
  await run(
    db,
    `UPDATE mrp.machines SET code = ?, name = ?, manufacturer = ?, model = ?, serial_number = ?, sector_id = ?, workstation_id = ?,
       downtime_cost_per_hour = ?, hours_per_day = ?, notes = ?, active = ? WHERE id = ?`,
    ...values(input), id,
  );
  return getMachine(db, id);
}

/* ---------- critical spare parts ---------- */

/** Spare parts kept for a machine; the minimum is the item's safety stock (it feeds the purchase suggestions). */
export function listMachineParts(db: Db, machineId: number): Promise<MachinePart[]> {
  return all<MachinePart>(
    db,
    `SELECT p.machine_id, p.item_id, i.code AS item_code, i.description AS item_description, i.unit, i.stock, i.safety_stock, p.notes,
            CASE WHEN i.stock < i.safety_stock THEN 1 ELSE 0 END AS below_minimum
     FROM mrp.machine_parts p JOIN mrp.items i ON i.id = p.item_id WHERE p.machine_id = ? ORDER BY i.code`,
    machineId,
  );
}

export async function addMachinePart(db: Db, machineId: number, itemId: number, notes: string | null): Promise<MachinePart[]> {
  await getMachine(db, machineId);
  if (!(await one(db, 'SELECT id FROM mrp.items WHERE id = ?', itemId))) throw notFound('Item');
  await run(
    db,
    `INSERT INTO mrp.machine_parts (machine_id, item_id, notes) VALUES (?, ?, ?)
     ON CONFLICT (machine_id, item_id) DO UPDATE SET notes = EXCLUDED.notes`,
    machineId, itemId, blankToNull(notes),
  );
  return listMachineParts(db, machineId);
}

export async function removeMachinePart(db: Db, machineId: number, itemId: number): Promise<MachinePart[]> {
  await run(db, 'DELETE FROM mrp.machine_parts WHERE machine_id = ? AND item_id = ?', machineId, itemId);
  return listMachineParts(db, machineId);
}

/** Critical parts of any machine whose stock is under the minimum (one row per item). */
export function criticalPartsBelowMinimum(db: Db): Promise<CriticalPart[]> {
  return all<CriticalPart>(
    db,
    `SELECT i.id AS item_id, i.code AS item_code, i.description AS item_description, i.unit, i.stock, i.safety_stock,
            string_agg(m.code, ', ' ORDER BY m.code) AS machines
     FROM mrp.machine_parts p JOIN mrp.items i ON i.id = p.item_id JOIN mrp.machines m ON m.id = p.machine_id
     WHERE i.stock < i.safety_stock AND m.active = 1
     GROUP BY i.id, i.code, i.description, i.unit, i.stock, i.safety_stock ORDER BY i.code`,
  );
}
