import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { revisionLetter } from '../server/domain/drawings.ts';
import { LocalStorage } from '../server/storage.ts';
import { TEST_SECRET, badgeAgent, itemId, masterAgent, seededDb } from './helpers.ts';

type Agent = Awaited<ReturnType<typeof badgeAgent>>;

const appFor = async () => {
  const db = await seededDb();
  const storage = new LocalStorage(await mkdtemp(join(tmpdir(), 'mrp-drawings-')), TEST_SECRET);
  const app = createApp(db, { sessionSecret: TEST_SECRET, storage });
  return { db, app, owner: await masterAgent(db, app) };
};

const PDF = Buffer.from('%PDF-1.4 desenho de teste');

/** Does what the browser does: asks for an upload link, PUTs the file, records the revision. */
async function uploadDrawing(api: Agent, item: number, body: Record<string, unknown>, file = PDF) {
  const slot = await api.post(`/api/items/${item}/drawings/upload`).send({ contentType: 'application/pdf', size: file.length });
  expect(slot.status).toBe(200);
  const put = await api.put(slot.body.upload.url).set('Content-Type', 'application/pdf').send(file);
  expect(put.status).toBe(200);
  return api.post(`/api/items/${item}/drawings`).send({ path: slot.body.path, fileName: 'desenho.pdf', ...body });
}

describe('código, acabamento e tintas', () => {
  it('código só com 6 números; sugere o próximo livre', async () => {
    const { owner } = await appFor();
    expect((await owner.get('/api/items/next-code')).body.code).toBe('001776');
    const bad = await owner.post('/api/items').send({ code: '12345', description: 'x', type: 'COMPRADO', unit: 'un' });
    expect(bad.status).toBe(400);
    expect((await owner.post('/api/items').send({ code: '001776', description: 'x', type: 'COMPRADO', unit: 'un' })).status).toBe(201);
  });

  it('peça pintada exige tinta ativa; outros acabamentos não guardam tinta', async () => {
    const { db, owner } = await appFor();
    const paint = await owner.post('/api/paints').send({ code: ' p40 ', description: 'Tinta HIB preto fosco de alta dureza', active: true });
    expect(paint.body.code).toBe('P40');
    const id = await itemId(db, '000395');
    const base = { code: '000395', description: 'Suporte lateral soldado', type: 'FABRICADO', unit: 'un' };

    expect((await owner.put(`/api/items/${id}`).send({ ...base, finish: 'PINTADA' })).status).toBe(400);
    const painted = await owner.put(`/api/items/${id}`).send({ ...base, finish: 'PINTADA', paintId: paint.body.id });
    expect(painted.body).toMatchObject({ finish: 'PINTADA', paint_code: 'P40', paint_description: 'Tinta HIB preto fosco de alta dureza' });

    expect((await owner.put(`/api/paints/${paint.body.id}`).send({ code: 'P40', description: 'x', active: false })).status).toBe(400);

    const zinc = await owner.put(`/api/items/${id}`).send({ ...base, finish: 'ZINCADA', paintId: paint.body.id });
    expect(zinc.body).toMatchObject({ finish: 'ZINCADA', paint_id: null });
  });

  it('itens comprados não têm acabamento; o item de exemplo é pintado com P27', async () => {
    const { db, owner } = await appFor();
    const bought = await owner.get(`/api/items/${await itemId(db, '001295')}`);
    expect(bought.body).toMatchObject({ finish: null, paint_id: null });
    expect((await owner.get(`/api/items/${await itemId(db, '000394')}`)).body).toMatchObject({ finish: 'PINTADA', paint_code: 'P27' });
    const res = await owner.put(`/api/items/${await itemId(db, '001295')}`).send({ code: '001295', description: 'Porca', type: 'COMPRADO', unit: 'un', finish: 'ZINCADA' });
    expect(res.status).toBe(400);
  });

  it('só PPCP e Engenharia cadastram tintas', async () => {
    const { app } = await appFor();
    const comercial = await badgeAgent(app, '9003');
    expect((await comercial.get('/api/paints')).status).toBe(200);
    expect((await comercial.post('/api/paints').send({ code: 'P1', description: 'x', active: true })).status).toBe(403);
  });
});

