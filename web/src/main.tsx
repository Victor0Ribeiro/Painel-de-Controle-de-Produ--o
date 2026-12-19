import { lazy, StrictMode, Suspense, useEffect, useState, type ComponentType, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ROLE_LABEL, type Capability, type Role } from '../../server/permissions.ts';
import { GlobalSearch } from './components/GlobalSearch.tsx';
import { Icon, type IconName } from './components/icons.tsx';
import { Avatar, Toaster } from './components/ui.tsx';
import { AuthGate, useAuth, type Me } from './auth.tsx';
import { bottomScreens, currentScreen, HOME_SCREEN, visibleAreas } from './menu.ts';
import { applyTheme, nextTheme, readTheme, THEME_KEY, type ThemeMode } from './theme.ts';
import { usePersisted } from './usePersisted.ts';
import { OfflineReports } from './components/OfflineReports.tsx';
import { NotesButton } from './components/NotesButton.tsx';
import { registerServiceWorker } from './pwa.ts';
// The Inter font is served from this site (no trip to Google before the first paint).
import '@fontsource-variable/inter';
import './styles.css';

/*
 * Each screen is its own file: the first load stays small (matters on phones). Once a screen's file
 * is in (opened before or downloaded in the background, see prefetchScreens), it is drawn directly:
 * going through React.lazy again would hold it behind the loading fallback for ~300 ms.
 */
const screenLoaders: Array<() => Promise<unknown>> = [];

function screen(load: () => Promise<{ default: ComponentType }>): ComponentType {
  let Ready: ComponentType | null = null;
  const loadOnce = () => load().then((module) => { Ready = module.default; return module; });
  screenLoaders.push(loadOnce);
  const Lazy = lazy(loadOnce);
  return function Screen() {
    // Chosen once per visit: switching from Lazy to Ready later would remount the screen.
    const [Direct] = useState(() => Ready);
    return Direct ? <Direct /> : <Lazy />;
  };
}

const Dashboard = screen(() => import('./pages/Dashboard.tsx'));
const Home = screen(() => import('./pages/Home.tsx'));
const Evaluations = screen(() => import('./pages/Evaluations.tsx'));
const History = screen(() => import('./pages/History.tsx'));
const ItemEdit = screen(() => import('./pages/ItemEdit.tsx'));
const Items = screen(() => import('./pages/Items.tsx'));
const MyStation = screen(() => import('./pages/MyStation.tsx'));
const OrderDetail = screen(() => import('./pages/OrderDetail.tsx'));
const OrderNew = screen(() => import('./pages/OrderNew.tsx'));
const OrderPrint = screen(() => import('./pages/OrderPrint.tsx'));
const Orders = screen(() => import('./pages/Orders.tsx'));
const Paints = screen(() => import('./pages/Paints.tsx'));
const People = screen(() => import('./pages/People.tsx'));
const Picking = screen(() => import('./pages/Picking.tsx'));
const OrderLabel = screen(() => import('./pages/OrderLabel.tsx'));
const Quality = screen(() => import('./pages/Quality.tsx'));
const Purchasing = screen(() => import('./pages/Purchasing.tsx'));
const Shipping = screen(() => import('./pages/Shipping.tsx'));
const Suppliers = screen(() => import('./pages/Suppliers.tsx'));
const Replacements = screen(() => import('./pages/Replacements.tsx'));
const Report = screen(() => import('./pages/Report.tsx'));
const ScanQr = screen(() => import('./pages/Report.tsx').then((m) => ({ default: m.ScanQr })));
const Customers = screen(() => import('./pages/Customers.tsx'));
const SalesOrderEdit = screen(() => import('./pages/SalesOrderEdit.tsx'));
const SalesOrders = screen(() => import('./pages/SalesOrders.tsx'));
const Production = screen(() => import('./pages/Production.tsx'));
const Registry = screen(() => import('./pages/Registry.tsx'));
const Sequences = screen(() => import('./pages/Sequences.tsx'));
const Stock = screen(() => import('./pages/Stock.tsx'));
const Machines = screen(() => import('./pages/Machines.tsx'));
const Maintenance = screen(() => import('./pages/Maintenance.tsx'));
const MaintenanceDetail = screen(() => import('./pages/MaintenanceDetail.tsx'));
const MaintenanceNew = screen(() => import('./pages/MaintenanceNew.tsx'));
const MaintenanceReport = screen(() => import('./pages/MaintenanceReport.tsx'));
const MaintenancePlans = screen(() => import('./pages/MaintenancePlans.tsx'));
const TvPanel = screen(() => import('./pages/TvPanel.tsx'));
const Receiving = screen(() => import('./pages/Receiving.tsx'));
const StockAdjustments = screen(() => import('./pages/StockAdjustments.tsx'));
const Capacity = screen(() => import('./pages/Capacity.tsx'));
const Locations = screen(() => import('./pages/Locations.tsx'));
const LocationDetail = screen(() => import('./pages/Locations.tsx').then((m) => ({ default: m.LocationDetailPage })));
const Plates = screen(() => import('./pages/Plates.tsx'));
const PlateDetail = screen(() => import('./pages/Plates.tsx').then((m) => ({ default: m.PlateDetailPage })));
const Movements = screen(() => import('./pages/Movements.tsx'));
const AddressDrive = screen(() => import('./pages/AddressDrive.tsx'));
const TaskBoard = screen(() => import('./pages/TaskBoard.tsx'));
const MyTasks = screen(() => import('./pages/MyTasks.tsx'));
const TaskScopes = screen(() => import('./pages/TaskScopes.tsx'));
const TaskScopePage = screen(() => import('./pages/TaskScopes.tsx').then((m) => ({ default: m.TaskScopePage })));
const TaskDetail = screen(() => import('./pages/TaskDetail.tsx'));
const TaskForm = screen(() => import('./pages/TaskForm.tsx'));
const TaskTimeline = screen(() => import('./pages/TaskTimeline.tsx'));
const TaskTemplates = screen(() => import('./pages/TaskTemplates.tsx'));
const TaskTemplateForm = screen(() => import('./pages/TaskTemplateForm.tsx'));
const PlateLabels = screen(() => import('./pages/Labels.tsx').then((m) => ({ default: m.PlateLabels })));
const LocationLabels = screen(() => import('./pages/Labels.tsx').then((m) => ({ default: m.LocationLabels })));

