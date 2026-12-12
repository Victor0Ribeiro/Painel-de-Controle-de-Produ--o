import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  MAINTENANCE_STATUS_LABEL, STOP_REASON_LABEL, TV_BLOCK_LABEL, TV_BLOCKS, URGENCY_LABEL,
  type MaintenanceStatus, type TvBlock, type TvOrder, type TvPanel as Panel, type TvQuality, type TvReason,
} from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { ageOf } from '../components/MaintenanceUi.tsx';
import { fmtDate, fmtQty, SALES_STATUS_LABEL } from '../format.ts';
import { usePersisted } from '../usePersisted.ts';

/*
 * Big screen for the factory floor: refreshes by itself, readable from a distance.
 * Each TV chooses what it shows (the gear) and whether it shows everything at once or one block
 * at a time, turning every few seconds. The choice stays on that TV. Machines and workstations
 * stopped are always shown at the top, whatever block is on screen.
 */

const REFRESH_MS = 30_000;
const CLOCK_MS = 1000;
const ROTATE_CHOICES = [10, 20, 30, 60] as const;

interface TvConfig { blocks: TvBlock[]; rotate: boolean; seconds: number }

const DEFAULT_CONFIG: TvConfig = { blocks: ['producao', 'atrasos', 'manutencao', 'postos'], rotate: false, seconds: 20 };

const BLOCK_TITLE: Record<TvBlock, string> = {
  producao: 'Produção agora', atrasos: 'OPs em aberto e atrasadas', qualidade: 'Qualidade', manutencao: 'Manutenção',
  postos: 'Postos parados', vendas: 'Pedidos de venda', compras: 'Compras e recebimento', separacao: 'Separação de material',
};

const pct = (rate: number): string => `${(rate * 100).toFixed(1).replace('.', ',')}%`;

export default function TvPanel() {
  const [stored, setConfig] = usePersisted<TvConfig>('mrp.tv.config', DEFAULT_CONFIG);
  const config: TvConfig = { ...DEFAULT_CONFIG, ...stored, blocks: (stored.blocks ?? []).filter((b) => TV_BLOCKS.includes(b)) };
  const [data, setData] = useState<Panel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const [current, setCurrent] = useState(0);
  const [setup, setSetup] = useState(false);
  const blocksKey = config.blocks.join(',');

  useEffect(() => {
    let alive = true;
    const load = () => api.get<Panel>(`/tv?blocos=${blocksKey}`)
      .then((next) => { if (alive) { setData(next); setError(null); } })
      .catch((e: Error) => { if (alive) setError(e.message); });
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    const tick = window.setInterval(() => setClock(new Date()), CLOCK_MS);
    return () => { alive = false; window.clearInterval(timer); window.clearInterval(tick); };
  }, [blocksKey]);

  // Turning mode: next block every N seconds.
  useEffect(() => {
    if (!config.rotate || config.blocks.length < 2) return undefined;
    const timer = window.setInterval(() => setCurrent((i) => (i + 1) % config.blocks.length), config.seconds * 1000);
    return () => window.clearInterval(timer);
  }, [config.rotate, config.seconds, config.blocks.length]);

  const rotating = config.rotate && config.blocks.length > 1;
  const shown = rotating ? [config.blocks[current % config.blocks.length]] : config.blocks;
  const fullscreen = () => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen().catch(() => undefined));

  return (
    <div className="tv">
      <header className="tv-head">
        <div>
          <div className="tv-title">{rotating ? BLOCK_TITLE[shown[0]] : 'Fábrica agora'}</div>
          <div className="tv-sub">{clock.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}</div>
        </div>
        {rotating && (
          <div className="tv-dots" aria-label={`Bloco ${(current % config.blocks.length) + 1} de ${config.blocks.length}`}>
            {config.blocks.map((b, i) => <span key={b} className={i === current % config.blocks.length ? 'is-on' : ''} />)}
          </div>
        )}
        <div className="tv-clock">{clock.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>
        <div className="tv-tools">
          <button type="button" className="tv-btn" onClick={() => setSetup(true)} aria-label="Escolher o que mostrar" title="Escolher o que mostrar"><Icon name="settings" size={18} /></button>
          <button type="button" className="tv-btn" onClick={fullscreen} aria-label="Tela cheia" title="Tela cheia"><Icon name="monitor" size={18} /></button>
          <Link to="/" className="tv-btn" aria-label="Sair do painel" title="Sair do painel"><Icon name="x" size={18} /></Link>
        </div>
      </header>
      {error && <div className="tv-error">Sem atualização: {error}</div>}
      {data && <Alarms data={data} />}
      {data && config.blocks.length === 0 && <p className="tv-empty tv-center">Nenhum bloco escolhido. Toque na engrenagem para escolher o que esta TV mostra.</p>}
      {data && (
        <div className={`tv-grid ${shown.length === 1 ? 'is-single' : ''}`}>
          {shown.map((block) => <Block key={block} block={block} data={data} big={shown.length === 1} />)}
        </div>
      )}
      {setup && <SetupDialog config={config} onSave={(next) => { setConfig(next); setCurrent(0); setSetup(false); }} onClose={() => setSetup(false)} />}
    </div>
  );
}

