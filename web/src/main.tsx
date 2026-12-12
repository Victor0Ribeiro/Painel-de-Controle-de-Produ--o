import { lazy, StrictMode, Suspense, useEffect, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ROLE_LABEL, type Capability, type Role } from '../../server/permissions.ts';
import { GlobalSearch } from './components/GlobalSearch.tsx';
import { Icon, type IconName } from './components/icons.tsx';
import { Avatar, Toaster } from './components/ui.tsx';
import { AuthGate, useAuth, type Me } from './auth.tsx';
import { applyTheme, nextTheme, readTheme, THEME_KEY, type ThemeMode } from './theme.ts';
import { usePersisted } from './usePersisted.ts';
import { OfflineReports } from './components/OfflineReports.tsx';
import { registerServiceWorker } from './pwa.ts';
import './styles.css';

// Each screen is downloaded when first opened: the first load stays small (matters on phones).
const Dashboard = lazy(() => import('./pages/Dashboard.tsx'));
const Evaluations = lazy(() => import('./pages/Evaluations.tsx'));
const History = lazy(() => import('./pages/History.tsx'));
const ItemEdit = lazy(() => import('./pages/ItemEdit.tsx'));
const Items = lazy(() => import('./pages/Items.tsx'));
const MyStation = lazy(() => import('./pages/MyStation.tsx'));
const OrderDetail = lazy(() => import('./pages/OrderDetail.tsx'));
const OrderNew = lazy(() => import('./pages/OrderNew.tsx'));
const OrderPrint = lazy(() => import('./pages/OrderPrint.tsx'));
const Orders = lazy(() => import('./pages/Orders.tsx'));
const Paints = lazy(() => import('./pages/Paints.tsx'));
const People = lazy(() => import('./pages/People.tsx'));
const Picking = lazy(() => import('./pages/Picking.tsx'));
const OrderLabel = lazy(() => import('./pages/OrderLabel.tsx'));
const Quality = lazy(() => import('./pages/Quality.tsx'));
const Purchasing = lazy(() => import('./pages/Purchasing.tsx'));
const Shipping = lazy(() => import('./pages/Shipping.tsx'));
const Suppliers = lazy(() => import('./pages/Suppliers.tsx'));
const Replacements = lazy(() => import('./pages/Replacements.tsx'));
const Report = lazy(() => import('./pages/Report.tsx'));
const ScanQr = lazy(() => import('./pages/Report.tsx').then((m) => ({ default: m.ScanQr })));
const Customers = lazy(() => import('./pages/Customers.tsx'));
const SalesOrderEdit = lazy(() => import('./pages/SalesOrderEdit.tsx'));
const SalesOrders = lazy(() => import('./pages/SalesOrders.tsx'));
const Production = lazy(() => import('./pages/Production.tsx'));
const Registry = lazy(() => import('./pages/Registry.tsx'));
const Sequences = lazy(() => import('./pages/Sequences.tsx'));
const Stock = lazy(() => import('./pages/Stock.tsx'));
const Machines = lazy(() => import('./pages/Machines.tsx'));
const Maintenance = lazy(() => import('./pages/Maintenance.tsx'));
const MaintenanceDetail = lazy(() => import('./pages/MaintenanceDetail.tsx'));
const MaintenanceNew = lazy(() => import('./pages/MaintenanceNew.tsx'));
const MaintenanceReport = lazy(() => import('./pages/MaintenanceReport.tsx'));
const MaintenancePlans = lazy(() => import('./pages/MaintenancePlans.tsx'));
const TvPanel = lazy(() => import('./pages/TvPanel.tsx'));
const Receiving = lazy(() => import('./pages/Receiving.tsx'));
const StockAdjustments = lazy(() => import('./pages/StockAdjustments.tsx'));
const Capacity = lazy(() => import('./pages/Capacity.tsx'));

const Loading = () => <p className="empty">Carregando…</p>;

/** Who may open a screen: a capability, or a custom rule (sector leaders on Avaliações). */
type Access = Capability | ((me: Me) => boolean);

