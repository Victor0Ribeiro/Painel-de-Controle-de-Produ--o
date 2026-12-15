import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { StockDetail, StockRow, StockSituation } from '../../../server/domain/stock.ts';
import { api, qs } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { MovementTable } from '../components/MovementTable.tsx';
import { useAuth } from '../auth.tsx';
import { Empty, ErrorBox, Field, Kpi, Loading, Modal, PageHeader, StatusBadge, Tabs, TypeTag, useLoad } from '../components/ui.tsx';
import { ITEM_TYPE_LABEL, fmtDate, fmtDateTime, fmtQty, isLate } from '../format.ts';

type TabValue = 'TODOS' | StockSituation;

const MATCHES: Record<StockSituation, (r: StockRow) => boolean> = {
  FALTA: (r) => r.available < 0,
  RESERVADO: (r) => r.reserved > 0,
  SEPARADO: (r) => r.picked > 0,
  SEM_ESTOQUE: (r) => r.stock <= 0,
  SEM_ENDERECO: (r) => r.loose > 0,
};

function situationOf(r: StockRow): { label: string; className: string } {
  if (r.available < 0) return { label: `Falta ${fmtQty(-r.available)}`, className: 'badge-cancelada' };
  if (r.stock <= 0) return { label: 'Sem estoque', className: 'badge-pendente' };
  if (r.reserved > 0) return { label: 'Com reserva', className: 'badge-em_separacao' };
  return { label: 'Livre', className: 'badge-concluida' };
}

