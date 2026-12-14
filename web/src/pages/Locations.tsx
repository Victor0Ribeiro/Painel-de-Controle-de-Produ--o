import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { LOCATION_CODE_PATTERN, normalizeLocationCode } from '../../../server/domain/codes.ts';
import { LOCATION_KIND_LABEL, type Location, type LocationDetail, type LocationKind, type Movement } from '../../../server/domain/inventory-types.ts';
import { api, qs } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { MovementTable } from '../components/MovementTable.tsx';
import { attempt, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDateTime, fmtQty } from '../format.ts';
import { useResources, WorkstationSelect } from '../resources.tsx';

const openLabels = (ids: number[]) => window.open(`/enderecos/imprimir?ids=${ids.join(',')}`, '_blank');

const KIND_HELP: Record<LocationKind, string> = {
  ARMAZENAGEM: 'Guarda placas de licença (prateleiras, saída de setor, expedição, quarentena). Só daqui sai material para separação e venda.',
  CONSUMO: 'Entrada de um posto ou setor: recebe o material separado para uma OP, que é consumido quando a etapa começa. Não guarda placas.',
};

function useCanManage() {
  const { can } = useAuth();
  return (kind: LocationKind) => can(kind === 'CONSUMO' ? 'locations.consumption' : 'locations.storage');
}

function StatusTag({ location }: { location: Location }) {
  if (!location.active) return <span className="badge badge-pendente">inativo</span>;
  if (location.blocked) return <span className="badge badge-cancelada">bloqueado</span>;
  return <span className="badge badge-concluida">ativo</span>;
}

/** /endereços: registered locations; TI creates and edits them, everyone can see and print labels. */
export default function Locations() {
  const canManage = useCanManage();
  const [kind, setKind] = useState<LocationKind>('ARMAZENAGEM');
  const [all, setAll] = useState(false);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, setEditing] = useState<Location | 'new' | null>(null);
  const key = qs({ kind, q: q.trim(), all: all ? '1' : null });
  const list = useLoad(() => api.get<Location[]>(`/locations${key}`), `locations-${key}`, { keep: true });
  const rows = list.data ?? [];
  const anyManage = canManage('ARMAZENAGEM') || canManage('CONSUMO');
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <>
      <PageHeader
        title="Endereços"
        subtitle="Onde o material pode estar. Armazenagem guarda placas de licença; consumo é a entrada de um posto, de onde a etapa consome o material separado."
        actions={anyManage && <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> Novo endereço</button>}
      />
      <Tabs<LocationKind> value={kind} onChange={(k) => { setKind(k); setSelected([]); }} options={[
        { value: 'ARMAZENAGEM', label: 'Armazenagem' }, { value: 'CONSUMO', label: 'Consumo (entrada de posto)' },
      ]} />
      <ErrorBox error={list.error} />
      <section className="card">
        <p className="muted small" style={{ marginTop: 0 }}>{KIND_HELP[kind]}</p>
        <div className="toolbar">
          <div className="grow-field search-box">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Código ou nome" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label className="row small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Mostrar inativos</label>
          <button type="button" className="btn" disabled={selected.length === 0} onClick={() => openLabels(selected)}><Icon name="printer" size={16} /> Etiquetas ({selected.length})</button>
        </div>
        <Loading show={list.loading && !list.data} />
        {list.data && rows.length === 0 && <Empty icon="pin">Nenhum endereço.</Empty>}
        {rows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 32 }}><input type="checkbox" aria-label="Selecionar todos" checked={selected.length === rows.length} onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])} /></th>
                  <th>Código</th><th>Nome</th>{kind === 'CONSUMO' && <th>Alimenta</th>}
                  <th className="num">{kind === 'CONSUMO' ? 'Separações esperando' : 'Placas'}</th><th className="num">Itens</th><th>Situação</th>{anyManage && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td><input type="checkbox" aria-label={`Selecionar ${l.code}`} checked={selected.includes(l.id)} onChange={() => toggle(l.id)} /></td>
                    <td className="nowrap"><Link className="mono strong" to={`/enderecos/${l.code}`}>{l.code}</Link></td>
                    <td>{l.name}</td>
                    {kind === 'CONSUMO' && <td className="small">{l.process_name}{l.workstation_name ? ` · ${l.workstation_name}` : ' (setor todo)'}</td>}
                    <td className="num">{l.plates}</td>
                    <td className="num">{l.items}</td>
                    <td><StatusTag location={l} /></td>
                    {anyManage && <td>{canManage(l.kind) && <button type="button" className="btn btn-sm" onClick={() => setEditing(l)}><Icon name="pencil" size={14} /> Editar</button>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editing && (
        <LocationModal location={editing === 'new' ? null : editing} defaultKind={kind} onClose={() => setEditing(null)}
          onDone={() => { setEditing(null); list.reload(); }} />
      )}
    </>
  );
}

