import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { all, one, run, todayStamp } from '../server/domain/common.ts';
import { pareto } from '../server/domain/quality.ts';
import { SEED_PIN } from '../server/seed.ts';
import { restoreCheck, restoreOk, type Dump } from '../scripts/restore-check.ts';
import { badgeAgent, operatorId, seededDb, TEST_SECRET, workstationId } from './helpers.ts';

/** Seeded people: Paula (9001) PPCP, Rita (9002) RH, Matheus (1002) Produção, Caio (9003) Comercial. */
const setup = async () => {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  return { db, app, ppcp: await badgeAgent(app, '9001'), shop: await badgeAgent(app, '1002') };
};

describe('sessão cai quando o PIN muda', () => {
  it('trocar o próprio PIN derruba os outros aparelhos e mantém este', async () => {
    const { app } = await setup();
    const phone = await badgeAgent(app, '1002');
    const tablet = await badgeAgent(app, '1002');
    const changed = await phone.post('/api/auth/change-secret').send({ current: SEED_PIN, next: '4321' });
    expect(changed.status).toBe(200);
    expect((await phone.get('/api/auth/me')).status).toBe(200);
    const stale = await tablet.get('/api/auth/me');
    expect(stale.status).toBe(401);
    expect(stale.body.error).toContain('PIN ou senha mudou');
    expect((await tablet.get('/api/queues')).status).toBe(401);
  });

  it('PIN novo dado pelo RH derruba as sessões abertas da pessoa', async () => {
    const { app, db } = await setup();
    const shop = await badgeAgent(app, '1002');
    const rh = await badgeAgent(app, '9002');
    const matheus = await operatorId(db, 'Matheus');
    expect((await rh.post(`/api/people/${matheus}/secret`).send({ pin: '5555' })).status).toBe(200);
    expect((await shop.get('/api/auth/me')).status).toBe(401);
    // Logging in again with the new PIN works (and asks to replace it, since it is provisional).
    const again = request.agent(app);
    expect((await again.post('/api/auth/badge').send({ registration: '1002', pin: '5555' })).body.mustChange).toBe(true);
  });
});

describe('motivo do refugo e do retrabalho', () => {
  it('apontamento guarda o motivo; reposição e Pareto mostram; motivo desativado é recusado', async () => {
    const { db, ppcp, shop } = await setup();
    const reasons = (await shop.get('/api/defect-reasons')).body as Array<{ id: number; name: string }>;
    const solda = reasons.find((r) => r.name === 'Solda')!;
    const medida = reasons.find((r) => r.name === 'Medida fora')!;
    const op = await one<{ id: number }>(db, `SELECT op.id FROM mrp.order_operations op JOIN mrp.processes p ON p.id = op.process_id
      JOIN mrp.production_orders o ON o.id = op.order_id WHERE p.code = 'CORTE' ORDER BY o.id LIMIT 1`);
    await run(db, "UPDATE mrp.order_materials SET qty_picked = qty_required");
    expect((await shop.post(`/api/operations/${op!.id}/report`).send({ good: 1, rework: 1, scrap: 1, scrapReasonId: solda.id })).status).toBe(400);
    const res = await shop.post(`/api/operations/${op!.id}/report`).send({ good: 1, rework: 1, scrap: 1, scrapReasonId: solda.id, reworkReasonId: medida.id, notes: 'trinca' });
    expect(res.status).toBe(200);
    const [replacement] = (await ppcp.get('/api/replacements?status=PENDENTE')).body;
    expect(replacement.reason).toBe('Solda — trinca');
    const quality = (await ppcp.get(`/api/quality?from=${todayStamp()}&to=${todayStamp()}`)).body;
    expect(quality.scrap_reasons).toEqual([{ key: String(solda.id), label: 'Solda', quantity: 1, share: 1, cumulative: 1 }]);
    expect(quality.rework_reasons[0]).toMatchObject({ label: 'Medida fora', quantity: 1 });

    expect((await shop.put(`/api/defect-reasons/${solda.id}`).send({ name: 'Solda', active: false })).status).toBe(403);
    expect((await ppcp.put(`/api/defect-reasons/${solda.id}`).send({ name: 'Solda', active: false })).status).toBe(200);
    expect((await shop.post(`/api/operations/${op!.id}/report`).send({ scrap: 1, scrapReasonId: solda.id })).status).toBe(400);
    expect((await ppcp.post('/api/defect-reasons').send({ name: 'solda' })).status).toBe(409);
  });

  it('Pareto ordena do maior para o menor e acumula até 100%', () => {
    const rows = pareto([{ key: 'a', label: 'Corte', quantity: 1 }, { key: 'b', label: 'Solda', quantity: 3 }, { key: 'c', label: 'Dobra', quantity: 0 }]);
    expect(rows.map((r) => [r.label, r.share, r.cumulative])).toEqual([['Solda', 0.75, 0.75], ['Corte', 0.25, 1]]);
  });
});

