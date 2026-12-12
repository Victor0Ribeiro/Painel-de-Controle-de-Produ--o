import express, { type Request } from 'express';
import { requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import * as capacity from './domain/capacity.ts';
import * as stops from './domain/workstation-stops.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** Shop floor: workstation stops (/api/workstation-stops) and load per workstation (/api/capacity). */
export function floorRoutes(db: Db): express.Router {
  const r = express.Router();
  const report = requirePermission('production.stops');

  r.get('/workstation-stops', requirePermission('production.board'), async (req, res) => {
    if (req.query.from || req.query.to) {
      const { from, to } = v.parse(v.periodQuery, req.query);
      res.json(await stops.listStops(db, from, to));
      return;
    }
    res.json(await stops.listOpenStops(db));
  });
  r.post('/workstation-stops', report, async (req, res) => { res.status(201).json(await stops.openStop(db, v.parse(v.stopSchema, req.body))); });
  r.post('/workstation-stops/:id/close', report, async (req, res) => { res.json(await stops.closeStop(db, paramId(req))); });

  r.get('/capacity', requirePermission('capacity.read'), async (_req, res) => { res.json(await capacity.workstationLoad(db)); });
  r.put('/capacity/workstations/:id', requirePermission('resources.write'), async (req, res) => {
    await capacity.setWorkstationHours(db, paramId(req), v.parse(v.workstationHoursSchema, req.body).hoursPerDay);
    res.json({ ok: true });
  });
  return r;
}
