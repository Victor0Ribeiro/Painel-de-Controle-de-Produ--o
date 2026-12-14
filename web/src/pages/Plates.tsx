import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { classifyScan, groupCode } from '../../../server/domain/codes.ts';
import { PLATE_ORIGIN_LABEL, type Plate, type PlateDetail } from '../../../server/domain/inventory-types.ts';
import type { StockDetail } from '../../../server/domain/stock.ts';
import { api, qs } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { LocationPicker, ScanDialog } from '../components/LocationPicker.tsx';
import { MovementTable } from '../components/MovementTable.tsx';
import { attempt, Empty, ErrorBox, Field, ItemSearch, Loading, Modal, PageHeader, toast, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty } from '../format.ts';

const num = (v: string): number => Number(v.replace(',', '.'));
const openLabels = (codes: string[]) => window.open(`/placas/imprimir?codes=${codes.join(',')}`, '_blank');

/** /placas: every active license plate, reading a plate, addressing loose stock and printing labels. */
export default function Plates() {
  const { can } = useAuth();
  const mover = can('plates.move');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [closed, setClosed] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const addressFor = params.get('enderecar');
  const key = qs({ q: params.get('q'), closed: closed ? '1' : null });
  const list = useLoad(() => api.get<Plate[]>(`/plates${key}`), `plates-${key}`, { keep: true });
  const rows = list.data ?? [];

  const onScan = (text: string) => {
    const scan = classifyScan(text);
    if (scan.kind === 'plate') { setScanning(false); navigate(`/placas/${scan.code}`); return; }
    toast(scan.kind === 'invalid' ? scan.reason : 'Este QR não é de uma placa de licença.', 'error');
  };
  const toggle = (code: string) => setSelected((s) => (s.includes(code) ? s.filter((c) => c !== code) : [...s, code]));
  const setAddress = (value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set('enderecar', value); else next.delete('enderecar');
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Placas de licença"
        subtitle="Cada placa é um volume com número de 11 dígitos, um item, uma quantidade e um endereço. Leia a placa para transferir, dividir ou ver o histórico."
        actions={(
          <>
            <button type="button" className="btn btn-primary" onClick={() => setScanning(true)}><Icon name="qr" size={16} /> Ler placa</button>
            {mover && <button type="button" className="btn" onClick={() => setAddress('novo')}><Icon name="pin" size={16} /> Endereçar saldo</button>}
            <Link className="btn" to="/movimentacoes"><Icon name="history" size={16} /> Movimentações</Link>
          </>
        )}
      />
      <ErrorBox error={list.error} />
      <section className="card">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setParams(q.trim() ? { q: q.trim() } : {}, { replace: true }); }}>
          <div className="grow-field search-box">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Placa, item ou endereço" value={q} onChange={(e) => setQ(e.target.value)}
              onBlur={() => setParams(q.trim() ? { q: q.trim() } : {}, { replace: true })} />
          </div>
          <label className="row small"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Mostrar encerradas</label>
          <button type="button" className="btn" disabled={selected.length === 0} onClick={() => openLabels(selected)}>
            <Icon name="printer" size={16} /> Etiquetas ({selected.length})
          </button>
        </form>
        <Loading show={list.loading && !list.data} />
        {list.data && rows.length === 0 && <Empty icon="tag">Nenhuma placa com esses filtros.</Empty>}
        {rows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 32 }}><input type="checkbox" aria-label="Selecionar todas" checked={selected.length === rows.length} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.code) : [])} /></th>
                  <th>Placa</th><th>Item</th><th className="num">Qtd.</th><th>Endereço</th><th>Origem</th><th>Desde</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.code} className={p.status === 'ENCERRADA' ? 'muted' : ''}>
                    <td><input type="checkbox" aria-label={`Selecionar ${p.code}`} checked={selected.includes(p.code)} onChange={() => toggle(p.code)} /></td>
                    <td className="nowrap"><Link className="mono strong" to={`/placas/${p.code}`}>{groupCode(p.code)}</Link>{p.status === 'ENCERRADA' && <div className="cell-sub">encerrada</div>}</td>
                    <td><span className="mono">{p.item_code}</span> <span className="muted small">{p.item_description}</span></td>
                    <td className="num nowrap strong">{fmtQty(p.qty)} <span className="muted small">{p.unit}</span></td>
                    <td className="nowrap"><Link className="mono" to={`/enderecos/${p.location_code}`}>{p.location_code}</Link>{p.location_blocked ? <span className="badge badge-cancelada" style={{ marginLeft: 6 }}>bloqueado</span> : null}</td>
                    <td className="small">{PLATE_ORIGIN_LABEL[p.origin]}{p.order_number ? ` · ${p.order_number}` : ''}{p.receipt_number ? ` · ${p.receipt_number}` : ''}</td>
                    <td className="nowrap small">{fmtDate(p.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {scanning && <ScanDialog title="Ler placa de licença" onText={onScan} onClose={() => setScanning(false)} />}
      {addressFor && mover && (
        <AddressModal presetItemId={Number(addressFor) || null} onClose={() => setAddress(null)}
          onDone={(code) => { setAddress(null); list.reload(); navigate(`/placas/${code}`); }} />
      )}
    </>
  );
}

