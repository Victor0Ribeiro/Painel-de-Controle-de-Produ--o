import ExcelJS from 'exceljs';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { ordersWorkbook, selectOrders, toDate } from '../server/domain/export.ts';
import { badgeAgent, seededDb, TEST_SECRET } from './helpers.ts';

async function readWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  return workbook;
}

const binaryParser = (res: request.Response, done: (err: Error | null, body: unknown) => void) => {
  const stream = res as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('exportação de ordens', () => {
  it('converte data local do banco em Date', () => {
    expect(toDate('2026-11-18 14:05:30')?.getHours()).toBe(14);
    expect(toDate('2026-11-18')?.getDate()).toBe(18);
    expect(toDate(null)).toBeNull();
    expect(toDate('lixo')).toBeNull();
  });

  it('gera planilha com abas de ordens, etapas e materiais', async () => {
    const db = await seededDb();
    const orders = await selectOrders(db, { filters: { topLevelOnly: true } });
    const workbook = await readWorkbook(await ordersWorkbook(orders));
    expect(workbook.worksheets.map((s) => s.name)).toEqual(['Ordens', 'Etapas', 'Materiais']);
    const ordersSheet = workbook.getWorksheet('Ordens');
    expect(ordersSheet?.rowCount).toBe(1 + orders.length);
    expect(ordersSheet?.getRow(1).getCell(1).value).toBe('OP');
    const steps = orders.reduce((n, o) => n + o.operations.length, 0);
    expect(workbook.getWorksheet('Etapas')?.rowCount).toBe(1 + steps);
    expect(String(workbook.getWorksheet('Etapas')?.getRow(2).getCell(6).value)).toMatch(/\(\d+\)/);
  });

  it('respeita ids selecionados na ordem informada', async () => {
    const db = await seededDb();
    expect((await selectOrders(db, { ids: [2, 1] })).map((o) => o.id)).toEqual([2, 1]);
  });

  it('baixa o arquivo pela API', async () => {
    const api = await badgeAgent(createApp(await seededDb(), { sessionSecret: TEST_SECRET }));
    const res = await api.get('/api/orders/export.xlsx?ids=1').buffer(true).parse(binaryParser);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/ordens-producao-.*\.xlsx/);
    const workbook = await readWorkbook(res.body as Buffer);
    expect(workbook.getWorksheet('Ordens')?.getRow(2).getCell(1).value).toBe(`OP-${new Date().getFullYear()}-00001`);
  });

  it('rejeita ids malformados', async () => {
    const api = await badgeAgent(createApp(await seededDb(), { sessionSecret: TEST_SECRET }));
    expect((await api.get('/api/orders/export.xlsx?ids=1,abc')).status).toBe(400);
  });
});
