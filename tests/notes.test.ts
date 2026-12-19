import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { LocalStorage } from '../server/storage.ts';
import { badgeAgent, seededDb, TEST_SECRET } from './helpers.ts';

/** Seeded: Paula (9001) and Renan (9005) — each has only their own notes. */
const setup = async () => {
  const db = await seededDb();
  const storage = new LocalStorage(await mkdtemp(join(tmpdir(), 'mrp-notes-')), TEST_SECRET);
  const app = createApp(db, { sessionSecret: TEST_SECRET, storage });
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

  it('checklist: cria junto com a anotação, adiciona, marca, edita e apaga; o resumo aparece na lista', async () => {
    const { paula, renan } = await setup();
    const note = (await paula.post('/api/notes').send({ title: 'Inventário', checklist: ['Contar parafusos', ' Contar porcas '] }).expect(201)).body;
    expect(note.checklist.map((c: { body: string }) => c.body)).toEqual(['Contar parafusos', 'Contar porcas']);
    const added = (await paula.post(`/api/notes/${note.id}/checklist`).send({ body: 'Lançar ajuste' }).expect(201)).body;
    expect(added).toMatchObject({ body: 'Lançar ajuste', done_at: null });
    const first = note.checklist[0];
    expect((await paula.put(`/api/notes/${note.id}/checklist/${first.id}`).send({ done: true }).expect(200)).body.done_at).not.toBeNull();
    await paula.put(`/api/notes/${note.id}/checklist/${added.id}`).send({ body: 'Lançar ajuste no sistema' }).expect(200);
    const list = (await paula.get('/api/notes').expect(200)).body;
    expect(list[0]).toMatchObject({ checklist_total: 3, checklist_done: 1 });
    await paula.post(`/api/notes/${note.id}/checklist`).send({ body: '  ' }).expect(400);
    await renan.post(`/api/notes/${note.id}/checklist`).send({ body: 'intruso' }).expect(404);
    await renan.put(`/api/notes/${note.id}/checklist/${first.id}`).send({ done: false }).expect(404);
    await renan.delete(`/api/notes/${note.id}/checklist/${first.id}`).expect(404);
    await paula.delete(`/api/notes/${note.id}/checklist/${first.id}`).expect(204);
    const detail = (await paula.get(`/api/notes/${note.id}`).expect(200)).body;
    expect(detail.checklist.map((c: { body: string }) => c.body)).toEqual(['Contar porcas', 'Lançar ajuste no sistema']);
  });

  it('anexo: envia foto ou PDF como mensagem; só o dono abre; recusa outro tipo e caminho de outra anotação', async () => {
    const { paula, renan } = await setup();
    const note = (await paula.post('/api/notes').send({ title: 'Nota fiscal' }).expect(201)).body;
    const other = (await paula.post('/api/notes').send({ title: 'Outra' }).expect(201)).body;
    const pdf = Buffer.from('%PDF-1.4 teste');
    const slot = (await paula.post(`/api/notes/${note.id}/attachments/upload`).send({ contentType: 'application/pdf', size: pdf.length }).expect(200)).body;
    expect(slot.path).toMatch(new RegExp(`^notes/${note.id}/`));
    await paula.put(slot.upload.url).set('Content-Type', 'application/pdf').send(pdf).expect(200);
    await paula.post(`/api/notes/${other.id}/attachments`).send({ path: slot.path, fileName: 'nf.pdf' }).expect(400);
    const entry = (await paula.post(`/api/notes/${note.id}/attachments`).send({ path: slot.path, fileName: 'nf.pdf', body: 'NF do fornecedor' }).expect(201)).body;
    expect(entry).toMatchObject({ body: 'NF do fornecedor', attachment: { file_name: 'nf.pdf', content_type: 'application/pdf', size_bytes: pdf.length } });
    const detail = (await paula.get(`/api/notes/${note.id}`).expect(200)).body;
    expect(detail.entries[0].attachment.id).toBe(entry.attachment.id);
    expect((await paula.get('/api/notes').expect(200)).body.find((n: { id: number }) => n.id === note.id)).toMatchObject({ attachments: 1 });
    await paula.get(`/api/notes/attachments/${entry.attachment.id}`).expect(302);
    await renan.get(`/api/notes/attachments/${entry.attachment.id}`).expect(404);
    await renan.post(`/api/notes/${note.id}/attachments/upload`).send({ contentType: 'application/pdf', size: 10 }).expect(404);
    await paula.post(`/api/notes/${note.id}/attachments/upload`).send({ contentType: 'text/html', size: 10 }).expect(400);
    const missing = (await paula.post(`/api/notes/${note.id}/attachments/upload`).send({ contentType: 'image/png', size: 10 }).expect(200)).body;
    await paula.post(`/api/notes/${note.id}/attachments`).send({ path: missing.path, fileName: 'x.png' }).expect(400);
    await paula.delete(`/api/notes/${note.id}/entries/${entry.id}`).expect(204);
    await paula.get(`/api/notes/attachments/${entry.attachment.id}`).expect(404);
  });
});
