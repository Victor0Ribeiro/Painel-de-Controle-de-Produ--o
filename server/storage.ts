import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import express, { type Request, type Response } from 'express';
import { AppError } from './domain/common.ts';

/*
 * Where drawing files live. Production: a private Supabase Storage bucket; the browser uploads
 * straight to it with a short-lived signed URL (so files never pass through the Vercel function,
 * which caps request bodies at ~4.5 MB). Local server and tests: a folder on disk, with links
 * signed by the session secret.
 */

export const DRAWINGS_BUCKET = 'drawings';
const UPLOAD_TTL_SECONDS = 15 * 60;
const DOWNLOAD_TTL_SECONDS = 10 * 60;
const MAX_LOCAL_UPLOAD = '25mb';

/** Only paths created by the server are accepted: items/<itemId>/, maintenance/<id>/ or notes/<noteId>/ + <uuid>.<ext>. */
export const STORAGE_PATH = /^(items|maintenance|notes)\/\d+\/[0-9a-f-]{36}\.(pdf|png|jpg|webp)$/;

/** Uploaded file paths come from the browser: only server-shaped paths under the expected folder are accepted. */
export const isStoragePathUnder = (path: string, prefix: string): boolean => STORAGE_PATH.test(path) && path.startsWith(prefix);

export interface UploadTarget {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
}

export interface FileStorage {
  /** Short-lived URL the browser PUTs the file to. */
  createUpload(path: string, contentType: string): Promise<UploadTarget>;
  /** Size in bytes of a stored file, or null when it is not there. */
  sizeOf(path: string): Promise<number | null>;
  /** Short-lived URL to view the file. */
  createDownloadUrl(path: string): Promise<string>;
}

/* ---------- Supabase Storage (REST API) ---------- */

export class SupabaseStorage implements FileStorage {
  private readonly base: string;
  private readonly key: string;
  private readonly bucket: string;

  constructor(url: string, serviceKey: string, bucket = DRAWINGS_BUCKET) {
    this.base = `${url.replace(/\/+$/, '')}/storage/v1`;
    this.key = serviceKey;
    this.bucket = bucket;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.key}`, apikey: this.key, ...extra };
  }

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    const response = await fetch(`${this.base}${path}`, init);
    if (!response.ok) {
      console.error('[storage] Supabase respondeu', response.status, await response.text().catch(() => ''));
      throw new AppError(502, 'Não foi possível acessar o armazenamento de desenhos. Tente de novo.');
    }
    return (await response.json()) as T;
  }

  async createUpload(path: string, contentType: string): Promise<UploadTarget> {
    const { url } = await this.call<{ url: string }>(`/object/upload/sign/${this.bucket}/${path}`, {
      method: 'POST', headers: this.headers(),
    });
    return { url: `${this.base}${url}`, method: 'PUT', headers: { 'Content-Type': contentType, 'x-upsert': 'false' } };
  }

  async sizeOf(path: string): Promise<number | null> {
    const response = await fetch(`${this.base}/object/authenticated/${this.bucket}/${path}`, { method: 'HEAD', headers: this.headers() });
    if (response.status === 400 || response.status === 404) return null;
    if (!response.ok) throw new AppError(502, 'Não foi possível acessar o armazenamento de desenhos. Tente de novo.');
    return Number(response.headers.get('content-length') ?? 0);
  }

  async createDownloadUrl(path: string): Promise<string> {
    const { signedURL } = await this.call<{ signedURL: string }>(`/object/sign/${this.bucket}/${path}`, {
      method: 'POST', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: DOWNLOAD_TTL_SECONDS }),
    });
    return `${this.base}${signedURL}`;
  }

  /** Creates the private bucket if missing (run once: `npm run storage:setup`). */
  async ensureBucket(maxBytes: number, mimeTypes: readonly string[]): Promise<'created' | 'exists'> {
    const response = await fetch(`${this.base}/bucket/${this.bucket}`, { headers: this.headers() });
    if (response.ok) return 'exists';
    await this.call('/bucket', {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ id: this.bucket, name: this.bucket, public: false, file_size_limit: maxBytes, allowed_mime_types: mimeTypes }),
    });
    return 'created';
  }
}

/* ---------- local folder (dev server and tests) ---------- */

const signLocal = (secret: string, action: string, path: string, exp: number): string =>
  createHmac('sha256', secret).update(`${action}:${path}:${exp}`).digest('base64url');

export class LocalStorage implements FileStorage {
  private readonly dir: string;
  private readonly secret: string;

  constructor(dir: string, secret: string) {
    this.dir = dir;
    this.secret = secret;
  }

  private link(action: 'upload' | 'download', path: string, ttl: number): string {
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const query = new URLSearchParams({ path, exp: String(exp), sig: signLocal(this.secret, action, path, exp) });
    return `/api/files/${action}?${query.toString()}`;
  }

  async createUpload(path: string, contentType: string): Promise<UploadTarget> {
    return { url: this.link('upload', path, UPLOAD_TTL_SECONDS), method: 'PUT', headers: { 'Content-Type': contentType } };
  }

  async sizeOf(path: string): Promise<number | null> {
    try {
      return (await stat(join(this.dir, path))).size;
    } catch {
      return null;
    }
  }

  async createDownloadUrl(path: string): Promise<string> {
    return this.link('download', path, DOWNLOAD_TTL_SECONDS);
  }

  /** Validates a signed link; returns the storage path. */
  verify(action: 'upload' | 'download', req: Request): string {
    const path = String(req.query.path ?? '');
    const exp = Number(req.query.exp);
    const given = Buffer.from(String(req.query.sig ?? ''));
    const expected = Buffer.from(signLocal(this.secret, action, path, exp));
    const valid = STORAGE_PATH.test(path) && Number.isFinite(exp) && exp >= Date.now() / 1000
      && given.length === expected.length && timingSafeEqual(given, expected);
    if (!valid) throw new AppError(403, 'Link de arquivo inválido ou vencido.');
    return path;
  }

  /** /api/files: receives uploads and serves files for the signed links above. */
  routes(): express.Router {
    const r = express.Router();
    r.put('/upload', express.raw({ type: () => true, limit: MAX_LOCAL_UPLOAD }), async (req: Request, res: Response) => {
      const path = this.verify('upload', req);
      const file = join(this.dir, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { flag: 'wx' }).catch(() => {
        throw new AppError(409, 'Este arquivo já foi enviado.');
      });
      res.json({ ok: true });
    });
    r.get('/download', async (req: Request, res: Response) => {
      const path = this.verify('download', req);
      const content = await readFile(join(this.dir, path)).catch(() => null);
      if (!content) throw new AppError(404, 'Arquivo não encontrado.');
      const ext = path.split('.').pop() ?? '';
      res.type(ext === 'jpg' ? 'jpeg' : ext).send(content);
    });
    return r;
  }
}

/** Used on Vercel when the Supabase keys are missing: the app works, drawings say what is missing. */
export class UnconfiguredStorage implements FileStorage {
  private fail(): never {
    throw new AppError(503, 'Armazenamento de desenhos não configurado (SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY).');
  }
  createUpload(): Promise<UploadTarget> { return this.fail(); }
  sizeOf(): Promise<number | null> { return this.fail(); }
  createDownloadUrl(): Promise<string> { return this.fail(); }
}

/** Supabase when its keys are set; a local folder otherwise (never on Vercel, whose disk is read-only). */
export function storageFromEnv(secret: string, localDir: string): FileStorage {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && key) return new SupabaseStorage(url, key);
  if (process.env.VERCEL) return new UnconfiguredStorage();
  return new LocalStorage(localDir, secret);
}
