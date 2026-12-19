import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { one, run, todayStamp } from '../server/domain/common.ts';
import type { PushMessage, PushService, PushSubscriptionInput } from '../server/domain/push.ts';
import { runTaskJobs } from '../server/domain/task-jobs.ts';
import { addDaysIso, describeRepeat, repeatAfter, repeatOnOrAfter } from '../server/domain/tasks-types.ts';
import { badgeAgent, operatorId, seededDb, TEST_SECRET } from './helpers.ts';

/*
 * Tasks, phase 2: templates, repetition, start date, phone alerts and the morning summary.
 * Seeded: Paula (9001) PPCP; Matheus (1002) and João (1003) in Produção; Luan (1001) in Logística.
 */

function fakePush() {
  const sent: Array<{ endpoint: string; message: PushMessage }> = [];
  const service: PushService = {
    publicKey: 'chave-de-teste',
    send: async (subscription: PushSubscriptionInput, message: PushMessage) => { sent.push({ endpoint: subscription.endpoint, message }); return 201; },
  };
  return { sent, service };
}

const setup = async () => {
  const push = fakePush();
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET, push: push.service });
  const ids = { matheus: await operatorId(db, 'Matheus'), joao: await operatorId(db, 'João'), luan: await operatorId(db, 'Luan') };
  const sector = async (name: string) => (await db.query<{ id: number }>('SELECT id FROM mrp.sectors WHERE name = ?', [name]))[0]!.id;
  return {
    db, ids, sector, push,
    paula: await badgeAgent(app, '9001'), matheus: await badgeAgent(app, '1002'), joao: await badgeAgent(app, '1003'), luan: await badgeAgent(app, '1001'),
  };
};

const subscribe = (agent: Awaited<ReturnType<typeof setup>>['paula'], endpoint: string) =>
  agent.post('/api/push/subscribe').send({ endpoint, keys: { p256dh: 'p', auth: 'a' } }).expect(201);

const template = { priority: 2, visibility: 'PUBLICA' as const, assigneeIds: [] as number[], items: [] as string[], repeat: 'NAO' as const };
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
/** A moment in the factory's day (São Paulo, UTC−3). */
const at = (date: string, hour: number) => new Date(`${date}T${String(hour + 3).padStart(2, '0')}:00:00Z`);

describe('regras de repetição', () => {
  it('semanal nos dias marcados; mensal no dia (ou no último dia do mês)', () => {
    const weekly = { repeat: 'SEMANAL' as const, weekdays: [1, 4], monthDay: null };
    expect(repeatOnOrAfter(weekly, '2026-12-19')).toBe('2026-12-21'); // sábado → segunda
    expect(repeatAfter(weekly, '2026-12-21')).toBe('2026-12-24'); // → quinta
    const monthly = { repeat: 'MENSAL' as const, weekdays: [], monthDay: 31 };
    expect(repeatOnOrAfter(monthly, '2027-02-01')).toBe('2027-02-28');
    expect(repeatAfter(monthly, '2027-02-28')).toBe('2027-03-31');
    expect(repeatOnOrAfter({ repeat: 'NAO', weekdays: [], monthDay: null }, '2027-01-01')).toBeNull();
    expect(describeRepeat({ repeat: 'SEMANAL', weekdays: [1, 2, 3, 4, 5], monthDay: null })).toBe('Todo dia útil');
    expect(describeRepeat(weekly)).toBe('Toda seg e qui');
    expect(describeRepeat({ repeat: 'MENSAL', weekdays: [], monthDay: 10 })).toBe('Todo dia 10 do mês');
  });
});

