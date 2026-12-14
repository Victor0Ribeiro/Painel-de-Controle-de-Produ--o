import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { classifyScan, groupCode } from '../../../server/domain/codes.ts';
import type { PickingSource } from '../../../server/domain/inventory-types.ts';
import type { OrderDetail, OrderMaterial, OrderRow } from '../../../server/domain/orders.ts';
import { ScanDialog } from '../components/LocationPicker.tsx';
import { api, qs } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { attempt, Avatar, Empty, ErrorBox, Field, OperatorPicker, PageHeader, PriorityBadge, Progress, StatusBadge, toast, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtQty, isLate } from '../format.ts';
import { useResources } from '../resources.tsx';
import { usePersisted } from '../usePersisted.ts';

export default function Picking() {
  const [params, setParams] = useSearchParams();
  const res = useResources();
  const [picker, setPicker] = usePersisted<number[]>('mrp.picker', []);
  const [q, setQ] = useState('');
  const selectedId = params.get('op') ?? '';

  const list = useLoad(
    () => api.get<OrderRow[]>(`/orders${qs({ status: 'ABERTA,EM_SEPARACAO,EM_PRODUCAO', q: q.trim() })}`),
    `picking-${q.trim()}`,
  );
  const pending = (list.data ?? []).filter((o) => o.materials_picked < o.materials_total);
  const order = useLoad<OrderDetail | null>(
    () => (selectedId ? api.get<OrderDetail>(`/orders/${selectedId}`) : Promise.resolve(null)),
    selectedId,
  );
  const sources = useLoad<PickingSource[]>(
    () => (selectedId ? api.get<PickingSource[]>(`/orders/${selectedId}/picking-sources`) : Promise.resolve([])),
    `sources-${selectedId}`,
  );
  const [scanFor, setScanFor] = useState<OrderMaterial | null>(null);
  const operatorId = picker[0] ?? null;
  const me = res.operators.find((o) => o.id === operatorId);

  const apply = (updated: OrderDetail | undefined) => {
    if (!updated) return;
    order.setData(updated);
    list.reload();
    sources.reload();
  };
  const pickFromPlate = async (m: OrderMaterial, text: string) => {
    const scan = classifyScan(text);
    if (scan.kind !== 'plate') { toast(scan.kind === 'invalid' ? scan.reason : 'Este QR não é de uma placa de licença.', 'error'); return; }
    setScanFor(null);
    apply(await attempt(
      () => api.put<OrderDetail>(`/materials/${m.id}/pick`, { picked: true, operatorId, plateCode: scan.code }),
      `${m.code} separado da placa ${scan.code}`,
    ));
  };
  const pick = async (m: OrderMaterial, picked: boolean) => apply(await attempt(
    () => api.put<OrderDetail>(`/materials/${m.id}/pick`, { picked, operatorId }),
    picked ? `${m.code} separado` : `Separação de ${m.code} desfeita`,
  ));
  const pickStep = async (operationId: number) => apply(await attempt(
    () => api.post<OrderDetail>(`/orders/${order.data?.id}/pick-all`, { operatorId, operationId }), 'Material da etapa separado',
  ));

  return (
    <>
      <PageHeader title="Almoxarifado" subtitle="A separação tira o material da placa e leva para a entrada do posto; a etapa consome quando começa. Sem o material na entrada, a etapa fica bloqueada." />
      <ErrorBox error={list.error ?? res.error} />

      <div className="queue-layout">
        <section className="card">
          <Field label="Quem está separando">
            <OperatorPicker single operators={res.operators} value={picker} onChange={setPicker} placeholder="Escolher separador" />
          </Field>
          <hr className="divider" />
          <div className="search-box" style={{ marginBottom: 10 }}>
            <Icon name="search" size={16} />
            <input className="input" placeholder="Buscar OP ou item" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="section-title">OPs com material a separar</div>
          <div className="person-list">
            {list.data && pending.length === 0 && <Empty icon="check">Nada para separar agora.</Empty>}
            {pending.map((o) => (
              <button key={o.id} type="button" className={`person ${String(o.id) === selectedId ? 'active' : ''}`} onClick={() => setParams({ op: String(o.id) }, { replace: true })}>
                <span className="grow">
                  <strong>{o.number}</strong> <PriorityBadge priority={o.priority} />
                  <div className="small muted"><span className="mono">{o.item_code}</span> · {fmtQty(o.quantity)} {o.unit}</div>
                  <div className={`small ${isLate(o.due_date, o.status) ? 'qty-short' : 'muted'}`}>entrega {fmtDate(o.due_date)}</div>
                </span>
                <span className="count">{o.materials_picked}/{o.materials_total}</span>
              </button>
            ))}
          </div>
        </section>

        <section>
          {!order.data && (
            <div className="card"><Empty icon="package">Escolha uma OP à esquerda para ver a lista de separação.</Empty></div>
          )}
          {order.data && (
            <>
              <div className="card">
                <div className="card-head" style={{ marginBottom: 6 }}>
                  <div>
                    <h2><Link to={`/ordens/${order.data.id}`}>{order.data.number}</Link> <StatusBadge status={order.data.status} /></h2>
                    <div className="muted small">{order.data.item_code} — {order.data.item_description} · {fmtQty(order.data.quantity)} {order.data.unit}</div>
                  </div>
                  <div style={{ minWidth: 160 }}><Progress done={order.data.materials_picked} total={order.data.materials_total} /></div>
                </div>
                {me
                  ? <div className="row small muted"><Avatar name={me.name} /> Separando como <strong>{me.name}</strong> ({me.registration})</div>
                  : <div className="warn-box" style={{ margin: 0 }}><Icon name="alert" size={16} /> Escolha quem está separando, para registrar no histórico.</div>}
              </div>
              <StepGroups order={order.data} sources={sources.data ?? []} onPick={pick} onPickStep={pickStep} onScan={setScanFor} />
              {scanFor && <ScanDialog title={`Ler a placa de ${scanFor.code}`} onText={(text) => void pickFromPlate(scanFor, text)} onClose={() => setScanFor(null)} />}
            </>
          )}
        </section>
      </div>
    </>
  );
}

