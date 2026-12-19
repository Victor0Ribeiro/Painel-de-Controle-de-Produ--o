import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { one, run, todayStamp } from '../server/domain/common.ts';
import { pickAll } from '../server/domain/execution.ts';
import { addDays } from '../server/domain/maintenance-plans.ts';
import { overlapHours, workingDays } from '../server/domain/oee.ts';
import { createOrder, getOrder } from '../server/domain/orders.ts';
import type { PushMessage, PushService, PushSubscriptionInput } from '../server/domain/push.ts';
import { LocalStorage } from '../server/storage.ts';
import { badgeAgent, itemId, seededDb, TEST_SECRET } from './helpers.ts';

type Agent = ReturnType<typeof request.agent>;

/** Seeded people: Matheus (1002) is Produção, Marcos (9004) is Manutenção, Paula (9001) is PPCP. */
const PRODUCTION = '1002';
const MAINTENANCE = '9004';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** Records what would go to the phones; `status` is what the push service answers. */
function fakePush(status = 201) {
  const sent: Array<{ endpoint: string; message: PushMessage }> = [];
  const service: PushService = {
    publicKey: 'chave-publica-de-teste',
    send: async (subscription: PushSubscriptionInput, message: PushMessage) => {
      sent.push({ endpoint: subscription.endpoint, message });
      return status;
    },
  };
  return { sent, service };
}

const setup = async (push?: PushService) => {
  const db = await seededDb();
  const storage = new LocalStorage(await mkdtemp(join(tmpdir(), 'mrp-maint2-')), TEST_SECRET);
  const app = createApp(db, { sessionSecret: TEST_SECRET, storage, push });
  const machineId = async (code: string) => (await one<{ id: number }>(db, 'SELECT id FROM mrp.machines WHERE code = ?', code))?.id ?? 0;
  return {
    db, app, machineId,
    laser: await machineId('MAQ-001'),
    operator: await badgeAgent(app, PRODUCTION),
    tech: await badgeAgent(app, MAINTENANCE),
    ppcp: await badgeAgent(app, '9001'),
  };
};

const plan = (machineId: number, extra: Record<string, unknown> = {}) => ({
  machineId, title: 'Lubrificação semanal', type: 'PREVENTIVA', intervalDays: 7, leadDays: 2, priority: 3,
  nextDue: addDays(todayStamp(), 1), notes: null, active: true, items: ['Lubrificar guias', 'Conferir nível de óleo'], ...extra,
});

async function uploadPhoto(api: Agent, id: number) {
  const slot = await api.post(`/api/maintenance/${id}/photos/upload`).send({ contentType: 'image/jpeg', size: JPEG.length, stage: 'ENCERRAMENTO' });
  await api.put(slot.body.upload.url).set('Content-Type', 'image/jpeg').send(JPEG);
  return api.post(`/api/maintenance/${id}/photos`).send({ path: slot.body.path, fileName: 'foto.jpg', stage: 'ENCERRAMENTO' });
}

const closing = (workerId: number) => ({
  solution: 'Feito conforme o plano', confirmedCause: 'OUTRO', workStart: `${todayStamp()} 00:00`, workEnd: `${todayStamp()} 00:30`,
  workers: [{ operatorId: workerId, hours: 0.5 }], resources: [],
});

