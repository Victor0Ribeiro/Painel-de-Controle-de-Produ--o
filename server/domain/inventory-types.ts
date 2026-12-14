/** Shapes of locations, license plates and stock movements (shared with the browser). */

export const LOCATION_KINDS = ['ARMAZENAGEM', 'CONSUMO'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export const LOCATION_KIND_LABEL: Record<LocationKind, string> = {
  ARMAZENAGEM: 'Armazenagem',
  CONSUMO: 'Consumo (entrada de posto)',
};

export const MOVEMENT_TYPES = [
  'SALDO_INICIAL', 'RECEBIMENTO', 'PRODUCAO', 'ESTORNO_PRODUCAO', 'SEPARACAO', 'DEVOLUCAO', 'CONSUMO',
  'ESTORNO_CONSUMO', 'EXPEDICAO', 'AJUSTE', 'TRANSFERENCIA', 'DIVISAO', 'ENDERECAMENTO', 'MANUTENCAO',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const MOVEMENT_LABEL: Record<MovementType, string> = {
  SALDO_INICIAL: 'Saldo inicial',
  RECEBIMENTO: 'Recebimento (nota)',
  PRODUCAO: 'Entrada de produção',
  ESTORNO_PRODUCAO: 'Estorno de produção',
  SEPARACAO: 'Separação para OP',
  DEVOLUCAO: 'Devolução da separação',
  CONSUMO: 'Consumo da OP',
  ESTORNO_CONSUMO: 'Estorno de consumo',
  EXPEDICAO: 'Expedição (pedido de venda)',
  AJUSTE: 'Ajuste de estoque',
  TRANSFERENCIA: 'Transferência',
  DIVISAO: 'Divisão de placa',
  ENDERECAMENTO: 'Endereçamento de saldo',
  MANUTENCAO: 'Consumo da manutenção',
};

export const PLATE_ORIGINS = ['PRODUCAO', 'RECEBIMENTO', 'DIVISAO', 'ENDERECAMENTO', 'AJUSTE'] as const;
export type PlateOrigin = (typeof PLATE_ORIGINS)[number];

export const PLATE_ORIGIN_LABEL: Record<PlateOrigin, string> = {
  PRODUCAO: 'Produção',
  RECEBIMENTO: 'Recebimento',
  DIVISAO: 'Divisão de placa',
  ENDERECAMENTO: 'Endereçamento de saldo',
  AJUSTE: 'Ajuste de estoque',
};

export interface Location {
  id: number;
  code: string;
  name: string;
  kind: LocationKind;
  process_id: number | null;
  process_name: string | null;
  workstation_id: number | null;
  workstation_name: string | null;
  blocked: number;
  active: number;
  created_at: string;
  created_by_name: string | null;
  /** Active plates here (storage) or staged materials waiting (consumption). */
  plates: number;
  items: number;
}

export interface Plate {
  id: number;
  code: string;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  qty: number;
  initial_qty: number;
  status: 'ATIVA' | 'ENCERRADA';
  origin: PlateOrigin;
  location_id: number;
  location_code: string;
  location_name: string;
  location_blocked: number;
  order_id: number | null;
  order_number: string | null;
  receipt_id: number | null;
  receipt_number: string | null;
  supplier_name: string | null;
  parent_code: string | null;
  created_at: string;
  created_by_name: string | null;
  closed_at: string | null;
}

export interface Movement {
  id: number;
  created_at: string;
  type: MovementType;
  item_id: number;
  item_code: string;
  item_description: string;
  unit: string;
  qty: number;
  stock_delta: number;
  stock_after: number;
  plate_code: string | null;
  to_plate_code: string | null;
  from_location_code: string | null;
  to_location_code: string | null;
  /** Document that caused it: OP-000012, OV-000003, NF 1234 (REC-000002), AJ-000001, OM-000004… */
  document: string | null;
  order_id: number | null;
  person_name: string | null;
  note: string | null;
}

/** Staged at a consumption location: picked for an order, waiting for its step to start. */
export interface StagedMaterial {
  order_material_id: number;
  order_id: number;
  order_number: string;
  item_code: string;
  item_description: string;
  unit: string;
  qty: number;
  location_code: string | null;
  step_name: string | null;
  picked_at: string | null;
}

export interface LocationDetail extends Location {
  plate_list: Plate[];
  staged: StagedMaterial[];
}

export interface PlateDetail extends Plate {
  movements: Movement[];
  children: Array<{ code: string; qty: number; status: string; location_code: string }>;
}

/** Where the picker should take a material from, and where it goes. */
export interface PickingSource {
  order_material_id: number;
  destination_code: string | null;
  destination_missing: string | null;
  sources: Array<{ plate_code: string | null; location_code: string | null; qty: number }>;
}
