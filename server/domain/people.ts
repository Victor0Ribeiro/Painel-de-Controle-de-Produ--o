import type ExcelJS from 'exceljs';
import type { Db } from '../db.ts';
import { isRole, type Role } from '../permissions.ts';
import { hashSecret, MIN_PASSWORD_LENGTH, PIN_PATTERN } from '../secrets.ts';
import { all, badRequest, conflict, insert, notFound, nowStamp, one, run, tx } from './common.ts';
import type { EvalPerson, EvalSector, EvalSkill } from './evaluation.ts';

/*
 * Collaborators: one record per person (operator = badge = login), with access roles,
 * sector/leader and skill evaluations (merged from the dashv2 project).
 * Stored in mrp.operators to keep queues, picking and history linked to the same ids.
 */

export interface Person {
  id: number;
  registration: string;
  name: string;
  shift: number | null;
  process_id: number | null;
  process_name: string | null;
  sector_id: number | null;
  sector_name: string | null;
  email: string | null;
  active: number;
  is_master: number;
  must_change_secret: number;
  last_login_at: string | null;
  has_pin: boolean;
  has_password: boolean;
  roles: Role[];
}

export interface PersonInput {
  registration: string;
  name: string;
  shift: number | null;
  processId: number | null;
  sectorId: number | null;
  email: string | null;
  roles: Role[];
  active: boolean;
}

/** Provisional credentials set by PPCP/RH/TI; the person must replace them on first use. */
export interface ProvisionalSecret {
  pin?: string | null;
  password?: string | null;
}

export interface Sector {
  id: number;
  name: string;
  leader_id: number | null;
  leader_name: string | null;
  members: number;
}

const PERSON_SELECT = `
  SELECT o.id, o.registration, o.name, o.shift, o.process_id, p.name AS process_name,
         o.sector_id, s.name AS sector_name, o.email, o.active, o.is_master, o.must_change_secret, o.last_login_at,
         (o.pin_hash IS NOT NULL) AS has_pin, (o.password_hash IS NOT NULL) AS has_password,
         COALESCE((SELECT array_agg(r.role ORDER BY r.role) FROM mrp.operator_roles r WHERE r.operator_id = o.id), '{}') AS roles
  FROM mrp.operators o
  LEFT JOIN mrp.processes p ON p.id = o.process_id
  LEFT JOIN mrp.sectors s ON s.id = o.sector_id`;

const normalizeEmail = (email: string | null | undefined): string | null => (email?.trim() ? email.trim().toLowerCase() : null);

export function listPeople(db: Db, includeInactive = true): Promise<Person[]> {
  return all<Person>(db, `${PERSON_SELECT} ${includeInactive ? '' : 'WHERE o.active = 1'} ORDER BY o.active DESC, o.name`);
}

export async function getPerson(db: Db, id: number): Promise<Person> {
  const person = await one<Person>(db, `${PERSON_SELECT} WHERE o.id = ?`, id);
  if (!person) throw notFound('Colaborador');
  return person;
}

async function validateSecret(input: ProvisionalSecret): Promise<{ pin: string | null; password: string | null }> {
  const pin = input.pin?.trim() || null;
  const password = input.password || null;
  if (pin && !PIN_PATTERN.test(pin)) throw badRequest('O PIN deve ter de 4 a 6 números.');
  if (password && password.length < MIN_PASSWORD_LENGTH) throw badRequest(`A senha deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
  return { pin: pin ? await hashSecret(pin) : null, password: password ? await hashSecret(password) : null };
}

async function setRoles(db: Db, personId: number, roles: Role[]): Promise<void> {
  await run(db, 'DELETE FROM mrp.operator_roles WHERE operator_id = ?', personId);
  for (const role of new Set(roles.filter(isRole))) {
    await run(db, 'INSERT INTO mrp.operator_roles (operator_id, role) VALUES (?, ?)', personId, role);
  }
}

export async function createPerson(db: Db, input: PersonInput, secret: ProvisionalSecret = {}): Promise<Person> {
  const hashes = await validateSecret(secret);
  const id = await tx(db, async (t) => {
    const newId = await insert(
      t,
      `INSERT INTO mrp.operators (registration, name, shift, process_id, sector_id, email, active, pin_hash, password_hash, must_change_secret)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.registration.trim(), input.name.trim(), input.shift, input.processId, input.sectorId, normalizeEmail(input.email),
      input.active ? 1 : 0, hashes.pin, hashes.password, hashes.pin || hashes.password ? 1 : 0,
    );
    await setRoles(t, newId, input.roles);
    return newId;
  });
  return getPerson(db, id);
}

