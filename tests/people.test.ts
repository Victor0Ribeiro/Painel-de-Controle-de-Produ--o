import ExcelJS from 'exceljs';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { groupScore, ledSector, mean, personAverage, teamScore, type EvalPerson } from '../server/domain/evaluation.ts';
import { one } from '../server/domain/common.ts';
import { listSectors } from '../server/domain/people.ts';
import { badgeAgent, emptyDb, masterAgent, operatorId, seededDb, TEST_SECRET } from './helpers.ts';
import { SEED_PIN } from '../server/seed.ts';

const appFor = async () => {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  return { db, app, owner: await masterAgent(db, app) };
};

const sectorId = async (db: Awaited<ReturnType<typeof seededDb>>, name: string): Promise<number> =>
  (await one<{ id: number }>(db, 'SELECT id FROM mrp.sectors WHERE name = ?', name))?.id ?? 0;

describe('cadastro de colaboradores', () => {
  it('cria pessoa com perfis e PIN provisório; ela entra e é avisada para trocar', async () => {
    const { db, app, owner } = await appFor();
    const created = await owner.post('/api/people').send({
      registration: '4001', name: 'Nova Pessoa', shift: 1, processId: null, sectorId: await sectorId(db, 'Compras'),
      email: '', roles: ['COMPRAS', 'COMERCIAL'], active: true, pin: '2468',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ has_pin: true, has_password: false, must_change_secret: 1, roles: ['COMERCIAL', 'COMPRAS'], email: null });

    const api = await badgeAgent(app, '4001', '2468');
    expect((await api.get('/api/auth/me')).body).toMatchObject({ mustChange: true, roles: ['COMERCIAL', 'COMPRAS'] });
    // Nothing else works until the provisional PIN is replaced.
    const blocked = await api.get('/api/orders/export.xlsx');
    expect(blocked.status).toBe(403);
    expect(blocked.body.mustChange).toBe(true);
    expect((await api.post('/api/auth/change-secret').send({ current: '2468', next: '8642' })).status).toBe(200);
    expect((await api.get('/api/orders/export.xlsx')).status).toBe(200);
  });

  it('só o mestre altera a conta mestre', async () => {
    const { db, app, owner } = await appFor();
    const master = (await one<{ id: number }>(db, 'SELECT id FROM mrp.operators WHERE is_master = 1'))!.id;
    const rh = await badgeAgent(app, '9001', SEED_PIN);
    expect((await rh.post(`/api/people/${master}/secret`).send({ password: 'senha-trocada-123' })).status).toBe(403);
    expect((await owner.post(`/api/people/${master}/secret`).send({ password: 'senha-trocada-123' })).status).toBe(200);
  });

  it('recusa PIN fora do padrão, perfil desconhecido e crachá repetido', async () => {
    const { owner } = await appFor();
    const base = { registration: '4002', name: 'X', shift: null, processId: null, sectorId: null, email: null, roles: ['PRODUCAO'], active: true };
    expect((await owner.post('/api/people').send({ ...base, pin: '12' })).status).toBe(400);
    expect((await owner.post('/api/people').send({ ...base, roles: ['DONO'] })).status).toBe(400);
    expect((await owner.post('/api/people').send({ ...base, registration: '1002' })).status).toBe(409);
  });

  it('PPCP/RH/TI redefinem PIN provisório; a pessoa volta a ser avisada', async () => {
    const { db, app, owner } = await appFor();
    const matheus = await operatorId(db, 'Matheus');
    const reset = await owner.post(`/api/people/${matheus}/secret`).send({ pin: '8642' });
    expect(reset.status).toBe(200);
    expect(reset.body.must_change_secret).toBe(1);
    expect((await request(app).post('/api/auth/badge').send({ registration: '1002', pin: '8642' })).status).toBe(200);
    expect((await owner.post(`/api/people/${matheus}/secret`).send({})).status).toBe(400);
  });

  it('senha provisória curta é recusada; com e-mail a pessoa entra pelo escritório', async () => {
    const { db, app, owner } = await appFor();
    const caio = await operatorId(db, 'Caio');
    expect((await owner.post(`/api/people/${caio}/secret`).send({ password: 'curta' })).status).toBe(400);
    const person = (await owner.get('/api/people')).body.find((p: { id: number }) => p.id === caio);
    await owner.put(`/api/people/${caio}`).send({
      registration: person.registration, name: person.name, shift: null, processId: null, sectorId: person.sector_id,
      email: 'caio@empresa.dev', roles: person.roles, active: true,
    });
    await owner.post(`/api/people/${caio}/secret`).send({ password: 'provisoria-1' });
    const login = await request(app).post('/api/auth/office').send({ email: 'CAIO@empresa.dev', password: 'provisoria-1' });
    expect(login.status).toBe(200);
    expect(login.body).toMatchObject({ method: 'office', mustChange: true });
  });
});

