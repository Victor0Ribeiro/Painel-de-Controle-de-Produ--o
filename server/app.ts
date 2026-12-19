import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { authRoutes, currentUser, requireAuth, requirePermission as need, resolveSessionSecret, type LoginLimiter } from './auth.ts';
import type { Db } from './db.ts';
import { AppError, todayStamp } from './domain/common.ts';
import * as drawings from './domain/drawings.ts';
import * as exec from './domain/execution.ts';
import * as exporter from './domain/export.ts';
import { homeSummary } from './domain/home.ts';
import * as items from './domain/items.ts';
import * as orders from './domain/orders.ts';
import * as paints from './domain/paints.ts';
import * as queue from './domain/queue.ts';
import * as reports from './domain/reports.ts';
import * as resources from './domain/resources.ts';
import * as stock from './domain/stock.ts';
import { peopleRoutes } from './people-routes.ts';
import { qualityRoutes } from './quality-routes.ts';
import { floorRoutes } from './floor-routes.ts';
import { maintenanceRoutes } from './maintenance-routes.ts';
import { supplyRoutes } from './supply-routes.ts';
import { inventoryRoutes } from './inventory-routes.ts';
import { salesRoutes } from './sales-routes.ts';
import { notesRoutes } from './notes-routes.ts';
import { tasksRoutes } from './tasks-routes.ts';
import { SECURITY_HEADERS } from './csp.ts';
import { pushFromEnv, type PushService } from './domain/push.ts';
import { maybeRunTaskJobs } from './domain/task-jobs.ts';
import { LocalStorage, storageFromEnv, type FileStorage } from './storage.ts';
import * as v from './validation.ts';

/*
 * Every route declares the capability it needs (see permissions.ts). Hiding menus in the
 * browser is convenience only: these guards are the protection.
 */

const paramId = (req: Request, name = 'id'): number => v.parse(v.idParam, req.params[name]);
const queryText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

function itemRoutes(db: Db, storage: FileStorage): express.Router {
  const r = express.Router();
  const read = need('items.read');
  const write = need('items.write');
  const drawingsWrite = need('drawings.write');
  r.get('/', read, async (req, res) => { res.json(await items.listItems(db, { q: queryText(req.query.q), type: queryText(req.query.type) })); });
  r.get('/next-code', write, async (_req, res) => { res.json({ code: await items.nextItemCode(db) }); });
  r.post('/', write, async (req, res) => { res.status(201).json(await items.createItem(db, v.parse(v.itemSchema, req.body))); });
  r.get('/:id/drawings', read, async (req, res) => { res.json(await drawings.listDrawings(db, paramId(req))); });
  r.post('/:id/drawings/upload', drawingsWrite, async (req, res) => {
    res.json(await drawings.requestUpload(db, storage, paramId(req), v.parse(v.uploadRequestSchema, req.body)));
  });
  r.post('/:id/drawings', drawingsWrite, async (req, res) => {
    res.status(201).json(await drawings.addRevision(db, storage, paramId(req), v.parse(v.revisionSchema, req.body)));
  });
  r.get('/:id', read, async (req, res) => { res.json(await items.getItem(db, paramId(req))); });
  r.put('/:id', write, async (req, res) => { res.json(await items.updateItem(db, paramId(req), v.parse(v.itemSchema, req.body))); });
  r.put('/:id/bom', write, async (req, res) => { res.json(await items.setBom(db, paramId(req), v.parse(v.bomSchema, req.body).lines)); });
  r.put('/:id/routing', write, async (req, res) => { res.json(await items.setRouting(db, paramId(req), v.parse(v.routingSchema, req.body).steps)); });
  r.put('/:id/process', write, async (req, res) => { res.json(await items.setItemProcess(db, paramId(req), v.parse(v.itemProcessSchema, req.body))); });
  r.get('/:id/explosion', read, async (req, res) => {
    const { quantity } = v.parse(v.previewQuerySchema, req.query);
    res.json(await items.explode(db, paramId(req), quantity));
  });
  r.get('/:id/order-preview', need('orders.write'), async (req, res) => {
    const { quantity, generateChildren } = v.parse(v.previewQuerySchema, req.query);
    res.json(await orders.previewOrder(db, paramId(req), quantity, generateChildren !== '0'));
  });
  return r;
}

