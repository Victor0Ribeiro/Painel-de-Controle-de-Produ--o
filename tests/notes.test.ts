import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { badgeAgent, seededDb, TEST_SECRET } from './helpers.ts';

/** Seeded: Paula (9001) and Renan (9005) — each has only their own notes. */
const setup = async () => {
  const db = await seededDb();
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  return { db, paula: await badgeAgent(app, '9001'), renan: await badgeAgent(app, '9005') };
};

describe('anotações pessoais', () => {
  it('cria uma conversa, escreve nela e lista com a última mensagem', async () => {
    const { paula } = await setup();
    const created = await paula.post('/api/notes').send({ title: 'Pendências compras', body: 'Cobrar a OC-000012' }).expect(201);
    expect(created.body).toMatchObject({ title: 'Pendências compras', entries: [{ body: 'Cobrar a OC-000012' }] });
    await paula.post(`/api/notes/${created.body.id}/entries`).send({ body: 'Fornecedor prometeu sexta' }).expect(201);
    const list = await paula.get('/api/notes').expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ title: 'Pendências compras', entries: 2, last_body: 'Fornecedor prometeu sexta' });
    expect((await paula.get('/api/notes/count').expect(200)).body).toEqual({ open: 1 });
  });

  it('ninguém vê, escreve ou apaga a anotação de outra pessoa', async () => {
    const { paula, renan } = await setup();
    const { body: note } = await paula.post('/api/notes').send({ title: 'Só minha' }).expect(201);
    expect((await renan.get('/api/notes').expect(200)).body).toEqual([]);
    await renan.get(`/api/notes/${note.id}`).expect(404);
    await renan.post(`/api/notes/${note.id}/entries`).send({ body: 'intruso' }).expect(404);
    await renan.put(`/api/notes/${note.id}`).send({ done: true }).expect(404);
    await renan.delete(`/api/notes/${note.id}`).expect(404);
    expect((await paula.get(`/api/notes/${note.id}`).expect(200)).body.done_at).toBeNull();
  });

  it('fixar sobe a conversa; resolver tira da lista aberta e reabrir devolve', async () => {
    const { paula } = await setup();
    const a = (await paula.post('/api/notes').send({ title: 'A' }).expect(201)).body;
    const b = (await paula.post('/api/notes').send({ title: 'B' }).expect(201)).body;
    await paula.put(`/api/notes/${a.id}`).send({ pinned: true }).expect(200);
    expect((await paula.get('/api/notes').expect(200)).body.map((n: { title: string }) => n.title)).toEqual(['A', 'B']);
    await paula.put(`/api/notes/${b.id}`).send({ done: true }).expect(200);
    expect((await paula.get('/api/notes').expect(200)).body.map((n: { title: string }) => n.title)).toEqual(['A']);
    expect((await paula.get('/api/notes?done=1').expect(200)).body.map((n: { title: string }) => n.title)).toEqual(['B']);
    await paula.put(`/api/notes/${b.id}`).send({ done: false }).expect(200);
    expect((await paula.get('/api/notes/count').expect(200)).body).toEqual({ open: 2 });
  });

  it('liga a conversa a uma tela do sistema, mas só aceita endereço interno', async () => {
    const { paula } = await setup();
    const ok = await paula.post('/api/notes').send({ title: 'Ver a OP', linkPath: '/ordens/12?aba=materiais', linkLabel: 'OP-000012' }).expect(201);
    expect(ok.body).toMatchObject({ link_path: '/ordens/12?aba=materiais', link_label: 'OP-000012' });
    for (const linkPath of ['javascript:alert(1)', '//site-estranho.com', 'https://site-estranho.com', '/ordens/<script>']) {
      await paula.post('/api/notes').send({ title: 'x', linkPath }).expect(400);
    }
  });

  it('apaga uma mensagem e a conversa inteira; recusa texto vazio', async () => {
    const { paula } = await setup();
    const note = (await paula.post('/api/notes').send({ title: 'Teste', body: 'primeira' }).expect(201)).body;
    await paula.post(`/api/notes/${note.id}/entries`).send({ body: '   ' }).expect(400);
    await paula.post('/api/notes').send({ title: '  ' }).expect(400);
    await paula.delete(`/api/notes/${note.id}/entries/${note.entries[0].id}`).expect(204);
    expect((await paula.get(`/api/notes/${note.id}`).expect(200)).body.entries).toEqual([]);
    await paula.delete(`/api/notes/${note.id}`).expect(204);
    await paula.get(`/api/notes/${note.id}`).expect(404);
  });
});