describe('desenhos técnicos', () => {
  it('cada envio vira uma revisão (A, B…); a vigente é a mais recente e o arquivo abre', async () => {
    const { db, owner } = await appFor();
    const item = await itemId(db, '000394');
    const solda = (await owner.get('/api/processes')).body.find((p: { code: string }) => p.code === 'SOLDA');

    const first = await uploadDrawing(owner, item, { kind: 'PROCESSO', processId: solda.id });
    expect(first.status).toBe(201);
    await uploadDrawing(owner, item, { kind: 'FINAL' });
    const drawings = (await uploadDrawing(owner, item, { drawingId: first.body[0].id, notes: 'furo 12mm' }, Buffer.from('%PDF rev B'))).body;

    expect(drawings.map((d: { title: string }) => d.title)).toEqual(['Solda', 'Item final']);
    expect(drawings[0].revisions.map((r: { revision: string }) => r.revision)).toEqual(['B', 'A']);
    expect(drawings[0].revisions[0]).toMatchObject({ notes: 'furo 12mm', uploaded_by_name: 'Dono', content_type: 'application/pdf' });

    const open = await owner.get(`/api/drawing-revisions/${drawings[0].revisions[0].id}/file`);
    expect(open.status).toBe(302);
    const file = await owner.get(open.headers.location ?? '').buffer(true);
    expect(file.body.toString()).toBe('%PDF rev B');
  });

  it('recusa tipo de arquivo, arquivo que não chegou e caminho de outro item', async () => {
    const { db, owner } = await appFor();
    const item = await itemId(db, '000394');
    expect((await owner.post(`/api/items/${item}/drawings/upload`).send({ contentType: 'text/plain', size: 10 })).status).toBe(400);
    expect((await owner.post(`/api/items/${item}/drawings/upload`).send({ contentType: 'application/pdf', size: 30 * 1024 * 1024 })).status).toBe(400);

    const slot = await owner.post(`/api/items/${item}/drawings/upload`).send({ contentType: 'application/pdf', size: 10 });
    const notSent = await owner.post(`/api/items/${item}/drawings`).send({ path: slot.body.path, fileName: 'a.pdf', kind: 'FINAL' });
    expect(notSent.status).toBe(400);

    const other = await itemId(db, '000395');
    const foreign = await owner.post(`/api/items/${other}/drawings`).send({ path: slot.body.path, fileName: 'a.pdf', kind: 'FINAL' });
    expect(foreign.status).toBe(400);
  });

  it('link de envio adulterado é recusado e não sobrescreve arquivo', async () => {
    const { db, app, owner } = await appFor();
    const item = await itemId(db, '000394');
    const slot = await owner.post(`/api/items/${item}/drawings/upload`).send({ contentType: 'application/pdf', size: 10 });
    const forged = String(slot.body.upload.url).replace(/sig=[^&]+/, 'sig=abc');
    expect((await request(app).put(forged).send(PDF)).status).toBe(403);
    expect((await request(app).put(slot.body.upload.url).set('Content-Type', 'application/pdf').send(PDF)).status).toBe(200);
    expect((await request(app).put(slot.body.upload.url).set('Content-Type', 'application/pdf').send(PDF)).status).toBe(409);
  });

  it('Produção vê os desenhos mas não envia', async () => {
    const { db, app, owner } = await appFor();
    const item = await itemId(db, '000394');
    await uploadDrawing(owner, item, { kind: 'FINAL' });
    const producao = await badgeAgent(app, '1002');
    expect((await producao.get(`/api/items/${item}/drawings`)).body).toHaveLength(1);
    expect((await producao.post(`/api/items/${item}/drawings/upload`).send({ contentType: 'application/pdf', size: 10 })).status).toBe(403);
  });

  it('a OP guarda a revisão vigente quando é gerada, mesmo que surja revisão nova', async () => {
    const { db, owner } = await appFor();
    const item = await itemId(db, '000394');
    const drawing = (await uploadDrawing(owner, item, { kind: 'FINAL' })).body[0];
    const order = await owner.post('/api/orders').send({ itemId: item, quantity: 1, generateChildren: false });
    expect(order.status).toBe(201);
    await uploadDrawing(owner, item, { drawingId: drawing.id });

    const saved = (await owner.get(`/api/orders/${order.body.id}`)).body;
    expect(saved.drawings).toEqual([expect.objectContaining({ title: 'Item final', revision: 'A' })]);
    const next = await owner.post('/api/orders').send({ itemId: item, quantity: 1, generateChildren: false });
    expect(next.body.drawings).toEqual([expect.objectContaining({ revision: 'B' })]);
  });

  it('letras de revisão seguem A…Z, AA, AB', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(revisionLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA']);
  });
});
