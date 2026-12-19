import express, { type Request, type Response } from 'express';
import { currentUser } from './auth.ts';
import type { Db } from './db.ts';
import type { PushService } from './domain/push.ts';
import { maybeRunTaskJobs } from './domain/task-jobs.ts';
import { sendNotices, type TaskOutbox } from './domain/task-notify.ts';
import * as scopes from './domain/task-scopes.ts';
import * as templates from './domain/task-templates.ts';
import { loadViewer, type TaskViewer } from './domain/tasks-access.ts';
import * as tasks from './domain/tasks.ts';
import * as v from './validation.ts';

const paramId = (req: Request, name = 'id'): number => v.parse(v.idParam, req.params[name]);

/**
 * /api/tasks and /api/task-scopes. Every logged-in person reaches them; what each one sees and may change is
 * decided in the domain (tasks-access.ts), from the person logged in — never from values sent by the browser.
 * Phone alerts collected by a change are sent once it is saved.
 */
export function tasksRoutes(db: Db, push: PushService = { publicKey: null, send: null }): express.Router {
  const r = express.Router();
  const viewer = (res: Response): Promise<TaskViewer> => loadViewer(db, currentUser(res));
  /** Runs a change with an outbox, sends its alerts, answers its result. */
  const withAlerts = async <T>(change: (outbox: TaskOutbox) => Promise<T>): Promise<T> => {
    const outbox: TaskOutbox = [];
    const result = await change(outbox);
    await sendNotices(db, push, outbox);
    return result;
  };

  r.get('/tasks', async (req, res) => {
    await maybeRunTaskJobs(db, push);
    const q = v.parse(v.taskQuery, req.query);
    res.json(await tasks.listTasks(db, await viewer(res), {
      scopeId: q.scope, sectorId: q.sector, assigneeId: q.assignee, mine: q.mine === '1', status: q.status, q: q.q, allDone: q.done === 'all',
    }));
  });
  r.get('/tasks/meta', async (_req, res) => { res.json(await tasks.taskMeta(db, await viewer(res))); });
  r.get('/tasks/mine/count', async (_req, res) => {
    await maybeRunTaskJobs(db, push);
    res.json({ open: await tasks.myOpenCount(db, currentUser(res).id) });
  });
  r.get('/tasks/:id', async (req, res) => { res.json(await tasks.getTask(db, await viewer(res), paramId(req))); });
  r.post('/tasks', async (req, res) => {
    const input = v.parse(v.taskCreateSchema, req.body);
    const who = await viewer(res);
    res.status(201).json(await withAlerts((outbox) => tasks.createTask(db, who, input, outbox)));
  });
  r.put('/tasks/:id', async (req, res) => {
    const input = v.parse(v.taskSchema, req.body);
    const who = await viewer(res);
    res.json(await withAlerts((outbox) => tasks.updateTask(db, who, paramId(req), input, outbox)));
  });
  r.put('/tasks/:id/status', async (req, res) => {
    const input = v.parse(v.taskStatusSchema, req.body);
    const who = await viewer(res);
    res.json(await withAlerts((outbox) => tasks.setStatus(db, who, paramId(req), input, outbox)));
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
    const { message } = v.parse(v.taskCommentSchema, req.body);
    const who = await viewer(res);
    res.status(201).json(await withAlerts((outbox) => tasks.addComment(db, who, paramId(req), message, outbox)));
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

  r.get('/task-templates', async (_req, res) => { res.json(await templates.listTemplates(db, await viewer(res))); });
  r.get('/task-templates/:id', async (req, res) => { res.json(await templates.getTemplate(db, await viewer(res), paramId(req))); });
  // A repeating template whose first date is today creates today's task right away, not at the next routine run.
  const createDue = (): Promise<number> => withAlerts((outbox) => templates.generateDueTasks(db, undefined, outbox));
  r.post('/task-templates', async (req, res) => {
    const saved = await templates.createTemplate(db, await viewer(res), v.parse(v.taskTemplateSchema, req.body));
    if (saved.next_run) await createDue();
    res.status(201).json(saved.next_run ? await templates.getTemplate(db, await viewer(res), saved.id) : saved);
  });
  r.put('/task-templates/:id', async (req, res) => {
    const saved = await templates.updateTemplate(db, await viewer(res), paramId(req), v.parse(v.taskTemplateSchema, req.body));
    if (saved.next_run && !saved.paused) await createDue();
    res.json(saved.next_run ? await templates.getTemplate(db, await viewer(res), saved.id) : saved);
  });
  r.delete('/task-templates/:id', async (req, res) => { await templates.deleteTemplate(db, await viewer(res), paramId(req)); res.status(204).end(); });
  r.post('/task-templates/:id/run', async (req, res) => {
    const who = await viewer(res);
    res.status(201).json(await withAlerts((outbox) => templates.runTemplate(db, who, paramId(req), outbox)));
  });
  return r;
}