function orderRoutes(db: Db): express.Router {
  const r = express.Router();
  const read = need('orders.read');
  const write = need('orders.write');
  const filtersFrom = (req: Request) => {
    const { ids, topLevelOnly, ...query } = v.parse(v.orderQuerySchema, req.query);
    return { ids: ids?.split(',').map(Number), filters: { ...query, topLevelOnly: topLevelOnly !== undefined } };
  };
  r.get('/', read, async (req, res) => { res.json(await orders.listOrders(db, filtersFrom(req).filters)); });
  r.get('/export.xlsx', need('orders.export'), async (req, res) => {
    const buffer = await exporter.ordersWorkbook(await exporter.selectOrders(db, filtersFrom(req)));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ordens-producao-${todayStamp()}.xlsx"`);
    res.send(buffer);
  });
  r.post('/', write, async (req, res) => { res.status(201).json(await orders.createOrder(db, v.parse(v.createOrderSchema, req.body))); });
  r.get('/:id', read, async (req, res) => { res.json(await orders.getOrder(db, paramId(req))); });
  r.patch('/:id', write, async (req, res) => { res.json(await orders.updateOrderHeader(db, paramId(req), v.parse(v.orderHeaderSchema, req.body))); });
  r.post('/:id/cancel', write, async (req, res) => {
    res.json(await orders.cancelOrder(db, paramId(req), v.parse(v.cancelSchema, req.body ?? {}).reason ?? null));
  });
  r.post('/:id/pick-all', need('picking'), async (req, res) => {
    const input = v.parse(v.pickAllSchema, req.body ?? {});
    res.json(await exec.pickAll(db, paramId(req), input.operatorId ?? null, input.operationId ?? null));
  });
  return r;
}

function operationRoutes(db: Db): express.Router {
  const r = express.Router();
  const report = need('production.report');
  r.put('/:id/assignment', need('production.assign'), async (req, res) => {
    const id = paramId(req);
    await queue.assignOperation(db, id, v.parse(v.assignmentInput, req.body));
    res.json(await orders.getOrder(db, (await queue.getOperationRef(db, id)).order_id));
  });
  r.post('/:id/start', report, async (req, res) => {
    res.json(await exec.startOperation(db, paramId(req), v.parse(v.startSchema, req.body ?? {}).operatorId ?? null));
  });
  r.post('/:id/finish', report, async (req, res) => { res.json(await exec.finishOperation(db, paramId(req), v.parse(v.finishSchema, req.body ?? {}))); });
  r.get('/:id', report, async (req, res) => {
    const id = paramId(req);
    res.json({ operationId: id, order: await orders.getOrder(db, (await queue.getOperationRef(db, id)).order_id) });
  });
  r.post('/:id/report', report, async (req, res) => { res.json(await exec.reportOperation(db, paramId(req), v.parse(v.reportSchema, req.body ?? {}))); });
  r.post('/:id/rework', report, async (req, res) => { res.json(await exec.reportRework(db, paramId(req), v.parse(v.reworkSchema, req.body ?? {}))); });
  r.post('/:id/reopen', report, async (req, res) => {
    res.json(await exec.reopenOperation(db, paramId(req), v.parse(v.startSchema, req.body ?? {}).operatorId ?? null));
  });
  return r;
}