export async function updatePerson(db: Db, id: number, input: PersonInput): Promise<Person> {
  await getPerson(db, id);
  await tx(db, async (t) => {
    await run(
      t,
      'UPDATE mrp.operators SET registration = ?, name = ?, shift = ?, process_id = ?, sector_id = ?, email = ?, active = ? WHERE id = ?',
      input.registration.trim(), input.name.trim(), input.shift, input.processId, input.sectorId, normalizeEmail(input.email),
      input.active ? 1 : 0, id,
    );
    await setRoles(t, id, input.roles);
  });
  return getPerson(db, id);
}

/** Sets a provisional PIN and/or password; the person is asked to replace it at every login until they do. */
export async function setProvisionalSecret(db: Db, id: number, secret: ProvisionalSecret): Promise<Person> {
  await getPerson(db, id);
  const hashes = await validateSecret(secret);
  if (!hashes.pin && !hashes.password) throw badRequest('Informe um PIN ou uma senha.');
  await run(
    db,
    // A new provisional secret also unlocks the account and ends every session open with the old one.
    `UPDATE mrp.operators SET pin_hash = COALESCE(?, pin_hash), password_hash = COALESCE(?, password_hash), must_change_secret = 1,
       failed_logins = 0, locked_until = NULL, session_version = session_version + 1 WHERE id = ?`,
    hashes.pin, hashes.password, id,
  );
  return getPerson(db, id);
}

/** Creates the owner account (full access) or resets its password. Used by `npm run admin:create`. */
export async function upsertMaster(db: Db, input: { email: string; password: string; name: string }): Promise<number> {
  if (input.password.length < MIN_PASSWORD_LENGTH) throw badRequest(`A senha deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
  const hash = await hashSecret(input.password);
  const email = normalizeEmail(input.email);
  const existing = await one<{ id: number }>(db, 'SELECT id FROM mrp.operators WHERE email = ?', email);
  return tx(db, async (t) => {
    let id = existing?.id;
    if (id) {
      await run(t, 'UPDATE mrp.operators SET name = ?, password_hash = ?, is_master = 1, active = 1, must_change_secret = 0, session_version = session_version + 1 WHERE id = ?', input.name, hash, id);
    } else {
      const next = (await one<{ n: number }>(t, "SELECT COUNT(*) + 1 AS n FROM mrp.operators WHERE registration LIKE 'ADM-%'"))?.n ?? 1;
      id = await insert(
        t,
        'INSERT INTO mrp.operators (registration, name, shift, email, password_hash, is_master, active) VALUES (?, ?, NULL, ?, ?, 1, 1)',
        `ADM-${String(next).padStart(3, '0')}`, input.name, email, hash,
      );
    }
    await setRoles(t, id, ['PPCP', 'RH', 'TI']);
    return id;
  });
}

/* ---------- sectors ---------- */

export function listSectors(db: Db): Promise<Sector[]> {
  return all<Sector>(
    db,
    `SELECT s.id, s.name, s.leader_id, l.name AS leader_name,
            (SELECT COUNT(*) FROM mrp.operators o WHERE o.sector_id = s.id AND o.active = 1) AS members
     FROM mrp.sectors s LEFT JOIN mrp.operators l ON l.id = s.leader_id ORDER BY s.name`,
  );
}

async function checkLeader(db: Db, sectorId: number | null, leaderId: number | null): Promise<void> {
  if (leaderId === null) return;
  const leader = await getPerson(db, leaderId);
  if (sectorId !== null && leader.sector_id !== sectorId) throw badRequest(`${leader.name} precisa pertencer ao setor para ser o líder.`);
}

export async function createSector(db: Db, input: { name: string; leaderId: number | null }): Promise<Sector[]> {
  await checkLeader(db, null, input.leaderId);
  await run(db, 'INSERT INTO mrp.sectors (name, leader_id) VALUES (?, ?)', input.name.trim(), input.leaderId);
  return listSectors(db);
}

export async function updateSector(db: Db, id: number, input: { name: string; leaderId: number | null }): Promise<Sector[]> {
  if (!(await one(db, 'SELECT id FROM mrp.sectors WHERE id = ?', id))) throw notFound('Setor');
  await checkLeader(db, id, input.leaderId);
  await run(db, 'UPDATE mrp.sectors SET name = ?, leader_id = ? WHERE id = ?', input.name.trim(), input.leaderId, id);
  return listSectors(db);
}

/** Sector the person leads, or null. */
export async function sectorLedBy(db: Db, personId: number): Promise<number | null> {
  return (await one<{ id: number }>(db, 'SELECT id FROM mrp.sectors WHERE leader_id = ?', personId))?.id ?? null;
}

/* ---------- skills and evaluations ---------- */

export function listSkills(db: Db): Promise<EvalSkill[]> {
  return all<EvalSkill>(db, 'SELECT id, name FROM mrp.skills ORDER BY position, name');
}

export async function createSkill(db: Db, name: string): Promise<EvalSkill[]> {
  const position = (await one<{ n: number }>(db, 'SELECT COALESCE(MAX(position), 0) + 1 AS n FROM mrp.skills'))?.n ?? 1;
  await run(db, 'INSERT INTO mrp.skills (name, position) VALUES (?, ?)', name.trim(), position);
  return listSkills(db);
}

export async function deleteSkill(db: Db, id: number): Promise<EvalSkill[]> {
  await run(db, 'DELETE FROM mrp.skills WHERE id = ?', id);
  return listSkills(db);
}

export async function setScores(db: Db, personId: number, scores: Array<{ skillId: number; score: number | null }>): Promise<void> {
  await getPerson(db, personId);
  await tx(db, async (t) => {
    for (const { skillId, score } of scores) {
      if (score === null) {
        await run(t, 'DELETE FROM mrp.skill_scores WHERE operator_id = ? AND skill_id = ?', personId, skillId);
        continue;
      }
      if (!Number.isInteger(score) || score < 0 || score > 10) throw badRequest('As notas vão de 0 a 10 (números inteiros).');
      await run(
        t,
        `INSERT INTO mrp.skill_scores (operator_id, skill_id, score, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (operator_id, skill_id) DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
        personId, skillId, score, nowStamp(),
      );
    }
  });
}

