/*
 * Maintenance (ordens de manutenção): options, labels and shapes shared by the server and the
 * browser. Pure module with no I/O, so the web app can import it.
 */

export const URGENCIES = ['SEGURANCA', 'PAROU_PRODUCAO', 'PRODUCAO_REDUZIDA', 'SEGUE_PRODUZINDO'] as const;
export type Urgency = (typeof URGENCIES)[number];
export const URGENCY_LABEL: Record<Urgency, string> = {
  SEGURANCA: 'Compromete a segurança',
  PAROU_PRODUCAO: 'Parou a produção',
  PRODUCAO_REDUZIDA: 'Produção reduzida',
  SEGUE_PRODUZINDO: 'Segue produzindo',
};

export const MAINTENANCE_TYPES = ['CORRETIVA', 'PREVENTIVA', 'PREDITIVA', 'MELHORIA', 'PREDIAL'] as const;
export type MaintenanceType = (typeof MAINTENANCE_TYPES)[number];
export const MAINTENANCE_TYPE_LABEL: Record<MaintenanceType, string> = {
  CORRETIVA: 'Corretiva', PREVENTIVA: 'Preventiva', PREDITIVA: 'Preditiva', MELHORIA: 'Melhoria', PREDIAL: 'Predial / instalações',
};

export const CAUSES = ['DESGASTE', 'MAU_USO', 'FALTA_LUBRIFICACAO', 'FALHA_ELETRICA', 'FALHA_MECANICA', 'PECA_QUEBRADA', 'DESCONHECIDA', 'OUTRO'] as const;
export type Cause = (typeof CAUSES)[number];
export const CAUSE_LABEL: Record<Cause, string> = {
  DESGASTE: 'Desgaste', MAU_USO: 'Mau uso', FALTA_LUBRIFICACAO: 'Falta de lubrificação', FALHA_ELETRICA: 'Falha elétrica',
  FALHA_MECANICA: 'Falha mecânica', PECA_QUEBRADA: 'Peça quebrada', DESCONHECIDA: 'Desconhecida', OUTRO: 'Outro',
};

export const MAINTENANCE_STATUSES = ['ABERTO', 'EM_ANALISE', 'EM_EXECUCAO', 'AGUARDANDO_PECA', 'ENCERRADO', 'CANCELADO'] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];
export const MAINTENANCE_STATUS_LABEL: Record<MaintenanceStatus, string> = {
  ABERTO: 'Aberto', EM_ANALISE: 'Em análise', EM_EXECUCAO: 'Em execução', AGUARDANDO_PECA: 'Aguardando peça/serviço',
  ENCERRADO: 'Encerrado', CANCELADO: 'Cancelado',
};
/** Statuses the maintenance team moves a ticket through by hand (closing has its own form). */
export const WORK_STATUSES = ['ABERTO', 'EM_ANALISE', 'EM_EXECUCAO', 'AGUARDANDO_PECA'] as const satisfies readonly MaintenanceStatus[];
export const CLOSED_STATUSES: readonly MaintenanceStatus[] = ['ENCERRADO', 'CANCELADO'];

export const PRIORITIES = [1, 2, 3, 4] as const;
export const PRIORITY_LABEL: Record<number, string> = { 1: 'Urgente', 2: 'Alta', 3: 'Normal', 4: 'Baixa' };

/** Suggested priority from the urgency (the maintenance team may change it). */
export function defaultPriority(urgency: Urgency): number {
  if (urgency === 'SEGURANCA' || urgency === 'PAROU_PRODUCAO') return 1;
  if (urgency === 'PRODUCAO_REDUZIDA') return 2;
  return 3;
}

