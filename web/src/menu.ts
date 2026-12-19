import type { Capability } from '../../server/permissions.ts';
import type { Me } from './auth.tsx';
import type { IconName } from './components/icons.tsx';

/*
 * The menu, by area of the factory, in the order the work flows: a sale, the material it needs,
 * planning, the shop floor, quality, maintenance and the registers behind it all.
 * Used by the side menu, the phone's bottom bar and the home page (one accordion box per area).
 * Each person sees only the screens their roles use; the server checks every request anyway.
 */

/** Who may open a screen: a capability, or a custom rule. */
export type Access = Capability | ((me: Me) => boolean);

export interface MenuScreen {
  to: string;
  label: string;
  icon: IconName;
  access: Access;
  /** Only this exact path marks the item as current (screens that have sub-screens). */
  end?: boolean;
  /** Label in the phone's bottom bar; `rank` orders the bar (lower first, 4 places). */
  short?: string;
  rank?: number;
  /** One line on the home page tile. */
  hint?: string;
}

export type AreaId = 'vendas' | 'compras' | 'planejamento' | 'producao' | 'qualidade' | 'manutencao' | 'tarefas' | 'cadastros';

export interface MenuArea {
  id: AreaId;
  title: string;
  icon: IconName;
  screens: MenuScreen[];
}

export const HOME_SCREEN: MenuScreen = { to: '/', label: 'Início', icon: 'home', access: () => true, end: true, short: 'Início', rank: 0 };

