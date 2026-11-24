import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db.ts';
import { AppError, todayStamp } from './domain/common.ts';
import * as exec from './domain/execution.ts';
import * as exporter from './domain/export.ts';
import * as items from './domain/items.ts';
import * as orders from './domain/orders.ts';
import * as queue from './domain/queue.ts';
import * as reports from './domain/reports.ts';
import * as resources from './domain/resources.ts';
import * as stock from './domain/stock.ts';
import * as v from './validation.ts';

const paramId = (req: Request, name = 'id'): number => v.parse(v.idParam, req.params[name]);

function itemRoutes(db: Db): express.Router {
  const r = express.Router();
  r.get('/', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    res.json(items.listItems(db, { q, type }));
  });
  r.post('/', (req, res) => { res.status(201).json(items.createItem(db, v.parse(v.itemSchema, req.body))); });
  r.get('/:id', (req, res) => { res.json(items.getItem(db, paramId(req))); });
  r.put('/:id', (req, res) => { res.json(items.updateItem(db, paramId(req), v.parse(v.itemSchema, req.body))); });
  r.put('/:id/bom', (req, res) => { res.json(items.setBom(db, paramId(req), v.parse(v.bomSchema, req.body).lines)); });
  r.put('/:id/routing', (req, res) => { res.json(items.setRouting(db, paramId(req), v.parse(v.routingSchema, req.body).steps)); });
  r.put('/:id/process', (req, res) => { res.json(items.setItemProcess(db, paramId(req), v.parse(v.itemProcessSchema, req.body))); });
  r.get('/:id/explosion', (req, res) => {
    const { quantity } = v.parse(v.previewQuerySchema, req.query);
    res.json(items.explode(db, paramId(req), quantity));
  });
  r.get('/:id/order-preview', (req, res) => {
    const { quantity, generateChildren } = v.parse(v.previewQuerySchema, req.query);
    res.json(orders.previewOrder(db, paramId(req), quantity, generateChildren !== '0'));
  });
  return r;
}

function orderRoutes(db: Db): express.Router {
  const r = express.Router();
  const filtersFrom = (req: Request) => {
    const { ids, topLevelOnly, ...query } = v.parse(v.orderQuerySchema, req.query);
    return { ids: ids?.split(',').map(Number), filters: { ...query, topLevelOnly: topLevelOnly !== undefined } };
  };
  r.get('/', (req, res) => { res.json(orders.listOrders(db, filtersFrom(req).filters)); });
  r.get('/export.xlsx', async (req, res) => {
    const buffer = await exporter.ordersWorkbook(exporter.selectOrders(db, filtersFrom(req)));
    const stamp = todayStamp();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ordens-producao-${stamp}.xlsx"`);
    res.send(buffer);
  });
  r.post('/', (req, res) => { res.status(201).json(orders.createOrder(db, v.parse(v.createOrderSchema, req.body))); });
  r.get('/:id', (req, res) => { res.json(orders.getOrder(db, paramId(req))); });
  r.patch('/:id', (req, res) => { res.json(orders.updateOrderHeader(db, paramId(req), v.parse(v.orderHeaderSchema, req.body))); });
  r.post('/:id/cancel', (req, res) => { res.json(orders.cancelOrder(db, paramId(req), v.parse(v.cancelSchema, req.body ?? {}).reason ?? null)); });
  r.post('/:id/pick-all', (req, res) => {
    const input = v.parse(v.pickAllSchema, req.body ?? {});
    res.json(exec.pickAll(db, paramId(req), input.operatorId ?? null, input.operationId ?? null));
  });
  return r;
}

function operationRoutes(db: Db): express.Router {
  const r = express.Router();
  r.put('/:id/assignment', (req, res) => {
    const id = paramId(req);
    queue.assignOperation(db, id, v.parse(v.assignmentInput, req.body));
    res.json(orders.getOrder(db, queue.getOperationRef(db, id).order_id));
  });
  r.post('/:id/start', (req, res) => {
    res.json(exec.startOperation(db, paramId(req), v.parse(v.startSchema, req.body ?? {}).operatorId ?? null));
  });
  r.post('/:id/finish', (req, res) => { res.json(exec.finishOperation(db, paramId(req), v.parse(v.finishSchema, req.body ?? {}))); });
  r.post('/:id/reopen', (req, res) => {
    res.json(exec.reopenOperation(db, paramId(req), v.parse(v.startSchema, req.body ?? {}).operatorId ?? null));
  });
  return r;
}