describe('setores, líderes e avaliações', () => {
  it('um banco novo (sem dados de exemplo) já tem setores para escolher no cadastro', async () => {
    const db = await emptyDb();
    const sectors = (await listSectors(db)).map((s) => s.name);
    expect(sectors).toEqual(expect.arrayContaining(['Produção', 'Logística', 'PPCP', 'Administrativo']));
  });

  it('a pessoa recebe o setor escolhido no cadastro', async () => {
    const { db, owner } = await appFor();
    const compras = await sectorId(db, 'Compras');
    const caio = await operatorId(db, 'Caio');
    const person = (await owner.get('/api/people')).body.find((p: { id: number }) => p.id === caio);
    const saved = await owner.put(`/api/people/${caio}`).send({
      registration: person.registration, name: person.name, shift: null, processId: null, sectorId: compras,
      email: null, roles: person.roles, active: true,
    });
    expect(saved.body).toMatchObject({ sector_id: compras, sector_name: 'Compras' });
  });

  it('o líder precisa ser do setor e só avalia e vê o próprio setor', async () => {
    const { db, app, owner } = await appFor();
    const producao = await sectorId(db, 'Produção');
    const luan = await operatorId(db, 'Luan');
    const joao = await operatorId(db, 'João');
    expect((await owner.put(`/api/sectors/${producao}`).send({ name: 'Produção', leaderId: luan })).status).toBe(400);
    expect((await owner.put(`/api/sectors/${producao}`).send({ name: 'Produção', leaderId: joao })).status).toBe(200);

    const skills = (await owner.get('/api/skills')).body as Array<{ id: number }>;
    const leader = await badgeAgent(app, '1003');
    expect((await leader.get('/api/auth/me')).body.ledSectorId).toBe(producao);

    const maria = await operatorId(db, 'Maria');
    const scored = await leader.put(`/api/people/${maria}/scores`).send({ scores: [{ skillId: skills[0]?.id, score: 8 }] });
    expect(scored.status).toBe(200);
    expect(scored.body.people.every((p: { sector_id: number }) => p.sector_id === producao)).toBe(true);
    expect((await leader.put(`/api/people/${luan}/scores`).send({ scores: [{ skillId: skills[0]?.id, score: 5 }] })).status).toBe(403);
    expect((await leader.put(`/api/people/${maria}/scores`).send({ scores: [{ skillId: skills[0]?.id, score: 11 }] })).status).toBe(400);

    const noLeader = await badgeAgent(app, '1002');
    expect((await noLeader.get('/api/evaluations')).status).toBe(403);
    const all = (await owner.get('/api/evaluations')).body;
    expect(all.sectors.length).toBeGreaterThan(1);
    expect(all.people.find((p: { id: number }) => p.id === maria).scores[skills[0]?.id ?? 0]).toBe(8);
  });

  it('observações de comportamento: só avaliadores escrevem; cada um vê só a própria avaliação', async () => {
    const { db, app, owner } = await appFor();
    const producao = await sectorId(db, 'Produção');
    const joao = await operatorId(db, 'João');
    const maria = await operatorId(db, 'Maria');
    const luan = await operatorId(db, 'Luan');
    await owner.put(`/api/sectors/${producao}`).send({ name: 'Produção', leaderId: joao });
    const skills = (await owner.get('/api/skills')).body as Array<{ id: number }>;
    const leader = await badgeAgent(app, '1003');

    // Leader writes about someone in the sector, never about himself.
    expect((await leader.post(`/api/people/${maria}/notes`).send({ note: 'Organizada e pontual.' })).status).toBe(201);
    expect((await leader.put(`/api/people/${maria}/scores`).send({ scores: [{ skillId: skills[0]?.id, score: 9 }] })).status).toBe(200);
    expect((await leader.post(`/api/people/${joao}/notes`).send({ note: 'Eu mesmo.' })).status).toBe(403);
    expect((await leader.put(`/api/people/${joao}/scores`).send({ scores: [{ skillId: skills[0]?.id, score: 10 }] })).status).toBe(403);
    expect((await leader.post(`/api/people/${maria}/notes`).send({ note: '   ' })).status).toBe(400);

    // Maria sees only her own scores and notes, read-only.
    const mariaAgent = await badgeAgent(app, '1005');
    const own = (await mariaAgent.get('/api/evaluations/me')).body;
    expect(own.person.id).toBe(maria);
    expect(own.person.scores[skills[0]?.id ?? 0]).toBe(9);
    expect(own.notes.map((n: { note: string }) => n.note)).toEqual(['Organizada e pontual.']);
    expect(own.notes[0].author_name).toBe('João');
    expect((await mariaAgent.get(`/api/people/${maria}/notes`)).status).toBe(200);
    expect((await mariaAgent.get(`/api/people/${luan}/notes`)).status).toBe(403);
    expect((await mariaAgent.post(`/api/people/${luan}/notes`).send({ note: 'x' })).status).toBe(403);
    expect((await mariaAgent.get('/api/evaluations')).status).toBe(403);
    const noteId = own.notes[0].id as number;
    expect((await mariaAgent.delete(`/api/behavior-notes/${noteId}`)).status).toBe(403);

    // The leader removes it; the owner (master) can write about anyone.
    expect((await leader.delete(`/api/behavior-notes/${noteId}`)).body).toEqual([]);
    expect((await owner.post(`/api/people/${luan}/notes`).send({ note: 'Ótimo na separação.' })).status).toBe(201);
  });

  it('cadastra e remove habilidades', async () => {
    const { owner } = await appFor();
    const added = await owner.post('/api/skills').send({ name: 'Liderança' });
    expect(added.status).toBe(201);
    const skill = added.body.find((s: { name: string }) => s.name === 'Liderança');
    const after = await owner.delete(`/api/skills/${skill.id}`);
    expect(after.body.some((s: { name: string }) => s.name === 'Liderança')).toBe(false);
  });
});

