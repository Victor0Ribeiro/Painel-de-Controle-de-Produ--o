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
  r.put('/people/:id', manage, async (req, res) => { res.json(await people.updatePerson(db, paramId(req), v.parse(v.personSchema, req.body))); });
  r.post('/people/:id/secret', manage, async (req, res) => {
    res.json(await people.setProvisionalSecret(db, paramId(req), v.parse(v.provisionalSecretSchema, req.body)));
  });
  r.put('/people/:id/scores', async (req, res) => {
    const id = paramId(req);
    const scope = evaluationScope(res, 'people.evaluate');
    if (scope !== null && (await people.getPerson(db, id)).sector_id !== scope) {
      throw new AppError(403, 'Você só avalia pessoas do setor que lidera.');
    }
    await people.setScores(db, id, v.parse(v.scoresSchema, req.body).scores);
    res.json(await people.evaluationData(db, scope));
  });

  r.get('/sectors', async (_req, res) => { res.json(await people.listSectors(db)); });
  r.post('/sectors', manage, async (req, res) => { res.status(201).json(await people.createSector(db, v.parse(v.sectorSchema, req.body))); });
  r.put('/sectors/:id', manage, async (req, res) => { res.json(await people.updateSector(db, paramId(req), v.parse(v.sectorSchema, req.body))); });

  r.get('/skills', async (_req, res) => { res.json(await people.listSkills(db)); });
  r.post('/skills', manage, async (req, res) => { res.status(201).json(await people.createSkill(db, v.parse(v.skillSchema, req.body).name)); });
  r.delete('/skills/:id', manage, async (req, res) => { res.json(await people.deleteSkill(db, paramId(req))); });

  r.get('/evaluations', async (_req, res) => { res.json(await people.evaluationData(db, evaluationScope(res, 'people.dashboard'))); });
  return r;
}