describe('parada de posto por outros motivos', () => {
  it('uma parada aberta por posto; aparece na fila, na TV e entra no OEE da máquina', async () => {
    const { db, ppcp, shop } = await setup();
    const laser = await workstationId(db, 'Laser 01');
    expect((await shop.post('/api/workstation-stops').send({ workstationId: laser, reason: 'OUTRO' })).status).toBe(400);
    const stop = await shop.post('/api/workstation-stops').send({ workstationId: laser, reason: 'FALTA_MATERIAL', notes: 'sem chapa 3mm' });
    expect(stop.status).toBe(201);
    expect(stop.body).toMatchObject({ workstation_name: 'Laser 01', reason: 'FALTA_MATERIAL', opened_by_name: 'Matheus', ended_at: null });
    expect((await shop.post('/api/workstation-stops').send({ workstationId: laser, reason: 'SETUP' })).status).toBe(409);

    const matheus = await operatorId(db, 'Matheus');
    const queue = (await shop.get(`/api/queues/${matheus}`)).body as Array<{ workstation_id: number; station_stop: string | null }>;
    expect(queue.filter((e) => e.workstation_id === laser).every((e) => e.station_stop === 'FALTA_MATERIAL')).toBe(true);
    expect((await shop.get('/api/tv')).body.stopped_stations.map((s: { workstation_name: string }) => s.workstation_name)).toEqual(['Laser 01']);

    // Two hours stopped, measured inside today's window.
    await run(db, 'UPDATE mrp.workstation_stops SET started_at = ? WHERE id = ?', `${todayStamp()} 00:00:00`, stop.body.id);
    await run(db, 'UPDATE mrp.workstation_stops SET ended_at = ? WHERE id = ?', `${todayStamp()} 02:00:00`, stop.body.id);
    const report = (await ppcp.get(`/api/maintenance/report?from=${todayStamp()}&to=${todayStamp()}`)).body;
    const row = report.oee.find((r: { code: string }) => r.code === 'MAQ-001');
    const weekday = ![0, 6].includes(new Date(`${todayStamp()}T12:00:00Z`).getUTCDay());
    expect(row.other_stop_hours).toBe(weekday ? 2 : 0);
    expect(row.downtime_hours).toBe(weekday ? 2 : 0);
    expect((await shop.post(`/api/workstation-stops/${stop.body.id}/close`)).status).toBe(409);
  });

  it('encerrar a parada libera o posto; Comercial não registra parada', async () => {
    const { app, db, shop } = await setup();
    const triumph = await workstationId(db, 'Triumph 2');
    const stop = (await shop.post('/api/workstation-stops').send({ workstationId: triumph, reason: 'SETUP' })).body;
    const closed = await shop.post(`/api/workstation-stops/${stop.id}/close`);
    expect(closed.body.closed_by_name).toBe('Matheus');
    expect((await shop.get('/api/workstation-stops')).body).toHaveLength(0);
    expect((await (await badgeAgent(app, '9003')).post('/api/workstation-stops').send({ workstationId: triumph, reason: 'SETUP' })).status).toBe(403);
  });
});

describe('carga por posto', () => {
  it('horas = peças que faltam × minutos-padrão; dias pelas horas do posto', async () => {
    const { db, ppcp, shop } = await setup();
    const load = (await ppcp.get('/api/capacity')).body as Array<{ workstation_id: number | null; hours: number; days: number; hours_per_day: number; steps: number }>;
    const [expected] = await all<{ workstation_id: number; hours: number; steps: number }>(db, `
      SELECT op.workstation_id, SUM(GREATEST(o.quantity - op.qty_done - op.qty_scrap, 0) * op.std_minutes) / 60.0 AS hours, COUNT(*)::int AS steps
      FROM mrp.order_operations op JOIN mrp.production_orders o ON o.id = op.order_id JOIN mrp.processes p ON p.id = op.process_id
      WHERE op.status <> 'CONCLUIDA' AND o.status NOT IN ('CANCELADA','CONCLUIDA') AND p.code <> 'SEPARACAO' AND op.workstation_id IS NOT NULL
      GROUP BY op.workstation_id ORDER BY 2 DESC LIMIT 1`);
    const top = load.find((w) => w.workstation_id === expected!.workstation_id)!;
    expect(top.hours).toBeCloseTo(Number(expected!.hours), 2);
    expect(top).toMatchObject({ steps: expected!.steps, hours_per_day: 8 });
    expect(top.days).toBeCloseTo(top.hours / 8, 1);
    expect(load[0]!.days).toBeGreaterThanOrEqual(load.at(-1)!.days);

    expect((await shop.put(`/api/capacity/workstations/${top.workstation_id}`).send({ hoursPerDay: 16 })).status).toBe(403);
    await ppcp.put(`/api/capacity/workstations/${top.workstation_id}`).send({ hoursPerDay: 16 });
    const after = (await ppcp.get('/api/capacity')).body.find((w: { workstation_id: number }) => w.workstation_id === top.workstation_id);
    expect(after.days).toBeCloseTo(top.hours / 16, 1);
  });
});

describe('teste de restauração do backup', () => {
  it('um retrato do banco volta inteiro num banco novo, sem ligação quebrada', async () => {
    const { db } = await setup();
    const tables = await all<{ table_name: string }>(db, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'mrp' AND table_type = 'BASE TABLE'");
    const dump: Dump = {};
    for (const { table_name: name } of tables) dump[name] = await all<Record<string, unknown>>(db, `SELECT * FROM mrp."${name}"`);
    const report = await restoreCheck(dump);
    expect(restoreOk(report)).toBe(true);
    expect(report.rows).toBe(Object.entries(dump).filter(([t]) => t !== 'schema_migrations').reduce((n, [, rows]) => n + rows.length, 0));
    expect(report.newerMigrations).toEqual([]);
  });

  it('acusa linha apontando para registro que não existe', async () => {
    const { db } = await setup();
    const tables = await all<{ table_name: string }>(db, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'mrp' AND table_type = 'BASE TABLE'");
    const dump: Dump = {};
    for (const { table_name: name } of tables) dump[name] = await all<Record<string, unknown>>(db, `SELECT * FROM mrp."${name}"`);
    dump.items = (dump.items ?? []).slice(1);
    const report = await restoreCheck(dump);
    expect(restoreOk(report)).toBe(false);
    expect(report.brokenLinks.length).toBeGreaterThan(0);
  });
});