interface Screen { to: string; label: string; icon: IconName; access: Access; element: ReactElement; end?: boolean; short?: string }


/*
 * Each person sees only the screens their roles use. The server checks every request anyway:
 * hiding a menu here is convenience, not protection.
 */
const SCREEN_GROUPS: Array<{ title: string; screens: Screen[] }> = [
  {
    title: 'Vendas',
    screens: [
      { to: '/pedidos', label: 'Pedidos de venda', short: 'Pedidos', icon: 'sheet', access: 'sales.read', element: <SalesOrders /> },
      { to: '/clientes', label: 'Clientes', icon: 'users', access: 'sales.read', element: <Customers /> },
      { to: '/expedicao', label: 'Expedição', icon: 'transfer', access: 'shipping.read', element: <Shipping /> },
    ],
  },
  {
    title: 'Compras',
    screens: [
      { to: '/compras', label: 'Compras', icon: 'package', access: 'purchases.read', element: <Purchasing /> },
      { to: '/fornecedores', label: 'Fornecedores', icon: 'users', access: 'purchases.read', element: <Suppliers /> },
      { to: '/recebimento', label: 'Recebimento', short: 'Receber', icon: 'download', access: 'receiving.read', element: <Receiving /> },
    ],
  },
  {
    title: 'Planejamento',
    screens: [
      { to: '/', label: 'Painel', short: 'Painel', icon: 'dashboard', end: true, access: 'reports.read', element: <Dashboard /> },
      { to: '/ordens', label: 'Ordens de produção', short: 'Ordens', icon: 'orders', access: 'orders.read', element: <Orders /> },
      { to: '/roteiros', label: 'Roteiros de item', icon: 'routing', access: 'items.read', element: <Items /> },
      { to: '/carga', label: 'Carga por posto', icon: 'layers', access: 'capacity.read', element: <Capacity /> },
      { to: '/reposicoes', label: 'Reposição de refugo', short: 'Reposição', icon: 'rotate', access: 'orders.read', element: <Replacements /> },
      { to: '/tintas', label: 'Tintas', icon: 'brush', access: 'paints.write', element: <Paints /> },
    ],
  },
  {
    title: 'Chão de fábrica',
    screens: [
      { to: '/almoxarifado', label: 'Almoxarifado', short: 'Separação', icon: 'package', access: 'picking', element: <Picking /> },
      { to: '/estoque', label: 'Estoque', icon: 'warehouse', end: true, access: 'stock.read', element: <Stock /> },
      { to: '/estoque/ajustes', label: 'Ajustes de estoque', icon: 'pencil', access: 'stock.adjust.request', element: <StockAdjustments /> },
      { to: '/producao', label: 'Linha de produção', short: 'Linha', icon: 'factory', access: 'production.board', element: <Production /> },
      { to: '/sequencias', label: 'Sequência por pessoa', icon: 'queue', access: 'production.assign', element: <Sequences /> },
      { to: '/ler-qr', label: 'Ler QR da etapa', short: 'Ler QR', icon: 'search', access: 'production.report', element: <ScanQr /> },
      { to: '/meu-posto', label: 'Meu posto', short: 'Meu posto', icon: 'user', access: 'production.report', element: <MyStation /> },
      { to: '/painel-tv', label: 'Painel de TV', icon: 'monitor', access: 'panel.tv', element: <TvPanel /> },
    ],
  },
  {
    title: 'Manutenção',
    screens: [
      { to: '/manutencao', label: 'Chamados de manutenção', short: 'Chamados', icon: 'wrench', end: true, access: 'maintenance.open', element: <Maintenance /> },
      { to: '/manutencao/maquinas', label: 'Máquinas', icon: 'factory', access: 'maintenance.open', element: <Machines /> },
      { to: '/manutencao/planos', label: 'Preventiva programada', icon: 'calendar', access: 'maintenance.machines', element: <MaintenancePlans /> },
      { to: '/manutencao/indicadores', label: 'Indicadores da manutenção', icon: 'target', access: 'maintenance.reports', element: <MaintenanceReport /> },
    ],
  },
  {
    title: 'Pessoas e cadastros',
    screens: [
      { to: '/indicadores', label: 'Indicadores de qualidade', icon: 'target', access: 'quality.read', element: <Quality /> },
      { to: '/historico', label: 'Histórico', icon: 'history', access: 'reports.read', element: <History /> },
      { to: '/colaboradores', label: 'Colaboradores', icon: 'users', access: 'people.manage', element: <People /> },
      { to: '/avaliacoes', label: 'Avaliações', icon: 'target', access: () => true, element: <Evaluations /> },
      { to: '/cadastros', label: 'Postos de trabalho', icon: 'routing', access: 'resources.write', element: <Registry /> },
    ],
  },
];