/** Stopped machines and workstations: always on top, whatever the TV is showing. */
function Alarms({ data }: { data: Panel }) {
  if (data.stopped_machines.length === 0 && data.stopped_stations.length === 0) return null;
  return (
    <section className="tv-stopped">
      {data.stopped_machines.map((m) => (
        <div key={m.order_number} className="tv-stop">
          <Icon name="wrench" size={28} />
          <div>
            <div className="tv-stop-name">{m.code} · {m.name}</div>
            <div>{m.workstation_name ?? 'sem posto'} · {URGENCY_LABEL[m.urgency]} · parada {ageOf(m.opened_at)} · {m.order_number}</div>
          </div>
        </div>
      ))}
      {data.stopped_stations.map((s) => (
        <div key={s.id} className="tv-stop tv-stop-warn">
          <Icon name="clock" size={28} />
          <div>
            <div className="tv-stop-name">{s.workstation_name} · posto parado</div>
            <div>{STOP_REASON_LABEL[s.reason]}{s.notes ? ` · ${s.notes}` : ''} · {ageOf(s.started_at)}</div>
          </div>
        </div>
      ))}
    </section>
  );
}

function Block({ block, data, big }: { block: TvBlock; data: Panel; big: boolean }) {
  const body: Record<TvBlock, () => ReactNode> = {
    producao: () => <ProductionBlock data={data} />,
    atrasos: () => <LateBlock data={data} />,
    qualidade: () => <QualityBlock data={data} />,
    manutencao: () => <MaintenanceBlock data={data} />,
    postos: () => <StationsBlock data={data} />,
    vendas: () => <SalesBlock data={data} />,
    compras: () => <SupplyBlock data={data} />,
    separacao: () => <PickingBlock data={data} />,
  };
  return (
    <section className={`tv-block ${big ? 'is-big' : ''}`}>
      {!big && <h2 className="tv-block-title">{BLOCK_TITLE[block]}</h2>}
      {body[block]()}
    </section>
  );
}

function Kpis({ children }: { children: ReactNode }) {
  return <div className="tv-kpis">{children}</div>;
}

function Kpi({ label, value, tone, sub }: { label: string; value: number | string; tone?: 'good' | 'bad' | 'warn'; sub?: string }) {
  return (
    <div className={`tv-kpi ${tone ? `tv-${tone}` : ''}`}>
      <div className="tv-kpi-value">{value}</div>
      <div className="tv-kpi-label">{label}</div>
      {sub && <div className="tv-kpi-sub">{sub}</div>}
    </div>
  );
}

const bad = (n: number) => (n > 0 ? 'bad' : undefined);
const warn = (n: number) => (n > 0 ? 'warn' : undefined);

function ProductionBlock({ data }: { data: Panel }) {
  return (
    <>
      <Kpis>
        <Kpi label="Em produção" value={data.in_progress.length} />
        <Kpi label="Entregas hoje" value={data.due_today.length} />
        <Kpi label="Concluídas hoje" value={data.finished_today} tone="good" />
      </Kpis>
      <div className="tv-cols tv-cols-2">
        <OrderColumn title="Em produção" orders={data.in_progress} empty="Nenhuma OP em produção agora" />
        <OrderColumn title="Entregas de hoje" orders={data.due_today} empty="Nenhuma entrega para hoje" />
      </div>
    </>
  );
}

