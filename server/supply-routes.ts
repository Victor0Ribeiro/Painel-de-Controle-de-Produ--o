import express, { type Request } from 'express';
import { currentUser, requirePermission } from './auth.ts';
import { can } from './permissions.ts';
import type { Db } from './db.ts';
import * as scans from './domain/purchase-scans.ts';
import * as purchasing from './domain/purchasing.ts';
import * as receipts from './domain/receipts.ts';
import * as shipping from './domain/shipping.ts';
import * as adjustments from './domain/stock-adjustments.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/**
 * Purchasing (/api/suppliers, /api/purchasing/*, /api/purchase-orders), receiving (/api/receipts),
 * stock adjustment requests (/api/stock-adjustments) and shipping (/api/shipping/*).
 */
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
  r.get('/purchasing/scans', read, async (_req, res) => { res.json(await scans.listScans(db)); });
  r.get('/purchasing/scans/:id', read, async (req, res) => { res.json(await scans.getScan(db, paramId(req))); });
  r.post('/purchasing/scans', write, async (_req, res) => { res.status(201).json(await scans.runScan(db)); });
  r.post('/purchasing/scans/:id/order', write, async (req, res) => {
    res.status(201).json(await scans.orderFromScan(db, paramId(req), v.parse(v.scanOrderSchema, req.body)));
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
  r.post('/purchase-orders/:id/cancel', write, async (req, res) => { res.json(await purchasing.cancelPurchase(db, paramId(req))); });

  const receiving = requirePermission('receiving.read');
  const receive = requirePermission('receiving.write');
  r.get('/receipts', receiving, async (req, res) => { res.json(await receipts.listReceipts(db, v.parse(v.receiptStatusQuery, req.query.status || undefined))); });
  r.get('/receipts/receivable', receiving, async (_req, res) => { res.json(await receipts.receivableOrders(db)); });
  r.get('/receipts/:id', receiving, async (req, res) => { res.json(await receipts.getReceipt(db, paramId(req))); });
  r.post('/receipts', receive, async (req, res) => { res.status(201).json(await receipts.createReceipt(db, v.parse(v.receiptSchema, req.body))); });
  r.post('/receipts/:id/check', receive, async (req, res) => { res.json(await receipts.checkReceipt(db, paramId(req), v.parse(v.receiptCheckSchema, req.body))); });
  r.post('/receipts/:id/cancel', receive, async (req, res) => {
    res.json(await receipts.cancelReceipt(db, paramId(req), v.parse(v.receiptCancelSchema, req.body).reason));
  });

  // Anyone asks; Compras/PPCP see every request and decide, the others see only their own.
  const decide = requirePermission('stock.adjust.decide');
  r.get('/stock-adjustments', requirePermission('stock.adjust.request'), async (req, res) => {
    const query = v.parse(v.adjustmentQuery, req.query);
    const user = currentUser(res);
    const mine = query.mine === '1' || !can(user, 'stock.adjust.decide') ? user.id : undefined;
    res.json(await adjustments.listAdjustments(db, { status: query.status, mine }));
  });
  r.post('/stock-adjustments', requirePermission('stock.adjust.request'), async (req, res) => {
    res.status(201).json(await adjustments.requestAdjustment(db, v.parse(v.adjustmentSchema, req.body)));
  });
  r.post('/stock-adjustments/:id/approve', decide, async (req, res) => {
    res.json(await adjustments.approveAdjustment(db, paramId(req), v.parse(v.decisionSchema, req.body ?? {}).note ?? null));
  });
  r.post('/stock-adjustments/:id/reject', decide, async (req, res) => {
    res.json(await adjustments.rejectAdjustment(db, paramId(req), v.parse(v.adjustmentRejectSchema, req.body).note));
  });

  r.get('/shipping/ready', requirePermission('shipping.read'), async (_req, res) => { res.json(await shipping.shippableOrders(db)); });
  r.get('/shipping/shipments', requirePermission('shipping.read'), async (_req, res) => { res.json(await shipping.listShipments(db)); });
  r.post('/shipping/shipments', requirePermission('shipping.write'), async (req, res) => {
    res.status(201).json(await shipping.shipSalesOrder(db, v.parse(v.shipSchema, req.body)));
  });
  return r;
}
