import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import type { Db } from '../server/db.ts';
import { all, one, run, todayStamp, tx } from '../server/domain/common.ts';
import { checkDigit, classifyScan, groupCode, isValidCode } from '../server/domain/codes.ts';
import { finishOperation, pickAll, pickMaterial, reopenOperation, startOperation } from '../server/domain/execution.ts';
import { addressLoose, recordMovement, splitPlate, takeStock } from '../server/domain/inventory.ts';
import { listMovements } from '../server/domain/movements.ts';
import { pickingSources } from '../server/domain/plates.ts';
import { createOrder, getOrder, type OrderDetail } from '../server/domain/orders.ts';
import { getItemStock } from '../server/domain/stock.ts';
import { badgeAgent, itemId, runOrder, seededDb, stockOf, TEST_SECRET } from './helpers.ts';

/** Seeded: Paula (9001) PPCP, Renan (9005) Recebimento, Bianca (9006) Compras, Rita (9002) RH — made TI here. */
const setup = async () => {
  const db = await seededDb();
  await run(db, "INSERT INTO mrp.operator_roles (operator_id, role) SELECT id, 'TI' FROM mrp.operators WHERE registration = '9002'");
  const app = createApp(db, { sessionSecret: TEST_SECRET });
  return { db, app, ppcp: await badgeAgent(app, '9001'), ti: await badgeAgent(app, '9002'), dock: await badgeAgent(app, '9005') };
};

const plateOf = async (db: Db, code: string) =>
  one<{ code: string; qty: number; status: string; location: string }>(
    db, 'SELECT p.code, p.qty, p.status, l.code AS location FROM mrp.license_plates p JOIN mrp.locations l ON l.id = p.location_id WHERE p.code = ?', code,
  );

const newBench = async (db: Db, quantity = 1): Promise<OrderDetail> =>
  createOrder(db, { itemId: await itemId(db, '000394'), quantity, generateChildren: false });

const step = (order: OrderDetail, code: string) => {
  const found = order.operations.find((o) => o.process_code === code);
  if (!found) throw new Error(`etapa ${code} ausente`);
  return found;
};

const withCheck = (body: string): string => `${body}${checkDigit(body)}`;

describe('códigos de etapa e de placa', () => {
  it('dígito verificador GTIN recusa um número digitado errado', () => {
    expect(checkDigit('629104150021')).toBe(3); // GTIN-13 conhecido: 6291041500213
    const code = withCheck('4821993014756');
    expect(isValidCode(code, 14)).toBe(true);
    expect(isValidCode(`4821993014757${code.at(-1)}`, 14)).toBe(false);
    expect(isValidCode(`0${code.slice(1)}`, 14)).toBe(false);
    expect(groupCode(code)).toBe(`4821 9930 1475 6${code.at(-1)}`);
  });

  it('o banco sorteia códigos válidos, sem repetir e sem zero à esquerda', async () => {
    const db = await seededDb();
    const steps = await all<{ c: string }>(db, 'SELECT mrp.random_code(14) AS c FROM generate_series(1, 500)');
    const plates = await all<{ c: string }>(db, 'SELECT mrp.random_code(11) AS c FROM generate_series(1, 500)');
    expect(steps.every((r) => isValidCode(r.c, 14))).toBe(true);
    expect(plates.every((r) => isValidCode(r.c, 11))).toBe(true);
    expect(new Set(steps.map((r) => r.c)).size).toBe(500);
    const ops = await all<{ qr_code: string }>(db, 'SELECT qr_code FROM mrp.order_operations');
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((o) => isValidCode(o.qr_code, 14))).toBe(true);
  });

  it('reconhece o que foi lido: etapa, placa, endereço ou QR antigo', () => {
    const stepCode = withCheck('1234567890123');
    const plateCode = withCheck('1234567890');
    expect(classifyScan(`https://x.app/apontar/${stepCode}`)).toEqual({ kind: 'step', code: stepCode });
    expect(classifyScan(`https://x.app/placas/${plateCode}`)).toEqual({ kind: 'plate', code: plateCode });
    expect(classifyScan(groupCode(plateCode))).toEqual({ kind: 'plate', code: plateCode });
    expect(classifyScan(' m01_a ')).toEqual({ kind: 'location', code: 'M01_A' });
    expect(classifyScan('https://x.app/enderecos/ENTRADA_PINTURA')).toEqual({ kind: 'location', code: 'ENTRADA_PINTURA' });
    expect(classifyScan('https://x.app/apontar/57')).toMatchObject({ kind: 'invalid', reason: expect.stringMatching(/reimprima/) });
    expect(classifyScan('https://google.com/').kind).toBe('invalid');
    const wrongDigit = `1234567890123${(Number(stepCode.at(-1)) + 1) % 10}`;
    expect(classifyScan(wrongDigit)).toMatchObject({ kind: 'invalid', reason: expect.stringMatching(/verificador/) });
  });

  it('abre a etapa pelos 14 dígitos e recusa o número antigo e quem fica chutando', async () => {
    const { db, ppcp } = await setup();
    const order = await newBench(db);
    const cut = step(order, 'CORTE');
    const found = await ppcp.get(`/api/steps/${cut.qr_code}`);
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ operationId: cut.id, order: { id: order.id } });
    expect((await ppcp.get(`/api/steps/${cut.id}`)).status).toBe(400);
    const guess = withCheck(`${cut.qr_code.slice(0, 12)}${(Number(cut.qr_code[12]) + 1) % 10}`);
    expect((await ppcp.get(`/api/steps/${guess}`)).status).toBe(404);
    for (let i = 0; i < 20; i += 1) await ppcp.get(`/api/steps/${guess}`);
    expect((await ppcp.get(`/api/steps/${cut.qr_code}`)).status).toBe(429);
  });
});

