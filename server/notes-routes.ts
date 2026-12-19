import express, { type Request } from 'express';
import { currentUser } from './auth.ts';
import type { Db } from './db.ts';
import * as notes from './domain/notes.ts';
import type { FileStorage } from './storage.ts';
import * as v from './validation.ts';

const paramId = (req: Request, name = 'id'): number => v.parse(v.idParam, req.params[name]);

/**
 * Personal notes (/api/notes). Every logged-in person may use them; the owner is always whoever is logged in,
 * never a value sent by the browser.
 */
export function notesRoutes(db: Db, storage: FileStorage): express.Router {
  const r = express.Router();
  const owner = (res: express.Response): number => currentUser(res).id;

  r.get('/', async (req, res) => {
    const q = v.parse(v.noteQuery, req.query);
    res.json(await notes.listThreads(db, owner(res), { done: q.done === '1', q: q.q }));
  });
  r.get('/count', async (_req, res) => { res.json({ open: await notes.openCount(db, owner(res)) }); });
  r.get('/attachments/:attachmentId', async (req, res) => {
    res.redirect(302, await notes.attachmentUrl(db, storage, owner(res), paramId(req, 'attachmentId')));
  });
  r.get('/:id', async (req, res) => { res.json(await notes.getThread(db, owner(res), paramId(req))); });
  r.post('/', async (req, res) => {
    res.status(201).json(await notes.createThread(db, owner(res), v.parse(v.noteThreadSchema, req.body)));
  });
  r.put('/:id', async (req, res) => {
    res.json(await notes.updateThread(db, owner(res), paramId(req), v.parse(v.noteThreadUpdateSchema, req.body)));
  });
  r.delete('/:id', async (req, res) => { await notes.deleteThread(db, owner(res), paramId(req)); res.status(204).end(); });
  r.post('/:id/entries', async (req, res) => {
    res.status(201).json(await notes.addEntry(db, owner(res), paramId(req), v.parse(v.noteEntrySchema, req.body).body));
  });
  r.delete('/:id/entries/:entryId', async (req, res) => {
    await notes.deleteEntry(db, owner(res), paramId(req), paramId(req, 'entryId'));
    res.status(204).end();
  });
  r.post('/:id/checklist', async (req, res) => {
    res.status(201).json(await notes.addChecklistItem(db, owner(res), paramId(req), v.parse(v.noteChecklistSchema, req.body).body));
  });
  r.put('/:id/checklist/:itemId', async (req, res) => {
    res.json(await notes.updateChecklistItem(db, owner(res), paramId(req), paramId(req, 'itemId'), v.parse(v.noteChecklistUpdateSchema, req.body)));
  });
  r.delete('/:id/checklist/:itemId', async (req, res) => {
    await notes.deleteChecklistItem(db, owner(res), paramId(req), paramId(req, 'itemId'));
    res.status(204).end();
  });
  r.post('/:id/attachments/upload', async (req, res) => {
    res.json(await notes.requestAttachmentUpload(db, storage, owner(res), paramId(req), v.parse(v.noteUploadSchema, req.body)));
  });
  r.post('/:id/attachments', async (req, res) => {
    res.status(201).json(await notes.addAttachment(db, storage, owner(res), paramId(req), v.parse(v.noteAttachmentSchema, req.body)));
  });
  return r;
}
