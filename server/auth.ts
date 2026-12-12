import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Db } from './db.ts';
import { runAs, type Actor } from './context.ts';
import { AppError, nowStamp, one, run } from './domain/common.ts';
import { can, capabilitiesOf, type Capability, type Principal } from './permissions.ts';
import { hashSecret, MIN_PASSWORD_LENGTH, PIN_PATTERN, verifySecret } from './secrets.ts';
import * as v from './validation.ts';

const COOKIE = 'mrp_session';
const SESSION_HOURS = 12;
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Account lock: every LOCK_EVERY wrong attempts in a row lock it, doubling from LOCK_BASE_MINUTES up to a day. */
const LOCK_EVERY = 5;
const LOCK_BASE_MINUTES = 15;
const LOCK_MAX_MINUTES = 24 * 60;

/** Minutes the account stays locked after this many wrong attempts in a row (0 = not locked). */
export function lockMinutes(failures: number): number {
  if (failures <= 0 || failures % LOCK_EVERY !== 0) return 0;
  return Math.min(LOCK_BASE_MINUTES * 2 ** (failures / LOCK_EVERY - 1), LOCK_MAX_MINUTES);
}

/** How the person logged in: office staff by e-mail + password, shop floor by badge + PIN. */
export type LoginMethod = 'office' | 'badge';

interface SessionPayload {
  id: number;
  method: LoginMethod;
  exp: number;
  /** The person's session_version at login; a PIN/password change bumps it and ends the session. */
  sv: number;
}

const sign = (data: string, secret: string): string => createHmac('sha256', secret).update(data).digest('base64url');

