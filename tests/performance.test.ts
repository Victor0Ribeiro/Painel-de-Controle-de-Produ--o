import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { masterAgent, seededDb, TEST_SECRET } from './helpers.ts';

describe('performance: indexes and browser caching', () => {
  const site = mkdtempSync(join(tmpdir(), 'mrp-site-'));
  mkdirSync(join(site, 'assets'));
  writeFileSync(join(site, 'index.html'), '<!doctype html><title>MRP</title>');
  writeFileSync(join(site, 'assets', 'index-abc123.js'), 'console.log(1)');
  afterAll(() => rmSync(site, { recursive: true, force: true }));

  it('creates the indexes of migration 0015 on the links the app joins on', async () => {
    const db = await seededDb();
    const names = (await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = 'mrp'")).map((r) => r.indexname);
    expect(names).toEqual(expect.arrayContaining([
      'idx_receipt_lines_po_line', 'idx_receipts_status', 'idx_purchase_scan_lines_po_line',
      'idx_operation_reports_scrap_reason', 'idx_operation_reports_rework_reason',
      'idx_maintenance_sector', 'idx_routing_steps_workstation',
    ]));
  });

  it('lets the browser keep hashed build files, but always re-checks the page itself', async () => {
    const app = createApp(await seededDb(), { sessionSecret: TEST_SECRET, staticDir: site });
    const asset = await request(app).get('/assets/index-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');
    const page = await request(app).get('/');
    expect(page.status).toBe(200);
    expect(page.headers['cache-control'] ?? '').not.toContain('immutable');
  });

  it('item detail, quality and evaluations still answer with every part after running reads together', async () => {
    const db = await seededDb();
    const app = createApp(db, { sessionSecret: TEST_SECRET });
    const agent = await masterAgent(db, app);
    const itemId = (await agent.get('/api/items')).body[0].id;
    const item = await agent.get(`/api/items/${itemId}`);
    expect(item.status).toBe(200);
    expect(item.body).toEqual(expect.objectContaining({ bom: expect.any(Array), routing: expect.any(Array), used_in: expect.any(Array) }));
    const quality = await agent.get('/api/quality?from=2020-01-01&to=2099-12-31');
    expect(quality.status).toBe(200);
    expect(Object.keys(quality.body).sort()).toEqual(['by_item', 'by_person', 'by_process', 'rework_reasons', 'scrap_reasons', 'totals']);
    const evaluations = await agent.get('/api/evaluations');
    expect(evaluations.status).toBe(200);
    expect(evaluations.body).toEqual(expect.objectContaining({ skills: expect.any(Array), sectors: expect.any(Array), people: expect.any(Array) }));
  });
});
