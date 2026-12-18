import express, { type Request } from 'express';
import { currentUser } from './auth.ts';
import type { Db } from './db.ts';
import * as notes from './domain/notes.ts';
import * as v from './validation.ts';

const paramId = (req: Request, name = 'id'): number => v.parse(v.idParam, req.params[name]);

/**
 * Personal notes (/api/notes). Every logged-in person may use them; the owner is always whoever is logged in,
 * never a value sent by the browser.
 */
export function notesRoutes(db: Db): express.Router {
  const r = express.Router();
  const owner = (res: express.Response): number => currentUser(res).id;

  r.get('/', async (req, res) => {
    const q = v.parse(v.noteQuery, req.query);
    res.json(await notes.listThreads(db, owner(res), { done: q.done === '1', q: q.q }));
  });
  r.get('/count', async (_req, res) => { res.json({ open: await notes.openCount(db, owner(res)) }); });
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
  return r;
}
