import express, { type Request } from 'express';
import { currentUser, requirePermission } from './auth.ts';
import { AppError } from './domain/common.ts';
import { can } from './permissions.ts';
import type { Db } from './db.ts';
import * as sales from './domain/sales.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** /api/customers and /api/sales-orders — the commercial side (phase 2b-1). */
export function salesRoutes(db: Db): express.Router {
  const r = express.Router();
  const read = requirePermission('sales.read');
  const write = requirePermission('sales.write');

  r.get('/customers', read, async (_req, res) => { res.json(await sales.listCustomers(db)); });
  r.post('/customers', write, async (req, res) => {
    res.status(201).json(await sales.createCustomer(db, v.parse(v.customerSchema, req.body)));
  });
  r.put('/customers/:id', write, async (req, res) => {
    res.json(await sales.updateCustomer(db, paramId(req), v.parse(v.customerSchema, req.body)));
  });

  r.get('/sales-orders', read, async (req, res) => {
    const status = v.parse(v.salesStatusQuery, req.query.status || undefined);
    res.json(await sales.listSalesOrders(db, status));
  });
  // Before /:id so it is not taken as an id.
  r.get('/sales-orders/next-number', write, async (_req, res) => { res.json({ number: await sales.peekNextSalesNumber(db) }); });
  r.get('/sales-orders/:id', read, async (req, res) => { res.json(await sales.getSalesOrder(db, paramId(req))); });
  r.post('/sales-orders', write, async (req, res) => {
    res.status(201).json(await sales.createSalesOrder(db, v.parse(v.salesOrderSchema, req.body)));
  });
  r.put('/sales-orders/:id', write, async (req, res) => {
    res.json(await sales.updateSalesOrder(db, paramId(req), v.parse(v.salesOrderSchema, req.body)));
  });
  r.post('/sales-orders/:id/send', write, async (req, res) => { res.json(await sales.sendSalesOrder(db, paramId(req))); });
  const approve = requirePermission('sales.approve');
  r.get('/sales-orders/:id/approval', approve, async (req, res) => { res.json(await sales.approvalPlan(db, paramId(req))); });
  r.post('/sales-orders/:id/approve', approve, async (req, res) => { res.json(await sales.approveSalesOrder(db, paramId(req))); });
  r.post('/sales-orders/:id/reject', approve, async (req, res) => {
    res.json(await sales.rejectSalesOrder(db, paramId(req), v.parse(v.rejectSchema, req.body).reason));
  });
  r.post('/sales-orders/:id/cancel', write, async (req, res) => {
    const id = paramId(req);
    // Cancelling an approved order also cancels its production orders: PPCP only.
    if ((await sales.getSalesOrder(db, id)).status === 'APROVADA' && !can(currentUser(res), 'sales.approve')) {
      throw new AppError(403, 'Pedido aprovado só pode ser cancelado pelo PPCP, porque cancela as OPs dele.');
    }
    res.json(await sales.cancelSalesOrder(db, id));
  });

  return r;
}