describe('modelos', () => {
  it('quem cria, validação e "criar agora" com pessoas, subtarefas e prazo', async () => {
    const s = await setup();
    await s.joao.post('/api/task-templates').send({ ...template, title: 'x' }).expect(403);
    await s.paula.post('/api/task-templates').send({ ...template, title: 'x', repeat: 'SEMANAL', weekdays: [] }).expect(400);
    await s.paula.post('/api/task-templates').send({ ...template, title: 'x', repeat: 'MENSAL' }).expect(400);

    const created = (await s.paula.post('/api/task-templates').send({
      ...template, title: 'Conferir extintores', dueDays: 2, assigneeIds: [s.ids.joao], items: ['Validade', 'Lacre'],
    }).expect(201)).body;
    expect(created).toMatchObject({ title: 'Conferir extintores', repeat: 'NAO', next_run: null, items: ['Validade', 'Lacre'], can_manage: true });

    const task = (await s.paula.post(`/api/task-templates/${created.id}/run`).expect(201)).body;
    expect(task).toMatchObject({ title: 'Conferir extintores', template_id: created.id, template_title: 'Conferir extintores', due_date: addDaysIso(todayStamp(), 2) });
    expect(task.items.map((i: { body: string }) => i.body)).toEqual(['Validade', 'Lacre']);
    expect(task.assignees.map((a: { id: number }) => a.id)).toEqual([s.ids.joao]);

    const listed = (await s.paula.get('/api/task-templates').expect(200)).body;
    expect(listed[0]).toMatchObject({ tasks_created: 1, last_task: { id: task.id, status: 'A_FAZER' } });
    expect((await s.joao.get('/api/task-templates').expect(200)).body).toEqual([]);
    await s.joao.get(`/api/task-templates/${created.id}`).expect(404);

    // The task stays when the template goes.
    await s.paula.delete(`/api/task-templates/${created.id}`).expect(204);
    expect((await s.paula.get(`/api/tasks/${task.id}`).expect(200)).body.template_id).toBeNull();
  });

  it('líder: modelo só do próprio setor e com gente do setor; não mexe no modelo da diretoria de outro setor', async () => {
    const s = await setup();
    await run(s.db, "UPDATE mrp.sectors SET leader_id = ? WHERE name = 'Produção'", s.ids.matheus);
    const mine = (await s.matheus.post('/api/task-templates').send({ ...template, title: 'Limpeza', assigneeIds: [s.ids.joao] }).expect(201)).body;
    expect(mine.sector_id).toBe(await s.sector('Produção'));
    await s.matheus.post('/api/task-templates').send({ ...template, title: 'x', assigneeIds: [s.ids.luan] }).expect(400);
    const other = (await s.paula.post('/api/task-templates').send({ ...template, title: 'Inventário', sectorId: await s.sector('Logística') }).expect(201)).body;
    await s.matheus.get(`/api/task-templates/${other.id}`).expect(404);
    await s.matheus.put(`/api/task-templates/${mine.id}`).send({ ...template, title: 'Limpeza geral', assigneeIds: [s.ids.joao] }).expect(200);
  });
});

describe('repetição', () => {
  it('cria a tarefa na data, uma só vez; não acumula enquanto a anterior está aberta', async () => {
    const s = await setup();
    const today = todayStamp();
    const tpl = (await s.paula.post('/api/task-templates').send({
      ...template, title: 'Ronda de 5S', repeat: 'SEMANAL', weekdays: ALL_DAYS, dueDays: 0, assigneeIds: [s.ids.joao], items: ['Bancadas'],
    }).expect(201)).body;
    // Saving it created today's task already; the routine does not repeat it.
    expect(tpl.next_run).toBe(addDaysIso(today, 1));
    expect(tpl.last_task).toMatchObject({ status: 'A_FAZER' });
    expect((await runTaskJobs(s.db, s.push.service, at(today, 9))).created).toBe(0);
    const first = (await s.joao.get('/api/tasks?mine=1').expect(200)).body;
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ title: 'Ronda de 5S', start_date: today, due_date: today, template_id: tpl.id });
    const detail = (await s.joao.get(`/api/tasks/${first[0].id}`).expect(200)).body;
    expect(detail.events[0].message).toContain('repetição do modelo "Ronda de 5S" (todo dia)');

    // Still open tomorrow: no second task, but the date moves on.
    const tomorrow = addDaysIso(today, 1);
    expect((await runTaskJobs(s.db, s.push.service, at(tomorrow, 8))).created).toBe(0);
    expect((await one<{ next_run: string }>(s.db, 'SELECT next_run FROM mrp.task_templates WHERE id = ?', tpl.id))?.next_run).toBe(addDaysIso(today, 2));

    await s.joao.put(`/api/tasks/${first[0].id}/status`).send({ status: 'FEITA' }).expect(200);
    expect((await runTaskJobs(s.db, s.push.service, at(addDaysIso(today, 2), 8))).created).toBe(1);

    // Paused: nothing.
    await s.paula.put(`/api/task-templates/${tpl.id}`).send({ ...template, title: 'Ronda de 5S', repeat: 'SEMANAL', weekdays: ALL_DAYS, paused: true }).expect(200);
    await run(s.db, "UPDATE mrp.tasks SET status = 'FEITA' WHERE template_id = ?", tpl.id);
    expect((await runTaskJobs(s.db, s.push.service, at(addDaysIso(today, 9), 8))).created).toBe(0);
  });
});

