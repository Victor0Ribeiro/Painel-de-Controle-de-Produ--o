import express, { type Request, type Response } from 'express';
import { currentUser, requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import * as machines from './domain/machines.ts';
import * as maintenance from './domain/maintenance.ts';
import { maintenanceReport } from './domain/maintenance-report.ts';
import { can } from './permissions.ts';
import type { FileStorage } from './storage.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** The logged-in person and whether they answer tickets (perfil Manutenção). */
const requester = (res: Response): maintenance.Requester => {
  const user = currentUser(res);
  return { id: user.id, maintenance: can(user, 'maintenance.work') };
};

/** /api/machines and /api/maintenance — machine registry, maintenance tickets and indicators. */
export function maintenanceRoutes(db: Db, storage: FileStorage): express.Router {
  const r = express.Router();
  const open = requirePermission('maintenance.open');
  const manageMachines = requirePermission('maintenance.machines');

  // Everyone may list machines (to open a ticket); only maintenance/PPCP/TI edit them.
  r.get('/machines', open, async (req, res) => {
    res.json(await machines.listMachines(db, { activeOnly: req.query.active === '1' }));
  });
  r.get('/machines/:id', open, async (req, res) => {
    const id = paramId(req);
    res.json({ machine: await machines.getMachine(db, id), history: await maintenance.listMaintenance(db, { status: 'todos', machineId: id }) });
  });
  r.post('/machines', manageMachines, async (req, res) => {
    res.status(201).json(await machines.createMachine(db, v.parse(v.machineSchema, req.body)));
  });
  r.put('/machines/:id', manageMachines, async (req, res) => {
    res.json(await machines.updateMachine(db, paramId(req), v.parse(v.machineSchema, req.body)));
  });

  r.get('/maintenance', open, async (req, res) => {
    const { mine, ...filters } = v.parse(v.maintenanceQuery, req.query);
    res.json(await maintenance.listMaintenance(db, { ...filters, openedBy: mine ? currentUser(res).id : undefined }));
  });
  r.get('/maintenance/workers', requirePermission('maintenance.work'), async (_req, res) => { res.json(await maintenance.listWorkers(db)); });
  r.get('/maintenance/report', requirePermission('maintenance.reports'), async (req, res) => {
    const { from, to } = v.parse(v.periodQuery, req.query);
    res.json(await maintenanceReport(db, from, to));
  });
  r.post('/maintenance', open, async (req, res) => {
    res.status(201).json(await maintenance.openMaintenance(db, v.parse(v.maintenanceOpenSchema, req.body), requester(res)));
  });
  r.get('/maintenance/:id', open, async (req, res) => { res.json(await maintenance.getMaintenance(db, paramId(req))); });
  r.put('/maintenance/:id', open, async (req, res) => {
    res.json(await maintenance.editMaintenance(db, paramId(req), v.parse(v.maintenanceEditSchema, req.body), requester(res)));
  });
  r.post('/maintenance/:id/status', requirePermission('maintenance.work'), async (req, res) => {
    const { status, note } = v.parse(v.maintenanceStatusSchema, req.body);
    res.json(await maintenance.changeStatus(db, paramId(req), status, note ?? null, requester(res)));
  });
  r.post('/maintenance/:id/comments', open, async (req, res) => {
    res.json(await maintenance.addComment(db, paramId(req), v.parse(v.commentSchema, req.body).message, requester(res)));
  });
  r.post('/maintenance/:id/photos/upload', open, async (req, res) => {
    res.json(await maintenance.requestPhotoUpload(db, storage, paramId(req), v.parse(v.photoUploadSchema, req.body), requester(res)));
  });
  r.post('/maintenance/:id/photos', open, async (req, res) => {
    res.status(201).json(await maintenance.addPhoto(db, storage, paramId(req), v.parse(v.photoSchema, req.body), requester(res)));
  });
  r.get('/maintenance-photos/:id', open, async (req, res) => {
    res.redirect(302, await maintenance.photoUrl(db, storage, paramId(req)));
  });
  r.post('/maintenance/:id/close', requirePermission('maintenance.work'), async (req, res) => {
    res.json(await maintenance.closeMaintenance(db, paramId(req), v.parse(v.maintenanceCloseSchema, req.body), requester(res)));
  });
  return r;
}