export const RESOURCE_KINDS = ['PECA_ESTOQUE', 'PECA_EXTERNA', 'SERVICO_EXTERNO'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const RESOURCE_KIND_LABEL: Record<ResourceKind, string> = {
  PECA_ESTOQUE: 'Peça do almoxarifado', PECA_EXTERNA: 'Peça comprada fora', SERVICO_EXTERNO: 'Serviço de terceiro',
};
/** Only parts bought outside and outside services cost money to the ticket; stock parts only leave the stock. */
export const isExternal = (kind: ResourceKind): boolean => kind !== 'PECA_ESTOQUE';

export const PHOTO_STAGES = ['ABERTURA', 'ENCERRAMENTO'] as const;
export type PhotoStage = (typeof PHOTO_STAGES)[number];

export interface Machine {
  id: number;
  code: string;
  name: string;
  manufacturer: string | null;
  model: string | null;
  serial_number: string | null;
  sector_id: number | null;
  sector_name: string | null;
  workstation_id: number | null;
  workstation_name: string | null;
  downtime_cost_per_hour: number | null;
  hours_per_day: number;
  notes: string | null;
  active: number;
  open_orders: number;
  stopped: number;
}

export interface MaintenanceSummary {
  id: number;
  number: string;
  status: MaintenanceStatus;
  urgency: Urgency;
  type: MaintenanceType;
  priority: number;
  reported_cause: Cause;
  description: string;
  machine_id: number | null;
  machine_code: string | null;
  machine_name: string | null;
  sector_id: number | null;
  sector_name: string | null;
  machine_stopped: number;
  opened_by: number | null;
  opened_by_name: string | null;
  opened_at: string;
  started_at: string | null;
  closed_at: string | null;
  /** Preventive plan that generated the ticket, and the date it is due. */
  plan_id: number | null;
  due_date: string | null;
}

export interface MaintenanceWorker { operator_id: number; name: string; registration: string; hours: number }
export interface MaintenanceResource {
  id: number;
  kind: ResourceKind;
  item_id: number | null;
  item_code: string | null;
  description: string;
  quantity: number;
  unit_cost: number | null;
  supplier: string | null;
}
export interface MaintenancePhoto { id: number; stage: PhotoStage; file_name: string; uploaded_by_name: string | null; uploaded_at: string }
export interface MaintenanceEvent { id: number; kind: string; message: string; operator_name: string | null; created_at: string }

export interface MaintenanceDetail extends MaintenanceSummary {
  closed_by_name: string | null;
  solution: string | null;
  confirmed_cause: Cause | null;
  work_start: string | null;
  work_end: string | null;
  released_at: string | null;
  downtime_hours: number | null;
  downtime_cost_per_hour: number | null;
  downtime_cost: number | null;
  external_cost: number | null;
  cancel_reason: string | null;
  machine_downtime_cost_per_hour: number | null;
  workers: MaintenanceWorker[];
  resources: MaintenanceResource[];
  photos: MaintenancePhoto[];
  events: MaintenanceEvent[];
  checklist: ChecklistItem[];
  plan_title: string | null;
  /** False when the person only follows the ticket: costs come blank. */
  costs_visible: boolean;
}

export interface CountRow { key: string; count: number }
export interface MachineRanking {
  machine_id: number;
  code: string;
  name: string;
  sector_name: string | null;
  failures: number;
  downtime_hours: number;
  cost: number;
  /** Hours of the period divided by the number of failures (mean time between failures). */
  mtbf_hours: number | null;
}

export interface MaintenanceReport {
  from: string;
  to: string;
  open_now: number;
  open_by_status: CountRow[];
  stopped_now: number;
  opened: number;
  closed: number;
  avg_resolution_hours: number | null;
  avg_first_response_hours: number | null;
  avg_repair_hours: number | null;
  labor_hours: number;
  downtime_hours: number;
  downtime_cost: number;
  external_cost: number;
  machines: MachineRanking[];
  by_cause: CountRow[];
  by_type: CountRow[];
  by_urgency: CountRow[];
  by_sector: CountRow[];
  technicians: Array<{ operator_id: number; name: string; orders: number; hours: number }>;
  oldest_open: MaintenanceSummary[];
}

/* ---------- phase 2: preventive plans, checklist, spare parts, OEE, TV panel ---------- */

export const PLAN_TYPES = ['PREVENTIVA', 'PREDITIVA'] as const;
export type PlanType = (typeof PLAN_TYPES)[number];

export const CHECK_RESULTS = ['OK', 'PROBLEMA', 'NA'] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];
export const CHECK_RESULT_LABEL: Record<CheckResult, string> = { OK: 'OK', PROBLEMA: 'Problema', NA: 'Não se aplica' };

export interface ChecklistItem {
  id: number;
  position: number;
  label: string;
  result: CheckResult | null;
  note: string | null;
  checked_by_name: string | null;
  checked_at: string | null;
}

export interface MaintenancePlan {
  id: number;
  machine_id: number;
  machine_code: string;
  machine_name: string;
  title: string;
  type: PlanType;
  interval_days: number;
  lead_days: number;
  priority: number;
  next_due: string;
  last_done_at: string | null;
  notes: string | null;
  active: number;
  items: string[];
  /** Open ticket generated by the plan, if any. */
  open_order_id: number | null;
  open_order_number: string | null;
  /** next_due already passed. */
  overdue: number;
}

