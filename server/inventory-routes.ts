import express, { type Request } from 'express';
import { currentUser, requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import { AppError, notFound, one } from './domain/common.ts';
import { isValidCode, STEP_CODE_LENGTH } from './domain/codes.ts';
import * as locations from './domain/locations.ts';
import { listMovements } from './domain/movements.ts';
import { getOrder } from './domain/orders.ts';
import * as plates from './domain/plates.ts';
import { can } from './permissions.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** Wrong step codes per person before a pause: guessing 14 random digits is pointless, and this keeps it so. */
const STEP_LOOKUP_MAX_MISSES = 20;
const STEP_LOOKUP_WINDOW_MS = 10 * 60 * 1000;

class MissLimiter {
  private readonly misses = new Map<string, { count: number; resetAt: number }>();

  blocked(key: string, now = Date.now()): boolean {
    const entry = this.misses.get(key);
    if (!entry || entry.resetAt < now) return false;
    return entry.count >= STEP_LOOKUP_MAX_MISSES;
  }

  miss(key: string, now = Date.now()): void {
    const entry = this.misses.get(key);
    if (!entry || entry.resetAt < now) this.misses.set(key, { count: 1, resetAt: now + STEP_LOOKUP_WINDOW_MS });
    else entry.count += 1;
  }
}

/**
 * Locations (/api/locations), license plates (/api/plates), stock movements (/api/movements) and the
 * lookup of a step by the 14 digits of its QR (/api/steps/:code).
 */
export function inventoryRoutes(db: Db): express.Router {
  const r = express.Router();
  const read = requirePermission('stock.read');
  const move = requirePermission('plates.move');
  const limiter = new MissLimiter();
  const canManage = (res: express.Response): locations.CanManage => (kind) =>
    can(currentUser(res), kind === 'CONSUMO' ? 'locations.consumption' : 'locations.storage');

  r.get('/locations', read, async (req, res) => {
    const q = v.parse(v.locationQuery, req.query);
    res.json(await locations.listLocations(db, { kind: q.kind, q: q.q, includeInactive: q.all === '1' }));
  });
  r.get('/locations/labels', read, async (req, res) => {
    const ids = v.parse(v.locationIdsQuery, req.query).ids.split(',').map(Number);
    res.json(await locations.locationsForLabels(db, ids));
  });
  r.get('/locations/:code', read, async (req, res) => { res.json(await locations.getLocation(db, String(req.params.code))); });
  r.post('/locations', async (req, res) => {
    res.status(201).json(await locations.createLocation(db, v.parse(v.locationSchema, req.body), canManage(res)));
  });
  r.put('/locations/:id', async (req, res) => {
    res.json(await locations.updateLocation(db, paramId(req), v.parse(v.locationUpdateSchema, req.body), canManage(res)));
  });

  r.get('/plates', read, async (req, res) => {
    const q = v.parse(v.plateQuery, req.query);
    res.json(await plates.listPlates(db, { itemId: q.item, q: q.q, includeClosed: q.closed === '1' }));
  });
  r.get('/plates/labels', read, async (req, res) => {
    const codes = v.parse(v.platesForLabelsQuery, req.query).codes.split(',');
    res.json(await Promise.all(codes.map((code) => plates.getPlate(db, code).then(({ movements: _m, children: _c, ...plate }) => plate))));
  });
  r.get('/plates/:code', read, async (req, res) => { res.json(await plates.getPlate(db, String(req.params.code))); });
  r.post('/plates/:code/transfer', move, async (req, res) => {
    const input = v.parse(v.plateTransferSchema, req.body);
    res.json(await plates.transfer(db, String(req.params.code), input.toLocation, input.qty ?? null));
  });
  r.post('/plates/:code/split', move, async (req, res) => {
    res.json(await plates.split(db, String(req.params.code), v.parse(v.plateSplitSchema, req.body).qty));
  });
  r.post('/plates/address', move, async (req, res) => {
    res.status(201).json(await plates.address(db, v.parse(v.addressLooseSchema, req.body)));
  });

  r.get('/movements', read, async (req, res) => {
    const q = v.parse(v.movementQuery, req.query);
    res.json(await listMovements(db, {
      itemId: q.item, q: q.q, plateCode: q.plate, locationCode: q.location, type: q.type, orderId: q.order,
      from: q.from, to: q.to, limit: q.limit, offset: q.offset,
    }));
  });

  r.get('/orders/:id/picking-sources', requirePermission('picking'), async (req, res) => {
    res.json(await plates.pickingSources(db, paramId(req)));
  });

  r.get('/steps/:code', requirePermission('production.report'), async (req, res) => {
    const key = String(currentUser(res).id);
    if (limiter.blocked(key)) throw new AppError(429, 'Muitos códigos errados seguidos. Espere alguns minutos e leia o QR de novo.');
    const code = v.parse(v.stepCodeParam, String(req.params.code ?? '').replace(/\D/g, ''));
    const step = isValidCode(code, STEP_CODE_LENGTH)
      ? await one<{ id: number; order_id: number }>(db, 'SELECT id, order_id FROM mrp.order_operations WHERE qr_code = ?', code)
      : undefined;
    if (!step) {
      limiter.miss(key);
      throw notFound('Etapa com este código (folhas antigas: reimprima a OP)');
    }
    res.json({ operationId: step.id, order: await getOrder(db, step.order_id) });
  });
  return r;
}
