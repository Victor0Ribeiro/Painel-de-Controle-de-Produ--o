import express, { type Request, type Response } from 'express';
import { currentUser, requirePermission } from './auth.ts';
import type { Db } from './db.ts';
import { AppError } from './domain/common.ts';
import * as people from './domain/people.ts';
import { can } from './permissions.ts';
import * as v from './validation.ts';

const paramId = (req: Request): number => v.parse(v.idParam, req.params.id);

/**
 * Sector the user may see on the evaluation screens: null = every sector (PPCP/RH/TI),
 * a number = only the sector they lead. Anyone else is refused.
 */
function evaluationScope(res: Response, capability: 'people.dashboard' | 'people.evaluate'): number | null {
  const user = currentUser(res);
  if (can(user, capability)) return null;
  if (user.ledSectorId !== null) return user.ledSectorId;
  throw new AppError(403, 'Seu perfil não tem acesso a esta função.');
}

/** /api/people, /api/sectors, /api/skills, /api/evaluations — collaborators, roles and skill scores. */
export function peopleRoutes(db: Db): express.Router {
  const r = express.Router();
  const manage = requirePermission('people.manage');

  r.get('/people', manage, async (_req, res) => { res.json(await people.listPeople(db)); });
  r.post('/people', manage, async (req, res) => {
    const { pin, password, ...input } = v.parse(v.createPersonSchema, req.body);
    res.status(201).json(await people.createPerson(db, input, { pin, password }));
  });
  r.post('/people/import', manage, async (req, res) => {
    const input = v.parse(v.importSchema, req.body);
    res.json(await people.importDashv2(db, Buffer.from(input.file, 'base64'), input.dryRun ?? false));
  });
  /** Only a master changes a master account (password, e-mail, roles, status). */
  const protectMaster = async (res: Response, personId: number): Promise<void> => {
    if (!currentUser(res).master && (await people.getPerson(db, personId)).is_master) {
      throw new AppError(403, 'Só o usuário mestre altera a conta mestre.');
    }
  };
  r.put('/people/:id', manage, async (req, res) => {
    await protectMaster(res, paramId(req));
    res.json(await people.updatePerson(db, paramId(req), v.parse(v.personSchema, req.body)));
  });
  r.post('/people/:id/secret', manage, async (req, res) => {
    await protectMaster(res, paramId(req));
    res.json(await people.setProvisionalSecret(db, paramId(req), v.parse(v.provisionalSecretSchema, req.body)));
  });
  /** Who may score or write notes about this person; returns the evaluator's sector scope. */
  const evaluatorScope = async (res: Response, personId: number): Promise<number | null> => {
    const scope = evaluationScope(res, 'people.evaluate');
    if (personId === currentUser(res).id) throw new AppError(403, 'Ninguém avalia a si mesmo.');
    if (scope !== null && (await people.getPerson(db, personId)).sector_id !== scope) {
      throw new AppError(403, 'Você só avalia pessoas do setor que lidera.');
    }
    return scope;
  };

  r.put('/people/:id/scores', async (req, res) => {
    const id = paramId(req);
    const scope = await evaluatorScope(res, id);
    await people.setScores(db, id, v.parse(v.scoresSchema, req.body).scores);
    res.json(await people.evaluationData(db, scope));
  });
  r.get('/people/:id/notes', async (req, res) => {
    const id = paramId(req);
    if (id !== currentUser(res).id) await evaluatorScope(res, id);
    res.json(await people.listBehaviorNotes(db, id));
  });
  r.post('/people/:id/notes', async (req, res) => {
    const id = paramId(req);
    await evaluatorScope(res, id);
    res.status(201).json(await people.addBehaviorNote(db, id, v.parse(v.behaviorNoteSchema, req.body).note, currentUser(res).id));
  });
  r.delete('/behavior-notes/:id', async (req, res) => {
    const note = await people.getBehaviorNote(db, paramId(req));
    await evaluatorScope(res, note.operator_id);
    res.json(await people.deleteBehaviorNote(db, note.id));
  });
  /** Anyone logged in: their own scores and notes, read-only. */
  r.get('/evaluations/me', async (_req, res) => { res.json(await people.ownEvaluation(db, currentUser(res).id)); });

  r.get('/sectors', async (_req, res) => { res.json(await people.listSectors(db)); });
  r.post('/sectors', manage, async (req, res) => { res.status(201).json(await people.createSector(db, v.parse(v.sectorSchema, req.body))); });
  r.put('/sectors/:id', manage, async (req, res) => { res.json(await people.updateSector(db, paramId(req), v.parse(v.sectorSchema, req.body))); });

  r.get('/skills', async (_req, res) => { res.json(await people.listSkills(db)); });
  r.post('/skills', manage, async (req, res) => { res.status(201).json(await people.createSkill(db, v.parse(v.skillSchema, req.body).name)); });
  r.delete('/skills/:id', manage, async (req, res) => { res.json(await people.deleteSkill(db, paramId(req))); });

  r.get('/evaluations', async (_req, res) => { res.json(await people.evaluationData(db, evaluationScope(res, 'people.dashboard'))); });
  return r;
}
