import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { one, run } from '../server/domain/common.ts';
import { hoursBetween, toStamp } from '../server/domain/maintenance.ts';
import { defaultPriority } from '../server/domain/maintenance-types.ts';
import { LocalStorage } from '../server/storage.ts';
import { badgeAgent, itemId, operatorId, seededDb, stockOf, TEST_SECRET } from './helpers.ts';

type Agent = ReturnType<typeof request.agent>;

/** Seeded people: Matheus (1002) is Produção, Marcos (9004) is Manutenção, Paula (9001) is PPCP. */
const PRODUCTION = '1002';
const MAINTENANCE = '9004';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const setup = async () => {
  const db = await seededDb();
  const storage = new LocalStorage(await mkdtemp(join(tmpdir(), 'mrp-maintenance-')), TEST_SECRET);
  const app = createApp(db, { sessionSecret: TEST_SECRET, storage });
  const machine = (await one<{ id: number }>(db, "SELECT id FROM mrp.machines WHERE code = 'MAQ-001'"))?.id ?? 0;
  return { db, app, machine, operator: await badgeAgent(app, PRODUCTION), tech: await badgeAgent(app, MAINTENANCE) };
};

const ticket = (machineId: number | null, extra: Record<string, unknown> = {}) => ({
  machineId, urgency: 'PAROU_PRODUCAO', type: 'CORRETIVA', reportedCause: 'DESGASTE', description: 'Laser não liga', ...extra,
});

/** What the browser does: asks for an upload link, PUTs the photo, records it. */
async function uploadPhoto(api: Agent, id: number, stage: 'ABERTURA' | 'ENCERRAMENTO') {
  const slot = await api.post(`/api/maintenance/${id}/photos/upload`).send({ contentType: 'image/jpeg', size: JPEG.length, stage });
  if (slot.status !== 200) return slot;
  await api.put(slot.body.upload.url).set('Content-Type', 'image/jpeg').send(JPEG);
  return api.post(`/api/maintenance/${id}/photos`).send({ path: slot.body.path, fileName: 'foto.jpg', stage });
}