describe('preventiva programada e checklist', () => {
  it('abre o chamado sozinho na antecedência, uma vez só, com o checklist do plano', async () => {
    const { tech, laser } = await setup();
    const created = await tech.post('/api/maintenance-plans').send(plan(laser));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ items: ['Lubrificar guias', 'Conferir nível de óleo'], open_order_number: 'OM-000001' });
    const list = (await tech.get('/api/maintenance')).body as Array<{ plan_id: number; type: string; due_date: string }>;
    expect(list.filter((o) => o.plan_id === created.body.id)).toHaveLength(1);
    expect(list[0]).toMatchObject({ type: 'PREVENTIVA', due_date: addDays(todayStamp(), 1) });
    const detail = (await tech.get(`/api/maintenance/${created.body.open_order_id}`)).body;
    expect(detail.plan_title).toBe('Lubrificação semanal');
    expect(detail.checklist.map((c: { label: string; result: null }) => [c.label, c.result])).toEqual([['Lubrificar guias', null], ['Conferir nível de óleo', null]]);
  });

  it('não abre antes da antecedência e recusa antecedência maior que o intervalo', async () => {
    const { tech, laser } = await setup();
    const later = await tech.post('/api/maintenance-plans').send(plan(laser, { nextDue: addDays(todayStamp(), 10) }));
    expect(later.body.open_order_id).toBeNull();
    expect((await tech.post('/api/maintenance-plans').send(plan(laser, { leadDays: 7 }))).status).toBe(400);
  });

  it('encerrar exige o checklist respondido; depois agenda a próxima a partir de hoje', async () => {
    const { db, tech, operator, laser } = await setup();
    const planId = (await tech.post('/api/maintenance-plans').send(plan(laser))).body.id;
    const order = (await tech.get(`/api/maintenance-plans`)).body[0];
    const id = order.open_order_id as number;
    const [first, second] = (await tech.get(`/api/maintenance/${id}`)).body.checklist as Array<{ id: number }>;
    await uploadPhoto(tech, id);
    const marcos = (await one<{ id: number }>(db, "SELECT id FROM mrp.operators WHERE registration = '9004'"))!.id;
    const refused = await tech.post(`/api/maintenance/${id}/close`).send(closing(marcos));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/checklist/);
    expect((await operator.put(`/api/maintenance/${id}/checklist/${first!.id}`).send({ result: 'OK' })).status).toBe(403);
    expect((await tech.put(`/api/maintenance/${id}/checklist/${first!.id}`).send({ result: 'PROBLEMA' })).status).toBe(400);
    expect((await tech.put(`/api/maintenance/${id}/checklist/${first!.id}`).send({ result: 'PROBLEMA', note: 'Guia riscada' })).status).toBe(200);
    expect((await tech.put(`/api/maintenance/${id}/checklist/${second!.id}`).send({ result: 'OK' })).status).toBe(200);
    expect((await tech.post(`/api/maintenance/${id}/close`).send(closing(marcos))).status).toBe(200);
    const after = (await tech.get('/api/maintenance-plans')).body.find((p: { id: number }) => p.id === planId);
    expect(after).toMatchObject({ next_due: addDays(todayStamp(), 7), last_done_at: todayStamp(), open_order_id: null });
    expect((await tech.put(`/api/maintenance/${id}/checklist/${first!.id}`).send({ result: 'OK' })).status).toBe(409);
  });

  it('cancelar o chamado do plano pula esta vez sem marcar como feita', async () => {
    const { tech, laser } = await setup();
    const created = (await tech.post('/api/maintenance-plans').send(plan(laser))).body;
    await tech.post(`/api/maintenance/${created.open_order_id}/status`).send({ status: 'CANCELADO', note: 'Máquina em reforma' });
    const after = (await tech.get('/api/maintenance-plans')).body[0];
    expect(after).toMatchObject({ next_due: addDays(todayStamp(), 7), last_done_at: null, open_order_id: null });
  });

  it('só manutenção, PPCP e TI cuidam dos planos', async () => {
    const { operator, laser } = await setup();
    expect((await operator.get('/api/maintenance-plans')).status).toBe(403);
    expect((await operator.post('/api/maintenance-plans').send(plan(laser))).status).toBe(403);
  });
});

