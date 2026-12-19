import { Link } from 'react-router-dom';
import type { HomeSummary } from '../../../server/domain/home.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { ErrorBox, PageHeader, useLoad, usePolling } from '../components/ui.tsx';
import { fmtDate } from '../format.ts';
import { visibleAreas, type AreaId, type MenuArea } from '../menu.ts';
import { usePersisted } from '../usePersisted.ts';

/*
 * Home page: one accordion box per area of the menu. The closed box already tells what needs
 * attention (its alerts); opened, it shows the area's numbers and the shortcuts to its screens.
 * Which boxes are open is remembered on this device.
 */

const REFRESH_MS = 60_000;
const OPEN_KEY = 'mrp.home.open';

type Tone = 'danger' | 'warn' | 'info' | 'ok' | 'neutral';

interface Metric {
  label: string;
  value: number | string;
  to?: string;
  tone?: Tone;
  /** Shown on the closed box when the value is above zero. */
  alert?: boolean;
}

const pct = (rate: number): string => `${(rate * 100).toFixed(1).replace('.', ',')}%`;

const greeting = (): string => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
};

const list = (items: Array<Metric | false | undefined>): Metric[] => items.filter((m): m is Metric => Boolean(m));

/** The numbers of each area; values the profile does not receive are simply absent. */
function metricsOf(id: AreaId, s: HomeSummary): Metric[] {
  switch (id) {
    case 'vendas': {
      const v = s.vendas;
      return v ? list([
        { label: 'Aguardando aprovação', value: v.awaiting_approval, to: '/pedidos', tone: 'warn', alert: true },
        { label: 'Atrasados', value: v.late, to: '/pedidos', tone: 'danger', alert: true },
        { label: 'Aprovados a expedir', value: v.to_ship, to: '/expedicao', tone: 'info' },
        { label: 'Rascunhos', value: v.drafts, to: '/pedidos' },
      ]) : [];
    }
    case 'compras': {
      const c = s.compras;
      return c ? list([
        c.items_short !== undefined && { label: 'Itens a comprar', value: c.items_short, to: '/compras', tone: 'warn', alert: true },
        c.receipts_to_check !== undefined && { label: 'Notas a conferir', value: c.receipts_to_check, to: '/recebimento', tone: 'warn', alert: true },
        c.po_late !== undefined && { label: 'OCs atrasadas', value: c.po_late, to: '/compras', tone: 'danger', alert: true },
        c.po_open !== undefined && { label: 'OCs em aberto', value: c.po_open, to: '/compras', tone: 'info' },
        { label: 'Ajustes de estoque pendentes', value: c.adjustments_pending, to: '/estoque/ajustes', tone: 'warn', alert: true },
      ]) : [];
    }
    case 'planejamento': {
      const p = s.planejamento;
      return p ? list([
        { label: 'OPs atrasadas', value: p.late, to: '/ordens?late=1', tone: 'danger', alert: true },
        { label: 'OPs em aberto', value: p.open, to: '/ordens' },
        { label: 'Em produção', value: p.in_production, to: '/ordens?status=EM_PRODUCAO', tone: 'info' },
        { label: 'Reposições a decidir', value: p.replacements_pending, to: '/reposicoes', tone: 'warn', alert: true },
      ]) : [];
    }
    case 'producao': {
      const p = s.producao;
      return p ? list([
        p.my_queue !== undefined && { label: 'Minha fila', value: p.my_queue, to: '/meu-posto', tone: 'info', alert: true },
        { label: 'Postos parados', value: p.stations_stopped, to: '/producao', tone: 'danger', alert: true },
        { label: 'Aguardando material', value: p.picking_pending, to: '/almoxarifado', tone: 'warn', alert: true },
        { label: 'Etapas em andamento', value: p.steps_in_progress, to: '/producao', tone: 'info' },
        { label: 'Etapas feitas hoje', value: p.steps_today, to: '/historico', tone: 'ok' },
      ]) : [];
    }
    case 'qualidade': {
      const q = s.qualidade;
      // Nothing reported in the period: rates would read as 0% (or a perfect-looking FPY).
      if (q && q.total === 0) return [{ label: `Peças apontadas (${q.days} dias)`, value: 0, to: '/indicadores' }];
      return q ? list([
        { label: `Retrabalho (${q.days} dias)`, value: pct(q.rework_rate), to: '/indicadores', tone: q.rework_rate > 0 ? 'warn' : 'ok' },
        { label: `Refugo (${q.days} dias)`, value: pct(q.scrap_rate), to: '/indicadores', tone: q.scrap_rate > 0 ? 'danger' : 'ok' },
        { label: 'Aprovadas de primeira (FPY)', value: pct(q.fpy), to: '/indicadores', tone: 'ok' },
        { label: 'Peças apontadas', value: q.total, to: '/indicadores' },
        q.top_scrap_reason !== null && { label: 'Maior motivo de refugo', value: q.top_scrap_reason, to: '/indicadores' },
      ]) : [];
    }
    case 'manutencao': {
      const m = s.manutencao;
      return m ? list([
        { label: 'Máquinas paradas', value: m.machines_stopped, to: '/manutencao', tone: 'danger', alert: true },
        { label: 'Chamados urgentes', value: m.urgent, to: '/manutencao', tone: 'danger', alert: true },
        { label: 'Preventivas atrasadas', value: m.preventives_overdue, to: '/manutencao', tone: 'warn', alert: true },
        { label: 'Chamados em aberto', value: m.open, to: '/manutencao' },
      ]) : [];
    }
    case 'tarefas': {
      const t = s.tarefas;
      return t ? list([
        { label: 'Minhas tarefas atrasadas', value: t.late, to: '/tarefas/minhas', tone: 'danger', alert: true },
        { label: 'Minhas tarefas em aberto', value: t.open, to: '/tarefas/minhas', tone: 'info', alert: true },
        { label: 'Aguardando algo', value: t.waiting, to: '/tarefas/minhas', tone: 'warn' },
      ]) : [];
    }
    default:
      return [];
  }
}