const ALL_SCREENS = SCREEN_GROUPS.flatMap((g) => g.screens);
const BOTTOM_NAV_SIZE = 4;

const allowed = (me: Me, access: Access): boolean => (typeof access === 'function' ? access(me) : me.capabilities.includes(access));

const THEME_LABEL: Record<ThemeMode, { label: string; icon: IconName }> = {
  auto: { label: 'Tema: automático', icon: 'monitor' },
  light: { label: 'Tema: claro', icon: 'sun' },
  dark: { label: 'Tema: escuro', icon: 'moon' },
};

function Brand() {
  return (
    <Link to="/" className="brand">
      <span className="brand-mark"><Icon name="factory" size={16} /></span>
      <span>MRP <b>Bancadas</b></span>
    </Link>
  );
}

function roleSummary(me: Me): string {
  if (me.master) return 'Acesso total';
  return me.roles.map((r) => ROLE_LABEL[r as Role] ?? r).join(', ') || 'Sem perfil';
}

function Shell() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = usePersisted<ThemeMode>(THEME_KEY, readTheme());
  const location = useLocation();
  const { me, can, logout, changeSecret } = useAuth();
  useEffect(() => setMenuOpen(false), [location.pathname]);
  // Phone menu: the page behind does not scroll while it is open, and Esc closes it.
  useEffect(() => {
    if (!menuOpen) return undefined;
    document.body.classList.add('menu-locked');
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.classList.remove('menu-locked'); window.removeEventListener('keydown', onKey); };
  }, [menuOpen]);
  // On phones the groups are collapsible (the menu is long); the group of the current screen starts open.
  const activeGroup = SCREEN_GROUPS.find((g) => g.screens.some((s) => (s.end ? location.pathname === s.to : location.pathname.startsWith(s.to) && s.to !== '/')))?.title ?? null;
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const isGroupOpen = (title: string) => openGroups.includes(title) || title === activeGroup;
  const toggleGroup = (title: string) => setOpenGroups((list) => (isGroupOpen(title) ? list.filter((t) => t !== title) : [...list, title]));
  useEffect(() => applyTheme(theme), [theme]);

  const screens = ALL_SCREENS.filter((s) => allowed(me, s.access));
  const home = screens[0];
  const bottom = screens.filter((s) => s.short).slice(0, BOTTOM_NAV_SIZE);
  const newOrder = can('orders.write');

  // Big screen for the factory: no menu, fills the TV.
  if (location.pathname === '/painel-tv' && can('panel.tv')) {
    return <Suspense fallback={<Loading />}><TvPanel /></Suspense>;
  }

  if (location.pathname.endsWith('/imprimir')) {
    return (
      <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/ordens/imprimir" element={<OrderPrint />} />
        <Route path="/ordens/:id/imprimir" element={<OrderPrint />} />
        <Route path="/ordens/:id/etiqueta" element={<OrderLabel />} />
      </Routes>
      </Suspense>
    );
  }

  return (
    <div className={`shell ${menuOpen ? 'menu-open' : ''}`}>
      <aside className="sidebar" aria-label="Navegação principal">
        <div className="sidebar-brand">
          <Brand />
          <button type="button" className="btn-icon sidebar-close" onClick={() => setMenuOpen(false)} aria-label="Fechar menu"><Icon name="x" size={20} /></button>
        </div>
        {newOrder && <Link to="/ordens/nova" className="btn btn-primary sidebar-cta"><Icon name="plus" size={16} /> Nova OP</Link>}
        <nav className="sidebar-nav">
          {SCREEN_GROUPS.map((group) => {
            const visible = group.screens.filter((s) => allowed(me, s.access));
            if (visible.length === 0) return null;
            return (
              <div key={group.title} className={`nav-group ${isGroupOpen(group.title) ? '' : 'is-collapsed'}`}>
                <button type="button" className="nav-group-title" onClick={() => toggleGroup(group.title)} aria-expanded={isGroupOpen(group.title)}>
                  {group.title}<Icon name="chevronDown" size={14} />
                </button>
                {visible.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <button type="button" className="theme-toggle" onClick={() => setTheme(nextTheme(theme))} title="Alternar tema">
          <Icon name={THEME_LABEL[theme].icon} size={16} /> {THEME_LABEL[theme].label}
        </button>
        <div className="user-chip">
          <Avatar name={me.name} />
          <span className="grow">
            <strong className="ellipsis">{me.name}</strong>
            <small className="ellipsis">{roleSummary(me)}</small>
            <button type="button" className="link-button" onClick={changeSecret}>
              {me.mustChange ? '⚠ ' : ''}Trocar {me.method === 'badge' ? 'PIN' : 'senha'}
            </button>
          </span>
          <button type="button" className="btn-icon" title="Sair" aria-label="Sair" onClick={() => void logout()}><Icon name="arrowLeft" size={16} /></button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <div className="main">
        <header className="topbar">
          <button type="button" className="btn-icon menu-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="Abrir menu"><Icon name="menu" size={20} /></button>
          <div className="topbar-brand"><Brand /></div>
          {can('orders.read') && <GlobalSearch />}
          {newOrder && <Link to="/ordens/nova" className="btn btn-primary topbar-cta"><Icon name="plus" size={16} /> <span>Nova OP</span></Link>}
        </header>
        <main className="content">
          <OfflineReports />
          <Suspense fallback={<Loading />}>
          <Routes>
            {screens.map((s) => <Route key={s.to} path={s.to} element={s.element} />)}
            {!screens.some((s) => s.to === '/') && <Route path="/" element={home ? <Navigate to={home.to} replace /> : <NoAccess />} />}
            {newOrder && <Route path="/ordens/nova" element={<OrderNew />} />}
            {can('orders.read') && <Route path="/ordens/:id" element={<OrderDetail />} />}
            {can('production.report') && <Route path="/apontar/:id" element={<Report />} />}
            {can('sales.write') && <Route path="/pedidos/novo" element={<SalesOrderEdit />} />}
            {can('sales.read') && <Route path="/pedidos/:id" element={<SalesOrderEdit />} />}
            {can('items.read') && <Route path="/roteiros/:id" element={<ItemEdit />} />}
            {can('maintenance.open') && <Route path="/manutencao/novo" element={<MaintenanceNew />} />}
            {can('maintenance.open') && <Route path="/manutencao/:id" element={<MaintenanceDetail />} />}
            <Route path="*" element={<p className="empty">Página não encontrada ou sem acesso para o seu perfil.</p>} />
          </Routes>
          </Suspense>
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Atalhos">
        {bottom.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `bottom-link ${isActive ? 'active' : ''}`}>
            <Icon name={item.icon} size={20} />
            <span>{item.short}</span>
          </NavLink>
        ))}
        <button type="button" className="bottom-link" onClick={() => setMenuOpen(true)}>
          <Icon name="more" size={20} />
          <span>Mais</span>
        </button>
      </nav>
    </div>
  );
}

function NoAccess() {
  return <p className="empty">Seu usuário ainda não tem perfil de acesso. Procure o PPCP, o RH ou a TI.</p>;
}

applyTheme(readTheme());
registerServiceWorker();
const root = document.getElementById('root');
if (!root) throw new Error('#root não encontrado');
createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AuthGate>
        <Shell />
      </AuthGate>
      <Toaster />
    </BrowserRouter>
  </StrictMode>,
);
