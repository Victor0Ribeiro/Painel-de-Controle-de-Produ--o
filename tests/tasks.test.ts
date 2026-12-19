import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { run } from '../server/domain/common.ts';
import { badgeAgent, operatorId, seededDb, TEST_SECRET } from './helpers.ts';

/*
 * Seeded: Paula (9001) PPCP; Matheus (1002) and João (1003) in Produção; Luan (1001) in Logística;
 * Renan (9005) in Recebimento. Matheus becomes the leader of Produção where a test needs a leader.
 */
const setup = async () => {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  const ids = {
    matheus: await operatorId(db, 'Matheus'), joao: await operatorId(db, 'João'),
    luan: await operatorId(db, 'Luan'), renan: await operatorId(db, 'Renan'), paula: await operatorId(db, 'Paula'),
  };
  const makeLeader = () => run(db, "UPDATE mrp.sectors SET leader_id = ? WHERE name = 'Produção'", ids.matheus);
  const sector = async (name: string) => (await db.query<{ id: number }>('SELECT id FROM mrp.sectors WHERE name = ?', [name]))[0]!.id;
  return {
    db, ids, makeLeader, sector,
    paula: await badgeAgent(app, '9001'), matheus: await badgeAgent(app, '1002'), joao: await badgeAgent(app, '1003'),
    luan: await badgeAgent(app, '1001'), renan: await badgeAgent(app, '9005'),
  };
};

const base = { priority: 2, visibility: 'PUBLICA' as const, assigneeIds: [] as number[] };

describe('tarefas: quem cria', () => {
  it('só PPCP/TI e líderes criam; o líder só no próprio setor e com gente do setor', async () => {
    const s = await setup();
    const producao = await s.sector('Produção');
    await s.matheus.post('/api/tasks').send({ ...base, title: 'Limpar a bancada' }).expect(403);
    expect((await s.matheus.get('/api/tasks/meta').expect(200)).body.canCreate).toBe(false);

    await s.makeLeader();
    const meta = (await s.matheus.get('/api/tasks/meta').expect(200)).body;
    expect(meta.canCreate).toBe(true);
    expect(meta.sectors.map((x: { id: number }) => x.id)).toEqual([producao]);
    expect(meta.people.map((p: { id: number }) => p.id)).toContain(s.ids.joao);
    expect(meta.people.map((p: { id: number }) => p.id)).not.toContain(s.ids.luan);

    const created = (await s.matheus.post('/api/tasks').send({ ...base, title: 'Limpar a bancada', assigneeIds: [s.ids.joao] }).expect(201)).body;
    expect(created).toMatchObject({ title: 'Limpar a bancada', sector_id: producao, status: 'A_FAZER', code: expect.stringMatching(/^TF-\d{6}$/) });
    await s.matheus.post('/api/tasks').send({ ...base, title: 'Fora do setor', assigneeIds: [s.ids.luan] }).expect(400);
    await s.matheus.post('/api/tasks').send({ ...base, title: 'Outro setor', sectorId: await s.sector('Logística') }).expect(403);

    // PPCP: any sector, anyone.
    await s.paula.post('/api/tasks').send({ ...base, title: 'Inventário', sectorId: await s.sector('Logística'), assigneeIds: [s.ids.luan, s.ids.joao] }).expect(201);
  });

  it('recusa visibilidade de time sem setor, prazo inválido e endereço externo', async () => {
    const s = await setup();
    await s.paula.post('/api/tasks').send({ ...base, title: 'x', visibility: 'TIME' }).expect(400);
    await s.paula.post('/api/tasks').send({ ...base, title: 'x', dueDate: '19/12/2026' }).expect(400);
    await s.paula.post('/api/tasks').send({ ...base, title: 'x', linkPath: 'https://site-estranho.com' }).expect(400);
    await s.paula.post('/api/tasks').send({ ...base, title: '  ' }).expect(400);
  });
});

describe('tarefas: quem vê', () => {
  it('pública: todos; time: o setor e a diretoria; só atribuídos: quem criou e os atribuídos', async () => {
    const s = await setup();
    const producao = await s.sector('Produção');
    const pub = (await s.paula.post('/api/tasks').send({ ...base, title: 'Pública' }).expect(201)).body;
    const team = (await s.paula.post('/api/tasks').send({ ...base, title: 'Do time', visibility: 'TIME', sectorId: producao }).expect(201)).body;
    const priv = (await s.paula.post('/api/tasks').send({ ...base, title: 'Só do Luan', visibility: 'ATRIBUIDOS', assigneeIds: [s.ids.luan] }).expect(201)).body;

    const titles = async (agent: typeof s.paula) => (await agent.get('/api/tasks').expect(200)).body.map((t: { title: string }) => t.title).sort();
    expect(await titles(s.paula)).toEqual(['Do time', 'Pública', 'Só do Luan']);
    expect(await titles(s.joao)).toEqual(['Do time', 'Pública']);
    expect(await titles(s.luan)).toEqual(['Pública', 'Só do Luan']);
    expect(await titles(s.renan)).toEqual(['Pública']);

    await s.renan.get(`/api/tasks/${pub.id}`).expect(200);
    await s.renan.get(`/api/tasks/${team.id}`).expect(404);
    await s.joao.get(`/api/tasks/${priv.id}`).expect(404);
    await s.renan.post(`/api/tasks/${priv.id}/comments`).send({ message: 'intruso' }).expect(404);
  });
});

