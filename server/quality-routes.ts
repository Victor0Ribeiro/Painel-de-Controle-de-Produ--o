import express, { type Request } from 'express';
import { requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import * as quality from './domain/quality.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** /api/replacements (scrap replacement approval) and /api/quality (rework, scrap, FPY). */
export function qualityRoutes(db: Db): express.Router {
  const r = express.Router();
  const decide = requirePermission('replacements.decide');

  r.get('/replacements', requirePermission('orders.read'), async (req, res) => {
    res.json(await quality.listReplacements(db, v.parse(v.replacementQuery, req.query)));
  });
  r.post('/replacements/:id/approve', decide, async (req, res) => {
    res.json(await quality.approveReplacement(db, paramId(req), v.parse(v.decisionSchema, req.body ?? {}).note ?? null));
  });
  r.post('/replacements/:id/reject', decide, async (req, res) => {
    res.json(await quality.rejectReplacement(db, paramId(req), v.parse(v.decisionSchema, req.body ?? {}).note ?? ''));
  });
  r.get('/quality', requirePermission('quality.read'), async (req, res) => {
    const { from, to } = v.parse(v.periodQuery, req.query);
    res.json(await quality.qualityReport(db, from, to));
  });
  return r;
}