/** Processes, workstations and the operator list used by pickers; registration of people is in /api/people. */
function resourceRoutes(db: Db): express.Router {
  const r = express.Router();
  const includeInactive = (req: Request): boolean => req.query.all === '1';
  const write = need('resources.write');
  r.get('/processes', async (_req, res) => { res.json(await resources.listProcesses(db)); });
  r.get('/workstations', async (req, res) => { res.json(await resources.listWorkstations(db, includeInactive(req))); });
  r.post('/workstations', write, async (req, res) => { res.status(201).json(await resources.createWorkstation(db, v.parse(v.workstationSchema, req.body))); });
  r.put('/workstations/:id', write, async (req, res) => { res.json(await resources.updateWorkstation(db, paramId(req), v.parse(v.workstationSchema, req.body))); });
  r.get('/operators', async (req, res) => { res.json(await resources.listOperators(db, includeInactive(req))); });
  r.get('/stock', need('stock.read'), async (req, res) => { res.json(await stock.listStock(db, v.parse(v.stockQuerySchema, req.query))); });
  r.get('/stock/:id', need('stock.read'), async (req, res) => { res.json(await stock.getItemStock(db, paramId(req))); });
  r.put('/materials/:id/pick', need('picking'), async (req, res) => { res.json(await exec.pickMaterial(db, paramId(req), v.parse(v.pickSchema, req.body))); });
  return r;
}

function queueRoutes(db: Db): express.Router {
  const r = express.Router();
  const read = need('queues.read');
  const assign = need('production.assign');
  r.get('/', read, async (_req, res) => { res.json(await queue.listQueueSummary(db)); });
  r.get('/search', read, async (req, res) => { res.json(await queue.searchQueues(db, queryText(req.query.q) ?? '')); });
  r.post('/transfer', assign, async (req, res) => {
    const input = v.parse(v.transferSchema, req.body);
    await queue.transferOperation(db, input.operationId, input.fromOperatorId, input.toOperatorId);
    res.json(await queue.getQueue(db, input.toOperatorId));
  });
  r.get('/:id', read, async (req, res) => { res.json(await queue.getQueue(db, paramId(req))); });
  r.put('/:id', assign, async (req, res) => { res.json(await queue.reorderQueue(db, paramId(req), v.parse(v.reorderSchema, req.body).operationIds)); });
  return r;
}

/** Paints for painted items, and links to drawing files. */
function catalogRoutes(db: Db, storage: FileStorage): express.Router {
  const r = express.Router();
  const write = need('paints.write');
  r.get('/paints', need('items.read'), async (_req, res) => { res.json(await paints.listPaints(db)); });
  r.post('/paints', write, async (req, res) => { res.status(201).json(await paints.createPaint(db, v.parse(v.paintSchema, req.body))); });
  r.put('/paints/:id', write, async (req, res) => { res.json(await paints.updatePaint(db, paramId(req), v.parse(v.paintSchema, req.body))); });
  // Opens the file: redirects to a short-lived signed link.
  r.get('/drawing-revisions/:id/file', need('items.read'), async (req, res) => {
    res.redirect(302, await drawings.revisionUrl(db, storage, paramId(req)));
  });
  return r;
}

function reportRoutes(db: Db): express.Router {
  const r = express.Router();
  const read = need('reports.read');
  r.get('/dashboard', read, async (_req, res) => { res.json(await reports.dashboard(db)); });
  r.get('/board', need('production.board'), async (_req, res) => { res.json(await reports.productionBoard(db)); });
  r.get('/history', read, async (req, res) => { res.json(await reports.operationHistory(db, v.parse(v.historyQuerySchema, req.query))); });
  r.get('/events', read, async (req, res) => {
    const { from, to } = v.parse(v.historyQuerySchema, req.query);
    res.json(await reports.listEvents(db, { from, to, limit: 500 }));
  });
  return r;
}

/** Postgres error codes we can explain to the user. */
const PG_MESSAGES: Record<string, [number, string]> = {
  '23505': [409, 'Já existe um registro com esse código/nome.'],
  '23503': [409, 'Registro referenciado não existe ou está em uso.'],
  '23514': [400, 'Valor fora do permitido.'],
};

