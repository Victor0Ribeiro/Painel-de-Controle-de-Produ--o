import express, { type Request, type Response } from 'express';
import { currentUser, requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import * as machines from './domain/machines.ts';
import * as maintenance from './domain/maintenance.ts';
import * as plans from './domain/maintenance-plans.ts';
import { maintenanceReport } from './domain/maintenance-report.ts';
import { TV_BLOCKS, type MaintenanceDetail } from './domain/maintenance-types.ts';
import { machineOee } from './domain/oee.ts';
import * as push from './domain/push.ts';
import { tvPanel } from './domain/tv-panel.ts';
import { can } from './permissions.ts';
import type { FileStorage } from './storage.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/** The logged-in person and whether they answer tickets (perfil Manutenção). */
const requester = (res: Response): maintenance.Requester => {
  const user = currentUser(res);
  return { id: user.id, maintenance: can(user, 'maintenance.work') };
};

/** Costs are for the maintenance team and management; everyone else follows the ticket without them. */
const forViewer = (res: Response, detail: MaintenanceDetail): MaintenanceDetail => {
  const user = currentUser(res);
  return can(user, 'maintenance.work') || can(user, 'maintenance.reports') ? detail : maintenance.hideCosts(detail);
};

/** /api/machines, /api/maintenance, /api/tv — machines, tickets, preventive plans, indicators, phone alerts, TV panel. */
export function maintenanceRoutes(db: Db, storage: FileStorage, pushService: push.PushService = { publicKey: null, send: null }): express.Router {
  const r = express.Router();
  const open = requirePermission('maintenance.open');
  const work = requirePermission('maintenance.work');
  const manageMachines = requirePermission('maintenance.machines');
  const reports = requirePermission('maintenance.reports');
  const detail = async (res: Response, id: number) => forViewer(res, await maintenance.getMaintenance(db, id));

  // Everyone may list machines (to open a ticket); only maintenance/PPCP/TI edit them.
  r.get('/machines', open, async (req, res) => {
    res.json(await machines.listMachines(db, { activeOnly: req.query.active === '1' }));
  });
  r.get('/machines/:id', open, async (req, res) => {
    const id = paramId(req);
    const [machine, history, parts] = await Promise.all([
      machines.getMachine(db, id), maintenance.listMaintenance(db, { status: 'todos', machineId: id }), machines.listMachineParts(db, id),
    ]);
    res.json({ machine, history, parts });
  });
  r.post('/machines', manageMachines, async (req, res) => {
    res.status(201).json(await machines.createMachine(db, v.parse(v.machineSchema, req.body)));
  });
  r.put('/machines/:id', manageMachines, async (req, res) => {
    res.json(await machines.updateMachine(db, paramId(req), v.parse(v.machineSchema, req.body)));
  });
  r.post('/machines/:id/parts', manageMachines, async (req, res) => {
    const input = v.parse(v.machinePartSchema, req.body);
    res.json(await machines.addMachinePart(db, paramId(req), input.itemId, input.notes ?? null));
  });
  r.delete('/machines/:id/parts/:itemId', manageMachines, async (req, res) => {
    res.json(await machines.removeMachinePart(db, paramId(req), v.parse(v.idParam, req.params.itemId)));
  });

  // Preventive plans (the screens that list tickets also open the ones that came due).
  r.get('/maintenance-plans', manageMachines, async (req, res) => {
    await plans.generateDuePreventives(db);
    res.json(await plans.listPlans(db, v.parse(v.planQuery, req.query)));
  });
  r.post('/maintenance-plans', manageMachines, async (req, res) => {
    const created = await plans.createPlan(db, v.parse(v.planSchema, req.body), currentUser(res).id);
    await plans.generateDuePreventives(db);
    res.status(201).json(await plans.getPlan(db, created.id));
  });
  r.put('/maintenance-plans/:id', manageMachines, async (req, res) => {
    await plans.updatePlan(db, paramId(req), v.parse(v.planSchema, req.body));
    await plans.generateDuePreventives(db);
    res.json(await plans.getPlan(db, paramId(req)));
  });

  r.get('/maintenance', open, async (req, res) => {
    await plans.generateDuePreventives(db);
    const { mine, ...filters } = v.parse(v.maintenanceQuery, req.query);
    res.json(await maintenance.listMaintenance(db, { ...filters, openedBy: mine ? currentUser(res).id : undefined }));
  });
  r.get('/maintenance/workers', work, async (_req, res) => { res.json(await maintenance.listWorkers(db)); });
  r.get('/maintenance/report', reports, async (req, res) => {
    const { from, to } = v.parse(v.periodQuery, req.query);
    await plans.generateDuePreventives(db);
    const [report, oee, criticalParts] = await Promise.all([
      maintenanceReport(db, from, to), machineOee(db, from, to), machines.criticalPartsBelowMinimum(db),
    ]);
    res.json({ ...report, oee, critical_parts: criticalParts });
  });
  r.post('/maintenance', open, async (req, res) => {
    const created = await maintenance.openMaintenance(db, v.parse(v.maintenanceOpenSchema, req.body), requester(res));
    // Serverless: the alert is sent before answering, or it could be cut off.
    await push.notifyUrgent(db, pushService, created).catch((error: Error) => console.warn('[push] falhou:', error.message));
    res.status(201).json(forViewer(res, created));
  });
  r.get('/maintenance/:id', open, async (req, res) => { res.json(await detail(res, paramId(req))); });
  r.put('/maintenance/:id', open, async (req, res) => {
    await maintenance.editMaintenance(db, paramId(req), v.parse(v.maintenanceEditSchema, req.body), requester(res));
    res.json(await detail(res, paramId(req)));
  });
  r.post('/maintenance/:id/status', work, async (req, res) => {
    const { status, note } = v.parse(v.maintenanceStatusSchema, req.body);
    res.json(await maintenance.changeStatus(db, paramId(req), status, note ?? null, requester(res)));
  });
  r.put('/maintenance/:id/checklist/:itemId', work, async (req, res) => {
    await plans.setChecklistResult(db, paramId(req), v.parse(v.idParam, req.params.itemId), v.parse(v.checklistSchema, req.body), currentUser(res).id);
    res.json(await detail(res, paramId(req)));
  });
  r.post('/maintenance/:id/comments', open, async (req, res) => {
    await maintenance.addComment(db, paramId(req), v.parse(v.commentSchema, req.body).message, requester(res));
    res.json(await detail(res, paramId(req)));
  });
  r.post('/maintenance/:id/photos/upload', open, async (req, res) => {
    res.json(await maintenance.requestPhotoUpload(db, storage, paramId(req), v.parse(v.photoUploadSchema, req.body), requester(res)));
  });
  r.post('/maintenance/:id/photos', open, async (req, res) => {
    await maintenance.addPhoto(db, storage, paramId(req), v.parse(v.photoSchema, req.body), requester(res));
    res.status(201).json(await detail(res, paramId(req)));
  });
  r.get('/maintenance-photos/:id', open, async (req, res) => {
    res.redirect(302, await maintenance.photoUrl(db, storage, paramId(req)));
  });
  r.post('/maintenance/:id/close', work, async (req, res) => {
    res.json(await maintenance.closeMaintenance(db, paramId(req), v.parse(v.maintenanceCloseSchema, req.body), requester(res)));
  });

  // Phone alerts: anyone turns them on for their own phone. Urgent tickets go only to the maintenance team;
  // tasks go only to the people involved in them.
  r.get('/push/key', (_req, res) => { res.json({ publicKey: pushService.publicKey }); });
  r.post('/push/subscribe', async (req, res) => {
    await push.saveSubscription(db, currentUser(res).id, v.parse(v.pushSubscriptionSchema, req.body));
    res.status(201).json({ ok: true });
  });
  r.post('/push/unsubscribe', async (req, res) => {
    await push.removeSubscription(db, currentUser(res).id, v.parse(v.pushUnsubscribeSchema, req.body).endpoint);
    res.json({ ok: true });
  });

  r.get('/tv', requirePermission('panel.tv'), async (req, res) => {
    await plans.generateDuePreventives(db);
    // ?blocos=qualidade,vendas… : extra blocks chosen on that TV; unknown names are ignored.
    const asked = typeof req.query.blocos === 'string' ? req.query.blocos.split(',') : [];
    res.json(await tvPanel(db, TV_BLOCKS.filter((b) => asked.includes(b))));
  });
  return r;
}