function LateBlock({ data }: { data: Panel }) {
  const o = data.open_orders;
  return (
    <>
      {o && (
        <Kpis>
          <Kpi label="OPs em aberto" value={o.total} sub={`${o.aberta} aguardando início`} />
          <Kpi label="Em separação" value={o.em_separacao} />
          <Kpi label="Em produção" value={o.em_producao} />
          <Kpi label="Atrasadas" value={o.late} tone={bad(o.late)} />
        </Kpis>
      )}
      <div className="tv-cols tv-cols-1">
        <OrderColumn title="Atrasadas" orders={data.late} tone="bad" empty="Nenhuma OP atrasada" />
      </div>
    </>
  );
}

function QualityBlock({ data }: { data: Panel }) {
  const q = data.quality;
  if (!q) return <p className="tv-empty">Carregando…</p>;
  // The week in big numbers, today underneath; with nothing reported a rate would mislead, so it shows a dash.
  const rate = (t: TvQuality, r: number) => (t.total > 0 ? pct(r) : '—');
  const { today: d, week: w } = q;
  return (
    <>
      <Kpis>
        <Kpi label="Retrabalho · 7 dias" value={rate(w, w.rework_rate)} tone={warn(w.rework_rate)} sub={`hoje ${rate(d, d.rework_rate)}`} />
        <Kpi label="Refugo · 7 dias" value={rate(w, w.scrap_rate)} tone={bad(w.scrap_rate)} sub={`hoje ${rate(d, d.scrap_rate)}`} />
        <Kpi label="Aprovadas de primeira" value={rate(w, w.fpy)} tone={w.total > 0 ? 'good' : undefined} sub={`hoje ${rate(d, d.fpy)}`} />
        <Kpi label="Peças apontadas · 7 dias" value={fmtQty(w.total)} sub={`hoje ${fmtQty(d.total)}`} />
      </Kpis>
      <div className="tv-cols tv-cols-2">
        <Reasons title="Motivos de refugo (7 dias)" rows={q.top_scrap} tone="bad" />
        <Reasons title="Motivos de retrabalho (7 dias)" rows={q.top_rework} tone="warn" />
      </div>
    </>
  );
}

function Reasons({ title, rows, tone }: { title: string; rows: TvReason[]; tone: 'bad' | 'warn' }) {
  return (
    <section className="tv-col">
      <h2>{title}</h2>
      {rows.length === 0 && <p className="tv-empty">Nada apontado</p>}
      {rows.map((r) => (
        <div key={r.label} className="tv-reason">
          <div className="tv-reason-top"><span>{r.label}</span><b>{fmtQty(r.quantity)} · {pct(r.share)}</b></div>
          <div className="tv-bar"><div className={`tv-fill-${tone}`} style={{ width: `${Math.round(r.share * 100)}%` }} /></div>
        </div>
      ))}
    </section>
  );
}

function MaintenanceBlock({ data }: { data: Panel }) {
  const open = data.maintenance_open ?? [];
  return (
    <>
      <Kpis>
        <Kpi label="Máquinas paradas" value={data.stopped_machines.length} tone={bad(data.stopped_machines.length)} />
        <Kpi label="Chamados urgentes" value={data.urgent_maintenance} tone={bad(data.urgent_maintenance)} />
        <Kpi label="Preventivas atrasadas" value={data.overdue_preventives} tone={warn(data.overdue_preventives)} />
        <Kpi label="Chamados em aberto" value={open.length} />
      </Kpis>
      <section className="tv-col">
        <h2>Chamados em aberto <span>{open.length}</span></h2>
        {open.length === 0 && <p className="tv-empty">Nenhum chamado em aberto</p>}
        {open.map((m) => (
          <article key={m.id} className={`tv-row ${m.urgency === 'SEGURANCA' || m.urgency === 'PAROU_PRODUCAO' ? 'is-bad' : ''}`}>
            <span className="tv-order-number">{m.number}</span>
            <span className="grow ellipsis">{m.machine ?? 'Sem máquina'} — {m.description}</span>
            <span className="tv-tag">{URGENCY_LABEL[m.urgency]}</span>
            <span className="tv-muted">{MAINTENANCE_STATUS_LABEL[m.status as MaintenanceStatus] ?? m.status} · {ageOf(m.opened_at)}</span>
          </article>
        ))}
      </section>
    </>
  );
}