/* ---------- behaviour notes ---------- */

export interface BehaviorNote {
  id: number;
  operator_id: number;
  note: string;
  created_at: string;
  author_name: string | null;
}

const NOTE_MAX_LENGTH = 2000;

export function listBehaviorNotes(db: Db, personId: number): Promise<BehaviorNote[]> {
  return all<BehaviorNote>(
    db,
    `SELECT n.id, n.operator_id, n.note, n.created_at, a.name AS author_name
     FROM mrp.behavior_notes n LEFT JOIN mrp.operators a ON a.id = n.created_by
     WHERE n.operator_id = ? ORDER BY n.created_at DESC, n.id DESC`,
    personId,
  );
}

export async function addBehaviorNote(db: Db, personId: number, note: string, authorId: number): Promise<BehaviorNote[]> {
  await getPerson(db, personId);
  const text = note.trim();
  if (text === '') throw badRequest('Escreva a observação.');
  if (text.length > NOTE_MAX_LENGTH) throw badRequest(`A observação pode ter até ${NOTE_MAX_LENGTH} caracteres.`);
  await insert(db, 'INSERT INTO mrp.behavior_notes (operator_id, note, created_by, created_at) VALUES (?, ?, ?, ?)', personId, text, authorId, nowStamp());
  return listBehaviorNotes(db, personId);
}

export async function getBehaviorNote(db: Db, noteId: number): Promise<{ id: number; operator_id: number }> {
  const row = await one<{ id: number; operator_id: number }>(db, 'SELECT id, operator_id FROM mrp.behavior_notes WHERE id = ?', noteId);
  if (!row) throw notFound('Observação');
  return row;
}

export async function deleteBehaviorNote(db: Db, noteId: number): Promise<BehaviorNote[]> {
  const row = await getBehaviorNote(db, noteId);
  await run(db, 'DELETE FROM mrp.behavior_notes WHERE id = ?', noteId);
  return listBehaviorNotes(db, row.operator_id);
}

