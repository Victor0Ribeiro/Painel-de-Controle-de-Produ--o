import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { GlobalSearch } from './components/GlobalSearch.tsx';
import { Icon, type IconName } from './components/icons.tsx';
import { Toaster } from './components/ui.tsx';
import Dashboard from './pages/Dashboard.tsx';
import History from './pages/History.tsx';
import ItemEdit from './pages/ItemEdit.tsx';
import Items from './pages/Items.tsx';
import MyStation from './pages/MyStation.tsx';
import OrderDetail from './pages/OrderDetail.tsx';
import OrderNew from './pages/OrderNew.tsx';
import OrderPrint from './pages/OrderPrint.tsx';
import Orders from './pages/Orders.tsx';
import Picking from './pages/Picking.tsx';
import Production from './pages/Production.tsx';
import Registry from './pages/Registry.tsx';
import Sequences from './pages/Sequences.tsx';
import Stock from './pages/Stock.tsx';
import { applyTheme, nextTheme, readTheme, THEME_KEY, type ThemeMode } from './theme.ts';
import { usePersisted } from './usePersisted.ts';
import './styles.css';

interface NavItem { to: string; label: string; icon: IconName; end?: boolean }

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Planejamento',
    items: [
      { to: '/', label: 'Painel', icon: 'dashboard', end: true },
      { to: '/ordens', label: 'Ordens de produção', icon: 'orders' },
      { to: '/roteiros', label: 'Roteiros de item', icon: 'routing' },
    ],
  },
  {
    title: 'Chão de fábrica',
    items: [
      { to: '/almoxarifado', label: 'Almoxarifado', icon: 'package' },
      { to: '/estoque', label: 'Estoque', icon: 'warehouse' },
      { to: '/producao', label: 'Linha de produção', icon: 'factory' },
      { to: '/sequencias', label: 'Sequência por pessoa', icon: 'queue' },
      { to: '/meu-posto', label: 'Meu posto', icon: 'user' },
    ],
  },
  {
    title: 'Consultas e cadastros',
    items: [
      { to: '/historico', label: 'Histórico', icon: 'history' },
      { to: '/cadastros', label: 'Operadores e postos', icon: 'users' },
    ],
  },
];

const BOTTOM_NAV: NavItem[] = [
  { to: '/', label: 'Painel', icon: 'dashboard', end: true },
  { to: '/ordens', label: 'Ordens', icon: 'orders' },
  { to: '/producao', label: 'Linha', icon: 'factory' },
  { to: '/meu-posto', label: 'Meu posto', icon: 'user' },
];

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

function Shell() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = usePersisted<ThemeMode>(THEME_KEY, readTheme());
  const location = useLocation();
  useEffect(() => setMenuOpen(false), [location.pathname]);
  useEffect(() => applyTheme(theme), [theme]);

  if (location.pathname.endsWith('/imprimir')) {
    return (
      <Routes>
        <Route path="/ordens/imprimir" element={<OrderPrint />} />
        <Route path="/ordens/:id/imprimir" element={<OrderPrint />} />
      </Routes>
    );
  }

  return (
    <div className={`shell ${menuOpen ? 'menu-open' : ''}`}>
      <aside className="sidebar" aria-label="Navegação principal">
        <div className="sidebar-brand"><Brand /></div>
        <Link to="/ordens/nova" className="btn btn-primary sidebar-cta"><Icon name="plus" size={16} /> Nova OP</Link>
        <nav className="sidebar-nav">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="nav-group">
              <div className="nav-group-title">{group.title}</div>
              {group.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <button type="button" className="theme-toggle" onClick={() => setTheme(nextTheme(theme))} title="Alternar tema">
          <Icon name={THEME_LABEL[theme].icon} size={16} /> {THEME_LABEL[theme].label}
        </button>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <div className="main">
        <header className="topbar">
          <button type="button" className="btn-icon menu-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="Abrir menu"><Icon name="menu" size={20} /></button>
          <div className="topbar-brand"><Brand /></div>
          <GlobalSearch />
          <Link to="/ordens/nova" className="btn btn-primary topbar-cta"><Icon name="plus" size={16} /> <span>Nova OP</span></Link>
        </header>
        <main className="content">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/ordens" element={<Orders />} />
            <Route path="/ordens/nova" element={<OrderNew />} />
            <Route path="/ordens/:id" element={<OrderDetail />} />
            <Route path="/roteiros" element={<Items />} />
            <Route path="/roteiros/:id" element={<ItemEdit />} />
            <Route path="/almoxarifado" element={<Picking />} />
            <Route path="/estoque" element={<Stock />} />
            <Route path="/producao" element={<Production />} />
            <Route path="/sequencias" element={<Sequences />} />
            <Route path="/historico" element={<History />} />
            <Route path="/meu-posto" element={<MyStation />} />
            <Route path="/cadastros" element={<Registry />} />
            <Route path="*" element={<p className="empty">Página não encontrada.</p>} />
          </Routes>
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Atalhos">
        {BOTTOM_NAV.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `bottom-link ${isActive ? 'active' : ''}`}>
            <Icon name={item.icon} size={20} />
            <span>{item.label}</span>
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
const root = document.getElementById('root');
if (!root) throw new Error('#root não encontrado');
createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <Shell />
      <Toaster />
    </BrowserRouter>
  </StrictMode>,
);
