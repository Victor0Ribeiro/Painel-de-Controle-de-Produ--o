import { z } from 'zod';
import { badRequest } from './domain/common.ts';
import { DRAWING_KINDS, MAX_DRAWING_BYTES } from './domain/drawings.ts';
import { FINISHES, ITEM_CODE_PATTERN, ITEM_TYPES } from './domain/items.ts';
import {
  CAUSES, CHECK_RESULTS, MAINTENANCE_STATUSES, MAINTENANCE_TYPES, PHOTO_STAGES, PLAN_TYPES, PRIORITIES, RESOURCE_KINDS, STOP_REASONS, URGENCIES,
} from './domain/maintenance-types.ts';
import { MAX_PHOTO_BYTES } from './domain/maintenance.ts';
import { PURCHASE_STATUSES } from './domain/purchasing.ts';
import { REPLACEMENT_STATUSES } from './domain/quality.ts';
import { SALES_STATUSES } from './domain/sales.ts';
import { STOCK_SITUATIONS } from './domain/stock.ts';
import { ADJUSTMENT_REASONS, ADJUSTMENT_STATUSES, RECEIPT_STATUSES } from './domain/supply-types.ts';
import { LOCATION_KINDS, MOVEMENT_TYPES } from './domain/inventory-types.ts';
import { NOTE_LINK_PATTERN } from './domain/codes.ts';
import { TASK_PRIORITIES, TASK_REPEATS, TASK_STATUSES, TASK_VISIBILITIES } from './domain/tasks-types.ts';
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
  // No stock here: a new item starts at 0 and balances change only by receiving, production or an approved adjustment.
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
  clientKey: z.string().uuid().nullable().optional(),
  scrapReasonId: optionalId,
  reworkReasonId: optionalId,
})
  .refine((r) => !(r.scrap ?? 0) || r.scrapReasonId != null, { message: 'Escolha o motivo do refugo.', path: ['scrapReasonId'] })
  .refine((r) => !(r.rework ?? 0) || r.reworkReasonId != null, { message: 'Escolha o motivo do retrabalho.', path: ['reworkReasonId'] });

export const reworkSchema = z.object({
  operatorId: optionalId,
  good: qty,
  scrap: qty,
  notes: text(300).nullable().optional(),
  scrapReasonId: optionalId,
  storageLocation: text(50).nullable().optional(),
}).refine((r) => !(r.scrap ?? 0) || r.scrapReasonId != null, { message: 'Escolha o motivo do refugo.', path: ['scrapReasonId'] });