const Loading = () => <p className="empty">Carregando…</p>;

/** The screen drawn at each menu path (the menu itself is in menu.ts). */
const SCREEN_ELEMENTS: Record<string, ReactElement> = {
  '/': <Home />,
  '/pedidos': <SalesOrders />,
  '/expedicao': <Shipping />,
  '/clientes': <Customers />,
  '/compras': <Purchasing />,
  '/recebimento': <Receiving />,
  '/estoque': <Stock />,
  '/estoque/ajustes': <StockAdjustments />,
  '/placas': <Plates />,
  '/placas/mutirao': <AddressDrive />,
  '/enderecos': <Locations />,
  '/movimentacoes': <Movements />,
  '/fornecedores': <Suppliers />,
  '/ordens': <Orders />,
  '/carga': <Capacity />,
  '/sequencias': <Sequences />,
  '/reposicoes': <Replacements />,
  '/roteiros': <Items />,
  '/meu-posto': <MyStation />,
  '/ler-qr': <ScanQr />,
  '/producao': <Production />,
  '/almoxarifado': <Picking />,
  '/painel': <Dashboard />,
  '/indicadores': <Quality />,
  '/historico': <History />,
  '/painel-tv': <TvPanel />,
  '/manutencao': <Maintenance />,
  '/manutencao/maquinas': <Machines />,
  '/manutencao/planos': <MaintenancePlans />,
  '/manutencao/indicadores': <MaintenanceReport />,
  '/colaboradores': <People />,
  '/avaliacoes': <Evaluations />,
  '/cadastros': <Registry />,
  '/tintas': <Paints />,
  '/tarefas': <TaskBoard />,
  '/tarefas/minhas': <MyTasks />,
  '/tarefas/escopos': <TaskScopes />,
  '/tarefas/linha-do-tempo': <TaskTimeline />,
  '/tarefas/modelos': <TaskTemplates />,
};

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

/*
 * The screens download in the background as soon as the app opens, while the login is checked:
 * the first screen no longer waits for the login answer to start downloading, and opening a menu
 * item later needs only its data. Skipped when the phone asks to save data. The service worker
 * keeps these files, so this happens once per new version of the app.
 */
const SCREEN_FILES = import.meta.glob(['./pages/*.tsx', '!./pages/Login.tsx']);

