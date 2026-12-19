import express, { type Request, type Response } from 'express';
import { currentUser } from './auth.ts';
import type { Db } from './db.ts';
import * as scopes from './domain/task-scopes.ts';
import { loadViewer, type TaskViewer } from './domain/tasks-access.ts';
import * as tasks from './domain/tasks.ts';
import * as v from './validation.ts';

const paramId = (req: Request, name = 'id'): number => v.parse(v.idParam, req.params[name]);

/**
 * /api/tasks and /api/task-scopes. Every logged-in person reaches them; what each one sees and may change is
 * decided in the domain (tasks-access.ts), from the person logged in — never from values sent by the browser.
 */
export function tasksRoutes(db: Db): express.Router {
  const r = express.Router();
  const viewer = (res: Response): Promise<TaskViewer> => loadViewer(db, currentUser(res));

  r.get('/tasks', async (req, res) => {
    const q = v.parse(v.taskQuery, req.query);
    res.json(await tasks.listTasks(db, await viewer(res), {
      scopeId: q.scope, sectorId: q.sector, assigneeId: q.assignee, mine: q.mine === '1', status: q.status, q: q.q, allDone: q.done === 'all',
    }));
  });
  r.get('/tasks/meta', async (_req, res) => { res.json(await tasks.taskMeta(db, await viewer(res))); });
  r.get('/tasks/mine/count', async (_req, res) => { res.json({ open: await tasks.myOpenCount(db, currentUser(res).id) }); });
  r.get('/tasks/:id', async (req, res) => { res.json(await tasks.getTask(db, await viewer(res), paramId(req))); });
  r.post('/tasks', async (req, res) => {
    res.status(201).json(await tasks.createTask(db, await viewer(res), v.parse(v.taskCreateSchema, req.body)));
  });
  r.put('/tasks/:id', async (req, res) => {
    res.json(await tasks.updateTask(db, await viewer(res), paramId(req), v.parse(v.taskSchema, req.body)));
  });
  r.put('/tasks/:id/status', async (req, res) => {
    res.json(await tasks.setStatus(db, await viewer(res), paramId(req), v.parse(v.taskStatusSchema, req.body)));
  });
  r.delete('/tasks/:id', async (req, res) => { await tasks.deleteTask(db, await viewer(res), paramId(req)); res.status(204).end(); });
  r.post('/tasks/:id/items', async (req, res) => {
    res.status(201).json(await tasks.addItem(db, await viewer(res), paramId(req), v.parse(v.taskItemSchema, req.body).body));
  });
  r.put('/tasks/:id/items/:itemId', async (req, res) => {
    res.json(await tasks.updateItem(db, await viewer(res), paramId(req), paramId(req, 'itemId'), v.parse(v.taskItemUpdateSchema, req.body)));
  });
  r.delete('/tasks/:id/items/:itemId', async (req, res) => {
    await tasks.deleteItem(db, await viewer(res), paramId(req), paramId(req, 'itemId'));
    res.status(204).end();
  });
  r.post('/tasks/:id/comments', async (req, res) => {
    res.status(201).json(await tasks.addComment(db, await viewer(res), paramId(req), v.parse(v.taskCommentSchema, req.body).message));
  });

  r.get('/task-scopes', async (req, res) => {
    res.json(await scopes.listScopes(db, await viewer(res), { closed: v.parse(v.taskScopeQuery, req.query).closed === '1' }));
  });
  r.get('/task-scopes/:id', async (req, res) => { res.json(await scopes.getScope(db, await viewer(res), paramId(req))); });
  r.post('/task-scopes', async (req, res) => {
    res.status(201).json(await scopes.createScope(db, await viewer(res), v.parse(v.taskScopeSchema, req.body)));
  });
  r.put('/task-scopes/:id', async (req, res) => {
    res.json(await scopes.updateScope(db, await viewer(res), paramId(req), v.parse(v.taskScopeUpdateSchema, req.body)));
  });
  r.delete('/task-scopes/:id', async (req, res) => { await scopes.deleteScope(db, await viewer(res), paramId(req)); res.status(204).end(); });
  return r;
}