/** Puts stock that has no plate yet (balance from before plates) on a new plate at a location. */
function AddressModal({ presetItemId, onClose, onDone }: { presetItemId: number | null; onClose: () => void; onDone: (code: string) => void }) {
  const [item, setItem] = useState<StockDetail | null>(null);
  const [qty, setQty] = useState('');
  const [location, setLocation] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const choose = async (id: number) => {
    const detail = await attempt(() => api.get<StockDetail>(`/stock/${id}`));
    if (!detail) return;
    setItem(detail);
    setQty(String(detail.loose));
  };
  useEffect(() => { if (presetItemId) void choose(presetItemId); }, [presetItemId]);
  const value = num(qty);
  const valid = item !== null && value > 0 && value <= item.loose + 1e-9 && location !== '';
  const save = async () => {
    if (!item) return;
    setBusy(true);
    const created = await attempt(() => api.post<{ code: string }>('/plates/address', { itemId: item.id, qty: value, locationCode: location, note: note.trim() || null }), 'Placa criada');
    setBusy(false);
    if (created) onDone(created.code);
  };
  return (
    <Modal title="Endereçar saldo sem placa" onClose={onClose}>
      {item ? (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><span className="mono strong">{item.code}</span> {item.description}<div className="muted small">sem endereço: {fmtQty(item.loose)} {item.unit}</div></div>
          <button type="button" className="btn btn-sm" onClick={() => setItem(null)}>Trocar item</button>
        </div>
      ) : <ItemSearch autoFocus onSelect={(i) => void choose(i.id)} />}
      {item && item.loose <= 0 && <p className="muted">Este item não tem saldo sem endereço: tudo já está em placas.</p>}
      {item && item.loose > 0 && (
        <>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <Field label="Quantidade da placa" hint={`Até ${fmtQty(item.loose)} ${item.unit}`}>
              <input className="input num" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} onFocus={(e) => e.target.select()} />
            </Field>
          </div>
          <LocationPicker value={location} onChange={setLocation} />
          <Field label="Observação (opcional)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: inventário inicial da prateleira M01" /></Field>
        </>
      )}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}><Icon name="tag" size={16} /> Criar placa</button>
      </div>
    </Modal>
  );
}

type Action = 'transfer' | 'split' | null;

/** /placas/:code: one plate, its history and what can be done with it. */
export function PlateDetailPage() {
  const { code = '' } = useParams();
  const scan = classifyScan(code);
  if (scan.kind !== 'plate') {
    return (
      <>
        <PageHeader title="Placa de licença" />
        <p className="error-box">{scan.kind === 'invalid' ? scan.reason : 'Este código não é de uma placa de licença.'}</p>
        <Link className="btn" to="/placas">Ver todas as placas</Link>
      </>
    );
  }
  return <PlateView key={scan.code} code={scan.code} />;
}