/** What anyone sees about themselves: their own scores and behaviour notes (read-only). */
export async function ownEvaluation(db: Db, personId: number): Promise<{ skills: EvalSkill[]; person: EvalPerson; notes: BehaviorNote[] }> {
  const [skills, row, scores, notes] = await Promise.all([
    listSkills(db),
    one<{ id: number; name: string; registration: string; sector_id: number | null }>(db, 'SELECT id, name, registration, sector_id FROM mrp.operators WHERE id = ?', personId),
    all<{ skill_id: number; score: number }>(db, 'SELECT skill_id, score FROM mrp.skill_scores WHERE operator_id = ?', personId),
    listBehaviorNotes(db, personId),
  ]);
  if (!row) throw notFound('Colaborador');
  return { skills, person: { ...row, scores: Object.fromEntries(scores.map((s) => [s.skill_id, s.score])) }, notes };
}

/** Everything the evaluation dashboard needs; `sectorId` limits it to one sector (leaders). */
export async function evaluationData(db: Db, sectorId: number | null = null): Promise<{ skills: EvalSkill[]; sectors: EvalSector[]; people: EvalPerson[] }> {
  const filter = sectorId ? [sectorId] : [];
  // Independent reads: run together (the database adapter caps how many are in flight).
  const [skills, sectors, rows, scores] = await Promise.all([
    listSkills(db),
    all<EvalSector>(db, `SELECT id, name, leader_id FROM mrp.sectors ${sectorId ? 'WHERE id = ?' : ''} ORDER BY name`, ...filter),
    all<{ id: number; name: string; registration: string; sector_id: number | null }>(
      db,
      `SELECT id, name, registration, sector_id FROM mrp.operators WHERE active = 1 AND is_master = 0 ${sectorId ? 'AND sector_id = ?' : ''} ORDER BY name`,
      ...filter,
    ),
    all<{ operator_id: number; skill_id: number; score: number }>(db, 'SELECT operator_id, skill_id, score FROM mrp.skill_scores'),
  ]);
  const people = rows.map((row) => ({
    ...row,
    scores: Object.fromEntries(scores.filter((s) => s.operator_id === row.id).map((s) => [s.skill_id, s.score])),
  }));
  return { skills, sectors, people };
}

// Loaded on demand: exceljs is big and only needed for spreadsheets, not on every API cold start.
const loadExcel = async () => (await import('exceljs')).default;

/* ---------- import from the dashv2 spreadsheet (funcionarios.xlsx) ---------- */

export interface ImportResult {
  sectors: number;
  skills: number;
  created: number;
  updated: number;
  scores: number;
  warnings: string[];
}

const FIXED_COLUMNS = ['ID', 'Nome', 'Crachá', 'SetorID'];

function cellText(value: ExcelJS.CellValue): string {
  if (value && typeof value === 'object') {
    if ('result' in value) return String(value.result ?? '').trim();
    if ('richText' in value) return value.richText.map((part) => part.text).join('').trim();
    if ('text' in value) return String(value.text).trim();
  }
  return value === null || value === undefined ? '' : String(value).trim();
}

class DryRun extends Error {
  readonly result: ImportResult;
  constructor(result: ImportResult) {
    super('dry-run');
    this.result = result;
  }
}

/**
 * Imports collaborators, sectors, leaders, skills and scores from the dashv2 workbook
 * (sheets "Funcionarios", "Habilidades", "Setores"). Matches people by badge (crachá).
 * With dryRun, everything runs inside a transaction that is rolled back: a faithful preview.
 */