/**
 * Picking instruction of one material: each move as "take N from location · plate → bring to the step entry",
 * oldest plates first, then the balance that has no plate yet; what is already at the entry and any shortage.
 */
function PickRoute({ material: m, source }: { material: OrderMaterial; source: PickingSource }) {
  const missing = m.qty_required - m.qty_picked;
  const covered = source.sources.reduce((sum, s) => sum + s.qty, 0);
  const lacking = missing - covered;
  const to = source.destination_code ?? '—';
  return (
    <div className="pick-route">
      {m.qty_picked > 0 && (
        <div className="pick-move pick-done"><Icon name="check" size={14} /> Já em <strong className="mono">{m.staged_location_code ?? to}</strong>: {fmtQty(m.qty_picked)} {m.unit}</div>
      )}
      {source.sources.map((s, i) => (
        <div key={`${s.plate_code ?? 'solto'}-${i}`} className="pick-step">
          <div>
            <span className="pick-label">Retirar</span> <strong>{fmtQty(s.qty)} {m.unit}</strong>{' '}
            {s.plate_code ? (
              <>de <strong className="mono">{s.location_code}</strong> · placa <Link className="mono" to={`/placas/${s.plate_code}`}>{groupCode(s.plate_code)}</Link></>
            ) : (
              <>do <strong>saldo sem placa</strong> <span className="muted">(sem endereço — <Link to={`/placas?enderecar=${m.item_id}`}>endereçar</Link>)</span></>
            )}
          </div>
          <div><Icon name="arrowRight" size={14} /> <span className="pick-label">Levar para</span> <strong className="mono">{to}</strong></div>
        </div>
      ))}
      {lacking > 1e-9 && (
        <div className="pick-move qty-short"><Icon name="alert" size={14} /> Faltam {fmtQty(lacking)} {m.unit} no estoque livre{covered > 0 ? ': leia a placa para separar o que há; o resto fica pendente' : ''}.</div>
      )}
    </div>
  );
}

