import { z } from 'zod';
import { badRequest } from './domain/common.ts';
import { DRAWING_KINDS, MAX_DRAWING_BYTES } from './domain/drawings.ts';
import { FINISHES, ITEM_CODE_PATTERN, ITEM_TYPES } from './domain/items.ts';
import { PURCHASE_STATUSES } from './domain/purchasing.ts';
import { REPLACEMENT_STATUSES } from './domain/quality.ts';
import { SALES_STATUSES } from './domain/sales.ts';
import { STOCK_SITUATIONS } from './domain/stock.ts';
import { ROLES } from './permissions.ts';

const id = z.coerce.number().int().positive();
const optionalId = id.nullable().optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD');
const text = (max: number) => z.string().trim().max(max);

export const idParam = id;

export const itemSchema = z.object({
  code: text(6).regex(ITEM_CODE_PATTERN, 'O código deve ter exatamente 6 números (ex.: 000394)'),
  description: text(200).min(1, 'Descrição obrigatória'),
  type: z.enum(ITEM_TYPES),
  unit: text(10).min(1, 'Unidade obrigatória'),
  stock: z.number().finite().optional(),
  active: z.boolean().optional(),
  finish: z.enum(FINISHES).nullable().optional(),
  paintId: optionalId,
});

export const paintSchema = z.object({
  code: text(20).min(1, 'Código da tinta obrigatório (ex.: P27)'),
  description: text(200).min(1, 'Descrição obrigatória'),
  active: z.boolean(),
});

export const customerSchema = z.object({
  name: text(160).min(1, 'Nome do cliente obrigatório'),
  document: text(30).nullable().optional(),
  city: text(80).nullable().optional(),
  active: z.boolean(),
});

export const salesOrderSchema = z.object({
  customerId: id,
  customerRef: text(60).nullable().optional(),
  dueDate: date,
  notes: text(1000).nullable().optional(),
  lines: z.array(z.object({
    itemId: id,
    quantity: z.coerce.number().positive('Quantidade deve ser maior que zero').max(1_000_000),
  })).min(1, 'Inclua pelo menos um item no pedido').max(200),
});

export const rejectSchema = z.object({ reason: text(500).min(1, 'Informe o motivo da reprovação') });

export const salesStatusQuery = z.enum(SALES_STATUSES).optional();

export const uploadRequestSchema = z.object({
  contentType: text(100).min(1),
  size: z.number().int().positive().max(MAX_DRAWING_BYTES, 'O arquivo precisa ter até 20 MB'),
});

export const revisionSchema = z.object({
  drawingId: optionalId,
  kind: z.enum(DRAWING_KINDS).optional(),
  processId: optionalId,
  title: text(120).optional(),
  path: text(200).min(1),
  fileName: text(200).min(1),
  notes: text(300).nullable().optional(),
});

export const bomSchema = z.object({
  lines: z.array(z.object({
    componentItemId: id,
    qtyPerUnit: z.number().positive('Quantidade por unidade deve ser maior que zero'),
    notes: text(200).nullable().optional(),
  })).max(200),
});

export const routingSchema = z.object({
  steps: z.array(z.object({
    processId: id,
    workstationId: optionalId,
    stdMinutes: z.number().nonnegative().nullable().optional(),
    instructions: text(500).nullable().optional(),
  })).max(50),
});

const bomLine = z.object({
  componentItemId: id,
  qtyPerUnit: z.number().positive('Quantidade por unidade deve ser maior que zero'),
  notes: text(200).nullable().optional(),
});

/** Routing steps with the materials consumed in each, plus materials without a step. */
export const itemProcessSchema = z.object({
  steps: z.array(z.object({
    processId: id,
    workstationId: optionalId,
    stdMinutes: z.number().nonnegative().nullable().optional(),
    instructions: text(500).nullable().optional(),
    materials: z.array(bomLine).max(200),
  })).max(50),
  unassigned: z.array(bomLine).max(200),
});