function resourceRoutes(db: Db): express.Router {
  const r = express.Router();
  const all = (req: Request): boolean => req.query.all === '1';
  r.get('/processes', (_req, res) => { res.json(resources.listProcesses(db)); });
  r.get('/workstations', (req, res) => { res.json(resources.listWorkstations(db, all(req))); });
  r.post('/workstations', (req, res) => { res.status(201).json(resources.createWorkstation(db, v.parse(v.workstationSchema, req.body))); });
  r.put('/workstations/:id', (req, res) => { res.json(resources.updateWorkstation(db, paramId(req), v.parse(v.workstationSchema, req.body))); });
  r.get('/operators', (req, res) => { res.json(resources.listOperators(db, all(req))); });
  r.post('/operators', (req, res) => { res.status(201).json(resources.createOperator(db, v.parse(v.operatorSchema, req.body))); });
  r.put('/operators/:id', (req, res) => { res.json(resources.updateOperator(db, paramId(req), v.parse(v.operatorSchema, req.body))); });
  r.get('/stock', (req, res) => { res.json(stock.listStock(db, v.parse(v.stockQuerySchema, req.query))); });
  r.get('/stock/:id', (req, res) => { res.json(stock.getItemStock(db, paramId(req))); });
  r.put('/materials/:id/pick',(req, res) => { res.json(exec.pickMaterial(db, paramId(req), v.parse(v.pickSchema, req.body))); });
  return r;
}

function queueRoutes(db: Db): express.Router {
  const r = express.Router();
  r.get('/', (_req, res) => { res.json(queue.listQueueSummary(db)); });
  r.get('/search', (req, res) => { res.json(queue.searchQueues(db, typeof req.query.q === 'string' ? req.query.q : '')); });
  r.post('/transfer', (req, res) => {
    const input = v.parse(v.transferSchema, req.body);
    queue.transferOperation(db, input.operationId, input.fromOperatorId, input.toOperatorId);
    res.json(queue.getQueue(db, input.toOperatorId));
  });
  r.get('/:id', (req, res) => { res.json(queue.getQueue(db, paramId(req))); });
  r.put('/:id', (req, res) => { res.json(queue.reorderQueue(db, paramId(req), v.parse(v.reorderSchema, req.body).operationIds)); });
  return r;
}

function reportRoutes(db: Db): express.Router {
  const r = express.Router();
  r.get('/dashboard', (_req, res) => { res.json(reports.dashboard(db)); });
  r.get('/board', (_req, res) => { res.json(reports.productionBoard(db)); });
  r.get('/history', (req, res) => { res.json(reports.operationHistory(db, v.parse(v.historyQuerySchema, req.query))); });
  r.get('/events', (req, res) => {
    const { from, to } = v.parse(v.historyQuerySchema, req.query);
    res.json(reports.listEvents(db, { from, to, limit: 500 }));
  });
  return r;
}

/** Maps domain and SQLite errors to JSON responses without leaking internals. */
function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('UNIQUE constraint failed')) {
    res.status(409).json({ error: 'Já existe um registro com esse código/nome.' });
    return;
  }
  if (message.includes('FOREIGN KEY constraint failed')) {
    res.status(409).json({ error: 'Registro referenciado não existe ou está em uso.' });
    return;
  }
  if (error instanceof SyntaxError) {
    res.status(400).json({ error: 'JSON inválido.' });
    return;
  }
  console.error('[api] erro inesperado:', error);
  res.status(500).json({ error: 'Erro interno no servidor.' });
}

export function createApp(db: Db, staticDir?: string): express.Express {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/items', itemRoutes(db));
  app.use('/api/orders', orderRoutes(db));
  app.use('/api/operations', operationRoutes(db));
  app.use('/api/queues', queueRoutes(db));
  app.use('/api/reports', reportRoutes(db));
  app.use('/api', resourceRoutes(db));
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Rota não encontrada.' }); });

  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api).*/, (_req, res) => { res.sendFile(join(staticDir, 'index.html')); });
  }
  app.use(errorHandler);
  return app;
}