function StationsBlock({ data }: { data: Panel }) {
  return (
    <section className="tv-col">
      <h2>Postos parados <span>{data.stopped_stations.length}</span></h2>
      {data.stopped_stations.length === 0 && <p className="tv-empty">Nenhum posto parado</p>}
      {data.stopped_stations.map((s) => (
        <article key={s.id} className="tv-row is-warn">
          <span className="tv-order-number">{s.workstation_name}</span>
          <span className="grow ellipsis">{STOP_REASON_LABEL[s.reason]}{s.notes ? ` · ${s.notes}` : ''}</span>
          <span className="tv-muted">há {ageOf(s.started_at)}</span>
        </article>
      ))}
    </section>
  );
}

function SalesBlock({ data }: { data: Panel }) {
  const list = data.sales_pending ?? [];
  const waiting = list.filter((s) => s.status === 'ENVIADA').length;
  const late = list.filter((s) => s.due_date < data.today).length;
  return (
    <>
      <Kpis>
        <Kpi label="Aguardando aprovação" value={waiting} tone={warn(waiting)} />
        <Kpi label="Aprovados a expedir" value={list.length - waiting} />
        <Kpi label="Atrasados" value={late} tone={bad(late)} />
      </Kpis>
      <section className="tv-col">
        <h2>Pedidos pendentes <span>{list.length}</span></h2>
        {list.length === 0 && <p className="tv-empty">Nenhum pedido pendente</p>}
        {list.map((s) => (
          <article key={s.id} className={`tv-row ${s.due_date < data.today ? 'is-bad' : ''}`}>
            <span className="tv-order-number">{s.number}</span>
            <span className="grow ellipsis">{s.customer_name}</span>
            <span className="tv-tag">{SALES_STATUS_LABEL[s.status] ?? s.status}</span>
            <span className="tv-muted">entrega {fmtDate(s.due_date)}</span>
          </article>
        ))}
      </section>
    </>
  );
}

function SupplyBlock({ data }: { data: Panel }) {
  const s = data.supply;
  if (!s) return <p className="tv-empty">Carregando…</p>;
  return (
    <>
      <Kpis>
        <Kpi label="Itens a comprar" value={s.items_short} tone={warn(s.items_short)} />
        <Kpi label="Notas a conferir" value={s.receipts.length} tone={warn(s.receipts.length)} />
        <Kpi label="OCs atrasadas" value={s.late_purchases.length} tone={bad(s.late_purchases.length)} />
      </Kpis>
      <div className="tv-cols tv-cols-2">
        <section className="tv-col">
          <h2>Notas aguardando conferência <span>{s.receipts.length}</span></h2>
          {s.receipts.length === 0 && <p className="tv-empty">Nenhuma nota para conferir</p>}
          {s.receipts.map((r) => (
            <article key={r.id} className="tv-row">
              <span className="tv-order-number">{r.number}</span>
              <span className="grow ellipsis">{r.supplier_name} · NF {r.invoice_number}</span>
              <span className="tv-muted">{ageOf(r.created_at)}</span>
            </article>
          ))}
        </section>
        <section className="tv-col tv-bad">
          <h2>OCs atrasadas <span>{s.late_purchases.length}</span></h2>
          {s.late_purchases.length === 0 && <p className="tv-empty">Nenhuma OC atrasada</p>}
          {s.late_purchases.map((p) => (
            <article key={p.id} className="tv-row is-bad">
              <span className="tv-order-number">{p.number}</span>
              <span className="grow ellipsis">{p.supplier_name}</span>
              <span className="tv-muted">previsto {fmtDate(p.expected_date)}</span>
            </article>
          ))}
        </section>
      </div>
    </>
  );
}

