export const ORDER_STATUS_LABEL: Record<string, string> = {
  ABERTA: 'Aberta',
  EM_SEPARACAO: 'Em separação',
  EM_PRODUCAO: 'Em produção',
  CONCLUIDA: 'Concluída',
  CANCELADA: 'Cancelada',
};

export const SALES_STATUS_LABEL: Record<string, string> = {
  RASCUNHO: 'Rascunho',
  ENVIADA: 'Aguardando PPCP',
  APROVADA: 'Aprovada',
  REPROVADA: 'Reprovada',
  CANCELADA: 'Cancelada',
  EXPEDIDA: 'Expedida',
  ABERTA: 'Aberta',
  PARCIAL: 'Recebida em parte',
  RECEBIDA: 'Recebida',
  // Purchase scan lists, receiving notes and stock adjustment requests.
  SUBSTITUIDA: 'Substituída',
  AGUARDANDO_CONFERENCIA: 'Aguardando conferência',
  APROVADO: 'Aprovado',
  REPROVADO: 'Reprovado',
};

export const ORIGIN_LABEL: Record<string, string> = {
  OV: 'Pedido de venda', OE: 'Estoque', OR: 'Reposição de refugo', OS: 'Estoque de segurança',
};

export const OP_STATUS_LABEL: Record<string, string> = {
  PENDENTE: 'Pendente',
  EM_ANDAMENTO: 'Em andamento',
  CONCLUIDA: 'Concluída',
};

export const PRIORITY_LABEL: Record<number, string> = { 1: 'Alta', 2: 'Normal', 3: 'Baixa' };

export const ITEM_TYPE_LABEL: Record<string, string> = {
  ACABADO: 'Produto acabado',
  FABRICADO: 'Fabricado (componente)',
  MATERIA_PRIMA: 'Matéria-prima',
  COMPRADO: 'Comprado',
  INSUMO: 'Insumo',
  EMBALAGEM: 'Embalagem',
};

export const WORKSTATION_KIND_LABEL: Record<string, string> = {
  MAQUINA: 'Máquina',
  BANCADA: 'Bancada',
  CABINE: 'Cabine',
  POSTO: 'Posto',
};

export const FINISH_LABEL: Record<string, string> = {
  SEM: 'Sem acabamento',
  PINTADA: 'Pintada',
  ZINCADA: 'Zincada',
  OLEADA: 'Oleada',
};

/** Office staff have no shift (null or 0). */
export const SHIFT_LABEL = (shift: number | null): string => (shift ? `${shift}º turno` : 'Sem turno');

const numberFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
export const fmtQty = (value: number | null | undefined): string => (value == null ? '—' : numberFormat.format(value));

/** "2026-11-18 14:05:00" → "18/11 14:05"; "2026-11-18" → "18/11/2026". */
export function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const [date = '', time = ''] = value.split(' ');
  const [y, m, d] = date.split('-');
  return time ? `${d}/${m} ${time.slice(0, 5)}` : `${d}/${m}/${y}`;
}

export const fmtDate = (value: string | null | undefined): string => (value ? fmtDateTime(value.slice(0, 10)) : '—');

const pad = (n: number): string => String(n).padStart(2, '0');
export const isoDate = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const today = (): string => isoDate(new Date());
export const daysFromToday = (days: number): string => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return isoDate(date);
};

export const isLate = (dueDate: string | null, status: string): boolean =>
  !!dueDate && dueDate < today() && status !== 'CONCLUIDA' && status !== 'CANCELADA';