const assignmentSchema = z.object({
  workstationId: optionalId,
  operatorIds: z.array(id).max(20).optional(),
});

export const assignmentInput = assignmentSchema;

export const createOrderSchema = z.object({
  itemId: id,
  quantity: z.number().positive('Quantidade deve ser maior que zero').max(1_000_000),
  dueDate: date.nullable().optional(),
  priority: z.number().int().min(1).max(3).optional(),
  notes: text(500).nullable().optional(),
  generateChildren: z.boolean().optional(),
  operations: z.array(assignmentSchema).max(50).optional(),
});

export const orderHeaderSchema = z.object({
  dueDate: date.nullable().optional(),
  priority: z.number().int().min(1).max(3).optional(),
  notes: text(500).nullable().optional(),
});

export const cancelSchema = z.object({ reason: text(300).nullable().optional() });

export const startSchema = z.object({ operatorId: optionalId });

export const finishSchema = z.object({
  operatorId: optionalId,
  qtyDone: z.number().nonnegative().optional(),
  storageLocation: text(50).nullable().optional(),
});

const qty = z.coerce.number().nonnegative().max(1_000_000).optional();
export const reportSchema = z.object({
  operatorId: optionalId,
  good: qty,
  rework: qty,
  scrap: qty,
  notes: text(300).nullable().optional(),
  storageLocation: text(50).nullable().optional(),
});

export const reworkSchema = z.object({
  operatorId: optionalId,
  good: qty,
  scrap: qty,
  notes: text(300).nullable().optional(),
});

export const decisionSchema = z.object({ note: text(500).nullable().optional() });
export const replacementQuery = z.object({
  status: z.enum(REPLACEMENT_STATUSES).optional(),
  salesOrderId: id.optional(),
});
const optionalText = (max: number) => text(max).nullable().optional();
export const supplierSchema = z.object({
  name: text(160).min(1, 'Nome do fornecedor obrigatório'),
  document: optionalText(30), contact: optionalText(120), phone: optionalText(40), email: optionalText(160),
  active: z.boolean(),
});
export const itemPurchasingSchema = z.object({
  safetyStock: z.coerce.number().nonnegative().max(1_000_000),
  supplierId: id.nullable(),
});
export const purchaseSchema = z.object({
  supplierId: id,
  expectedDate: date.nullable().optional(),
  notes: optionalText(1000),
  lines: z.array(z.object({
    itemId: id,
    quantity: z.coerce.number().positive('Quantidade deve ser maior que zero').max(1_000_000),
    unitPrice: z.coerce.number().nonnegative().max(10_000_000).nullable().optional(),
    salesOrderIds: z.array(id).max(100).optional(),
  })).min(1, 'Inclua pelo menos um item').max(200),
});
const receiptLines = z.array(z.object({ lineId: id, quantity: z.coerce.number().nonnegative().max(1_000_000) })).min(1).max(200);
export const receiveSchema = z.object({ lines: receiptLines });
export const safetyOrderSchema = z.object({ itemId: id, quantity: z.coerce.number().positive().max(1_000_000) });
export const purchaseStatusQuery = z.enum(PURCHASE_STATUSES).optional();
export const shipSchema = z.object({
  salesOrderId: id,
  invoice: optionalText(40), carrier: optionalText(120), notes: optionalText(500),
  lines: receiptLines,
});

export const periodQuery = z.object({ from: date, to: date });

/** Picking is all-or-nothing: the full required quantity is picked or the pick is undone. */
export const pickSchema = z.object({ picked: z.boolean(), operatorId: optionalId });
export const pickAllSchema = z.object({ operatorId: optionalId, operationId: optionalId });

export const reorderSchema = z.object({ operationIds: z.array(id).max(500) });
export const transferSchema = z.object({ operationId: id, fromOperatorId: id, toOperatorId: id });