describe('tarefas: trabalho', () => {
  it('o atribuído muda a situação, marca subtarefas e comenta; não edita nem apaga', async () => {
    const s = await setup();
    const task = (await s.paula.post('/api/tasks').send({
      ...base, title: 'Revisar estrutura', assigneeIds: [s.ids.joao], items: ['Medir', 'Soldar reforço', 'Pintar'],
    }).expect(201)).body;
    expect(task.items).toHaveLength(3);
    expect(task.permissions).toEqual({ manage: true, work: true });

    const asJoao = (await s.joao.get(`/api/tasks/${task.id}`).expect(200)).body;
    expect(asJoao.permissions).toEqual({ manage: false, work: true });
    await s.joao.put(`/api/tasks/${task.id}/status`).send({ status: 'FAZENDO' }).expect(200);
    await s.joao.put(`/api/tasks/${task.id}/items/${task.items[0].id}`).send({ done: true }).expect(200);
    await s.joao.post(`/api/tasks/${task.id}/items`).send({ body: 'Conferir medida' }).expect(201);
    await s.joao.post(`/api/tasks/${task.id}/comments`).send({ message: 'Faltou eletrodo' }).expect(201);
    await s.joao.put(`/api/tasks/${task.id}/status`).send({ status: 'AGUARDANDO', note: 'Eletrodo' }).expect(200);
    await s.joao.put(`/api/tasks/${task.id}`).send({ ...base, title: 'Mudei', assigneeIds: [s.ids.joao] }).expect(403);
    await s.joao.delete(`/api/tasks/${task.id}`).expect(403);

    // Someone who only sees it (public) comments, but does not work on it.
    await s.renan.put(`/api/tasks/${task.id}/status`).send({ status: 'FEITA' }).expect(403);
    await s.renan.put(`/api/tasks/${task.id}/items/${task.items[1].id}`).send({ done: true }).expect(403);
    await s.renan.post(`/api/tasks/${task.id}/comments`).send({ message: 'Posso ajudar' }).expect(201);

    const list = (await s.joao.get('/api/tasks?mine=1').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: 'AGUARDANDO', items_total: 4, items_done: 1, assignees: [{ id: s.ids.joao, name: 'João' }] });

    const detail = (await s.paula.get(`/api/tasks/${task.id}`).expect(200)).body;
    const kinds = detail.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['CRIADA', 'STATUS', 'SUBTAREFA', 'COMENTARIO']));
    expect(detail.events.find((e: { kind: string; message: string }) => e.kind === 'STATUS' && e.message.includes('Aguardando'))).toMatchObject({ operator_name: 'João' });
    expect((await s.joao.get('/api/tasks/mine/count').expect(200)).body).toEqual({ open: 1 });

    await s.paula.put(`/api/tasks/${task.id}/status`).send({ status: 'FEITA' }).expect(200);
    expect((await s.paula.get(`/api/tasks/${task.id}`).expect(200)).body.done_at).not.toBeNull();
    expect((await s.joao.get('/api/tasks/mine/count').expect(200)).body).toEqual({ open: 0 });
    await s.paula.delete(`/api/tasks/${task.id}`).expect(204);
    await s.paula.get(`/api/tasks/${task.id}`).expect(404);
  });

  it('quem cria edita: título, prazo, pessoas; a troca de pessoas entra no histórico', async () => {
    const s = await setup();
    const task = (await s.paula.post('/api/tasks').send({ ...base, title: 'Organizar almox', assigneeIds: [s.ids.luan] }).expect(201)).body;
    const edited = (await s.paula.put(`/api/tasks/${task.id}`).send({ ...base, title: 'Organizar almoxarifado', dueDate: '2027-01-15', assigneeIds: [s.ids.joao] }).expect(200)).body;
    expect(edited).toMatchObject({ title: 'Organizar almoxarifado', due_date: '2027-01-15', assignees: [{ id: s.ids.joao }] });
    expect(edited.events.some((e: { kind: string; message: string }) => e.kind === 'ATRIBUIDA' && e.message.includes('João'))).toBe(true);
  });
});

describe('tarefas: escopos', () => {
  it('agrupa tarefas, mostra o progresso e o líder só cria no próprio setor', async () => {
    const s = await setup();
    const scope = (await s.paula.post('/api/task-scopes').send({ title: 'Inventário anual', description: 'Contagem geral' }).expect(201)).body;
    const a = (await s.paula.post('/api/tasks').send({ ...base, title: 'Contar A', scopeId: scope.id, items: ['1', '2'] }).expect(201)).body;
    await s.paula.post('/api/tasks').send({ ...base, title: 'Contar B', scopeId: scope.id }).expect(201);
    await s.paula.put(`/api/tasks/${a.id}/items/${a.items[0].id}`).send({ done: true }).expect(200);

    const scopes = (await s.paula.get('/api/task-scopes').expect(200)).body;
    expect(scopes[0]).toMatchObject({ title: 'Inventário anual', tasks_total: 2, tasks_done: 0, progress: 25 });
    const detail = (await s.renan.get(`/api/task-scopes/${scope.id}`).expect(200)).body;
    expect(detail.tasks.map((t: { title: string }) => t.title).sort()).toEqual(['Contar A', 'Contar B']);
    expect((await s.paula.get(`/api/tasks?scope=${scope.id}`).expect(200)).body).toHaveLength(2);

    await s.matheus.post('/api/task-scopes').send({ title: 'Meu escopo' }).expect(403);
    await s.makeLeader();
    const led = (await s.matheus.post('/api/task-scopes').send({ title: 'Meu escopo' }).expect(201)).body;
    expect(led.sector_id).toBe(await s.sector('Produção'));
    await s.joao.put(`/api/task-scopes/${scope.id}`).send({ title: 'x' }).expect(403);
    await s.paula.put(`/api/task-scopes/${scope.id}`).send({ title: 'Inventário 2027', closed: true }).expect(200);
  });
});