export interface MachinePart {
  machine_id: number;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  stock: number;
  safety_stock: number;
  notes: string | null;
  below_minimum: number;
}

export interface CriticalPart {
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  stock: number;
  safety_stock: number;
  machines: string;
}

/** OEE = availability × performance × quality; performance is null without standard times. */
/* ---------- workstation stops (not machine breakdowns: those are maintenance tickets) ---------- */

export const STOP_REASONS = ['FALTA_MATERIAL', 'FALTA_OPERADOR', 'SETUP', 'AGUARDANDO_PPCP', 'QUALIDADE', 'OUTRO'] as const;
export type StopReason = (typeof STOP_REASONS)[number];
export const STOP_REASON_LABEL: Record<StopReason, string> = {
  FALTA_MATERIAL: 'Falta de material', FALTA_OPERADOR: 'Falta de operador', SETUP: 'Setup / troca de ferramenta',
  AGUARDANDO_PPCP: 'Aguardando PPCP / desenho', QUALIDADE: 'Problema de qualidade', OUTRO: 'Outro',
};

export interface WorkstationStop {
  id: number;
  workstation_id: number;
  workstation_name: string;
  reason: StopReason;
  notes: string | null;
  started_at: string;
  ended_at: string | null;
  opened_by_name: string | null;
  closed_by_name: string | null;
}

export interface OeeRow {
  machine_id: number;
  code: string;
  name: string;
  workstation_name: string | null;
  planned_hours: number;
  /** Maintenance (machine stopped) plus other workstation stops (material, setup…). */
  downtime_hours: number;
  /** Part of downtime_hours that came from workstation stops, not maintenance. */
  other_stop_hours: number;
  run_hours: number;
  standard_hours: number;
  pieces: number;
  good: number;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  oee: number | null;
}

export interface TvOrder {
  id: number;
  number: string;
  item_code: string;
  item_description: string;
  quantity: number;
  unit: string;
  status: string;
  due_date: string | null;
  priority: number;
  /** Steps finished / total, and the step(s) in progress. */
  steps_done: number;
  steps_total: number;
  current_steps: string | null;
}

export interface TvPanel {
  now: string;
  today: string;
  in_progress: TvOrder[];
  due_today: TvOrder[];
  late: TvOrder[];
  stopped_machines: Array<{ machine_id: number; code: string; name: string; workstation_name: string | null; order_number: string; opened_at: string; urgency: Urgency }>;
  /** Workstations stopped for other reasons (falta de material, setup…). */
  stopped_stations: WorkstationStop[];
  urgent_maintenance: number;
  overdue_preventives: number;
  finished_today: number;
  /* Extra blocks, sent only when the TV asks for them (?blocos=…). */
  open_orders?: { aberta: number; em_separacao: number; em_producao: number; total: number; late: number };
  quality?: { today: TvQuality; week: TvQuality; top_scrap: TvReason[]; top_rework: TvReason[] };
  maintenance_open?: Array<{ id: number; number: string; machine: string | null; urgency: Urgency; status: string; opened_at: string; description: string }>;
  sales_pending?: Array<{ id: number; number: string; customer_name: string; due_date: string; status: string }>;
  supply?: {
    items_short: number;
    receipts: Array<{ id: number; number: string; supplier_name: string; invoice_number: string; created_at: string }>;
    late_purchases: Array<{ id: number; number: string; supplier_name: string; expected_date: string }>;
  };
  picking?: Array<{ id: number; number: string; item_code: string; item_description: string; due_date: string | null; missing_lines: number }>;
}

/** Blocks a TV can choose to show. */
export const TV_BLOCKS = ['producao', 'atrasos', 'qualidade', 'manutencao', 'postos', 'vendas', 'compras', 'separacao'] as const;
export type TvBlock = (typeof TV_BLOCKS)[number];
export const TV_BLOCK_LABEL: Record<TvBlock, string> = {
  producao: 'Produção: em andamento e entregas de hoje',
  atrasos: 'OPs em aberto e atrasadas',
  qualidade: 'Qualidade: retrabalho, refugo e motivos',
  manutencao: 'Manutenção: máquinas paradas e chamados',
  postos: 'Postos parados',
  vendas: 'Pedidos de venda pendentes',
  compras: 'Compras e recebimento',
  separacao: 'Separação de material pendente',
};

export interface TvQuality { total: number; rework_rate: number; scrap_rate: number; fpy: number }
export interface TvReason { label: string; quantity: number; share: number }