/** Materials grouped by the step that consumes them, in routing order. */
function StepGroups({ order, sources, onPick, onPickStep, onScan }: {
  order: OrderDetail;
  sources: PickingSource[];
  onPick: (m: OrderMaterial, picked: boolean) => void;
  onPickStep: (operationId: number) => void;
  onScan: (m: OrderMaterial) => void;
}) {
  const groups = order.operations
    .map((op) => ({ op, materials: order.materials.filter((m) => m.operation_id === op.id) }))
    .filter((g) => g.materials.length > 0);
  const nextStep = order.operations.find((op) => op.process_code !== 'SEPARACAO' && op.status !== 'CONCLUIDA');

  return (
    <>
      {groups.map(({ op, materials }) => {
        const missing = materials.filter((m) => m.qty_picked < m.qty_required);
        const started = op.status !== 'PENDENTE';
        return (
          <div key={op.id} className="mat-group">
            <div className="mat-group-head">
              <Icon name={processIcon(op.process_code)} />
              <div className="grow">
                <strong>{op.process_name}</strong>
                <div className="small muted">
                  {op.status === 'CONCLUIDA' ? 'etapa concluída' : op.status === 'EM_ANDAMENTO' ? 'etapa em andamento' : nextStep?.id === op.id ? 'é a próxima etapa — separar primeiro' : 'etapa futura'}
                </div>
              </div>
              {missing.length > 0
                ? <button type="button" className={`btn btn-sm ${nextStep?.id === op.id ? 'btn-primary' : ''}`} onClick={() => onPickStep(op.id)}><Icon name="package" size={14} /> Separar tudo desta etapa</button>
                : <span className="badge badge-concluida">tudo separado</span>}
            </div>
            {materials.map((m) => {
              const done = m.qty_picked >= m.qty_required;
              const missingQty = m.qty_required - m.qty_picked;
              const short = !done && m.stock < missingQty;
              const source = sources.find((s) => s.order_material_id === m.id);
              const noEntry = !done && Boolean(source?.destination_missing);
              return (
                <div key={m.id} className={`mat-row ${done ? 'is-picked' : ''}`}>
                  <div>
                    <div className="strong"><span className="mono">{m.code}</span> {m.description}</div>
                    <div className={`small ${short ? 'qty-short' : 'muted'}`}>
                      {done
                        ? `${m.consumed_qty > 0 ? 'consumido pela etapa' : `na entrada ${m.staged_location_code ?? ''}`} · separado por ${m.picked_by_name ?? '—'}`
                        : `${m.qty_picked > 0 ? `separado ${fmtQty(m.qty_picked)} de ${fmtQty(m.qty_required)} · ` : ''}estoque ${fmtQty(m.stock)} ${m.unit}${short ? ' — insuficiente' : ''}`}
                    </div>
                    {!done && !started && source && !noEntry && <PickRoute material={m} source={source} />}
                    {noEntry && <div className="small qty-short">{source?.destination_missing}</div>}
                  </div>
                  <div className="mat-qty">{fmtQty(m.qty_required)} {m.unit}</div>
                  <div>
                    {done
                      ? <button type="button" className="btn btn-sm btn-ghost" disabled={started} title={started ? 'A etapa já começou' : 'Devolver ao estoque'} onClick={() => onPick(m, false)}><Icon name="undo" size={14} /> Desfazer</button>
                      : (
                        <span className="row" style={{ gap: 6 }}>
                          <button type="button" className="btn btn-sm" disabled={noEntry || started} onClick={() => onScan(m)} title="Ler o QR da placa de onde o material sai"><Icon name="qr" size={14} /> Ler placa</button>
                          <button type="button" className="btn btn-sm btn-ok" disabled={short || noEntry || started} onClick={() => onPick(m, true)} title="Tira das placas mais antigas"><Icon name="check" size={14} /> Separar</button>
                        </span>
                      )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