describe('ordens de manutenção', () => {
  it('qualquer pessoa abre chamado: número OM, prioridade pela urgência, setor da máquina e máquina parada', async () => {
    const { db, machine, operator } = await setup();
    const res = await operator.post('/api/maintenance').send(ticket(machine, { priority: 4 }));
    expect(res.status).toBe(201);
    const production = (await one<{ id: number }>(db, "SELECT id FROM mrp.sectors WHERE name = 'Produção'"))?.id;
    expect(res.body).toMatchObject({ number: 'OM-000001', status: 'ABERTO', priority: 1, machine_stopped: 1, sector_id: production, opened_by_name: 'Matheus' });
    expect(res.body.events[0]).toMatchObject({ kind: 'ABERTURA' });
    expect((await operator.get('/api/machines')).body.find((m: { id: number }) => m.id === machine)).toMatchObject({ open_orders: 1, stopped: 1 });
    expect((await operator.post('/api/maintenance').send(ticket(null))).status).toBe(400);
  });

  it('só a manutenção responde: status, comentário em chamado alheio e encerramento', async () => {
    const { app, machine, operator, tech } = await setup();
    const id = (await operator.post('/api/maintenance').send(ticket(machine))).body.id;
    expect((await operator.post(`/api/maintenance/${id}/status`).send({ status: 'EM_EXECUCAO' })).status).toBe(403);
    expect((await operator.post(`/api/maintenance/${id}/close`).send({})).status).toBe(403);
    const other = await badgeAgent(app, '9003');
    expect((await other.post(`/api/maintenance/${id}/comments`).send({ message: 'oi' })).status).toBe(403);
    expect((await operator.post(`/api/maintenance/${id}/comments`).send({ message: 'Faz barulho antes de desligar' })).status).toBe(200);

    const moved = await tech.post(`/api/maintenance/${id}/status`).send({ status: 'EM_EXECUCAO', note: 'Indo ver' });
    expect(moved.status).toBe(200);
    expect(moved.body.started_at).not.toBeNull();
    // Once picked up, whoever opened it no longer edits it.
    expect((await operator.put(`/api/maintenance/${id}`).send(ticket(machine, { description: 'mudei' }))).status).toBe(403);
    expect((await tech.post(`/api/maintenance/${id}/status`).send({ status: 'CANCELADO' })).status).toBe(400);
  });

  it('encerra com documentação: foto obrigatória, baixa de estoque, custo externo e prejuízo da parada', async () => {
    const { db, machine, operator, tech } = await setup();
    const id = (await operator.post('/api/maintenance').send(ticket(machine))).body.id;
    await run(db, "UPDATE mrp.maintenance_orders SET opened_at = '2026-01-10 08:00:00' WHERE id = ?", id);
    const marcos = await operatorId(db, 'Marcos');
    const porca = await itemId(db, '001295');
    const close = {
      solution: 'Troca do bico e limpeza da lente', confirmedCause: 'DESGASTE',
      workStart: '2026-01-10T09:00', workEnd: '2026-01-10T11:30', releasedAt: '2026-01-10T12:00',
      workers: [{ operatorId: marcos, hours: 2.5 }],
      resources: [
        { kind: 'PECA_ESTOQUE', itemId: porca, quantity: 4 },
        { kind: 'PECA_EXTERNA', description: 'Bico de corte 1.5', quantity: 2, unitCost: 120, supplier: 'Trumpf' },
        { kind: 'SERVICO_EXTERNO', description: 'Alinhamento do feixe', quantity: 1, unitCost: 300 },
      ],
    };
    const noPhoto = await tech.post(`/api/maintenance/${id}/close`).send(close);
    expect(noPhoto.status).toBe(400);
    expect(noPhoto.body.error).toMatch(/foto/);
    expect((await uploadPhoto(operator, id, 'ENCERRAMENTO')).status).toBe(403);
    expect((await uploadPhoto(operator, id, 'ABERTURA')).status).toBe(201);
    expect((await uploadPhoto(tech, id, 'ENCERRAMENTO')).status).toBe(201);

    const before = await stockOf(db, '001295');
    const closed = await tech.post(`/api/maintenance/${id}/close`).send(close);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      status: 'ENCERRADO', closed_by_name: 'Marcos', downtime_hours: 4, downtime_cost_per_hour: 450, downtime_cost: 1800, external_cost: 540,
      work_start: '2026-01-10 09:00:00', work_end: '2026-01-10 11:30:00',
    });
    expect(closed.body.resources).toHaveLength(3);
    expect(closed.body.resources[0]).toMatchObject({ item_code: '001295', unit_cost: null });
    expect(closed.body.photos).toHaveLength(2);
    expect(await stockOf(db, '001295')).toBe(before - 4);
    expect((await tech.post(`/api/maintenance/${id}/close`).send(close)).status).toBe(409);
    expect((await tech.post(`/api/maintenance/${id}/comments`).send({ message: 'ok' })).status).toBe(200);
  });

  it('estoque insuficiente recusa o encerramento sem mexer em nada', async () => {
    const { db, machine, operator, tech } = await setup();
    const id = (await operator.post('/api/maintenance').send(ticket(machine, { urgency: 'SEGUE_PRODUZINDO' }))).body.id;
    await uploadPhoto(tech, id, 'ENCERRAMENTO');
    const caixa = await itemId(db, '001775');
    const res = await tech.post(`/api/maintenance/${id}/close`).send({
      solution: 'x', confirmedCause: 'MAU_USO', workStart: '2026-01-10T09:00', workEnd: '2026-01-10T10:00',
      workers: [{ operatorId: await operatorId(db, 'Marcos'), hours: 1 }],
      resources: [{ kind: 'PECA_ESTOQUE', itemId: caixa, quantity: 999 }],
    });
    expect(res.status).toBe(409);
    expect(await stockOf(db, '001775')).toBe(40);
    const detail = (await tech.get(`/api/maintenance/${id}`)).body;
    expect(detail).toMatchObject({ status: 'ABERTO', workers: [] });
  });

  it('máquina liberada no mesmo minuto da abertura é aceita (o formulário não tem segundos)', async () => {
    const { db, machine, operator, tech } = await setup();
    const opened = (await operator.post('/api/maintenance').send(ticket(machine))).body;
    await run(db, 'UPDATE mrp.maintenance_orders SET opened_at = ? WHERE id = ?', '2026-01-10 08:00:41', opened.id);
    await uploadPhoto(tech, opened.id, 'ENCERRAMENTO');
    const base = {
      solution: 'Rearme do disjuntor', confirmedCause: 'FALHA_ELETRICA', workStart: '2026-01-10T08:00', workEnd: '2026-01-10T08:00',
      workers: [{ operatorId: await operatorId(db, 'Marcos'), hours: 0.1 }], resources: [],
    };
    expect((await tech.post(`/api/maintenance/${opened.id}/close`).send({ ...base, releasedAt: '2026-01-10T07:59' })).status).toBe(400);
    const closed = await tech.post(`/api/maintenance/${opened.id}/close`).send({ ...base, releasedAt: '2026-01-10T08:00' });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ downtime_hours: 0, downtime_cost: 0 });
  });

  it('cadastro de máquinas só para manutenção/PPCP/TI; histórico da máquina', async () => {
    const { app, machine, operator, tech } = await setup();
    const body = { code: 'MAQ-099', name: 'Compressor', sectorId: null, workstationId: null, active: true };
    expect((await operator.post('/api/machines').send(body)).status).toBe(403);
    expect((await tech.post('/api/machines').send(body)).status).toBe(201);
    expect((await (await badgeAgent(app, '9001')).post('/api/machines').send({ ...body, code: 'MAQ-001' })).status).toBe(409);
    await operator.post('/api/maintenance').send(ticket(machine));
    const detail = (await operator.get(`/api/machines/${machine}`)).body;
    expect(detail.machine.code).toBe('MAQ-001');
    expect(detail.history).toHaveLength(1);
  });

  it('indicadores: chamados, tempos, máquinas que mais quebram, causas e custos', async () => {
    const { db, machine, operator, tech } = await setup();
    const marcos = await operatorId(db, 'Marcos');
    for (const [i, cause] of (['DESGASTE', 'DESGASTE', 'MAU_USO'] as const).entries()) {
      const id = (await operator.post('/api/maintenance').send(ticket(machine, { reportedCause: cause }))).body.id;
      await run(db, 'UPDATE mrp.maintenance_orders SET opened_at = ? WHERE id = ?', `2026-02-0${i + 1} 08:00:00`, id);
      if (i < 2) {
        await uploadPhoto(tech, id, 'ENCERRAMENTO');
        const res = await tech.post(`/api/maintenance/${id}/close`).send({
          solution: 'feito', confirmedCause: cause, workStart: `2026-02-0${i + 1}T09:00`, workEnd: `2026-02-0${i + 1}T10:00`,
          workers: [{ operatorId: marcos, hours: 1 }], resources: [{ kind: 'SERVICO_EXTERNO', description: 'Técnico', quantity: 1, unitCost: 100 }],
        });
        expect(res.status).toBe(200);
        await run(db, 'UPDATE mrp.maintenance_orders SET closed_at = ? WHERE id = ?', `2026-02-0${i + 1} 12:00:00`, id);
      }
    }
    expect((await operator.get('/api/maintenance/report?from=2026-02-01&to=2026-02-28')).status).toBe(403);
    const report = (await tech.get('/api/maintenance/report?from=2026-02-01&to=2026-02-28')).body;
    expect(report).toMatchObject({ opened: 3, closed: 2, open_now: 1, stopped_now: 1, avg_resolution_hours: 4, avg_repair_hours: 1, labor_hours: 2, external_cost: 200 });
    expect(report.machines[0]).toMatchObject({ code: 'MAQ-001', failures: 3 });
    expect(report.by_cause[0]).toEqual({ key: 'DESGASTE', count: 2 });
    expect(report.technicians[0]).toMatchObject({ name: 'Marcos', orders: 2, hours: 2 });
    expect(report.downtime_cost).toBe(2 * 2 * 450);
  });
});

describe('regras puras da manutenção', () => {
  it('prioridade sugerida, datas e horas entre carimbos', () => {
    expect(defaultPriority('SEGURANCA')).toBe(1);
    expect(defaultPriority('PRODUCAO_REDUZIDA')).toBe(2);
    expect(defaultPriority('SEGUE_PRODUZINDO')).toBe(3);
    expect(toStamp('2026-03-01T07:05', 'x')).toBe('2026-03-01 07:05:00');
    expect(() => toStamp('ontem', 'Início')).toThrow(/Início/);
    expect(hoursBetween('2026-03-01 07:00:00', '2026-03-02 09:30:00')).toBe(26.5);
  });
});