export const workstationSchema = z.object({
  name: text(60).min(1, 'Nome obrigatório'),
  kind: z.enum(['MAQUINA', 'BANCADA', 'CABINE', 'POSTO']),
  processId: id.nullable(),
  active: z.boolean(),
});

export const operatorSchema = z.object({
  registration: text(20).min(1, 'Matrícula obrigatória'),
  name: text(80).min(1, 'Nome obrigatório'),
  shift: z.number().int().min(1).max(3),
  processId: id.nullable(),
  active: z.boolean(),
});

export const orderQuerySchema = z.object({
  q: text(100).optional(),
  status: text(100).optional(),
  from: date.optional(),
  to: date.optional(),
  dateField: z.enum(['created', 'finished', 'due']).optional(),
  topLevelOnly: z.enum(['1', 'true']).optional(),
  ids: z.string().regex(/^\d+(,\d+)*$/, 'ids deve ser uma lista de números separados por vírgula').optional(),
});

export const historyQuerySchema = z.object({
  from: date.optional(),
  to: date.optional(),
  processId: id.optional(),
  operatorId: id.optional(),
  workstationId: id.optional(),
  q: text(100).optional(),
});

const email = z.string().trim().email('Informe um e-mail válido').max(200);

export const officeLoginSchema = z.object({
  email,
  password: z.string().min(1, 'Informe a senha').max(200),
});

export const badgeLoginSchema = z.object({
  registration: text(20).min(1, 'Informe o número do crachá'),
  pin: z.string().trim().min(1, 'Informe o PIN').max(12),
});

/** New PIN or password; the rules depend on the login method and are checked in auth.ts. */
export const changeSecretSchema = z.object({
  current: z.string().min(1, 'Informe o valor atual').max(200),
  next: z.string().min(1, 'Informe o novo valor').max(200),
});

export const personSchema = z.object({
  registration: text(20).min(1, 'Matrícula/crachá obrigatório').regex(/^[A-Za-z0-9._-]+$/, 'Use só letras, números, ponto, hífen ou sublinhado'),
  name: text(80).min(1, 'Nome obrigatório'),
  shift: z.number().int().min(1).max(3).nullable(),
  processId: id.nullable(),
  sectorId: id.nullable(),
  email: z.union([email, z.literal('').transform(() => null), z.null()]),
  roles: z.array(z.enum(ROLES)).max(ROLES.length),
  active: z.boolean(),
});

/** Provisional credentials (PIN for badge login, password for office login). */
export const provisionalSecretSchema = z.object({
  pin: z.string().trim().max(12).nullable().optional(),
  password: z.string().max(200).nullable().optional(),
});

export const createPersonSchema = personSchema.merge(provisionalSecretSchema);

export const sectorSchema = z.object({
  name: text(60).min(1, 'Nome do setor obrigatório'),
  leaderId: id.nullable(),
});

export const skillSchema = z.object({ name: text(60).min(1, 'Nome da habilidade obrigatório') });

export const behaviorNoteSchema = z.object({ note: z.string().trim().min(1, 'Escreva a observação.').max(2000) });

export const scoresSchema = z.object({
  scores: z.array(z.object({ skillId: id, score: z.number().int().min(0).max(10).nullable() })).max(100),
});

/** dashv2 workbook sent as base64, keeping the API JSON-only. */
export const importSchema = z.object({
  file: z.string().min(1, 'Envie a planilha').max(8_000_000),
  dryRun: z.boolean().optional(),
});

export const stockQuerySchema = z.object({
  q: text(100).optional(),
  type: z.enum(ITEM_TYPES).optional(),
  situation: z.enum(STOCK_SITUATIONS).optional(),
});

export const previewQuerySchema = z.object({
  quantity: z.coerce.number().positive().max(1_000_000),
  generateChildren: z.enum(['0', '1']).optional(),
});

/** Parses input or throws a 400 with the first validation message. */
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join('.') ?? '';
  throw badRequest(field ? `${field}: ${issue?.message}` : (issue?.message ?? 'Dados inválidos'));
}