export function createToken(id: number, method: LoginMethod, secret: string, now = Date.now(), sessionVersion = 0): string {
  const payload: SessionPayload = { id, method, exp: now + SESSION_HOURS * 3600 * 1000, sv: sessionVersion };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${data}.${sign(data, secret)}`;
}

export function verifyToken(token: string, secret: string, now = Date.now()): SessionPayload | null {
  const [data, signature] = token.split('.');
  if (!data || !signature) return null;
  const expected = Buffer.from(sign(data, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as SessionPayload;
    if (typeof payload.id !== 'number' || typeof payload.exp !== 'number' || payload.exp < now) return null;
    if (payload.method !== 'office' && payload.method !== 'badge') return null;
    // Tokens issued before session versions existed count as version 0.
    return { ...payload, sv: typeof payload.sv === 'number' ? payload.sv : 0 };
  } catch {
    return null;
  }
}

/** SESSION_SECRET signs the login cookie. Required in production; locally a random one is used. */
export function resolveSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET ausente ou curta (mínimo 32 caracteres).');
  }
  console.warn('[auth] SESSION_SECRET não definida: usando uma chave temporária (logins expiram ao reiniciar).');
  return randomBytes(32).toString('hex');
}

export class LoginLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max = LOGIN_MAX_ATTEMPTS, windowMs = LOGIN_WINDOW_MS) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** Records an attempt; false when the key is over the limit. */
  allow(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt < now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.max;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}

export interface SessionUser extends Principal, Actor {
  method: LoginMethod;
  mustChange: boolean;
  ledSectorId: number | null;
  sessionVersion: number;
}

interface CredentialRow {
  id: number;
  name: string;
  registration: string;
  active: number;
  is_master: number;
  must_change_secret: number;
  pin_hash: string | null;
  password_hash: string | null;
  locked_until: string | null;
}

const CREDENTIAL_SELECT = 'SELECT id, name, registration, active, is_master, must_change_secret, pin_hash, password_hash, locked_until FROM mrp.operators';

function assertNotLocked(row: CredentialRow): void {
  if (row.locked_until && row.locked_until > nowStamp()) {
    throw new AppError(429, `Acesso bloqueado por tentativas erradas. Tente de novo depois das ${row.locked_until.slice(11, 16)} ou peça ao RH/TI um PIN novo.`);
  }
}

/** Counts a wrong PIN/password for the person (atomically) and locks the account every LOCK_EVERY in a row. */
async function recordFailure(db: Db, id: number): Promise<void> {
  const row = await one<{ failed_logins: number }>(db, 'UPDATE mrp.operators SET failed_logins = failed_logins + 1 WHERE id = ? RETURNING failed_logins', id);
  const minutes = lockMinutes(row?.failed_logins ?? 0);
  if (minutes > 0) await run(db, 'UPDATE mrp.operators SET locked_until = ? WHERE id = ?', nowStamp(new Date(Date.now() + minutes * 60_000)), id);
}

/** Roles and status are read from the database on every request, so removing access is immediate. */
async function loadUser(db: Db, id: number, method: LoginMethod): Promise<SessionUser | null> {
  // One round trip: this runs before every API request.
  const row = await one<{ id: number; name: string; registration: string; active: number; is_master: number; must_change_secret: number; session_version: number; roles: string | null; led_sector_id: number | null }>(
    db,
    `SELECT o.id, o.name, o.registration, o.active, o.is_master, o.must_change_secret, o.session_version,
            (SELECT string_agg(r.role, ',' ORDER BY r.role) FROM mrp.operator_roles r WHERE r.operator_id = o.id) AS roles,
            (SELECT s.id FROM mrp.sectors s WHERE s.leader_id = o.id ORDER BY s.id LIMIT 1) AS led_sector_id
     FROM mrp.operators o WHERE o.id = ?`,
    id,
  );
  if (!row || !row.active) return null;
  return {
    id: row.id, name: row.name, registration: row.registration, roles: row.roles ? row.roles.split(',') : [], master: row.is_master === 1,
    method, mustChange: row.must_change_secret === 1, ledSectorId: row.led_sector_id, sessionVersion: Number(row.session_version),
  };
}

type SessionCheck = { user: SessionUser } | { user: null; reason: 'none' | 'inactive' | 'stale' };

/** The logged-in person for the request cookie: none, deactivated, a session from before a PIN/password change, or ok. */
async function sessionUser(db: Db, secret: string, req: Request): Promise<SessionCheck> {
  const token = readCookie(req, COOKIE);
  const session = token ? verifyToken(token, secret) : null;
  if (!session) return { user: null, reason: 'none' };
  const user = await loadUser(db, session.id, session.method);
  if (!user) return { user: null, reason: 'inactive' };
  if (user.sessionVersion !== session.sv) return { user: null, reason: 'stale' };
  return { user };
}

const SESSION_ERROR: Record<'none' | 'inactive' | 'stale', string> = {
  none: 'Faça login para continuar.',
  inactive: 'Seu acesso foi desativado.',
  stale: 'Seu PIN ou senha mudou. Entre de novo.',
};

const publicUser = (user: SessionUser) => ({
  id: user.id, name: user.name, registration: user.registration, roles: user.roles, master: user.master,
  method: user.method, mustChange: user.mustChange, ledSectorId: user.ledSectorId, capabilities: capabilitiesOf(user),
});

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

function setSessionCookie(req: Request, res: Response, token: string | null): void {
  const attributes = ['Path=/', 'HttpOnly', 'SameSite=Lax', token ? `Max-Age=${SESSION_HOURS * 3600}` : 'Max-Age=0'];
  if (req.secure) attributes.push('Secure');
  res.setHeader('Set-Cookie', `${COOKIE}=${token ? encodeURIComponent(token) : ''}; ${attributes.join('; ')}`);
}

const TOO_MANY = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';

/** /api/auth: office login, badge login, change of provisional secret, logout and current user. */
export function authRoutes(db: Db, secret: string, limiter = new LoginLimiter()): express.Router {
  const r = express.Router();
  const ip = (req: Request) => req.ip ?? 'unknown';

  const finishLogin = async (req: Request, res: Response, row: CredentialRow, method: LoginMethod) => {
    await run(db, 'UPDATE mrp.operators SET last_login_at = ?, failed_logins = 0, locked_until = NULL WHERE id = ?', nowStamp(), row.id);
    const user = await loadUser(db, row.id, method);
    if (!user) throw new AppError(401, 'Acesso desativado.');
    setSessionCookie(req, res, createToken(row.id, method, secret, Date.now(), user.sessionVersion));
    res.json(publicUser(user));
  };

  r.post('/office', async (req, res) => {
    const input = v.parse(v.officeLoginSchema, req.body);
    const key = `office:${ip(req)}:${input.email.toLowerCase()}`;
    if (!limiter.allow(key)) throw new AppError(429, TOO_MANY);
    const row = await one<CredentialRow>(db, `${CREDENTIAL_SELECT} WHERE email = ? AND active = 1`, input.email.trim().toLowerCase());
    if (row) assertNotLocked(row);
    if (!row || !(await verifySecret(input.password, row.password_hash))) {
      if (row) await recordFailure(db, row.id);
      throw new AppError(401, 'E-mail ou senha incorretos.');
    }
    limiter.reset(key);
    await finishLogin(req, res, row, 'office');
  });

  r.post('/badge', async (req, res) => {
    const input = v.parse(v.badgeLoginSchema, req.body);
    const key = `badge:${ip(req)}`;
    if (!limiter.allow(key)) throw new AppError(429, TOO_MANY);
    const row = await one<CredentialRow>(db, `${CREDENTIAL_SELECT} WHERE lower(registration) = lower(?) AND active = 1`, input.registration.trim());
    if (row && !row.pin_hash) throw new AppError(401, 'Este crachá ainda não tem PIN. Procure o PPCP, RH ou TI.');
    if (row) assertNotLocked(row);
    if (!row || !(await verifySecret(input.pin, row.pin_hash))) {
      if (row) await recordFailure(db, row.id);
      throw new AppError(401, 'Crachá ou PIN incorretos.');
    }
    limiter.reset(key);
    await finishLogin(req, res, row, 'badge');
  });

  r.post('/logout', (req, res) => {
    setSessionCookie(req, res, null);
    res.json({ ok: true });
  });

  r.get('/me', async (req, res) => {
    const check = await sessionUser(db, secret, req);
    if (!check.user) {
      if (check.reason !== 'none') setSessionCookie(req, res, null);
      res.status(401).json({ error: SESSION_ERROR[check.reason] });
      return;
    }
    res.json(publicUser(check.user));
  });

  /** Replaces the provisional PIN (badge login) or password (office login) with the person's own. */
  r.post('/change-secret', async (req, res) => {
    const check = await sessionUser(db, secret, req);
    if (!check.user) throw new AppError(401, SESSION_ERROR[check.reason]);
    const session = check.user;
    const input = v.parse(v.changeSecretSchema, req.body);
    const row = await one<CredentialRow>(db, `${CREDENTIAL_SELECT} WHERE id = ? AND active = 1`, session.id);
    if (!row) throw new AppError(401, 'Acesso desativado.');
    const isPin = session.method === 'badge';
    assertNotLocked(row);
    if (!(await verifySecret(input.current, isPin ? row.pin_hash : row.password_hash))) {
      await recordFailure(db, row.id);
      throw new AppError(400, isPin ? 'PIN atual incorreto.' : 'Senha atual incorreta.');
    }
    if (isPin && !PIN_PATTERN.test(input.next)) throw new AppError(400, 'O novo PIN deve ter de 4 a 6 números.');
    if (!isPin && input.next.length < MIN_PASSWORD_LENGTH) throw new AppError(400, `A nova senha deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
    if (input.next === input.current) throw new AppError(400, 'Escolha um valor diferente do atual.');
    const hash = await hashSecret(input.next);
    // New version: sessions open elsewhere with the old secret end; this one gets a fresh cookie.
    await run(db, `UPDATE mrp.operators SET ${isPin ? 'pin_hash' : 'password_hash'} = ?, must_change_secret = 0, session_version = session_version + 1 WHERE id = ?`, hash, row.id);
    const user = await loadUser(db, row.id, session.method);
    if (!user) throw new AppError(401, 'Acesso desativado.');
    setSessionCookie(req, res, createToken(user.id, session.method, secret, Date.now(), user.sessionVersion));
    res.json(publicUser(user));
  });

  return r;
}

/** Rejects requests without a valid session and makes the user available to event logging. */
export function requireAuth(db: Db, secret: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const check = await sessionUser(db, secret, req);
    if (!check.user) {
      if (check.reason !== 'none') setSessionCookie(req, res, null);
      res.status(401).json({ error: SESSION_ERROR[check.reason] });
      return;
    }
    const user = check.user;
    // A provisional PIN/password must be replaced before anything else (only /api/auth/* stays open).
    if (user.mustChange) {
      res.status(403).json({ error: `Crie ${user.method === 'badge' ? 'seu PIN' : 'sua senha'} antes de continuar.`, mustChange: true });
      return;
    }
    res.locals.user = user;
    runAs({ id: user.id, name: user.name, registration: user.registration }, () => next());
  };
}

export const currentUser = (res: Response): SessionUser => res.locals.user as SessionUser;

/** Route guard: the logged-in user needs the capability (masters always pass). */
export function requirePermission(capability: Capability) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    if (!can(currentUser(res), capability)) {
      res.status(403).json({ error: 'Seu perfil não tem acesso a esta função.' });
      return;
    }
    next();
  };
}
