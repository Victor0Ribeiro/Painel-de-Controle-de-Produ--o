import express, { type Request } from 'express';
import { requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import * as purchasing from './domain/purchasing.ts';
import * as shipping from './domain/shipping.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** Purchasing (/api/suppliers, /api/purchasing/*, /api/purchase-orders) and shipping (/api/shipping/*). */
export function supplyRoutes(db: Db): express.Router {
  const r = express.Router();
  const read = requirePermission('purchases.read');
  const write = requirePermission('purchases.write');

  r.get('/suppliers', read, async (_req, res) => { res.json(await purchasing.listSuppliers(db)); });
  r.post('/suppliers', write, async (req, res) => { res.status(201).json(await purchasing.createSupplier(db, v.parse(v.supplierSchema, req.body))); });
  r.put('/suppliers/:id', write, async (req, res) => { res.json(await purchasing.updateSupplier(db, paramId(req), v.parse(v.supplierSchema, req.body))); });

  r.get('/purchasing/suggestions', read, async (_req, res) => { res.json(await purchasing.purchaseSuggestions(db)); });
  r.get('/purchasing/items', read, async (_req, res) => { res.json(await purchasing.listItemPurchasing(db)); });
  r.put('/purchasing/items/:id', write, async (req, res) => {
    await purchasing.setItemPurchasing(db, paramId(req), v.parse(v.itemPurchasingSchema, req.body));
    res.json({ ok: true });
  });
  r.post('/purchasing/safety-orders', write, async (req, res) => {
    const { itemId, quantity } = v.parse(v.safetyOrderSchema, req.body);
    res.status(201).json(await purchasing.createSafetyOrder(db, itemId, quantity));
  });

  r.get('/purchase-orders', read, async (req, res) => {
    res.json(await purchasing.listPurchaseOrders(db, v.parse(v.purchaseStatusQuery, req.query.status || undefined)));
  });
  r.get('/purchase-orders/:id', read, async (req, res) => { res.json(await purchasing.getPurchaseOrder(db, paramId(req))); });
  r.post('/purchase-orders', write, async (req, res) => { res.status(201).json(await purchasing.createPurchaseOrder(db, v.parse(v.purchaseSchema, req.body))); });
  r.post('/purchase-orders/:id/receive', requirePermission('purchases.receive'), async (req, res) => {
    res.json(await purchasing.receivePurchase(db, paramId(req), v.parse(v.receiveSchema, req.body).lines));
  });
  r.post('/purchase-orders/:id/cancel', write, async (req, res) => { res.json(await purchasing.cancelPurchase(db, paramId(req))); });

  r.get('/shipping/ready', requirePermission('shipping.read'), async (_req, res) => { res.json(await shipping.shippableOrders(db)); });
  r.get('/shipping/shipments', requirePermission('shipping.read'), async (_req, res) => { res.json(await shipping.listShipments(db)); });
  r.post('/shipping/shipments', requirePermission('shipping.write'), async (req, res) => {
    res.status(201).json(await shipping.shipSalesOrder(db, v.parse(v.shipSchema, req.body)));
  });
  return r;
}