describe('custos, peças críticas e segurança', () => {
  it('quem só acompanha o chamado não vê custos', async () => {
    const { db, tech, operator, ppcp, laser } = await setup();
    const id = (await operator.post('/api/maintenance').send({
      machineId: laser, urgency: 'SEGUE_PRODUZINDO', type: 'CORRETIVA', reportedCause: 'DESGASTE', description: 'Ruído',
    })).body.id;
    await run(db, 'UPDATE mrp.maintenance_orders SET external_cost = 540, downtime_cost = 100 WHERE id = ?', id);
    expect((await operator.get(`/api/maintenance/${id}`)).body).toMatchObject({ costs_visible: false, external_cost: null, downtime_cost: null });
    expect((await tech.get(`/api/maintenance/${id}`)).body).toMatchObject({ costs_visible: true, external_cost: 540 });
    expect((await ppcp.get(`/api/maintenance/${id}`)).body.external_cost).toBe(540);
  });

  it('peças críticas da máquina: abaixo do mínimo aparecem nos indicadores', async () => {
    const { db, tech, operator, laser } = await setup();
    const part = await itemId(db, '000912');
    await run(db, 'UPDATE mrp.items SET stock = 2, safety_stock = 5 WHERE id = ?', part);
    expect((await operator.post(`/api/machines/${laser}/parts`).send({ itemId: part })).status).toBe(403);
    const parts = (await tech.post(`/api/machines/${laser}/parts`).send({ itemId: part, notes: 'Lente' })).body;
    expect(parts).toMatchObject([{ item_id: part, below_minimum: 1, notes: 'Lente' }]);
    expect((await operator.get(`/api/machines/${laser}`)).body.parts).toHaveLength(1);
    const report = (await tech.get(`/api/maintenance/report?from=${todayStamp()}&to=${todayStamp()}`)).body;
    expect(report.critical_parts).toMatchObject([{ item_id: part, machines: 'MAQ-001' }]);
    expect((await tech.delete(`/api/machines/${laser}/parts/${part}`)).body).toEqual([]);
  });

  it('recusa caminho de foto fora da pasta do chamado', async () => {
    const { tech, laser } = await setup();
    const id = (await tech.post('/api/maintenance').send({
      machineId: laser, urgency: 'SEGUE_PRODUZINDO', type: 'CORRETIVA', reportedCause: 'DESGASTE', description: 'Teste',
    })).body.id;
    const path = `maintenance/${id}/../../items/1/${randomUUID()}.jpg`;
    expect((await tech.post(`/api/maintenance/${id}/photos`).send({ path, fileName: 'x.jpg', stage: 'ABERTURA' })).status).toBe(400);
  });
});