describe('início e prazo', () => {
  it('recusa início depois do prazo e guarda o início', async () => {
    const s = await setup();
    const base = { priority: 2, visibility: 'PUBLICA', assigneeIds: [] };
    await s.paula.post('/api/tasks').send({ ...base, title: 'x', startDate: '2027-01-10', dueDate: '2027-01-05' }).expect(400);
    const task = (await s.paula.post('/api/tasks').send({ ...base, title: 'Pintura', startDate: '2027-01-05', dueDate: '2027-01-10' }).expect(201)).body;
    expect(task.start_date).toBe('2027-01-05');
    const edited = (await s.paula.put(`/api/tasks/${task.id}`).send({ ...base, title: 'Pintura', startDate: '2027-01-06', dueDate: '2027-01-10' }).expect(200)).body;
    expect(edited.events.at(-1).message).toContain('início');
  });
});

describe('avisos no celular', () => {
  it('atribuição, comentário e mudança de situação avisam quem está envolvido, nunca quem fez', async () => {
    const s = await setup();
    await subscribe(s.joao, 'https://push.example/joao');
    await subscribe(s.paula, 'https://push.example/paula');
    const to = (endpoint: string) => s.push.sent.filter((m) => m.endpoint === endpoint).map((m) => m.message.title);

    const task = (await s.paula.post('/api/tasks').send({ priority: 2, visibility: 'PUBLICA', assigneeIds: [s.ids.joao], title: 'Trocar lâmpada' }).expect(201)).body;
    expect(to('https://push.example/joao')).toEqual(['Paula te passou uma tarefa']);
    expect(to('https://push.example/paula')).toEqual([]);
    expect(s.push.sent[0]!.message).toMatchObject({ url: `/tarefas/${task.id}`, body: expect.stringContaining('Trocar lâmpada') });

    await s.joao.post(`/api/tasks/${task.id}/comments`).send({ message: 'Falta escada' }).expect(201);
    expect(to('https://push.example/paula')).toEqual([`João comentou em ${task.code}`]);
    await s.joao.put(`/api/tasks/${task.id}/status`).send({ status: 'AGUARDANDO', note: 'escada' }).expect(200);
    expect(to('https://push.example/paula').at(-1)).toBe(`${task.code}: A fazer → Aguardando`);
    expect(to('https://push.example/joao')).toHaveLength(1);

    // Editing without adding anybody does not alert again.
    await s.paula.put(`/api/tasks/${task.id}`).send({ priority: 1, visibility: 'PUBLICA', assigneeIds: [s.ids.joao], title: 'Trocar lâmpada' }).expect(200);
    expect(to('https://push.example/joao')).toHaveLength(1);
  });

  it('resumo da manhã: só a partir das 7h, uma vez por dia, só para quem tem algo vencendo', async () => {
    const s = await setup();
    const today = todayStamp();
    await subscribe(s.joao, 'https://push.example/joao');
    await subscribe(s.luan, 'https://push.example/luan');
    const base = { priority: 2, visibility: 'PUBLICA', assigneeIds: [s.ids.joao] };
    await s.paula.post('/api/tasks').send({ ...base, title: 'Atrasada', dueDate: addDaysIso(today, -2) }).expect(201);
    await s.paula.post('/api/tasks').send({ ...base, title: 'De hoje', dueDate: today }).expect(201);
    await s.paula.post('/api/tasks').send({ ...base, title: 'Semana que vem', dueDate: addDaysIso(today, 7) }).expect(201);
    s.push.sent.length = 0;

    expect((await runTaskJobs(s.db, s.push.service, at(today, 6))).digests).toBe(0);
    expect((await runTaskJobs(s.db, s.push.service, at(today, 7))).digests).toBe(1);
    expect((await runTaskJobs(s.db, s.push.service, at(today, 15))).digests).toBe(0);
    expect(s.push.sent).toHaveLength(1);
    expect(s.push.sent[0]).toMatchObject({
      endpoint: 'https://push.example/joao',
      message: { title: 'Suas tarefas: 1 atrasada e 1 para hoje', body: 'Atrasada · De hoje', url: '/tarefas/minhas' },
    });
  });
});