export const MENU_AREAS: MenuArea[] = [
  {
    id: 'vendas', title: 'Vendas', icon: 'sheet',
    screens: [
      { to: '/pedidos', label: 'Pedidos de venda', short: 'Pedidos', rank: 4, icon: 'sheet', access: 'sales.read', hint: 'Lançar e acompanhar OVs' },
      { to: '/expedicao', label: 'Expedição', icon: 'transfer', access: 'shipping.read', hint: 'Despachar o que está pronto' },
      { to: '/clientes', label: 'Clientes', icon: 'users', access: 'sales.read', hint: 'Cadastro de clientes' },
    ],
  },
  {
    id: 'compras', title: 'Compras e estoque', icon: 'package',
    screens: [
      { to: '/compras', label: 'Compras', icon: 'package', access: 'purchases.read', hint: 'Varredura, sugestões e OCs' },
      { to: '/recebimento', label: 'Recebimento', short: 'Receber', rank: 7, icon: 'download', access: 'receiving.read', hint: 'Conferir notas e dar entrada' },
      { to: '/estoque', label: 'Estoque', icon: 'warehouse', end: true, access: 'stock.read', hint: 'Saldo, onde está e separado' },
      { to: '/placas', label: 'Placas de licença', icon: 'tag', access: 'stock.read', hint: 'Ler, transferir, dividir e etiquetar' },
      { to: '/placas/mutirao', label: 'Mutirão de endereçamento', icon: 'pin', access: 'plates.move', hint: 'Pôr o saldo sem placa nas prateleiras' },
      { to: '/movimentacoes', label: 'Movimentações', icon: 'history', access: 'stock.read', hint: 'Histórico de entradas, saídas e transferências' },
      { to: '/enderecos', label: 'Endereços', icon: 'pin', access: 'stock.read', hint: 'Armazenagem e entradas de posto' },
      { to: '/estoque/ajustes', label: 'Ajustes de estoque', icon: 'pencil', access: 'stock.adjust.request', hint: 'Pedir ou aprovar ajuste de saldo' },
      { to: '/fornecedores', label: 'Fornecedores', icon: 'users', access: 'purchases.read', hint: 'Cadastro de fornecedores' },
    ],
  },
  {
    id: 'planejamento', title: 'Planejamento', icon: 'orders',
    screens: [
      { to: '/ordens', label: 'Ordens de produção', short: 'Ordens', rank: 3, icon: 'orders', access: 'orders.read', hint: 'Emitir e acompanhar OPs' },
      { to: '/carga', label: 'Carga por posto', icon: 'layers', access: 'capacity.read', hint: 'Horas na fila de cada posto' },
      { to: '/sequencias', label: 'Sequência por pessoa', icon: 'queue', access: 'production.assign', hint: 'Ordem de trabalho de cada um' },
      { to: '/reposicoes', label: 'Reposição de refugo', icon: 'rotate', access: 'orders.read', hint: 'Repor peças refugadas' },
      { to: '/roteiros', label: 'Roteiros de item', icon: 'routing', access: 'items.read', hint: 'Itens, estrutura e roteiro' },
    ],
  },
  {
    id: 'producao', title: 'Produção', icon: 'factory',
    screens: [
      { to: '/meu-posto', label: 'Meu posto', short: 'Meu posto', rank: 1, icon: 'user', access: 'production.report', hint: 'Minha fila: iniciar e apontar' },
      { to: '/ler-qr', label: 'Ler QR', short: 'Ler QR', rank: 2, icon: 'qr', access: 'production.report', hint: 'Etapa da OP, placa ou endereço' },
      { to: '/producao', label: 'Linha de produção', short: 'Linha', rank: 5, icon: 'factory', access: 'production.board', hint: 'Etapas por setor, ao vivo' },
      { to: '/almoxarifado', label: 'Separação de material', short: 'Separação', rank: 6, icon: 'package', access: 'picking', hint: 'Separar material por OP' },
      { to: '/painel', label: 'Painel da produção', icon: 'dashboard', access: 'reports.read', hint: 'Carga por setor e últimos apontamentos' },
    ],
  },
  {
    id: 'qualidade', title: 'Qualidade e indicadores', icon: 'target',
    screens: [
      { to: '/indicadores', label: 'Indicadores de qualidade', icon: 'target', access: 'quality.read', hint: 'Retrabalho, refugo e Pareto' },
      { to: '/historico', label: 'Histórico', icon: 'history', access: 'reports.read', hint: 'Tudo o que foi apontado' },
      { to: '/painel-tv', label: 'Painel de TV', icon: 'monitor', access: 'panel.tv', hint: 'Tela grande para a fábrica' },
    ],
  },
  {
    id: 'manutencao', title: 'Manutenção', icon: 'wrench',
    screens: [
      { to: '/manutencao', label: 'Chamados de manutenção', short: 'Chamados', rank: 8, icon: 'wrench', end: true, access: 'maintenance.open', hint: 'Abrir e acompanhar chamados' },
      { to: '/manutencao/maquinas', label: 'Máquinas', icon: 'factory', access: 'maintenance.open', hint: 'Cadastro e histórico' },
      { to: '/manutencao/planos', label: 'Preventiva programada', icon: 'calendar', access: 'maintenance.machines', hint: 'Planos e checklist' },
      { to: '/manutencao/indicadores', label: 'Indicadores da manutenção', icon: 'target', access: 'maintenance.reports', hint: 'MTBF, MTTR, custos e OEE' },
    ],
  },
  {
    id: 'tarefas', title: 'Tarefas', icon: 'clipboardCheck',
    screens: [
      { to: '/tarefas', label: 'Quadro de tarefas', icon: 'layers', access: () => true, hint: 'A fazer, fazendo, aguardando e feitas' },
      { to: '/tarefas/minhas', label: 'Minhas tarefas', icon: 'user', access: () => true, hint: 'O que foi atribuído a mim' },
      { to: '/tarefas/escopos', label: 'Escopos', icon: 'target', access: () => true, hint: 'Projetos e o progresso de cada um' },
      { to: '/tarefas/linha-do-tempo', label: 'Linha do tempo', icon: 'calendar', access: () => true, hint: 'Do início ao prazo de cada tarefa' },
      {
        to: '/tarefas/modelos', label: 'Modelos e repetições', icon: 'rotate', hint: 'Tarefas que voltam sempre',
        access: (me) => me.capabilities.includes('tasks.manage') || me.ledSectorId !== null,
      },
    ],
  },
  {
    id: 'cadastros', title: 'Pessoas e cadastros', icon: 'users',
    screens: [
      { to: '/colaboradores', label: 'Colaboradores', icon: 'users', access: 'people.manage', hint: 'Pessoas, perfis e setores' },
      { to: '/avaliacoes', label: 'Avaliações', icon: 'target', access: () => true, hint: 'Avaliação por habilidade' },
      { to: '/cadastros', label: 'Postos de trabalho', icon: 'routing', access: 'resources.write', hint: 'Postos e máquinas por setor' },
      { to: '/tintas', label: 'Tintas', icon: 'brush', access: 'paints.write', hint: 'Códigos de tinta' },
    ],
  },
];

export const BOTTOM_NAV_SIZE = 4;

export const allowed = (me: Me, access: Access): boolean => (typeof access === 'function' ? access(me) : me.capabilities.includes(access));

/** The areas this person can see, with only their screens. */
export function visibleAreas(me: Me): MenuArea[] {
  return MENU_AREAS
    .map((area) => ({ ...area, screens: area.screens.filter((s) => allowed(me, s.access)) }))
    .filter((area) => area.screens.length > 0);
}

/** Shortcuts of the phone's bottom bar, most used first. */
export function bottomScreens(me: Me): MenuScreen[] {
  return [HOME_SCREEN, ...visibleAreas(me).flatMap((a) => a.screens)]
    .filter((s) => s.short)
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
    .slice(0, BOTTOM_NAV_SIZE);
}

/** Screen of the menu that the path belongs to (detail pages count as their list), with its area. */
export function currentScreen(areas: MenuArea[], pathname: string): { area: MenuArea; screen: MenuScreen } | null {
  let best: { area: MenuArea; screen: MenuScreen } | null = null;
  for (const area of areas) {
    for (const screen of area.screens) {
      const hit = screen.end ? pathname === screen.to : pathname === screen.to || pathname.startsWith(`${screen.to}/`);
      if (hit && (!best || screen.to.length > best.screen.to.length)) best = { area, screen };
    }
  }
  return best;
}