export default function Stock() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [detailId, setDetailId] = useState<number | null>(null);
  const type = params.get('type') ?? '';
  const tab = (params.get('situacao') ?? 'TODOS') as TabValue;
  const key = qs({ q: params.get('q'), type });
  const { data, error, loading } = useLoad(() => api.get<StockRow[]>(`/stock${key}`), key, { keep: true });

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, value]) => { if (value) next.set(k, value); else next.delete(k); });
    setParams(next, { replace: true });
  };

  const all = data ?? [];
  const count = (s: StockSituation) => all.filter(MATCHES[s]).length;
  const rows = tab === 'TODOS' ? all : all.filter(MATCHES[tab]);

  return (
    <>
      <PageHeader
        title="Estoque"
        subtitle="Saldo de cada item, onde ele está endereçado, o que está reservado para OPs e o que já foi separado para a produção."
        actions={<Link className="btn" to="/movimentacoes"><Icon name="history" size={16} /> Movimentações</Link>}
      />
      <ErrorBox error={error} />

      <div className="kpis">
        <Kpi label="Itens cadastrados" value={all.length} icon="warehouse" />
        <Kpi label="Itens em falta" value={count('FALTA')} icon="alert" tone={count('FALTA') > 0 ? 'danger' : 'ok'} />
        <Kpi label="Com reserva para OP" value={count('RESERVADO')} icon="clipboardCheck" tone="purple" />
        <Kpi label="Com material separado" value={count('SEPARADO')} icon="package" tone="info" />
      </div>

      <Tabs<TabValue>
        value={tab}
        onChange={(value) => set({ situacao: value === 'TODOS' ? '' : value })}
        options={[
          { value: 'TODOS', label: 'Todos', count: all.length },
          { value: 'FALTA', label: 'Em falta', count: count('FALTA') },
          { value: 'RESERVADO', label: 'Reservados', count: count('RESERVADO') },
          { value: 'SEPARADO', label: 'Separados', count: count('SEPARADO') },
          { value: 'SEM_ESTOQUE', label: 'Sem estoque', count: count('SEM_ESTOQUE') },
          { value: 'SEM_ENDERECO', label: 'Sem endereço', count: count('SEM_ENDERECO') },
        ]}
      />

      <div className="card">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() }); }}>
          <div className="grow-field search-box">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Buscar por número ou nome do item" value={q}
              onChange={(e) => setQ(e.target.value)} onBlur={() => set({ q: q.trim() })} />
          </div>
          <Field label="Tipo">
            <select className="input" value={type} onChange={(e) => set({ type: e.target.value })}>
              <option value="">Todos os tipos</option>
              {Object.entries(ITEM_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
        </form>

        <div className="stock-legend">
          <span><b>Em estoque</b> livre nos endereços de armazenagem (fora da quarentena)</span>
          <span><b>Onde está</b> endereços com placas do item; “sem endereço” é saldo ainda sem placa</span>
          <span><b>Reservado</b> para OPs abertas, ainda não separado</span>
          <span><b>Disponível</b> = estoque − reservado</span>
          <span><b>Separado</b> na entrada do posto, esperando a etapa começar</span>
          <span><b>Total</b> = estoque + separado + bloqueado</span>
        </div>

        <Loading show={loading && !data} />
        {data && rows.length === 0 && <Empty icon="warehouse">Nenhum item com esses filtros.</Empty>}

        {rows.length > 0 && (
          <>
            <div className="table-wrap stock-table">
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Onde está</th>
                    <th className="num">Em estoque</th>
                    <th className="num">Reservado</th>
                    <th className="num">Disponível</th>
                    <th className="num">Separado</th>
                    <th className="num">Total</th>
                    <th className="num">A produzir</th>
                    <th>Ocupação</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const sit = situationOf(r);
                    return (
                      <tr key={r.id} className={`clickable ${r.available < 0 ? 'is-late' : ''}`} onClick={() => setDetailId(r.id)}>
                        <td>
                          <div className="cell-title"><span className="mono">{r.code}</span> {r.description}</div>
                          <div className="cell-sub"><TypeTag type={r.type} />{r.open_orders > 0 && ` · ${r.open_orders} OP(s) usando`}</div>
                        </td>
                        <td><Addresses row={r} /></td>
                        <td className="num nowrap strong">{fmtQty(r.stock)} <span className="muted small">{r.unit}</span></td>
                        <td className="num nowrap">{r.reserved > 0 ? fmtQty(r.reserved) : <span className="muted">—</span>}</td>
                        <td className={`num nowrap strong ${r.available < 0 ? 'qty-short' : 'qty-ok'}`}>{fmtQty(r.available)}</td>
                        <td className="num nowrap">{r.picked > 0 ? fmtQty(r.picked) : <span className="muted">—</span>}</td>
                        <td className="num nowrap">{fmtQty(r.total)}</td>
                        <td className="num nowrap">{r.incoming > 0 ? `+${fmtQty(r.incoming)}` : <span className="muted">—</span>}</td>
                        <td><StockBar row={r} /></td>
                        <td><span className={`badge ${sit.className}`}>{sit.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="stock-cards">
              {rows.map((r) => {
                const sit = situationOf(r);
                return (
                  <button key={r.id} type="button" className={`order-card stock-card ${r.available < 0 ? 'is-late' : ''}`} onClick={() => setDetailId(r.id)}>
                    <div className="order-card-top"><strong><span className="mono">{r.code}</span> {r.description}</strong><span className={`badge ${sit.className}`}>{sit.label}</span></div>
                    <div className="stock-mini">
                      <span><small>Estoque</small>{fmtQty(r.stock)}</span>
                      <span><small>Reservado</small>{fmtQty(r.reserved)}</span>
                      <span className={r.available < 0 ? 'qty-short' : 'qty-ok'}><small>Disponível</small>{fmtQty(r.available)}</span>
                      <span><small>Separado</small>{fmtQty(r.picked)}</span>
                    </div>
                    <Addresses row={r} />
                    <StockBar row={r} />
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {detailId !== null && <StockModal itemId={detailId} onClose={() => setDetailId(null)} />}
    </>
  );
}

/** Where the item is now: storage locations with its plates, balance still without a plate, quarantine. */
function Addresses({ row }: { row: StockRow }) {
  if (row.addresses.length === 0 && row.loose <= 0 && row.blocked <= 0) return <span className="muted">—</span>;
  return (
    <div className="address-chips">
      {row.addresses.map((a) => <span key={a} className="chip chip-sm mono">{a}</span>)}
      {row.loose > 0 && <span className="chip chip-sm chip-warn" title="Saldo sem placa: endereçar na tela de placas">sem endereço {fmtQty(row.loose)}</span>}
      {row.blocked > 0 && <span className="chip chip-sm chip-danger" title="Em endereço bloqueado: não conta no estoque">bloqueado {fmtQty(row.blocked)}</span>}
    </div>
  );
}

/** Warehouse stock split into free (green) and reserved (purple); red when reservations exceed stock. */
function StockBar({ row }: { row: StockRow }) {
  const base = Math.max(row.stock, row.reserved, 0);
  if (base === 0) return <div className="stock-bar" title="Sem estoque e sem reserva" />;
  const reservedPct = Math.min(100, (Math.min(row.reserved, Math.max(row.stock, 0)) / base) * 100);
  const freePct = Math.max(0, (row.available / base) * 100);
  const shortPct = row.available < 0 ? Math.min(100, (-row.available / base) * 100) : 0;
  return (
    <div className="stock-bar" title={`Livre ${fmtQty(Math.max(row.available, 0))} · reservado ${fmtQty(row.reserved)}`}>
      <span className="sb-reserved" style={{ width: `${reservedPct}%` }} />
      <span className="sb-free" style={{ width: `${freePct}%` }} />
      <span className="sb-short" style={{ width: `${shortPct}%` }} />
    </div>
  );
}

function StockModal({ itemId, onClose }: { itemId: number; onClose: () => void }) {
  const { can } = useAuth();
  const { data, error } = useLoad(() => api.get<StockDetail>(`/stock/${itemId}`), String(itemId));
  return (
    <Modal title={data ? `${data.code} — ${data.description}` : 'Carregando…'} onClose={onClose} wide>
      <ErrorBox error={error} />
      {data && (
        <>
          <div className="stock-figures">
            <Figure label="Em estoque" value={data.stock} unit={data.unit} />
            <Figure label="Reservado" value={data.reserved} unit={data.unit} tone="purple" />
            <Figure label="Disponível" value={data.available} unit={data.unit} tone={data.available < 0 ? 'danger' : 'ok'} />
            <Figure label="Separado" value={data.picked} unit={data.unit} tone="info" />
            <Figure label="Total" value={data.total} unit={data.unit} />
            {data.loose > 0 && <Figure label="Sem endereço" value={data.loose} unit={data.unit} tone="accent" />}
            {data.blocked > 0 && <Figure label="Bloqueado" value={data.blocked} unit={data.unit} tone="danger" />}
            {data.incoming > 0 && <Figure label="A produzir" value={data.incoming} unit={data.unit} tone="accent" prefix="+" />}
          </div>

          <h3 className="section-title" style={{ marginTop: 6 }}><Icon name="pin" size={14} /> Onde está agora</h3>
          {data.plates.length === 0 ? <Empty icon="pin">{data.loose > 0 ? `Nenhuma placa: ${fmtQty(data.loose)} ${data.unit} ainda sem endereço.` : 'Nenhuma placa ativa deste item.'}</Empty> : (
            <div className="table-wrap" style={{ margin: 0, padding: 0 }}>
              <table>
                <thead><tr><th>Endereço</th><th>Placa</th><th className="num">Qtd.</th><th>Origem</th><th>Desde</th></tr></thead>
                <tbody>
                  {data.plates.map((p) => (
                    <tr key={p.code}>
                      <td className="nowrap"><Link className="mono strong" to={`/enderecos/${p.location_code}`} onClick={onClose}>{p.location_code}</Link>{p.location_blocked ? <span className="badge badge-cancelada" style={{ marginLeft: 6 }}>bloqueado</span> : null}</td>
                      <td className="nowrap"><Link className="mono" to={`/placas/${p.code}`} onClick={onClose}>{p.code}</Link></td>
                      <td className="num nowrap strong">{fmtQty(p.qty)} {data.unit}</td>
                      <td className="small">{p.order_number ?? p.receipt_number ?? '—'}</td>
                      <td className="nowrap small">{fmtDate(p.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data.staged.length > 0 && (
            <>
              <h3 className="section-title"><Icon name="package" size={14} /> Separado na entrada dos postos</h3>
              <div className="chips">
                {data.staged.map((s) => (
                  <Link key={s.order_material_id} className="chip" to={`/ordens/${s.order_id}`} onClick={onClose}>{s.location_code ?? 'sem endereço'} · {s.order_number} · {s.step_name ?? ''} · {fmtQty(s.qty)} {data.unit}</Link>
                ))}
              </div>
            </>
          )}

          <h3 className="section-title"><Icon name="orders" size={14} /> Onde este item está comprometido</h3>
          {data.allocations.length === 0 ? <Empty>Nenhuma OP em aberto usa este item.</Empty> : (
            <div className="table-wrap" style={{ margin: 0, padding: 0 }}>
              <table>
                <thead><tr><th>OP</th><th>Para fazer</th><th>Entrega</th><th className="num">Necessário</th><th className="num">Separado</th><th className="num">Reservado</th></tr></thead>
                <tbody>
                  {data.allocations.map((a) => (
                    <tr key={`${a.order_id}-${a.qty_required}`}>
                      <td className="nowrap"><Link to={`/ordens/${a.order_id}`} onClick={onClose}>{a.order_number}</Link><div><StatusBadge status={a.order_status} /></div></td>
                      <td><span className="mono">{a.product_code}</span> <span className="muted small">{a.product_description}</span></td>
                      <td className={`nowrap ${isLate(a.due_date, a.order_status) ? 'qty-short' : ''}`}>{fmtDate(a.due_date)}</td>
                      <td className="num nowrap">{fmtQty(a.qty_required)} {data.unit}</td>
                      <td className="num nowrap">
                        {a.qty_picked > 0 ? <span className="qty-ok">{fmtQty(a.qty_picked)}</span> : '—'}
                        {a.picked_by_name && <div className="cell-sub">{a.picked_by_name} · {fmtDateTime(a.picked_at)}</div>}
                      </td>
                      <td className="num nowrap strong">{a.pending > 0 ? fmtQty(a.pending) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data.incoming_orders.length > 0 && (
            <>
              <h3 className="section-title"><Icon name="factory" size={14} /> Sendo produzido</h3>
              <div className="chips">
                {data.incoming_orders.map((o) => (
                  <Link key={o.id} className="chip" to={`/ordens/${o.id}`} onClick={onClose}>{o.number} · +{fmtQty(o.quantity)} {data.unit} · {fmtDate(o.due_date)}</Link>
                ))}
              </div>
            </>
          )}

          <h3 className="section-title"><Icon name="history" size={14} /> Últimas movimentações</h3>
          <MovementTable movements={data.movements} hideItem onNavigate={onClose} />

          <div className="modal-foot">
            <Link className="btn" to={`/movimentacoes?item=${data.id}`} onClick={onClose}><Icon name="history" size={16} /> Histórico completo</Link>
            {data.loose > 0 && can('plates.move') && <Link className="btn" to={`/placas?enderecar=${data.id}`} onClick={onClose}><Icon name="pin" size={16} /> Endereçar saldo</Link>}
            <Link className="btn" to={`/estoque/ajustes?item=${data.id}`} onClick={onClose}><Icon name="pencil" size={16} /> Pedir ajuste de saldo</Link>
            <Link className="btn" to={`/roteiros/${data.id}`} onClick={onClose}>Cadastro</Link>
            <button type="button" className="btn btn-primary" onClick={onClose}>Fechar</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function Figure({ label, value, unit, tone, prefix = '' }: { label: string; value: number; unit: string; tone?: string; prefix?: string }) {
  return (
    <div className={`figure ${tone ? `tone-${tone}` : ''}`}>
      <div className="figure-label">{label}</div>
      <div className="figure-value">{prefix}{fmtQty(value)} <small>{unit}</small></div>
    </div>
  );
}