function PlateView({ code }: { code: string }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data: plate, error, loading, setData } = useLoad(() => api.get<PlateDetail>(`/plates/${code}`), `plate-${code}`);
  const [action, setAction] = useState<Action>(null);
  const active = plate?.status === 'ATIVA';
  const mover = can('plates.move') && active;
  const reload = async (created: string | null) => {
    const fresh = await attempt(() => api.get<PlateDetail>(`/plates/${code}`));
    if (fresh) setData(fresh);
    setAction(null);
    if (created) toast(`Nova placa ${created}: imprima a etiqueta dela.`);
  };

  return (
    <>
      <PageHeader
        back={{ to: '/placas', label: 'Placas' }}
        title={`Placa ${groupCode(code)}`}
        subtitle={plate ? `${plate.item_code} · ${plate.item_description}` : undefined}
        actions={plate && (
          <>
            <button type="button" className="btn" onClick={() => openLabels([plate.code])}><Icon name="printer" size={16} /> Etiqueta</button>
            {mover && <button type="button" className="btn btn-primary" onClick={() => setAction('transfer')}><Icon name="transfer" size={16} /> Transferir</button>}
            {mover && plate.qty > 0 && <button type="button" className="btn" onClick={() => setAction('split')}><Icon name="split" size={16} /> Dividir</button>}
            {active && can('stock.adjust.request') && <Link className="btn" to={`/estoque/ajustes?placa=${plate.code}`}><Icon name="pencil" size={16} /> Ajuste</Link>}
          </>
        )}
      />
      <ErrorBox error={error} />
      <Loading show={loading && !plate} />
      {plate && (
        <>
          <section className="card">
            <div className="stock-figures">
              <div className="figure"><div className="figure-label">Quantidade</div><div className="figure-value">{fmtQty(plate.qty)} <small>{plate.unit}</small></div></div>
              <div className="figure"><div className="figure-label">Endereço</div><div className="figure-value"><Link className="mono" to={`/enderecos/${plate.location_code}`}>{plate.location_code}</Link></div></div>
              <div className={`figure ${active ? 'tone-ok' : ''}`}><div className="figure-label">Situação</div><div className="figure-value">{active ? (plate.location_blocked ? 'Bloqueada' : 'Ativa') : 'Encerrada'}</div></div>
              <div className="figure"><div className="figure-label">Quantidade inicial</div><div className="figure-value">{fmtQty(plate.initial_qty)} <small>{plate.unit}</small></div></div>
            </div>
            <p className="small" style={{ marginBottom: 0 }}>
              <strong>Origem:</strong> {PLATE_ORIGIN_LABEL[plate.origin]}
              {plate.order_number && <> · <Link to={`/ordens/${plate.order_id}`}>{plate.order_number}</Link></>}
              {plate.receipt_number && ` · ${plate.receipt_number}`}{plate.supplier_name && ` · ${plate.supplier_name}`}
              {plate.parent_code && <> · dividida da placa <Link className="mono" to={`/placas/${plate.parent_code}`}>{plate.parent_code}</Link></>}
              {' '}· criada {fmtDateTime(plate.created_at)}{plate.created_by_name ? ` por ${plate.created_by_name}` : ''}
              {plate.closed_at && ` · encerrada ${fmtDateTime(plate.closed_at)}`}
            </p>
            {plate.location_blocked ? <p className="warn-box" style={{ marginBottom: 0 }}><Icon name="alert" size={16} /> Está num endereço bloqueado: não conta no estoque livre nem pode ser separada.</p> : null}
            {plate.children.length > 0 && (
              <div className="chips" style={{ marginTop: 10 }}>
                <span className="muted small">Placas tiradas desta:</span>
                {plate.children.map((c) => <Link key={c.code} className="chip mono" to={`/placas/${c.code}`}>{c.code} · {fmtQty(c.qty)} · {c.location_code}{c.status !== 'ATIVA' ? ' (encerrada)' : ''}</Link>)}
              </div>
            )}
          </section>
          <section className="card">
            <h3 className="section-title"><Icon name="history" size={14} /> Histórico da placa</h3>
            <MovementTable movements={plate.movements} hideItem />
          </section>
        </>
      )}
      {plate && action === 'transfer' && <TransferModal plate={plate} onClose={() => setAction(null)} onDone={(created) => void reload(created)} />}
      {plate && action === 'split' && <SplitModal plate={plate} onClose={() => setAction(null)} onDone={(created) => { void reload(created); }} onOpen={(c) => navigate(`/placas/${c}`)} />}
    </>
  );
}