export async function importDashv2(db: Db, file: Buffer, dryRun: boolean): Promise<ImportResult> {
  const Excel = await loadExcel();
  const workbook = new Excel.Workbook();
  try {
    await workbook.xlsx.load(file as unknown as ArrayBuffer);
  } catch {
    throw badRequest('Arquivo inválido: envie a planilha .xlsx do dashboard de colaboradores.');
  }
  const sheet = workbook.getWorksheet('Funcionarios') ?? workbook.worksheets[0];
  if (!sheet) throw badRequest('A planilha não tem a aba "Funcionarios".');

  const headers = new Map<number, string>();
  sheet.getRow(1).eachCell((cell, col) => { if (cellText(cell.value)) headers.set(col, cellText(cell.value)); });
  const skillNames = [...headers.values()].filter((h) => !FIXED_COLUMNS.includes(h));
  const colOf = (name: string) => [...headers.entries()].find(([, h]) => h === name)?.[0];

  const sectorRows: Array<{ ref: string; name: string; leaderRef: string }> = [];
  workbook.getWorksheet('Setores')?.eachRow((row, index) => {
    if (index === 1) return;
    const name = cellText(row.getCell(2).value);
    if (name) sectorRows.push({ ref: cellText(row.getCell(1).value), name, leaderRef: cellText(row.getCell(3).value) });
  });

  try {
    return await tx(db, async (t) => {
      const result: ImportResult = { sectors: 0, skills: 0, created: 0, updated: 0, scores: 0, warnings: [] };
      const sectorIds = new Map<string, number>();
      for (const s of sectorRows) {
        const existing = await one<{ id: number }>(t, 'SELECT id FROM mrp.sectors WHERE lower(name) = lower(?)', s.name);
        const id = existing?.id ?? await insert(t, 'INSERT INTO mrp.sectors (name) VALUES (?)', s.name);
        if (!existing) result.sectors += 1;
        sectorIds.set(s.ref, id);
      }
      const skillIds = new Map<string, number>();
      for (const name of skillNames) {
        const existing = await one<{ id: number }>(t, 'SELECT id FROM mrp.skills WHERE lower(name) = lower(?)', name);
        if (!existing) result.skills += 1;
        skillIds.set(name, existing?.id ?? await insert(t, 'INSERT INTO mrp.skills (name, position) VALUES (?, 100)', name));
      }

      const peopleIds = new Map<string, number>();
      for (let index = 2; index <= sheet.rowCount; index += 1) {
        const row = sheet.getRow(index);
        const get = (name: string) => { const col = colOf(name); return col ? cellText(row.getCell(col).value) : ''; };
        const name = get('Nome');
        if (!name) continue;
        const ref = get('ID');
        const registration = get('Crachá') || `IMP-${ref || index}`;
        if (!get('Crachá')) result.warnings.push(`${name}: sem crachá na planilha; cadastrado como ${registration}.`);
        const sectorId = sectorIds.get(get('SetorID')) ?? null;
        const existing = await one<{ id: number }>(t, 'SELECT id FROM mrp.operators WHERE lower(registration) = lower(?)', registration);
        let personId = existing?.id;
        if (personId) {
          await run(t, 'UPDATE mrp.operators SET name = ?, sector_id = COALESCE(?, sector_id), external_ref = ? WHERE id = ?', name, sectorId, ref, personId);
          result.updated += 1;
        } else {
          personId = await insert(
            t, 'INSERT INTO mrp.operators (registration, name, shift, sector_id, active, external_ref) VALUES (?, ?, NULL, ?, 1, ?)',
            registration, name, sectorId, ref,
          );
          await run(t, "INSERT INTO mrp.operator_roles (operator_id, role) VALUES (?, 'PRODUCAO')", personId);
          result.created += 1;
        }
        if (ref) peopleIds.set(ref, personId);
        for (const skill of skillNames) {
          const raw = get(skill);
          if (raw === '') continue;
          const score = Number(raw);
          if (!Number.isInteger(score) || score < 0 || score > 10) {
            result.warnings.push(`${name}: nota "${raw}" em ${skill} ignorada (precisa ser 0 a 10).`);
            continue;
          }
          await run(
            t,
            `INSERT INTO mrp.skill_scores (operator_id, skill_id, score, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (operator_id, skill_id) DO UPDATE SET score = EXCLUDED.score, updated_at = EXCLUDED.updated_at`,
            personId, skillIds.get(skill) ?? 0, score, nowStamp(),
          );
          result.scores += 1;
        }
      }
      for (const s of sectorRows) {
        const leaderId = s.leaderRef ? peopleIds.get(s.leaderRef) : undefined;
        if (leaderId) await run(t, 'UPDATE mrp.sectors SET leader_id = ? WHERE id = ?', leaderId, sectorIds.get(s.ref) ?? 0);
      }
      if (dryRun) throw new DryRun(result);
      return result;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw conflict('Há crachás repetidos na planilha.');
    throw error;
  }
}