/** Maps domain and database errors to JSON responses without leaking internals. */
function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
  const known = PG_MESSAGES[code];
  if (known) {
    res.status(known[0]).json({ error: known[1] });
    return;
  }
  if (typeof error === 'object' && error !== null && 'type' in error && error.type === 'entity.too.large') {
    res.status(413).json({ error: 'Arquivo grande demais.' });
    return;
  }
  if (error instanceof SyntaxError) {
    res.status(400).json({ error: 'JSON inválido.' });
    return;
  }
  console.error('[api] erro inesperado:', error);
  res.status(500).json({ error: 'Erro interno no servidor.' });
}

function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  // API answers carry personal data: never kept by the browser or a proxy cache.
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
}

export interface AppOptions {
  /** Built frontend (dist) to serve — local server only; on Vercel the CDN serves it. */
  staticDir?: string;
  sessionSecret?: string;
  limiter?: LoginLimiter;
  /** Drawing files; default: Supabase Storage when configured, else a local folder. */
  storage?: FileStorage;
  /** Phone alerts; default: Web Push when VAPID keys are configured, else off. */
  push?: PushService;
}

const DEFAULT_UPLOADS_DIR = join(process.cwd(), 'data', 'uploads');

/** The dashv2 workbook import is the only request allowed to carry a large body. */
const IMPORT_BODY_LIMIT = '8mb';

export function createApp(db: Db, options: AppOptions = {}): express.Express {
  const secret = options.sessionSecret ?? resolveSessionSecret();
  const storage = options.storage ?? storageFromEnv(secret, process.env.UPLOADS_DIR ?? DEFAULT_UPLOADS_DIR);
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeaders);
  // Local file links are signed, so they work without the session cookie (like Supabase's).
  if (storage instanceof LocalStorage) app.use('/api/files', storage.routes());
  app.use('/api/people/import', express.json({ limit: IMPORT_BODY_LIMIT }));
  app.use(express.json({ limit: '1mb' }));

  // Health check (no login): reports the database round trip, used to watch latency in production.
  app.get('/api/health', async (_req, res) => {
    const started = performance.now();
    await db.query('SELECT 1');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, db_ms: Math.round(performance.now() - started), region: process.env.VERCEL_REGION ?? null });
  });
  const push = options.push ?? pushFromEnv();
  app.use('/api/auth', authRoutes(db, secret, options.limiter));
  app.use('/api', requireAuth(db, secret));
  // Home page: numbers per area, limited to what this person's profile shows. Opening it also runs the tasks'
  // routine (repeating tasks, morning summary on the phone).
  app.get('/api/home', async (_req, res) => {
    await maybeRunTaskJobs(db, push);
    res.json(await homeSummary(db, currentUser(res)));
  });
  app.use('/api/items', itemRoutes(db, storage));
  app.use('/api', catalogRoutes(db, storage));
  app.use('/api/orders', orderRoutes(db));
  app.use('/api/operations', operationRoutes(db));
  app.use('/api/queues', queueRoutes(db));
  app.use('/api/reports', reportRoutes(db));
  app.use('/api', peopleRoutes(db));
  app.use('/api', salesRoutes(db));
  app.use('/api', qualityRoutes(db));
  app.use('/api', supplyRoutes(db));
  app.use('/api', inventoryRoutes(db));
  app.use('/api', floorRoutes(db));
  app.use('/api/notes', notesRoutes(db, storage));
  app.use('/api', tasksRoutes(db, push));
  app.use('/api', maintenanceRoutes(db, storage, push));
  app.use('/api', resourceRoutes(db));
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Rota não encontrada.' }); });

  const { staticDir } = options;
  if (staticDir && existsSync(staticDir)) {
    // Built files carry a hash in their name: the browser keeps them without asking again.
    app.use('/assets', express.static(join(staticDir, 'assets'), { immutable: true, maxAge: '365d' }));
    app.use(express.static(staticDir));
    app.get(/^(?!\/api).*/, (_req, res) => { res.sendFile(join(staticDir, 'index.html')); });
  }
  app.use(errorHandler);
  return app;
}