describe('cadastro de endereços', () => {
  it('só a TI cadastra; consumo precisa do processo; o código é validado e único', async () => {
    const { db, ppcp, ti } = await setup();
    expect((await ppcp.post('/api/locations').send({ code: 'M01_A', name: 'Montagem prat. 1 andar A', kind: 'ARMAZENAGEM' })).status).toBe(403);
    const created = await ti.post('/api/locations').send({ code: 'm01_a', name: 'Montagem prat. 1 andar A', kind: 'ARMAZENAGEM' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ code: 'M01_A', kind: 'ARMAZENAGEM', active: 1 });
    expect((await ti.post('/api/locations').send({ code: 'M01_A', name: 'De novo', kind: 'ARMAZENAGEM' })).status).toBe(409);
    expect((await ti.post('/api/locations').send({ code: '123', name: 'Só números', kind: 'ARMAZENAGEM' })).status).toBe(400);
    expect((await ti.post('/api/locations').send({ code: 'ENTRADA_X', name: 'Sem processo', kind: 'CONSUMO' })).status).toBe(400);
    const solda = await one<{ id: number }>(db, "SELECT id FROM mrp.processes WHERE code = 'SOLDA'");
    const entry = await ti.post('/api/locations').send({ code: 'ENTRADA_SOLDA_2', name: 'Entrada da solda 2', kind: 'CONSUMO', processId: solda?.id });
    expect(entry.status).toBe(201);
    expect(entry.body).toMatchObject({ kind: 'CONSUMO', process_name: 'Solda' });
    expect((await ppcp.put(`/api/locations/${created.body.id}`).send({ name: 'Outro nome' })).status).toBe(403);
    const list = (await ppcp.get('/api/locations?kind=CONSUMO')).body as Array<{ code: string }>;
    expect(list.map((l) => l.code)).toContain('ENTRADA_CORTE');
  });

  it('endereço com placas não pode ser desativado nem bloqueado', async () => {
    const { db, ti } = await setup();
    const porca = await itemId(db, '001295');
    await tx(db, (t) => addressLoose(t, { itemId: porca, qty: 10, locationCode: 'ALMOX' }));
    const almox = await one<{ id: number }>(db, "SELECT id FROM mrp.locations WHERE code = 'ALMOX'");
    expect((await ti.put(`/api/locations/${almox?.id}`).send({ active: false })).status).toBe(409);
    expect((await ti.put(`/api/locations/${almox?.id}`).send({ blocked: true })).status).toBe(409);
    expect((await ti.put(`/api/locations/${almox?.id}`).send({ name: 'Almoxarifado central' })).body).toMatchObject({ name: 'Almoxarifado central' });
  });
});

