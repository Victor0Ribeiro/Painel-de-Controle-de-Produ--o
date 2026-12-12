import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { createToken, lockMinutes, LoginLimiter, verifyToken } from '../server/auth.ts';
import { all } from '../server/domain/common.ts';
import { can, capabilitiesOf } from '../server/permissions.ts';
import { hashSecret, verifySecret } from '../server/secrets.ts';
import { SEED_PIN } from '../server/seed.ts';
import { badgeAgent, MASTER, masterAgent, operatorId, seededDb, TEST_SECRET } from './helpers.ts';

const appFor = async () => {
  const db = await seededDb();
  return { db, app: createApp(db, { sessionSecret: TEST_SECRET }) };
};

describe('segredos e sessão', () => {
  it('guarda PIN e senha só como hash e confere corretamente', async () => {
    const hash = await hashSecret('4321');
    expect(hash).not.toContain('4321');
    expect(await verifySecret('4321', hash)).toBe(true);
    expect(await verifySecret('1234', hash)).toBe(false);
    expect(await verifySecret('x', 'formato-invalido')).toBe(false);
    expect(await verifySecret('x', null)).toBe(false);
  });

  it('recusa sessão adulterada ou vencida', () => {
    const token = createToken(7, 'badge', TEST_SECRET, 1_000);
    expect(verifyToken(token, TEST_SECRET, 2_000)).toMatchObject({ id: 7, method: 'badge' });
    expect(verifyToken(token, 'outro-segredo-qualquer-com-32-caracteres', 2_000)).toBeNull();
    const [data, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ id: 1, method: 'office', exp: 9e15 })).toString('base64url');
    expect(verifyToken(`${forged}.${sig}`, TEST_SECRET)).toBeNull();
    expect(verifyToken(`${data}.${sig}`, TEST_SECRET, 1_000 + 13 * 3600 * 1000)).toBeNull();
  });
});

describe('perfis', () => {
  it('mestre pode tudo; os demais só o que o perfil permite', () => {
    expect(can({ roles: [], master: true }, 'people.manage')).toBe(true);
    expect(can({ roles: ['PRODUCAO'], master: false }, 'production.report')).toBe(true);
    expect(can({ roles: ['PRODUCAO'], master: false }, 'orders.write')).toBe(false);
    expect(capabilitiesOf({ roles: ['COMERCIAL', 'COMPRAS'], master: false })).toContain('orders.export');
    expect(capabilitiesOf({ roles: [], master: false })).toEqual([]);
  });
});