function PickingBlock({ data }: { data: Panel }) {
  const list = data.picking ?? [];
  return (
    <section className="tv-col">
      <h2>OPs aguardando material <span>{list.length}</span></h2>
      {list.length === 0 && <p className="tv-empty">Nenhuma OP aguardando material</p>}
      {list.map((p) => (
        <article key={p.id} className="tv-row">
          <span className="tv-order-number">{p.number}</span>
          <span className="grow ellipsis"><b>{p.item_code}</b> {p.item_description}</span>
          <span className="tv-tag">{p.missing_lines} {p.missing_lines === 1 ? 'material' : 'materiais'}</span>
          <span className="tv-muted">{p.due_date ? `entrega ${fmtDate(p.due_date)}` : 'sem prazo'}</span>
        </article>
      ))}
    </section>
  );
}

function OrderColumn({ title, orders, tone, empty }: { title: string; orders: TvOrder[]; tone?: 'bad'; empty: string }) {
  return (
    <section className={`tv-col ${tone ? `tv-${tone}` : ''}`}>
      <h2>{title} <span>{orders.length}</span></h2>
      {orders.length === 0 && <p className="tv-empty">{empty}</p>}
      {orders.map((o) => {
        const pctDone = o.steps_total ? Math.round((o.steps_done / o.steps_total) * 100) : 0;
        return (
          <article key={o.id} className="tv-order">
            <div className="tv-order-top">
              <span className="tv-order-number">{o.number}</span>
              <span>{fmtQty(o.quantity)} {o.unit}</span>
              <span className="tv-due">{fmtDate(o.due_date)}</span>
            </div>
            <div className="tv-order-item"><b>{o.item_code}</b> {o.item_description}</div>
            <div className="tv-progress">
              <div className="tv-bar"><div style={{ width: `${pctDone}%` }} /></div>
              <span>{o.steps_done}/{o.steps_total} etapas</span>
            </div>
            {o.current_steps && <div className="tv-now">Agora: {o.current_steps}</div>}
          </article>
        );
      })}
    </section>
  );
}

/** The gear: which blocks this TV shows, and whether they turn. Saved on this TV only. */
function SetupDialog({ config, onSave, onClose }: { config: TvConfig; onSave: (c: TvConfig) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<TvConfig>(config);
  const toggle = (b: TvBlock) => setDraft((d) => ({
    ...d, blocks: d.blocks.includes(b) ? d.blocks.filter((x) => x !== b) : TV_BLOCKS.filter((x) => x === b || d.blocks.includes(x)),
  }));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="tv-setup-backdrop" onClick={onClose}>
      <div className="tv-setup" role="dialog" aria-modal="true" aria-labelledby="tv-setup-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="tv-setup-title">O que mostrar nesta TV</h2>
        <div className="tv-setup-list">
          {TV_BLOCKS.map((b) => (
            <label key={b} className={`tv-setup-item ${draft.blocks.includes(b) ? 'is-on' : ''}`}>
              <input type="checkbox" checked={draft.blocks.includes(b)} onChange={() => toggle(b)} />
              <span>{TV_BLOCK_LABEL[b]}</span>
            </label>
          ))}
        </div>
        <h3>Como mostrar</h3>
        <p className="tv-setup-hint">Com muitos blocos, “um bloco por vez” deixa tudo grande e cabe na tela da TV.</p>
        <div className="tv-setup-modes">
          <label className={`tv-setup-item ${!draft.rotate ? 'is-on' : ''}`}>
            <input type="radio" name="tv-mode" checked={!draft.rotate} onChange={() => setDraft((d) => ({ ...d, rotate: false }))} />
            <span>Tudo junto na tela</span>
          </label>
          <label className={`tv-setup-item ${draft.rotate ? 'is-on' : ''}`}>
            <input type="radio" name="tv-mode" checked={draft.rotate} onChange={() => setDraft((d) => ({ ...d, rotate: true }))} />
            <span>Um bloco por vez, trocando a cada</span>
            <select value={draft.seconds} disabled={!draft.rotate} onChange={(e) => setDraft((d) => ({ ...d, seconds: Number(e.target.value) }))}>
              {ROTATE_CHOICES.map((s) => <option key={s} value={s}>{s} s</option>)}
            </select>
          </label>
        </div>
        <div className="tv-setup-actions">
          <button type="button" className="tv-setup-btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="tv-setup-btn is-primary" onClick={() => onSave(draft)}>Salvar</button>
        </div>
      </div>
    </div>
  );
}