describe('aviso no celular', () => {
  it('chamado que parou a produção avisa os celulares da manutenção; o resto não', async () => {
    const { sent, service } = fakePush();
    const { operator, tech, laser } = await setup(service);
    const subscription = { endpoint: 'https://push.example/abc', keys: { p256dh: 'chave', auth: 'segredo' } };
    // Anyone may turn alerts on (tasks use them too), but urgent tickets reach only the maintenance team.
    expect((await operator.post('/api/push/subscribe').send({ ...subscription, endpoint: 'https://push.example/operador' })).status).toBe(201);
    expect((await tech.get('/api/push/key')).body).toEqual({ publicKey: 'chave-publica-de-teste' });
    expect((await tech.post('/api/push/subscribe').send(subscription)).status).toBe(201);
    await operator.post('/api/maintenance').send({ machineId: laser, urgency: 'SEGUE_PRODUZINDO', type: 'CORRETIVA', reportedCause: 'DESGASTE', description: 'Ruído' });
    expect(sent).toHaveLength(0);
    await operator.post('/api/maintenance').send({ machineId: laser, urgency: 'PAROU_PRODUCAO', type: 'CORRETIVA', reportedCause: 'FALHA_ELETRICA', description: 'Não liga' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.endpoint).toBe('https://push.example/abc');
    expect(sent[0]!.message).toMatchObject({ title: 'OM-000002 — Parou a produção', url: expect.stringMatching(/^\/manutencao\/\d+$/) });
    expect(sent[0]!.message.body).toContain('MAQ-001');
  });

  it('esquece o celular que cancelou a inscrição (410)', async () => {
    const { service } = fakePush(410);
    const { db, operator, tech, laser } = await setup(service);
    await tech.post('/api/push/subscribe').send({ endpoint: 'https://push.example/velho', keys: { p256dh: 'a', auth: 'b' } });
    await operator.post('/api/maintenance').send({ machineId: laser, urgency: 'SEGURANCA', type: 'CORRETIVA', reportedCause: 'OUTRO', description: 'Fio exposto' });
    expect((await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM mrp.push_subscriptions'))?.n).toBe(0);
  });
});

describe('máquina parada bloqueia o posto, OEE e painel de TV', () => {
  it('a etapa no posto da máquina parada fica bloqueada na linha e na fila', async () => {
    const { db, operator, tech, machineId } = await setup();
    const triumph = await machineId('MAQ-002');
    const atTriumph = async () => ((await operator.get('/api/reports/board')).body as Array<{ workstation_name: string; machine_down: string | null; ready: number }>)
      .filter((t) => t.workstation_name === 'Triumph 2');
    expect((await atTriumph()).every((t) => t.machine_down === null)).toBe(true);
    const om = (await operator.post('/api/maintenance').send({
      machineId: triumph, urgency: 'PAROU_PRODUCAO', type: 'CORRETIVA', reportedCause: 'FALHA_MECANICA', description: 'Travou',
    })).body;
    const tickets = await atTriumph();
    expect(tickets.length).toBeGreaterThan(0);
    expect(tickets.every((t) => t.machine_down === om.number && t.ready === 0)).toBe(true);
    const matheus = (await one<{ id: number }>(db, "SELECT id FROM mrp.operators WHERE registration = '1002'"))!.id;
    const queue = (await operator.get(`/api/queues/${matheus}`)).body as Array<{ workstation_name: string; machine_down: string | null; ready: boolean }>;
    expect(queue.filter((e) => e.workstation_name === 'Triumph 2').every((e) => e.machine_down === om.number && !e.ready)).toBe(true);
    await tech.post(`/api/maintenance/${om.id}/status`).send({ status: 'CANCELADO', note: 'Era outra máquina' });
    expect((await atTriumph()).every((t) => t.machine_down === null)).toBe(true);
  });

  it('OEE: dias úteis, sobreposição de horas e disponibilidade menor com a máquina parada', async () => {
    expect(workingDays('2026-12-07', '2026-12-13')).toBe(5);
    expect(overlapHours('2026-12-10 06:00:00', '2026-12-10 12:00:00', '2026-12-10 08:00:00', '2026-12-10 23:59:59')).toBe(4);
    expect(overlapHours('2026-12-09 06:00:00', '2026-12-09 12:00:00', '2026-12-10 00:00:00', '2026-12-10 23:59:59')).toBe(0);
    const { db, tech, laser } = await setup();
    const from = addDays(todayStamp(), -6);
    await run(
      db,
      `INSERT INTO mrp.maintenance_orders (number, machine_id, urgency, type, priority, reported_cause, description, status, machine_stopped, opened_at, released_at, closed_at)
       VALUES ('OM-T1', ?, 'PAROU_PRODUCAO', 'CORRETIVA', 1, 'DESGASTE', 'x', 'ENCERRADO', 1, ?, ?, ?)`,
      laser, `${from} 00:00:00`, `${from} 23:59:59`, `${from} 23:59:59`,
    );
    const report = (await tech.get(`/api/maintenance/report?from=${from}&to=${todayStamp()}`)).body;
    const row = report.oee.find((r: { code: string }) => r.code === 'MAQ-001');
    expect(row.planned_hours).toBeGreaterThan(0);
    expect(row.downtime_hours).toBeGreaterThan(7.9);
    expect(row.availability).toBeLessThan(1);
  });

  it('painel de TV: OPs, máquinas paradas e contadores', async () => {
    const { operator, laser } = await setup();
    await operator.post('/api/maintenance').send({ machineId: laser, urgency: 'PAROU_PRODUCAO', type: 'CORRETIVA', reportedCause: 'DESGASTE', description: 'Parou' });
    const tv = (await operator.get('/api/tv')).body;
    expect(tv).toMatchObject({ today: todayStamp(), urgent_maintenance: 1, overdue_preventives: 0 });
    expect(tv.stopped_machines).toMatchObject([{ code: 'MAQ-001', order_number: 'OM-000001' }]);
    expect(Array.isArray(tv.in_progress) && Array.isArray(tv.late) && Array.isArray(tv.due_today)).toBe(true);
  });
});

describe('apontamento sem internet', () => {
  it('o mesmo apontamento reenviado pelo celular conta uma vez só', async () => {
    const db = await seededDb();
    await run(db, 'UPDATE mrp.items SET stock = 1000');
    const order = await createOrder(db, { itemId: await itemId(db, '000395'), quantity: 10, generateChildren: false });
    await pickAll(db, order.id);
    const app = createApp(db, { sessionSecret: TEST_SECRET });
    const shop = await badgeAgent(app, PRODUCTION);
    const first = (await getOrder(db, order.id)).operations.filter((o) => o.process_code !== 'SEPARACAO')[0]!;
    const clientKey = randomUUID();
    expect((await shop.post(`/api/operations/${first.id}/report`).send({ good: 3, clientKey })).status).toBe(200);
    expect((await shop.post(`/api/operations/${first.id}/report`).send({ good: 3, clientKey })).status).toBe(200);
    const step = (await getOrder(db, order.id)).operations.find((o) => o.id === first.id)!;
    expect(step.qty_done).toBe(3);
    expect((await shop.post(`/api/operations/${first.id}/report`).send({ good: 1, clientKey: 'nao-e-uuid' })).status).toBe(400);
  });
});