/** Create (code, kind) or edit (name, what it feeds, blocked, active) a location. */
function LocationModal({ location, defaultKind, onClose, onDone }: { location: Location | null; defaultKind: LocationKind; onClose: () => void; onDone: () => void }) {
  const canManage = useCanManage();
  const res = useResources();
  const allowedKinds = (['ARMAZENAGEM', 'CONSUMO'] as const).filter((k) => canManage(k));
  const [kind, setKind] = useState<LocationKind>(location?.kind ?? (allowedKinds.includes(defaultKind) ? defaultKind : allowedKinds[0] ?? 'ARMAZENAGEM'));
  const [code, setCode] = useState(location?.code ?? '');
  const [name, setName] = useState(location?.name ?? '');
  const [processId, setProcessId] = useState<number | null>(location?.process_id ?? null);
  const [workstationId, setWorkstationId] = useState<number | null>(location?.workstation_id ?? null);
  const [blocked, setBlocked] = useState(Boolean(location?.blocked));
  const [active, setActive] = useState(location ? Boolean(location.active) : true);
  const [busy, setBusy] = useState(false);
  const normalized = normalizeLocationCode(code);
  const codeOk = LOCATION_CODE_PATTERN.test(normalized);
  const valid = (location !== null || codeOk) && name.trim() !== '' && (kind !== 'CONSUMO' || processId !== null);

  const save = async () => {
    setBusy(true);
    const feeds = kind === 'CONSUMO' ? { processId, workstationId } : { processId: null, workstationId: null };
    const done = location
      ? await attempt(() => api.put<Location>(`/locations/${location.id}`, { name: name.trim(), ...feeds, blocked: kind === 'ARMAZENAGEM' ? blocked : false, active }), 'Endereço salvo')
      : await attempt(() => api.post<Location>('/locations', { code: normalized, name: name.trim(), kind, ...feeds, blocked: kind === 'ARMAZENAGEM' ? blocked : false }), `Endereço ${normalized} criado`);
    setBusy(false);
    if (done) onDone();
  };

  return (
    <Modal title={location ? `Editar ${location.code}` : 'Novo endereço'} onClose={onClose}>
      {!location && (
        <>
          <Field label="Tipo">
            <select className="input" value={kind} onChange={(e) => setKind(e.target.value as LocationKind)}>
              {allowedKinds.map((k) => <option key={k} value={k}>{LOCATION_KIND_LABEL[k]}</option>)}
            </select>
          </Field>
          <p className="muted small" style={{ marginTop: -4 }}>{KIND_HELP[kind]}</p>
          <Field label="Código" hint={kind === 'CONSUMO' ? 'Ex.: ENTRADA_PINTURA, ENTRADA_SOLDA_2' : 'Ex.: M01_A (montagem, prateleira 1, andar A), SAIDA_PINTURA'}>
            <input className="input mono" autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={30} />
          </Field>
          {code && !codeOk && <p className="error-box" style={{ marginTop: -6 }}>Use letras, números, “_” ou “-” (2 a 30, com pelo menos uma letra).</p>}
        </>
      )}
      <Field label="Nome"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Montagem — prateleira 1, andar A" maxLength={80} /></Field>
      {kind === 'CONSUMO' && (
        <div className="form-grid">
          <Field label="Setor (processo) que consome daqui">
            <select className="input" value={processId ?? ''} onChange={(e) => { setProcessId(Number(e.target.value) || null); setWorkstationId(null); }}>
              <option value="">Escolha o setor</option>
              {res.processes.filter((p) => p.code !== 'SEPARACAO' && p.code !== 'ENDERECAMENTO').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Posto (opcional)" hint="Vazio: serve o setor todo">
            <WorkstationSelect workstations={res.workstations.filter((w) => w.process_id === processId)} processId={processId} value={workstationId} onChange={setWorkstationId} />
          </Field>
        </div>
      )}
      {kind === 'ARMAZENAGEM' && (
        <label className="row small" style={{ margin: '6px 0' }}>
          <input type="checkbox" checked={blocked} onChange={(e) => setBlocked(e.target.checked)} />
          Bloqueado (quarentena): as placas daqui não contam no estoque e não podem ser separadas
        </label>
      )}
      {location && (
        <label className="row small" style={{ margin: '6px 0' }}>
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Ativo (desative só quando estiver vazio)
        </label>
      )}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}

/** /enderecos/:code: what is at a location now and what moved through it. */
export function LocationDetailPage() {
  const { code = '' } = useParams();
  const canManage = useCanManage();
  const location = useLoad(() => api.get<LocationDetail>(`/locations/${encodeURIComponent(code)}`), `location-${code}`);
  const moves = useLoad(() => api.get<Movement[]>(`/movements?location=${encodeURIComponent(code)}&limit=100`), `location-moves-${code}`);
  const [editing, setEditing] = useState(false);
  const l = location.data;
  return (
    <>
      <PageHeader
        back={{ to: '/enderecos', label: 'Endereços' }}
        title={<span className="mono">{code.toUpperCase()}</span>}
        subtitle={l ? `${l.name} · ${LOCATION_KIND_LABEL[l.kind]}${l.process_name ? ` · ${l.process_name}` : ''}${l.workstation_name ? ` · ${l.workstation_name}` : ''}` : undefined}
        actions={l && (
          <>
            <button type="button" className="btn" onClick={() => openLabels([l.id])}><Icon name="printer" size={16} /> Etiqueta</button>
            {canManage(l.kind) && <button type="button" className="btn" onClick={() => setEditing(true)}><Icon name="pencil" size={16} /> Editar</button>}
          </>
        )}
      />
      <ErrorBox error={location.error} />
      <Loading show={location.loading && !l} />
      {l && (
        <>
          {(l.blocked || !l.active) ? <p className="warn-box"><Icon name="alert" size={16} /> {!l.active ? 'Endereço inativo.' : 'Endereço bloqueado: o que está aqui não conta no estoque livre.'}</p> : null}
          {l.kind === 'ARMAZENAGEM' ? (
            <section className="card">
              <h3 className="section-title"><Icon name="tag" size={14} /> Placas aqui ({l.plate_list.length})</h3>
              {l.plate_list.length === 0 ? <Empty icon="tag">Nenhuma placa neste endereço.</Empty> : (
                <div className="table-wrap" style={{ margin: 0, padding: 0 }}>
                  <table>
                    <thead><tr><th>Placa</th><th>Item</th><th className="num">Qtd.</th><th>Origem</th><th>Desde</th></tr></thead>
                    <tbody>
                      {l.plate_list.map((p) => (
                        <tr key={p.code}>
                          <td className="nowrap"><Link className="mono strong" to={`/placas/${p.code}`}>{p.code}</Link></td>
                          <td><span className="mono">{p.item_code}</span> <span className="muted small">{p.item_description}</span></td>
                          <td className="num nowrap strong">{fmtQty(p.qty)} {p.unit}</td>
                          <td className="small">{p.order_number ?? p.receipt_number ?? '—'}</td>
                          <td className="nowrap small">{fmtDateTime(p.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : (
            <section className="card">
              <h3 className="section-title"><Icon name="package" size={14} /> Material separado esperando a etapa ({l.staged.length})</h3>
              {l.staged.length === 0 ? <Empty icon="package">Nada esperando nesta entrada.</Empty> : (
                <div className="table-wrap" style={{ margin: 0, padding: 0 }}>
                  <table>
                    <thead><tr><th>OP</th><th>Etapa</th><th>Item</th><th className="num">Qtd.</th><th>Separado em</th></tr></thead>
                    <tbody>
                      {l.staged.map((s) => (
                        <tr key={s.order_material_id}>
                          <td className="nowrap"><Link to={`/ordens/${s.order_id}`}>{s.order_number}</Link></td>
                          <td>{s.step_name ?? '—'}</td>
                          <td><span className="mono">{s.item_code}</span> <span className="muted small">{s.item_description}</span></td>
                          <td className="num nowrap strong">{fmtQty(s.qty)} {s.unit}</td>
                          <td className="nowrap small">{fmtDateTime(s.picked_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
          <section className="card">
            <h3 className="section-title"><Icon name="history" size={14} /> Movimentações (últimas 100)</h3>
            <ErrorBox error={moves.error} />
            {moves.data && <MovementTable movements={moves.data} />}
          </section>
        </>
      )}
      {l && editing && <LocationModal location={l} defaultKind={l.kind} onClose={() => setEditing(false)} onDone={() => { setEditing(false); location.reload(); }} />}
    </>
  );
}