describe('login', () => {
  it('bloqueia a API sem login', async () => {
    const { app } = await appFor();
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/orders')).status).toBe(401);
  });

  it('entra com crachá + PIN e registra quem fez cada ação', async () => {
    const { db, app } = await appFor();
    const api = await badgeAgent(app);
    const me = (await api.get('/api/auth/me')).body;
    expect(me).toMatchObject({ name: 'Paula', registration: '9001', roles: ['PPCP'], method: 'badge', mustChange: false });
    expect(me.capabilities).toContain('orders.write');

    const joao = await operatorId(db, 'João');
    const queue = (await api.get(`/api/queues/${joao}`)).body as Array<{ operation_id: number }>;
    await api.post('/api/queues/transfer').send({ operationId: queue[0]?.operation_id, fromOperatorId: joao, toOperatorId: await operatorId(db, 'Ana') });
    const [event] = await all<{ actor: string; person_id: number }>(db, "SELECT actor, person_id FROM mrp.order_events WHERE type = 'TRANSFERENCIA'");
    expect(event?.actor).toBe('Paula (crachá 9001)');
    expect(event?.person_id).toBe(me.id);
  });

  it('troca o PIN provisório; o antigo deixa de valer', async () => {
    const { app } = await appFor();
    const api = await badgeAgent(app);
    expect((await api.post('/api/auth/change-secret').send({ current: '0000', next: '4321' })).status).toBe(400);
    expect((await api.post('/api/auth/change-secret').send({ current: SEED_PIN, next: '12ab' })).status).toBe(400);
    const changed = await api.post('/api/auth/change-secret').send({ current: SEED_PIN, next: '4321' });
    expect(changed.status).toBe(200);
    expect(changed.body.mustChange).toBe(false);
    expect((await request(app).post('/api/auth/badge').send({ registration: '9001', pin: SEED_PIN })).status).toBe(401);
    expect((await request(app).post('/api/auth/badge').send({ registration: '9001', pin: '4321' })).status).toBe(200);
  });

  it('bloqueia a conta depois de 5 PINs errados seguidos, mesmo com o PIN certo, e o RH destrava', async () => {
    const { db, app } = await appFor();
    const owner = await masterAgent(db, app);
    for (let i = 0; i < 5; i += 1) {
      expect((await request(app).post('/api/auth/badge').send({ registration: '1002', pin: '9999' })).status).toBe(401);
    }
    const locked = await request(app).post('/api/auth/badge').send({ registration: '1002', pin: SEED_PIN });
    expect(locked.status).toBe(429);
    expect(locked.body.error).toMatch(/bloqueado/);
    const id = (await all<{ id: number }>(db, "SELECT id FROM mrp.operators WHERE registration = '1002'"))[0]!.id;
    expect((await owner.post(`/api/people/${id}/secret`).send({ pin: '2468' })).status).toBe(200);
    const unlocked = await request(app).post('/api/auth/badge').send({ registration: '1002', pin: '2468' });
    expect(unlocked.body.error ?? '').toBe('');
    expect(unlocked.status).toBe(200);
  });

  it('calcula o tempo de bloqueio dobrando a cada 5 erros, até 24 h', () => {
    expect([4, 5, 9, 10, 15, 50, 100].map(lockMinutes)).toEqual([0, 15, 0, 30, 60, 1440, 1440]);
  });

  it('recusa crachá inexistente, PIN errado e pessoa desativada, inclusive sessão já aberta', async () => {
    const { db, app } = await appFor();
    expect((await request(app).post('/api/auth/badge').send({ registration: 'NAO-EXISTE', pin: '1234' })).status).toBe(401);
    expect((await request(app).post('/api/auth/badge').send({ registration: '1002', pin: '9999' })).status).toBe(401);

    const matheus = await badgeAgent(app, '1002');
    const owner = await masterAgent(db, app);
    const people = (await owner.get('/api/people')).body as Array<{ id: number; registration: string; name: string; shift: number; process_id: number; sector_id: number; roles: string[] }>;
    const m = people.find((p) => p.registration === '1002');
    const update = await owner.put(`/api/people/${m?.id}`).send({
      registration: '1002', name: m?.name, shift: m?.shift, processId: m?.process_id, sectorId: m?.sector_id, email: null, roles: m?.roles, active: false,
    });
    expect(update.status).toBe(200);

    expect((await matheus.get('/api/stock')).status).toBe(401);
    expect((await request(app).post('/api/auth/badge').send({ registration: '1002', pin: SEED_PIN })).status).toBe(401);
  });

  it('o mestre entra com e-mail e senha e tem acesso total; senha errada é recusada', async () => {
    const { db, app } = await appFor();
    const owner = await masterAgent(db, app);
    expect((await request(app).post('/api/auth/office').send({ email: MASTER.email, password: 'errada-123' })).status).toBe(401);
    const me = (await owner.get('/api/auth/me')).body;
    expect(me).toMatchObject({ name: 'Dono', master: true, method: 'office', mustChange: false });
    expect(me.capabilities).toContain('people.manage');
  });

  it('cada perfil só acessa as próprias funções', async () => {
    const { db, app } = await appFor();
    const producao = await badgeAgent(app, '1002');
    expect((await producao.get('/api/reports/board')).status).toBe(200);
    expect((await producao.get('/api/people')).status).toBe(403);
    expect((await producao.get('/api/orders/export.xlsx')).status).toBe(403);
    expect((await producao.post('/api/items').send({ code: '999999', description: 'X', type: 'COMPRADO', unit: 'un' })).status).toBe(403);
    expect((await producao.get(`/api/queues/${await operatorId(db, 'João')}`)).status).toBe(200);

    const rh = await badgeAgent(app, '9002');
    expect((await rh.get('/api/people')).status).toBe(200);
    expect((await rh.get('/api/orders')).status).toBe(403);
  });

  it('sair encerra a sessão', async () => {
    const { app } = await appFor();
    const api = await badgeAgent(app);
    expect((await api.post('/api/auth/logout')).status).toBe(200);
    expect((await api.get('/api/orders')).status).toBe(401);
  });

  it('limita tentativas de login', async () => {
    const db = await seededDb();
    const app = createApp(db, { sessionSecret: TEST_SECRET, limiter: new LoginLimiter(2) });
    expect((await request(app).post('/api/auth/badge').send({ registration: 'X1', pin: '1111' })).status).toBe(401);
    expect((await request(app).post('/api/auth/badge').send({ registration: 'X2', pin: '1111' })).status).toBe(401);
    expect((await request(app).post('/api/auth/badge').send({ registration: '9001', pin: SEED_PIN })).status).toBe(429);
  });
});
