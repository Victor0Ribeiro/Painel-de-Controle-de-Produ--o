/**
 * Who can do what. One place for every access rule; routes declare a capability and the
 * server checks it (hiding menus in the browser is only convenience, never the protection).
 */
export const ROLES = ['PPCP', 'RH', 'TI', 'COMERCIAL', 'COMPRAS', 'ENGENHARIA', 'LOGISTICA', 'PRODUCAO', 'MANUTENCAO', 'RECEBIMENTO'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  PPCP: 'PPCP', RH: 'RH', TI: 'TI', COMERCIAL: 'Comercial', COMPRAS: 'Compras',
  ENGENHARIA: 'Engenharia', LOGISTICA: 'Logística', PRODUCAO: 'Produção', MANUTENCAO: 'Manutenção',
  RECEBIMENTO: 'Recebimento',
};

const ALL: readonly Role[] = ROLES;

export const CAPABILITIES = {
  /** Cadastro de colaboradores, setores, habilidades, perfis, PIN/senha. */
  'people.manage': ['PPCP', 'RH', 'TI'],
  /** Dar notas e observações de comportamento (líderes também, só no próprio setor). */
  'people.evaluate': ['PPCP', 'RH', 'TI'],
  /** Dashboard de colaboradores (líderes também, só o próprio setor). */
  'people.dashboard': ['PPCP', 'RH', 'TI'],
  'items.read': ALL,
  'items.write': ['PPCP', 'COMERCIAL', 'ENGENHARIA'],
  /** Enviar desenhos técnicos e novas revisões (ver é items.read). */
  'drawings.write': ['PPCP', 'ENGENHARIA'],
  /** Cadastro de tintas (código P27 + descrição). */
  'paints.write': ['PPCP', 'ENGENHARIA'],
  /** Ver pedidos de venda (OV) e clientes. */
  'sales.read': ['PPCP', 'COMERCIAL', 'LOGISTICA', 'COMPRAS', 'ENGENHARIA'],
  /** Lançar, editar, enviar e cancelar OV; cadastro de clientes. */
  'sales.write': ['PPCP', 'COMERCIAL'],
  /** Aprovar ou reprovar OV (reserva estoque e emite OPs). */
  'sales.approve': ['PPCP'],
  /** Aprovar ou reprovar reposição de refugo. */
  'replacements.decide': ['PPCP'],
  /** Indicadores de qualidade (retrabalho, refugo, FPY). */
  'quality.read': ['PPCP', 'COMERCIAL', 'RH', 'ENGENHARIA', 'PRODUCAO'],
  /** Ver compras (sugestões, OC, fornecedores). */
  'purchases.read': ['PPCP', 'COMPRAS', 'LOGISTICA'],
  /** Criar/cancelar OC, fornecedores, estoque de segurança, OP de segurança. */
  'purchases.write': ['PPCP', 'COMPRAS'],
  /** Ver notas de entrada do recebimento. */
  'receiving.read': ['RECEBIMENTO', 'PPCP', 'COMPRAS', 'LOGISTICA'],
  /** Lançar a nota de uma OC e conferir o físico (só então entra no estoque). */
  'receiving.write': ['RECEBIMENTO', 'PPCP', 'COMPRAS'],
  /** Pedir ajuste de saldo (contagem física, motivo); qualquer pessoa. */
  'stock.adjust.request': ALL,
  /** Aprovar ou reprovar requisição de ajuste (só então o saldo muda). */
  'stock.adjust.decide': ['PPCP', 'COMPRAS'],
  /** Expedir pedido de venda aprovado (baixa o estoque). */
  'shipping.write': ['PPCP', 'LOGISTICA'],
  'shipping.read': ['PPCP', 'LOGISTICA', 'COMERCIAL'],
  'orders.read': ['PPCP', 'COMERCIAL', 'LOGISTICA', 'PRODUCAO', 'COMPRAS', 'ENGENHARIA'],
  'orders.write': ['PPCP'],
  'orders.export': ['PPCP', 'COMERCIAL'],
  'production.assign': ['PPCP'],
  'production.report': ['PPCP', 'PRODUCAO'],
  'production.board': ['PPCP', 'PRODUCAO'],
  /** Registrar e encerrar parada do posto (falta de material, setup…). */
  'production.stops': ['PPCP', 'PRODUCAO'],
  /** Carga de trabalho por posto (horas e dias de fila). */
  'capacity.read': ['PPCP', 'PRODUCAO', 'COMERCIAL'],
  /** Cadastro dos motivos de refugo e retrabalho. */
  'quality.reasons': ['PPCP', 'ENGENHARIA'],
  'queues.read': ['PPCP', 'PRODUCAO', 'LOGISTICA'],
  'picking': ['PPCP', 'LOGISTICA'],
  'stock.read': ALL,
  /** Cadastro de endereços de armazenagem (prateleiras, quarentena, saídas). */
  'locations.storage': ['TI'],
  /** Cadastro de endereços de consumo (entrada de processo/posto). */
  'locations.consumption': ['TI'],
  /** Transferir, dividir placa e endereçar saldo sem placa (tela Placas). */
  'plates.move': ['PPCP', 'LOGISTICA', 'RECEBIMENTO'],
  'reports.read': ['PPCP', 'COMERCIAL', 'RH', 'TI'],
  'resources.write': ['PPCP', 'TI'],
  /** Abrir chamado de manutenção, acompanhar e comentar os próprios. */
  'maintenance.open': ALL,
  /** Painel de TV da fábrica (OPs do dia, atrasos, máquinas paradas). */
  'panel.tv': ALL,
  /** Responder chamados: mudar status, editar, documentar e encerrar. Só a manutenção. */
  'maintenance.work': ['MANUTENCAO'],
  /** Cadastro de máquinas e equipamentos (endereço: setor/bancada). */
  'maintenance.machines': ['MANUTENCAO', 'PPCP', 'TI'],
  /** Indicadores da manutenção. */
  'maintenance.reports': ['MANUTENCAO', 'PPCP', 'TI'],
  /** Criar e gerir tarefas e escopos de qualquer setor (líderes também, só no próprio setor). */
  'tasks.manage': ['PPCP', 'TI'],
} as const satisfies Record<string, readonly Role[]>;

export type Capability = keyof typeof CAPABILITIES;

export interface Principal {
  roles: readonly string[];
  master: boolean;
}

/** Master users (the owner) can do everything; everyone else needs one of the capability's roles. */
export function can(principal: Principal, capability: Capability): boolean {
  if (principal.master) return true;
  const allowed: readonly string[] = CAPABILITIES[capability];
  return principal.roles.some((role) => allowed.includes(role));
}

export function capabilitiesOf(principal: Principal): Capability[] {
  return (Object.keys(CAPABILITIES) as Capability[]).filter((capability) => can(principal, capability));
}

export const isRole = (value: string): value is Role => (ROLES as readonly string[]).includes(value);
