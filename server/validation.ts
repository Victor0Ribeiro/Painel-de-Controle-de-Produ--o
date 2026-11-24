import { z } from 'zod';
import { badRequest } from './domain/common.ts';
import { ITEM_TYPES } from './domain/items.ts';
import { STOCK_SITUATIONS } from './domain/stock.ts';

const id = z.coerce.number().int().positive();
const optionalId = id.nullable().optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD');
const text = (max: number) => z.string().trim().max(max);

export const idParam = id;

export const itemSchema = z.object({
  code: text(30).min(1, 'Código obrigatório'),
  description: text(200).min(1, 'Descrição obrigatória'),
  type: z.enum(ITEM_TYPES),
  unit: text(10).min(1, 'Unidade obrigatória'),
  stock: z.number().finite().optional(),
  active: z.boolean().optional(),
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