function TransferModal({ plate, onClose, onDone }: { plate: PlateDetail; onClose: () => void; onDone: (created: string | null) => void }) {
  const [to, setTo] = useState('');
  const [whole, setWhole] = useState(true);
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);
  const value = whole ? plate.qty : num(qty);
  const valid = to !== '' && value > 0 && value <= plate.qty + 1e-9;
  const save = async () => {
    setBusy(true);
    const result = await attempt(() => api.post<{ code: string; new_code: string | null }>(`/plates/${plate.code}/transfer`, { toLocation: to, qty: whole ? null : value }), `Transferida para ${to}`);
    setBusy(false);
    if (result) {
      if (result.new_code) openLabels([result.new_code]);
      onDone(result.new_code);
    }
  };
  return (
    <Modal title={`Transferir placa ${plate.code}`} onClose={onClose}>
      <p className="muted small">Hoje em <strong className="mono">{plate.location_code}</strong> com {fmtQty(plate.qty)} {plate.unit}.</p>
      <LocationPicker value={to} onChange={setTo} label="Para onde" exclude={plate.location_code} />
      <Field label="Quanto">
        <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
          <label className="row small"><input type="radio" checked={whole} onChange={() => setWhole(true)} /> A placa inteira</label>
          <label className="row small"><input type="radio" checked={!whole} onChange={() => setWhole(false)} /> Só uma parte (vira uma placa nova)</label>
        </div>
      </Field>
      {!whole && <Field label={`Quantidade (até ${fmtQty(plate.qty)} ${plate.unit})`}><input className="input num" inputMode="decimal" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} /></Field>}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}><Icon name="transfer" size={16} /> Transferir</button>
      </div>
    </Modal>
  );
}

function SplitModal({ plate, onClose, onDone, onOpen }: { plate: PlateDetail; onClose: () => void; onDone: (created: string) => void; onOpen: (code: string) => void }) {
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);
  const value = num(qty);
  const valid = value > 0 && value < plate.qty;
  const save = async () => {
    setBusy(true);
    const result = await attempt(() => api.post<{ code: string; new_code: string }>(`/plates/${plate.code}/split`, { qty: value }), 'Placa dividida');
    setBusy(false);
    if (!result) return;
    openLabels([plate.code, result.new_code]);
    onDone(result.new_code);
    onOpen(result.new_code);
  };
  return (
    <Modal title={`Dividir placa ${plate.code}`} onClose={onClose}>
      <p className="muted small">A parte separada vira uma placa nova no mesmo endereço ({plate.location_code}). As duas etiquetas abrem para imprimir.</p>
      <Field label={`Quantidade da placa nova (menos que ${fmtQty(plate.qty)} ${plate.unit})`}>
        <input className="input num" inputMode="decimal" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} />
      </Field>
      {valid && <p className="small">Fica: <strong>{fmtQty(plate.qty - value)}</strong> nesta placa e <strong>{fmtQty(value)}</strong> na nova.</p>}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}><Icon name="split" size={16} /> Dividir</button>
      </div>
    </Modal>
  );
}