/** What the closed box says: its alerts, or the key numbers when nothing needs attention. */
function headline(id: AreaId, metrics: Metric[], s: HomeSummary | undefined): { alerts: Metric[]; calm: string | null } {
  const alerts = metrics.filter((m) => m.alert && typeof m.value === 'number' && m.value > 0);
  if (alerts.length > 0 || !s) return { alerts, calm: null };
  if (id === 'qualidade' && s.qualidade) {
    const q = s.qualidade;
    return { alerts, calm: q.total === 0 ? 'nada apontado nos últimos 7 dias' : `retrabalho ${pct(q.rework_rate)} · refugo ${pct(q.scrap_rate)}` };
  }
  return { alerts, calm: metrics.length > 0 ? 'tudo em dia' : null };
}

export default function Home() {
  const { me } = useAuth();
  const areas = visibleAreas(me);
  const { data, error, reload } = useLoad(() => api.get<HomeSummary>('/home'), 'home', { keep: true });
  usePolling(reload, REFRESH_MS);
  const [stored, setStored] = usePersisted<AreaId[] | null>(OPEN_KEY, null);

  if (areas.length === 0) {
    return <p className="empty">Seu usuário ainda não tem perfil de acesso. Procure o PPCP, o RH ou a TI.</p>;
  }

  // First visit: open the boxes that need attention (or the first one).
  const needsAttention = data ? areas.filter((a) => headline(a.id, metricsOf(a.id, data), data).alerts.length > 0).map((a) => a.id) : [];
  const open = stored ?? (needsAttention.length > 0 ? needsAttention : [areas[0].id]);
  const toggle = (id: AreaId) => setStored(open.includes(id) ? open.filter((x) => x !== id) : [...open, id]);

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${me.name.split(' ')[0]}!`}
        subtitle={data ? `Hoje, ${fmtDate(data.today)} · abra uma área para ver os números e os atalhos` : 'Carregando…'}
        actions={(
          <div className="acc-tools">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStored(areas.map((a) => a.id))}>Abrir tudo</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStored([])}>Fechar tudo</button>
          </div>
        )}
      />
      <ErrorBox error={error} />
      <QuickActions />
      <div className="accordion">
        {areas.map((area) => (
          <AreaBox key={area.id} area={area} summary={data} open={open.includes(area.id)} onToggle={() => toggle(area.id)} />
        ))}
      </div>
    </>
  );
}

/** The most common first steps of each profile, one tap away. */
function QuickActions() {
  const { can } = useAuth();
  const actions: Array<{ to: string; icon: IconName; label: string; show: boolean }> = [
    { to: '/meu-posto', icon: 'play', label: 'Apontar produção', show: can('production.report') },
    { to: '/ordens/nova', icon: 'plus', label: 'Nova OP', show: can('orders.write') },
    { to: '/pedidos/novo', icon: 'sheet', label: 'Novo pedido de venda', show: can('sales.write') },
    { to: '/almoxarifado', icon: 'package', label: 'Separar material', show: can('picking') },
    { to: '/recebimento', icon: 'download', label: 'Conferir nota', show: can('receiving.write') },
    { to: '/manutencao/novo', icon: 'wrench', label: 'Abrir chamado', show: can('maintenance.open') },
  ];
  const visible = actions.filter((a) => a.show);
  if (visible.length === 0) return null;
  return (
    <div className="quick-actions">
      {visible.map((a) => (
        <Link key={a.to} to={a.to} className="quick-action"><Icon name={a.icon} size={16} /> {a.label}</Link>
      ))}
    </div>
  );
}

function AreaBox({ area, summary, open, onToggle }: { area: MenuArea; summary: HomeSummary | undefined; open: boolean; onToggle: () => void }) {
  const metrics = summary ? metricsOf(area.id, summary) : [];
  const { alerts, calm } = headline(area.id, metrics, summary);
  const reachable = (to: string) => area.screens.some((s) => s.to === to.split('?')[0]);
  const bodyId = `acc-${area.id}`;
  const level = alerts.some((a) => a.tone === 'danger') ? 'has-danger' : alerts.length > 0 ? 'has-warn' : '';
  return (
    <section className={`acc ${open ? 'is-open' : ''} ${level}`}>
      <button type="button" className="acc-head" onClick={onToggle} aria-expanded={open} aria-controls={bodyId}>
        <span className="acc-icon"><Icon name={area.icon} size={20} /></span>
        <span className="acc-title">{area.title}</span>
        <span className="acc-summary">
          {alerts.map((a) => <span key={a.label} className={`acc-chip tone-${a.tone ?? 'neutral'}`}>{a.value} · {a.label}</span>)}
          {calm && <span className="acc-calm">{calm}</span>}
        </span>
        <Icon name="chevronDown" size={18} className="acc-chevron" />
      </button>
      {open && (
        <div className="acc-body" id={bodyId}>
          {metrics.length > 0 && (
            <div className="acc-metrics">
              {metrics.map((m) => {
                const body = <><span className="acc-metric-value">{m.value}</span><span className="acc-metric-label">{m.label}</span></>;
                // A zero is good news: it stays neutral instead of red or orange.
                const quiet = m.value === 0;
                const cls = `acc-metric tone-${quiet ? 'neutral' : m.tone ?? 'neutral'}`;
                return m.to && reachable(m.to)
                  ? <Link key={m.label} to={m.to} className={cls}>{body}</Link>
                  : <div key={m.label} className={cls}>{body}</div>;
              })}
            </div>
          )}
          <div className="acc-links">
            {area.screens.map((s) => (
              <Link key={s.to} to={s.to} className="acc-link">
                <span className="acc-link-icon"><Icon name={s.icon} size={18} /></span>
                <span className="grow">
                  <span className="acc-link-label">{s.label}</span>
                  {s.hint && <span className="acc-link-hint">{s.hint}</span>}
                </span>
                <Icon name="chevronRight" size={16} className="acc-link-arrow" />
              </Link>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