export const defectReasonSchema = z.object({
  name: text(60).min(1, 'Nome obrigatório'),
  position: z.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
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

/* ---------- purchase scan, receiving, stock adjustment ---------- */

const unitPrice = z.coerce.number().nonnegative().max(100_000_000).nullable().optional();
const positiveQty = z.coerce.number().positive('Quantidade deve ser maior que zero').max(1_000_000);

export const scanOrderSchema = z.object({
  supplierId: id,
  expectedDate: date.nullable().optional(),
  lines: z.array(z.object({ lineId: id, quantity: positiveQty, unitPrice })).min(1).max(200),
});

export const receiptSchema = z.object({
  purchaseOrderId: id,
  invoiceNumber: text(20).min(1, 'Informe o número da nota'),
  invoiceSeries: text(5).nullable().optional(),
  invoiceDate: date,
  notes: text(500).nullable().optional(),
  lines: z.array(z.object({ lineId: id, quantity: z.coerce.number().nonnegative().max(1_000_000), unitPrice })).min(1).max(200),
});
export const receiptCheckSchema = z.object({
  lines: z.array(z.object({ lineId: id, checkedQty: z.coerce.number().nonnegative().max(1_000_000) })).min(1).max(200),
  notes: text(500).nullable().optional(),
  locationCode: text(30).nullable().optional(),
});
export const receiptCancelSchema = z.object({ reason: text(300).min(1, 'Informe o motivo do cancelamento') });
export const receiptStatusQuery = z.enum(RECEIPT_STATUSES).optional();

export const adjustmentSchema = z.object({
  itemId: id,
  countedQty: z.coerce.number().nonnegative('A contagem não pode ser negativa').max(100_000_000),
  reason: z.enum(ADJUSTMENT_REASONS),
  notes: text(500).min(1, 'Explique o motivo do ajuste'),
  plateCode: text(20).nullable().optional(),
  locationCode: text(30).nullable().optional(),
});
export const adjustmentQuery = z.object({
  status: z.enum(ADJUSTMENT_STATUSES).optional(),
  mine: z.enum(['1']).optional(),
});
export const adjustmentRejectSchema = z.object({ note: text(500).min(1, 'Informe o motivo da reprovação') });

/* ---------- workstation stops and capacity ---------- */

export const stopSchema = z.object({
  workstationId: id,
  reason: z.enum(STOP_REASONS),
  notes: text(300).nullable().optional(),
});
export const workstationHoursSchema = z.object({ hoursPerDay: z.coerce.number().positive().max(24) });
export const safetyOrderSchema = z.object({ itemId: id, quantity: z.coerce.number().positive().max(1_000_000) });
export const purchaseStatusQuery = z.enum(PURCHASE_STATUSES).optional();
export const shipSchema = z.object({
  salesOrderId: id,
  invoice: optionalText(40), carrier: optionalText(120), notes: optionalText(500),
  lines: receiptLines,
});

export const periodQuery = z.object({ from: date, to: date });

/** Picking is all-or-nothing: the full required quantity is picked or the pick is undone. */
export const pickSchema = z.object({ picked: z.boolean(), operatorId: optionalId, plateCode: text(20).nullable().optional(), loose: z.boolean().optional() });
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
/* ---------- manutenção ---------- */

const money = z.number().finite().min(0, 'Valor não pode ser negativo').max(100_000_000);
const stamp = text(25).min(1, 'Informe data e hora');

export const machineSchema = z.object({
  code: text(40).min(1, 'Código (patrimônio) obrigatório'),
  name: text(120).min(1, 'Nome da máquina obrigatório'),
  manufacturer: text(80).nullable().optional(),
  model: text(80).nullable().optional(),
  serialNumber: text(80).nullable().optional(),
  sectorId: optionalId,
  workstationId: optionalId,
  downtimeCostPerHour: money.nullable().optional(),
  hoursPerDay: z.number().positive('Horas por dia maior que zero').max(24, 'No máximo 24 horas por dia').nullable().optional(),
  notes: text(500).nullable().optional(),
  active: z.boolean(),
});

const maintenanceFields = {
  machineId: optionalId,
  sectorId: optionalId,
  urgency: z.enum(URGENCIES),
  type: z.enum(MAINTENANCE_TYPES),
  priority: z.number().int().refine((p) => (PRIORITIES as readonly number[]).includes(p), 'Prioridade inválida').nullable().optional(),
  reportedCause: z.enum(CAUSES),
  description: text(4000).min(1, 'Descreva o problema'),
};
export const maintenanceOpenSchema = z.object(maintenanceFields);
export const maintenanceEditSchema = z.object({ ...maintenanceFields, machineStopped: z.boolean().optional() });

export const maintenanceQuery = z.object({
  status: z.union([z.enum(['abertos', 'encerrados', 'todos']), z.enum(MAINTENANCE_STATUSES)]).optional(),
  machineId: id.optional(),
  mine: z.enum(['1', 'true']).optional(),
  q: text(100).optional(),
});

export const maintenanceStatusSchema = z.object({
  status: z.enum(MAINTENANCE_STATUSES),
  note: text(1000).nullable().optional(),
});

export const commentSchema = z.object({ message: text(2000).min(1, 'Escreva o comentário') });

export const photoUploadSchema = z.object({
  contentType: text(100).min(1),
  size: z.number().int().positive().max(MAX_PHOTO_BYTES, 'A foto precisa ter até 10 MB'),
  stage: z.enum(PHOTO_STAGES),
});
export const photoSchema = z.object({ path: text(200).min(1), fileName: text(200).min(1), stage: z.enum(PHOTO_STAGES) });

export const maintenanceCloseSchema = z.object({
  solution: text(4000).min(1, 'Descreva o que foi feito'),
  confirmedCause: z.enum(CAUSES),
  workStart: stamp,
  workEnd: stamp,
  releasedAt: stamp.nullable().optional(),
  downtimeCostPerHour: money.nullable().optional(),
  workers: z.array(z.object({ operatorId: id, hours: z.number().positive('Horas precisam ser maiores que zero').max(1000) })).min(1, 'Informe quem trabalhou').max(30),
  resources: z.array(z.object({
    kind: z.enum(RESOURCE_KINDS),
    itemId: optionalId,
    description: text(200).nullable().optional(),
    quantity: z.number().positive('Quantidade precisa ser maior que zero').max(1_000_000),
    unitCost: money.nullable().optional(),
    supplier: text(120).nullable().optional(),
  })).max(100),
});

export const planSchema = z.object({
  machineId: id,
  title: text(120).min(1, 'Dê um nome ao plano'),
  type: z.enum(PLAN_TYPES),
  intervalDays: z.number().int().min(1, 'Intervalo de pelo menos 1 dia').max(3650),
  leadDays: z.number().int().min(0).max(365),
  priority: z.number().int().min(1).max(4),
  nextDue: date,
  notes: text(500).nullable().optional(),
  active: z.boolean(),
  items: z.array(text(200)).max(60),
});
export const planQuery = z.object({ machineId: id.optional() });
export const checklistSchema = z.object({ result: z.enum(CHECK_RESULTS).nullable(), note: text(500).nullable().optional() });
export const machinePartSchema = z.object({ itemId: id, notes: text(200).nullable().optional() });
export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(1000).refine((url) => url.startsWith('https://'), 'Endereço de aviso inválido'),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export const pushUnsubscribeSchema = z.object({ endpoint: z.string().max(1000) });

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join('.') ?? '';
  throw badRequest(field ? `${field}: ${issue?.message}` : (issue?.message ?? 'Dados inválidos'));
}

/* ---------- locations, license plates and movements ---------- */

const qtyPositive = z.coerce.number().positive('Informe uma quantidade maior que zero').max(100_000_000);
const plateCode = text(20).min(1, 'Informe a placa');
const locationCode = text(30).min(1, 'Informe o endereço');

export const locationSchema = z.object({
  code: text(30).min(2, 'Informe o código do endereço'),
  name: text(80).min(1, 'Dê um nome ao endereço'),
  kind: z.enum(LOCATION_KINDS),
  processId: optionalId,
  workstationId: optionalId,
  blocked: z.boolean().optional(),
});
export const locationUpdateSchema = z.object({
  name: text(80).optional(),
  processId: optionalId,
  workstationId: optionalId,
  blocked: z.boolean().optional(),
  active: z.boolean().optional(),
});
export const locationQuery = z.object({
  kind: z.enum(LOCATION_KINDS).optional(),
  q: text(60).optional(),
  all: z.enum(['1']).optional(),
});
export const locationIdsQuery = z.object({
  ids: z.string().max(3000).regex(/^\d+(,\d+)*$/, 'Lista de endereços inválida'),
});
export const plateQuery = z.object({
  item: id.optional(),
  q: text(60).optional(),
  closed: z.enum(['1']).optional(),
});
export const plateTransferSchema = z.object({ toLocation: locationCode, qty: qtyPositive.nullable().optional() });
export const plateSplitSchema = z.object({ qty: qtyPositive });
export const addressLooseSchema = z.object({ itemId: id, qty: qtyPositive, locationCode, note: text(300).nullable().optional() });
export const platesForLabelsQuery = z.object({
  codes: z.string().max(3600).regex(/^\d{11}(,\d{11})*$/, 'Lista de placas inválida'),
});
export const movementQuery = z.object({
  item: id.optional(),
  q: text(60).optional(),
  plate: plateCode.optional(),
  location: text(30).optional(),
  type: z.enum(MOVEMENT_TYPES).optional(),
  order: id.optional(),
  from: date.optional(),
  to: date.optional(),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
export const stepCodeParam = z.string().regex(/^\d{14}$/, 'O código da etapa tem 14 dígitos.');

/* ---------- personal notes ---------- */

const noteLink = text(200).regex(NOTE_LINK_PATTERN, 'Só é possível ligar a uma tela do próprio sistema').nullable().optional();
export const noteThreadSchema = z.object({
  title: text(80).min(1, 'Dê um título à anotação'),
  body: text(2000).optional(),
  linkPath: noteLink,
  linkLabel: text(80).nullable().optional(),
  checklist: z.array(text(200).min(1, 'Item do checklist vazio')).max(50, 'No máximo 50 itens de uma vez').optional(),
});
export const noteThreadUpdateSchema = z.object({
  title: text(80).min(1, 'Dê um título à anotação').optional(),
  pinned: z.boolean().optional(),
  done: z.boolean().optional(),
});
export const noteEntrySchema = z.object({ body: text(2000).min(1, 'Escreva alguma coisa') });
export const noteQuery = z.object({ done: z.enum(['0', '1']).optional(), q: text(80).optional() });
export const noteChecklistSchema = z.object({ body: text(200).min(1, 'Escreva o item do checklist') });
export const noteChecklistUpdateSchema = z.object({
  body: text(200).min(1, 'Escreva o item do checklist').optional(),
  done: z.boolean().optional(),
});
export const noteUploadSchema = z.object({ contentType: text(100).min(1), size: z.number().int().positive() });
export const noteAttachmentSchema = z.object({ path: text(200).min(1), fileName: text(200).min(1), body: text(2000).optional() });

/* ---------- tasks ---------- */

const taskTitle = text(120).min(1, 'Dê um título à tarefa');
export const taskSchema = z.object({
  title: taskTitle,
  description: text(4000).nullable().optional(),
  scopeId: optionalId,
  priority: z.coerce.number().int().min(TASK_PRIORITIES[0]).max(TASK_PRIORITIES[TASK_PRIORITIES.length - 1], 'Prioridade inválida'),
  dueDate: date.nullable().optional(),
  startDate: date.nullable().optional(),
  sectorId: optionalId,
  visibility: z.enum(TASK_VISIBILITIES),
  assigneeIds: z.array(id).max(30, 'No máximo 30 pessoas numa tarefa'),
  linkPath: noteLink,
  linkLabel: text(80).nullable().optional(),
});
const taskItems = z.array(text(200).min(1, 'Subtarefa vazia')).max(100, 'No máximo 100 subtarefas');
export const taskCreateSchema = taskSchema.extend({ items: taskItems.optional(), templateId: optionalId });
export const taskTemplateSchema = taskSchema.omit({ dueDate: true, startDate: true, linkPath: true, linkLabel: true }).extend({
  title: text(120).min(1, 'Dê um título ao modelo'),
  dueDays: z.coerce.number().int().min(0, 'Prazo inválido').max(365, 'Prazo de até 365 dias').nullable().optional(),
  items: taskItems.optional(),
  repeat: z.enum(TASK_REPEATS),
  weekdays: z.array(z.coerce.number().int().min(0).max(6)).max(7).optional(),
  monthDay: z.coerce.number().int().min(1, 'Dia do mês inválido').max(31, 'Dia do mês inválido').nullable().optional(),
  startsOn: date.nullable().optional(),
  paused: z.boolean().optional(),
});
export const taskStatusSchema = z.object({ status: z.enum(TASK_STATUSES), note: text(300).optional() });
export const taskItemSchema = z.object({ body: text(200).min(1, 'Escreva a subtarefa') });
export const taskItemUpdateSchema = z.object({ body: text(200).min(1, 'Escreva a subtarefa').optional(), done: z.boolean().optional() });
export const taskCommentSchema = z.object({ message: text(2000).min(1, 'Escreva o comentário') });
export const taskQuery = z.object({
  scope: id.optional(), sector: id.optional(), assignee: id.optional(), mine: z.enum(['0', '1']).optional(),
  status: z.enum(TASK_STATUSES).optional(), q: text(80).optional(), done: z.enum(['recent', 'all']).optional(),
});
export const taskScopeSchema = z.object({
  title: text(120).min(1, 'Dê um nome ao escopo'),
  description: text(4000).nullable().optional(),
  sectorId: optionalId,
});
export const taskScopeUpdateSchema = taskScopeSchema.partial().extend({ closed: z.boolean().optional() });
export const taskScopeQuery = z.object({ closed: z.enum(['0', '1']).optional() });
