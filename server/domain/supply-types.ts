/*
 * Types and labels of purchase scans, receiving (notas de entrada) and stock adjustment requests.
 * No server imports: the web app imports this file too.
 */

/* ---------- purchase scan (varredura) ---------- */

export const SCAN_STATUSES = ['ABERTA', 'CONCLUIDA', 'SUBSTITUIDA'] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];
export const SCAN_STATUS_LABEL: Record<ScanStatus, string> = { ABERTA: 'Aberta', CONCLUIDA: 'Concluída', SUBSTITUIDA: 'Substituída' };

export interface ScanLine {
  id: number;
  item_id: number;
  code: string;
  description: string;
  type: string;
  unit: string;
  /** Picture at the time of the scan. */
  stock: number;
  reserved: number;
  safety_stock: number;
  incoming: number;
  suggested: number;
  supplier_id: number | null;
  supplier_name: string | null;
  sales_orders: Array<{ id: number; number: string }>;
  /** Set once the line became part of an OC. */
  purchase_order_id: number | null;
  purchase_order_number: string | null;
}

export interface PurchaseScan {
  id: number;
  number: string;
  status: ScanStatus;
  created_at: string;
  created_by_name: string | null;
  lines_count: number;
  ordered_count: number;
}

export interface PurchaseScanDetail extends PurchaseScan { lines: ScanLine[] }

/* ---------- receiving ---------- */

export const RECEIPT_STATUSES = ['AGUARDANDO_CONFERENCIA', 'RECEBIDA', 'CANCELADA'] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];
export const RECEIPT_STATUS_LABEL: Record<ReceiptStatus, string> = {
  AGUARDANDO_CONFERENCIA: 'Aguardando conferência', RECEBIDA: 'Recebida', CANCELADA: 'Cancelada',
};

export interface ReceiptLine {
  id: number;
  purchase_order_line_id: number;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  invoice_qty: number;
  unit_price: number | null;
  /** Counted at the dock; null until the check. */
  checked_qty: number | null;
  /** Ordered and already received on the OC line (before this note). */
  ordered_qty: number;
  received_qty: number;
}

export interface Receipt {
  id: number;
  number: string;
  purchase_order_id: number;
  purchase_order_number: string;
  supplier_id: number;
  supplier_name: string;
  invoice_number: string;
  invoice_series: string;
  invoice_date: string;
  status: ReceiptStatus;
  notes: string | null;
  created_at: string;
  created_by_name: string | null;
  checked_at: string | null;
  checked_by_name: string | null;
  check_notes: string | null;
  total: number | null;
  lines_count: number;
}

export interface ReceiptDetail extends Receipt {
  lines: ReceiptLine[];
  /** License plates created at the check (one per line), to print the labels. */
  plates: Array<{ code: string; item_code: string; item_description: string; unit: string; qty: number; location_code: string }>;
}

/** An OC that can still receive goods, with what is left of each line (minus notes waiting for the check). */
export interface ReceivableOrder {
  id: number;
  number: string;
  supplier_id: number;
  supplier_name: string;
  expected_date: string | null;
  lines: Array<{
    id: number; item_id: number; item_code: string; item_description: string; unit: string;
    quantity: number; received_qty: number; pending_in_notes: number; available: number; unit_price: number | null;
  }>;
}

/* ---------- stock adjustment requests ---------- */

export const ADJUSTMENT_REASONS = ['INVENTARIO', 'PERDA_AVARIA', 'ERRO_APONTAMENTO', 'ERRO_RECEBIMENTO', 'OUTRO'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];
export const ADJUSTMENT_REASON_LABEL: Record<AdjustmentReason, string> = {
  INVENTARIO: 'Contagem de inventário', PERDA_AVARIA: 'Perda ou avaria', ERRO_APONTAMENTO: 'Erro de apontamento',
  ERRO_RECEBIMENTO: 'Erro no recebimento', OUTRO: 'Outro',
};

export const ADJUSTMENT_STATUSES = ['PENDENTE', 'APROVADO', 'REPROVADO'] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];
export const ADJUSTMENT_STATUS_LABEL: Record<AdjustmentStatus, string> = { PENDENTE: 'Pendente', APROVADO: 'Aprovado', REPROVADO: 'Reprovado' };

export interface StockAdjustment {
  id: number;
  number: string;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  /** Balance the system showed when the request was opened. */
  system_qty: number;
  counted_qty: number;
  /** counted − system: what approval adds to (or takes from) the balance. */
  difference: number;
  /** Balance now (may have moved since the request). */
  current_stock: number;
  reason: AdjustmentReason;
  notes: string;
  status: AdjustmentStatus;
  requested_at: string;
  requested_by_name: string | null;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_note: string | null;
  stock_before: number | null;
  stock_after: number | null;
  /** Adjustment of one plate (system_qty is then the plate's quantity). */
  plate_code: string | null;
  /** Where found stock is put (a new plate); without it, it stays without address. */
  location_code: string | null;
}
