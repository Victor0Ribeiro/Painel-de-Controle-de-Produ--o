import type ExcelJS from 'exceljs';
import type { Db } from '../db.ts';
import { getOrder, listOrders, type OrderDetail, type OrderFilters } from './orders.ts';

const MAX_EXPORT_ORDERS = 5000;

const STATUS: Record<string, string> = {
  ABERTA: 'Aberta', EM_SEPARACAO: 'Em separação', EM_PRODUCAO: 'Em produção', CONCLUIDA: 'Concluída', CANCELADA: 'Cancelada',
  PENDENTE: 'Pendente', EM_ANDAMENTO: 'Em andamento',
};
const PRIORITY: Record<number, string> = { 1: 'Alta', 2: 'Normal', 3: 'Baixa' };

/** "YYYY-MM-DD[ HH:MM:SS]" (local) → Date, so Excel can sort and filter by date. */
export function toDate(value: string | null): Date | null {
  if (!value) return null;
  const [date = '', time = '00:00:00'] = value.split(' ');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm, ss] = time.split(':').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, hh ?? 0, mm ?? 0, ss ?? 0);
}

const minutesBetween = (start: string | null, end: string | null): number | null => {
  const a = toDate(start);
  const b = toDate(end);
  return a && b ? Math.round(((b.getTime() - a.getTime()) / 60000) * 10) / 10 : null;
};

interface Column { header: string; key: string; width: number; numFmt?: string }

function addSheet(workbook: ExcelJS.Workbook, name: string, columns: Column[], rows: Array<Record<string, unknown>>): void {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.numFmt ? { numFmt: c.numFmt } : {} }));
  sheet.addRows(rows);
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2A37' } };
  header.alignment = { vertical: 'middle' };
  header.height = 20;
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

const DATE_TIME = 'dd/mm/yyyy hh:mm';
const DATE = 'dd/mm/yyyy';

/** Orders to export: explicit ids (in the given order) or everything matching the list filters. */
export async function selectOrders(db: Db, selection: { ids?: number[]; filters?: OrderFilters }): Promise<OrderDetail[]> {
  const ids = selection.ids && selection.ids.length > 0
    ? selection.ids.slice(0, MAX_EXPORT_ORDERS)
    : (await listOrders(db, { ...selection.filters, limit: MAX_EXPORT_ORDERS })).map((row) => row.id);
  const orders: OrderDetail[] = [];
  for (const id of ids) orders.push(await getOrder(db, id));
  return orders;
}

// Loaded on demand: exceljs is big and only needed for spreadsheets, not on every API cold start.
const loadExcel = async () => (await import('exceljs')).default;

/** Excel workbook with three sheets: orders, operations (routing/assignment) and materials. */
export async function ordersWorkbook(orders: OrderDetail[]): Promise<Buffer> {
  const Excel = await loadExcel();
  const workbook = new Excel.Workbook();
  workbook.creator = 'MRP Bancadas';
  workbook.created = new Date();

  addSheet(workbook, 'Ordens', [
    { header: 'OP', key: 'number', width: 16 },
    { header: 'OP mãe', key: 'parent', width: 16 },
    { header: 'Item', key: 'item', width: 10 },
    { header: 'Descrição', key: 'description', width: 34 },
    { header: 'Qtd', key: 'quantity', width: 9, numFmt: '#,##0.###' },
    { header: 'Un', key: 'unit', width: 6 },
    { header: 'Situação', key: 'status', width: 14 },
    { header: 'Prioridade', key: 'priority', width: 10 },
    { header: 'Emissão', key: 'created', width: 17, numFmt: DATE_TIME },
    { header: 'Entrega', key: 'due', width: 12, numFmt: DATE },
    { header: 'Início', key: 'started', width: 17, numFmt: DATE_TIME },
    { header: 'Conclusão', key: 'finished', width: 17, numFmt: DATE_TIME },
    { header: 'Etapas concluídas', key: 'progress', width: 10 },
    { header: 'Etapa atual', key: 'current', width: 18 },
    { header: 'Responsáveis', key: 'operators', width: 24 },
    { header: 'Endereço', key: 'location', width: 12 },
    { header: 'Observações', key: 'notes', width: 30 },
  ], orders.map((o) => ({
    number: o.number, parent: o.parent_number ?? '', item: o.item_code, description: o.item_description,
    quantity: o.quantity, unit: o.unit, status: STATUS[o.status] ?? o.status, priority: PRIORITY[o.priority] ?? o.priority,
    created: toDate(o.created_at), due: toDate(o.due_date), started: toDate(o.started_at), finished: toDate(o.finished_at),
    progress: `${o.ops_done}/${o.ops_total}`, current: o.current_process ?? '', operators: o.current_operators ?? '',
    location: o.storage_location ?? '', notes: o.notes ?? '',
  })));

  addSheet(workbook, 'Etapas', [
    { header: 'OP', key: 'number', width: 16 },
    { header: 'Item', key: 'item', width: 10 },
    { header: 'Seq', key: 'seq', width: 6 },
    { header: 'Etapa', key: 'process', width: 20 },
    { header: 'Posto / máquina', key: 'workstation', width: 18 },
    { header: 'Operador(es)', key: 'operators', width: 30 },
    { header: 'Situação', key: 'status', width: 14 },
    { header: 'Início', key: 'started', width: 17, numFmt: DATE_TIME },
    { header: 'Fim', key: 'finished', width: 17, numFmt: DATE_TIME },
    { header: 'Minutos', key: 'minutes', width: 9 },
    { header: 'Qtd feita', key: 'qty', width: 9, numFmt: '#,##0.###' },
    { header: 'Tempo padrão (min/un)', key: 'std', width: 12 },
  ], orders.flatMap((o) => o.operations.map((op) => ({
    number: o.number, item: o.item_code, seq: op.seq, process: op.process_name, workstation: op.workstation_name ?? '',
    operators: op.operators.map((p) => `${p.name} (${p.registration})`).join(', '),
    status: STATUS[op.status] ?? op.status, started: toDate(op.started_at), finished: toDate(op.finished_at),
    minutes: minutesBetween(op.started_at, op.finished_at), qty: op.status === 'CONCLUIDA' ? op.qty_done : null, std: op.std_minutes,
  }))));

  addSheet(workbook, 'Materiais', [
    { header: 'OP', key: 'number', width: 16 },
    { header: 'Código', key: 'code', width: 10 },
    { header: 'Descrição', key: 'description', width: 32 },
    { header: 'Qtd por un.', key: 'perUnit', width: 11, numFmt: '#,##0.###' },
    { header: 'Necessário', key: 'required', width: 11, numFmt: '#,##0.###' },
    { header: 'Separado', key: 'picked', width: 11, numFmt: '#,##0.###' },
    { header: 'Un', key: 'unit', width: 6 },
    { header: 'Separado por', key: 'by', width: 16 },
    { header: 'Data separação', key: 'at', width: 17, numFmt: DATE_TIME },
  ], orders.flatMap((o) => o.materials.map((m) => ({
    number: o.number, code: m.code, description: m.description, perUnit: m.qty_per_unit, required: m.qty_required,
    picked: m.qty_picked, unit: m.unit, by: m.picked_by_name ?? '', at: toDate(m.picked_at),
  }))));

  const data = await workbook.xlsx.writeBuffer();
  return Buffer.from(data);
}