describe('placas de licença', () => {
  it('a nota conferida vira placa no endereço escolhido, com histórico', async () => {
    const { db, ppcp, ti, dock } = await setup();
    await ti.post('/api/locations').send({ code: 'M01_A', name: 'Prateleira 1 A', kind: 'ARMAZENAGEM' });
    const chapa = await itemId(db, '000912');
    const supplier = (await ppcp.post('/api/suppliers').send({ name: 'Aços Brasil', active: true })).body as { id: number };
    const po = (await ppcp.post('/api/purchase-orders').send({ supplierId: supplier.id, lines: [{ itemId: chapa, quantity: 300, unitPrice: 9 }] })).body as { id: number; lines: Array<{ id: number }> };
    const receipt = (await dock.post('/api/receipts').send({ purchaseOrderId: po.id, invoiceNumber: '777', invoiceDate: todayStamp(), lines: [{ lineId: po.lines[0]!.id, quantity: 300 }] })).body as { id: number; lines: Array<{ id: number }> };
    const before = await stockOf(db, '000912');
    const checked = await dock.post(`/api/receipts/${receipt.id}/check`).send({ lines: [{ lineId: receipt.lines[0]!.id, checkedQty: 300 }], locationCode: 'M01_A' });
    expect(checked.status).toBe(200);
    expect(checked.body.plates).toEqual([expect.objectContaining({ item_code: '000912', qty: 300, location_code: 'M01_A' })]);
    const code = checked.body.plates[0].code as string;
    expect(isValidCode(code, 11)).toBe(true);
    expect(await stockOf(db, '000912')).toBe(before + 300);
    const plate = (await ppcp.get(`/api/plates/${code}`)).body;
    expect(plate).toMatchObject({ qty: 300, status: 'ATIVA', origin: 'RECEBIMENTO', location_code: 'M01_A', supplier_name: 'Aços Brasil' });
    expect(plate.movements[0]).toMatchObject({ type: 'RECEBIMENTO', qty: 300, to_location_code: 'M01_A', document: expect.stringMatching(/^NF 777/) });
    expect((await ppcp.get('/api/movements?q=777')).body[0]).toMatchObject({ type: 'RECEBIMENTO', plate_code: code });
    const detail = await getItemStock(db, chapa);
    expect(detail.addresses).toEqual(['M01_A']);
    expect(detail.loose).toBe(before);
  });

  it('separação tira da placa, leva para a entrada do posto; a etapa consome ao começar', async () => {
    const db = await seededDb();
    const chapa = await itemId(db, '000912');
    const { code } = await tx(db, (t) => addressLoose(t, { itemId: chapa, qty: 50, locationCode: 'ALMOX' }));
    const order = await newBench(db); // corte usa 20 kg de chapa
    const cut = step(order, 'CORTE');
    await pickAll(db, order.id, null, cut.id);
    expect(await plateOf(db, code)).toMatchObject({ qty: 30, status: 'ATIVA' });
    let detail = await getOrder(db, order.id);
    const material = detail.materials.find((m) => m.code === '000912');
    expect(material).toMatchObject({ qty_picked: 20, staged_location_code: 'ENTRADA_CORTE', consumed_qty: 0 });
    const picked = await listMovements(db, { orderId: order.id, type: 'SEPARACAO' });
    expect(picked[0]).toMatchObject({ plate_code: code, from_location_code: 'ALMOX', to_location_code: 'ENTRADA_CORTE', qty: 20, stock_delta: -20 });

    await pickMaterial(db, material?.id ?? 0, { picked: false });
    expect(await plateOf(db, code)).toMatchObject({ qty: 50 });
    await pickMaterial(db, material?.id ?? 0, { picked: true, plateCode: code });
    expect(await plateOf(db, code)).toMatchObject({ qty: 30 });

    await startOperation(db, cut.id);
    detail = await getOrder(db, order.id);
    expect(detail.materials.find((m) => m.code === '000912')).toMatchObject({ consumed_qty: 20 });
    expect((await listMovements(db, { orderId: order.id, type: 'CONSUMO' }))[0]).toMatchObject({ from_location_code: 'ENTRADA_CORTE', qty: 20, stock_delta: 0 });
    await expect(pickMaterial(db, material?.id ?? 0, { picked: false })).rejects.toThrow(/já começou/);

    await reopenOperation(db, cut.id);
    detail = await getOrder(db, order.id);
    expect(detail.materials.find((m) => m.code === '000912')).toMatchObject({ consumed_qty: 0, qty_picked: 20 });
    expect(await listMovements(db, { orderId: order.id, type: 'ESTORNO_CONSUMO' })).toHaveLength(1);
  });

  it('mostra para a separação de onde tirar, quanto e para onde levar', async () => {
    const db = await seededDb();
    const chapa = await itemId(db, '000912');
    const { code } = await tx(db, (t) => addressLoose(t, { itemId: chapa, qty: 15, locationCode: 'ALMOX' }));
    const order = await newBench(db); // corte usa 20 kg de chapa
    const material = order.materials.find((m) => m.code === '000912');
    const route = (await pickingSources(db, order.id)).find((s) => s.order_material_id === material?.id);
    expect(route).toMatchObject({
      destination_code: 'ENTRADA_CORTE',
      destination_missing: null,
      sources: [{ plate_code: code, location_code: 'ALMOX', qty: 15 }, { plate_code: null, location_code: null, qty: 5 }],
    });
    await run(db, "UPDATE mrp.locations SET active = 0 WHERE code = 'ENTRADA_CORTE'");
    const blocked = (await pickingSources(db, order.id)).find((s) => s.order_material_id === material?.id);
    expect(blocked?.destination_missing).toMatch(/endereço de consumo/);
  });

  it('separação passo a passo: primeiro a placa, depois só o saldo sem placa', async () => {
    const db = await seededDb();
    const chapa = await itemId(db, '000912');
    const { code } = await tx(db, (t) => addressLoose(t, { itemId: chapa, qty: 15, locationCode: 'ALMOX' }));
    const second = await tx(db, (t) => addressLoose(t, { itemId: chapa, qty: 50, locationCode: 'ALMOX' }));
    const order = await newBench(db); // corte usa 20 kg de chapa
    const material = order.materials.find((m) => m.code === '000912');
    let after = await pickMaterial(db, material?.id ?? 0, { picked: true, plateCode: code });
    expect(after.materials.find((m) => m.code === '000912')).toMatchObject({ qty_picked: 15 });
    after = await pickMaterial(db, material?.id ?? 0, { picked: true, loose: true });
    expect(after.materials.find((m) => m.code === '000912')).toMatchObject({ qty_picked: 20, staged_location_code: 'ENTRADA_CORTE' });
    expect(await plateOf(db, second.code)).toMatchObject({ qty: 50 });
    const moves = await listMovements(db, { orderId: order.id, type: 'SEPARACAO' });
    expect(moves.map((m) => [m.plate_code, m.from_location_code, m.qty])).toEqual([[null, null, 5], [code, 'ALMOX', 15]]);
  });

  it('placa com menos do que falta: separa o que ela tem e o resto fica pendente', async () => {
    const db = await seededDb();
    const chapa = await itemId(db, '000912');
    const { code } = await tx(db, (t) => addressLoose(t, { itemId: chapa, qty: 15, locationCode: 'ALMOX' }));
    const order = await newBench(db);
    const material = order.materials.find((m) => m.code === '000912');
    const after = await pickMaterial(db, material?.id ?? 0, { picked: true, plateCode: code });
    expect(after.materials.find((m) => m.code === '000912')).toMatchObject({ qty_picked: 15 });
    expect(await plateOf(db, code)).toMatchObject({ qty: 0, status: 'ENCERRADA' });
    expect(step(after, 'CORTE').missing_materials).toContain('000912');
    await expect(startOperation(db, step(after, 'CORTE').id)).rejects.toThrow(/não separado/);
  });

  it('sem endereço de consumo cadastrado a separação é bloqueada (e a OP não anda)', async () => {
    const db = await seededDb();
    await run(db, "UPDATE mrp.locations SET active = 0 WHERE code = 'ENTRADA_CORTE'");
    const order = await newBench(db);
    await expect(pickAll(db, order.id, null, step(order, 'CORTE').id)).rejects.toThrow(/endereço de consumo/);
    await expect(startOperation(db, step(order, 'CORTE').id)).rejects.toThrow(/não separado/);
  });

  it('a OP concluída gera a placa no endereço; reabrir só se a placa estiver intacta', async () => {
    const db = await seededDb();
    const order = await newBench(db, 2);
    await runOrder(db, order.id);
    const done = await getOrder(db, order.id);
    expect(done.status).toBe('CONCLUIDA');
    const [plate] = done.plates;
    expect(plate).toMatchObject({ qty: 2, location_code: 'ALMOX', status: 'ATIVA' });
    expect((await listMovements(db, { orderId: order.id, type: 'PRODUCAO' }))[0]).toMatchObject({ plate_code: plate?.code, to_location_code: 'ALMOX', stock_delta: 2 });

    await tx(db, (t) => splitPlate(t, plate?.code ?? '', 1));
    const last = done.operations.filter((o) => o.process_code !== 'SEPARACAO').at(-1);
    await expect(reopenOperation(db, last?.id ?? 0)).rejects.toThrow(/já foi usada/);
  });

  it('reabrir a OP concluída tira a placa de produção do estoque', async () => {
    const db = await seededDb();
    const order = await newBench(db, 1);
    const before = await stockOf(db, '000394');
    await runOrder(db, order.id);
    expect(await stockOf(db, '000394')).toBe(before + 1);
    const done = await getOrder(db, order.id);
    const last = done.operations.filter((o) => o.process_code !== 'SEPARACAO').at(-1);
    await reopenOperation(db, last?.id ?? 0);
    expect(await stockOf(db, '000394')).toBe(before);
    expect(await plateOf(db, done.plates[0]?.code ?? '')).toMatchObject({ status: 'ENCERRADA', qty: 0 });
  });

  it('transferir, dividir, endereçar saldo e quarentena pela tela de placas', async () => {
    const { db, app, ppcp, dock } = await setup();
    const porca = await itemId(db, '001295');
    const before = await stockOf(db, '001295');
    const shop = await badgeAgent(app, '1002');
    expect((await shop.post('/api/plates/address').send({ itemId: porca, qty: 100, locationCode: 'ALMOX' })).status).toBe(403);
    const addressed = await dock.post('/api/plates/address').send({ itemId: porca, qty: 100, locationCode: 'ALMOX' });
    expect(addressed.status).toBe(201);
    const code = addressed.body.code as string;
    expect(await stockOf(db, '001295')).toBe(before);

    const moved = await ppcp.post(`/api/plates/${code}/transfer`).send({ toLocation: 'QUARENTENA', qty: 30 });
    expect(moved.status).toBe(200);
    expect(await plateOf(db, code)).toMatchObject({ qty: 70, location: 'ALMOX' });
    expect(await plateOf(db, moved.body.new_code)).toMatchObject({ qty: 30, location: 'QUARENTENA' });
    expect(await stockOf(db, '001295')).toBe(before - 30);
    expect((await ppcp.post(`/api/plates/${moved.body.new_code}/transfer`).send({ toLocation: 'ENTRADA_SOLDA' })).status).toBe(400);

    expect((await ppcp.post(`/api/plates/${moved.body.new_code}/transfer`).send({ toLocation: 'EXPEDICAO' })).status).toBe(200);
    expect(await stockOf(db, '001295')).toBe(before);

    const split = await ppcp.post(`/api/plates/${code}/split`).send({ qty: 20 });
    expect(await plateOf(db, split.body.new_code)).toMatchObject({ qty: 20, location: 'ALMOX' });
    expect((await ppcp.post(`/api/plates/${code}/split`).send({ qty: 50 })).status).toBe(400);

    const history = (await ppcp.get(`/api/movements?plate=${code}`)).body as Array<{ type: string }>;
    expect(history.map((m) => m.type)).toEqual(['DIVISAO', 'TRANSFERENCIA', 'ENDERECAMENTO']);
    const labels = await ppcp.get(`/api/plates/labels?codes=${code},${split.body.new_code}`);
    expect(labels.body.map((p: { qty: number }) => p.qty)).toEqual([50, 20]);
  });

  it('expedição usa primeiro as placas da EXPEDICAO', async () => {
    const db = await seededDb();
    const suporte = await itemId(db, '000395');
    const old = await tx(db, (t) => addressLoose(t, { itemId: suporte, qty: 5, locationCode: 'ALMOX' }));
    const ready = await tx(db, (t) => addressLoose(t, { itemId: suporte, qty: 5, locationCode: 'EXPEDICAO' }));
    const taken = await tx(db, (t) => takeStock(t, { itemId: suporte, qty: 7, type: 'EXPEDICAO', preferLocationCode: 'EXPEDICAO' }));
    expect(taken.map((p) => [p.plateCode, p.qty])).toEqual([[ready.code, 5], [old.code, 2]]);
  });

  it('ajuste de estoque de uma placa corrige a placa', async () => {
    const { db, app, ppcp } = await setup();
    const porca = await itemId(db, '001295');
    const { code } = await tx(db, (t) => addressLoose(t, { itemId: porca, qty: 40, locationCode: 'ALMOX' }));
    const buyer = await badgeAgent(app, '9006');
    const asked = await ppcp.post('/api/stock-adjustments').send({ itemId: porca, plateCode: code, countedQty: 36, reason: 'INVENTARIO', notes: 'caixa com 4 a menos' });
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ system_qty: 40, counted_qty: 36, plate_code: code });
    const before = await stockOf(db, '001295');
    expect((await buyer.post(`/api/stock-adjustments/${asked.body.id}/approve`).send({})).status).toBe(200);
    expect(await plateOf(db, code)).toMatchObject({ qty: 36 });
    expect(await stockOf(db, '001295')).toBe(before - 4);
    expect((await listMovements(db, { plateCode: code, type: 'AJUSTE' }))[0]).toMatchObject({ qty: 4, stock_delta: -4, document: asked.body.number });
  });

  it('cancelar a OP devolve o material separado (não consumido) para a placa de origem', async () => {
    const { db, ppcp } = await setup();
    const chapa = await itemId(db, '000912');
    const { code } = await tx(db, (t) => addressLoose(t, { itemId: chapa, qty: 50, locationCode: 'ALMOX' }));
    const order = await newBench(db);
    await pickAll(db, order.id, null, step(order, 'CORTE').id);
    expect(await plateOf(db, code)).toMatchObject({ qty: 30 });
    expect((await ppcp.post(`/api/orders/${order.id}/cancel`).send({ reason: 'teste' })).status).toBe(200);
    expect(await plateOf(db, code)).toMatchObject({ qty: 50, status: 'ATIVA' });
  });

  it('última etapa exige endereço de armazenagem cadastrado', async () => {
    const db = await seededDb();
    const order = await newBench(db);
    const steps = order.operations.filter((o) => o.process_code !== 'SEPARACAO');
    for (const op of steps.slice(0, -1)) {
      await pickAll(db, order.id, null, op.id);
      await startOperation(db, op.id);
      await finishOperation(db, op.id);
    }
    const last = steps.at(-1)!;
    expect(last.is_last).toBe(true);
    await startOperation(db, last.id);
    await expect(finishOperation(db, last.id)).rejects.toThrow(/última etapa/);
    await expect(finishOperation(db, last.id, { storageLocation: 'NAO_EXISTE' })).rejects.toThrow(/NAO_EXISTE/);
    expect((await finishOperation(db, last.id, { storageLocation: 'EXPEDICAO' })).plates[0]).toMatchObject({ location_code: 'EXPEDICAO' });
  });
});

describe('saldo sem resíduo de arredondamento', () => {
  it('somar e tirar frações (4,88 + 4,88 + 2,44 …) volta a zero exato', async () => {
    const db = await seededDb();
    const id = await itemId(db, '000912');
    const start = await stockOf(db, '000912');
    const parts = [4.88, 4.88, 4.88, 2.44, 2.44, 2.44, 0.1, 0.2];
    for (const qty of parts) await recordMovement(db, { type: 'AJUSTE', itemId: id, qty, stockDelta: qty });
    for (const qty of parts) await recordMovement(db, { type: 'AJUSTE', itemId: id, qty, stockDelta: -qty });
    expect(await stockOf(db, '000912')).toBe(start);
  });
});