async function dashv2Workbook(): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const people = wb.addWorksheet('Funcionarios');
  people.addRow(['ID', 'Nome', 'Crachá', 'SetorID', 'Área', 'Solda TIG']);
  people.addRow(['1', 'Joana Lima', '7001', 'S1', 9, 7]);
  people.addRow(['2', 'Mauro Dias', '7002', 'S1', 6, 'x']);
  people.addRow(['3', 'Sem Crachá', '', 'S2', 5, '']);
  people.addRow(['4', 'Matheus', '1002', 'S1', 4, 4]);
  const sectors = wb.addWorksheet('Setores');
  sectors.addRow(['ID', 'Nome', 'LiderID']);
  sectors.addRow(['S1', 'Caldeiraria', '1']);
  sectors.addRow(['S2', 'Produção', '']);
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

describe('importação do dashboard de colaboradores (dashv2)', () => {
  it('a prévia não grava nada; a importação cria, atualiza, define líder e notas', async () => {
    const { db, owner } = await appFor();
    const file = await dashv2Workbook();
    const preview = await owner.post('/api/people/import').send({ file, dryRun: true });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ sectors: 1, skills: 1, created: 3, updated: 1 });
    expect(preview.body.warnings.length).toBe(2);
    expect(await one(db, "SELECT id FROM mrp.operators WHERE registration = '7001'")).toBeUndefined();

    const done = await owner.post('/api/people/import').send({ file });
    expect(done.body).toEqual(preview.body);
    const sector = await one<{ leader: string }>(db, "SELECT o.name AS leader FROM mrp.sectors s JOIN mrp.operators o ON o.id = s.leader_id WHERE s.name = 'Caldeiraria'");
    expect(sector?.leader).toBe('Joana Lima');
    expect(await one(db, "SELECT id FROM mrp.operators WHERE registration = 'IMP-3'")).toBeDefined();
  });

  it('recusa arquivo que não é planilha e quem não gerencia pessoas', async () => {
    const { app, owner } = await appFor();
    expect((await owner.post('/api/people/import').send({ file: Buffer.from('nada').toString('base64') })).status).toBe(400);
    const producao = await badgeAgent(app, '1002');
    expect((await producao.post('/api/people/import').send({ file: 'eA==' })).status).toBe(403);
  });
});

describe('cálculo das avaliações', () => {
  const person = (id: number, sector: number, scores: Record<number, number>): EvalPerson => ({ id, name: `P${id}`, registration: `${id}`, sector_id: sector, scores });

  it('médias ignoram notas em branco e o time do líder exclui o próprio líder', () => {
    const people = [person(1, 1, { 1: 10, 2: 8 }), person(2, 1, { 1: 6 }), person(3, 1, {}), person(4, 2, { 1: 2 })];
    const sector = { id: 1, name: 'A', leader_id: 1 };
    expect(mean([])).toBeNull();
    expect(personAverage(people[0] as EvalPerson, [1, 2])).toBe(9);
    expect(groupScore(people.slice(0, 3), [1, 2])).toMatchObject({ members: 3, bySkill: { 1: 8, 2: 8 }, average: 7.5 });
    expect(teamScore(sector, people, [1, 2])).toMatchObject({ members: 2, average: 6 });
    expect(ledSector({ id: 1 }, [sector])).toBe(sector);
    expect(ledSector({ id: 2 }, [sector])).toBeNull();
  });
});