function prefetchScreens(): void {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  // Menu screens through their own loader (so they are drawn directly); the rest are parts of screens.
  for (const load of [...screenLoaders, ...Object.values(SCREEN_FILES)]) load().catch(() => undefined);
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
  // Menu groups fold on every screen size. The choice is kept per device; the group of the current
  // screen starts open and reopens when you arrive at it from elsewhere (search, shortcuts).
  const areas = visibleAreas(me);
  const current = currentScreen(areas, location.pathname);
  const activeGroup = current?.area.title ?? null;
  const [navOpen, setNavOpen] = usePersisted<Record<string, boolean>>('mrp.nav.open', {});
  const isGroupOpen = (title: string) => navOpen[title] ?? title === activeGroup;
  const toggleGroup = (title: string) => setNavOpen({ ...navOpen, [title]: !isGroupOpen(title) });
  useEffect(() => {
    if (activeGroup && navOpen[activeGroup] === false) setNavOpen({ ...navOpen, [activeGroup]: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup]);
  useEffect(() => applyTheme(theme), [theme]);

  const screens = [HOME_SCREEN, ...areas.flatMap((a) => a.screens)];
  const bottom = bottomScreens(me);
  const newOrder = can('orders.write');

  // Big screen for the factory: no menu, fills the TV.
  if (location.pathname === '/painel-tv' && can('panel.tv')) {
    return <Suspense fallback={<Loading />}><TvPanel /></Suspense>;
  }

  if (location.pathname.endsWith('/imprimir') || location.pathname.endsWith('/etiqueta')) {
    return (
      <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/ordens/imprimir" element={<OrderPrint />} />
        <Route path="/ordens/:id/imprimir" element={<OrderPrint />} />
        <Route path="/ordens/:id/etiqueta" element={<OrderLabel />} />
        <Route path="/placas/imprimir" element={<PlateLabels />} />
        <Route path="/enderecos/imprimir" element={<LocationLabels />} />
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
          <NavLink to="/" end className={({ isActive }) => `nav-link nav-home ${isActive ? 'active' : ''}`}>
            <Icon name="home" />
            <span>Início</span>
          </NavLink>
          {areas.map((group) => {
            const open = isGroupOpen(group.title);
            const here = group.title === activeGroup;
            const bodyId = `nav-${group.id}`;
            return (
              <div key={group.title} className={`nav-group${open ? '' : ' is-collapsed'}${here ? ' is-current' : ''}`}>
                <button type="button" className="nav-group-title" onClick={() => toggleGroup(group.title)} aria-expanded={open} aria-controls={bodyId}>
                  <span className="nav-group-icon"><Icon name={group.icon} size={16} /></span>
                  <span className="nav-group-name">{group.title}</span>
                  {!open && here && <span className="nav-group-here" title="Você está nesta área" />}
                  <Icon name="chevronDown" size={14} className="nav-chevron" />
                </button>
                <div className="nav-group-body" id={bodyId}>
                  {group.screens.map((item) => (
                    <NavLink key={item.to} to={item.to} end={item.end} className={() => `nav-link${current?.screen.to === item.to ? ' active' : ''}`} aria-current={current?.screen.to === item.to ? 'page' : undefined}>
                      <Icon name={item.icon} />
                      <span>{item.label}</span>
                    </NavLink>
                  ))}
                </div>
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
          <nav className="crumbs" aria-label="Você está em">
            {current ? (
              <>
                <span className="crumb-area"><Icon name={current.area.icon} size={15} />{current.area.title}</span>
                <Icon name="chevronRight" size={14} />
                <span className="crumb-screen">{current.screen.label}</span>
              </>
            ) : (
              <span className="crumb-area"><Icon name="home" size={15} />Início</span>
            )}
          </nav>
          {can('orders.read') && <GlobalSearch />}
          {newOrder && <Link to="/ordens/nova" className="btn btn-primary topbar-cta"><Icon name="plus" size={16} /> <span>Nova OP</span></Link>}
        </header>
        <main className="content">
          <OfflineReports />
          <Suspense fallback={<Loading />}>
          <Routes>
            {screens.map((s) => <Route key={s.to} path={s.to} element={SCREEN_ELEMENTS[s.to]} />)}
            {newOrder && <Route path="/ordens/nova" element={<OrderNew />} />}
            {can('orders.read') && <Route path="/ordens/:id" element={<OrderDetail />} />}
            {can('production.report') && <Route path="/apontar/:code" element={<Report />} />}
            {can('stock.read') && <Route path="/placas/:code" element={<PlateDetail />} />}
            {can('stock.read') && <Route path="/enderecos/:code" element={<LocationDetail />} />}
            {can('sales.write') && <Route path="/pedidos/novo" element={<SalesOrderEdit />} />}
            {can('sales.read') && <Route path="/pedidos/:id" element={<SalesOrderEdit />} />}
            {can('items.read') && <Route path="/roteiros/:id" element={<ItemEdit />} />}
            {can('maintenance.open') && <Route path="/manutencao/novo" element={<MaintenanceNew />} />}
            {can('maintenance.open') && <Route path="/manutencao/:id" element={<MaintenanceDetail />} />}
            <Route path="/tarefas/nova" element={<TaskForm />} />
            <Route path="/tarefas/modelos/novo" element={<TaskTemplateForm />} />
            <Route path="/tarefas/modelos/:id/editar" element={<TaskTemplateForm />} />
            <Route path="/tarefas/escopos/:id" element={<TaskScopePage />} />
            <Route path="/tarefas/:id/editar" element={<TaskForm />} />
            <Route path="/tarefas/:id" element={<TaskDetail />} />
            <Route path="*" element={<p className="empty">Página não encontrada ou sem acesso para o seu perfil.</p>} />
          </Routes>
          </Suspense>
        </main>
      </div>
      {me && <NotesButton userId={me.id} canCreateTasks={me.capabilities.includes('tasks.manage') || me.ledSectorId !== null} />}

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

applyTheme(readTheme());
registerServiceWorker();
// Right after startup, in parallel with the login check.
window.setTimeout(prefetchScreens, 0);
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
