import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { OrderDetail, OrderMaterial, OrderRow } from '../../../server/domain/orders.ts';
import { api, qs } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { attempt, Avatar, Empty, ErrorBox, Field, OperatorPicker, PageHeader, PriorityBadge, Progress, StatusBadge, useLoad } from '../components/ui.tsx';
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
  const operatorId = picker[0] ?? null;
  const me = res.operators.find((o) => o.id === operatorId);

  const apply = (updated: OrderDetail | undefined) => {
    if (!updated) return;
    order.setData(updated);
    list.reload();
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
      <PageHeader title="Almoxarifado" subtitle="Separe o material de cada etapa antes dela começar. A separação é sempre da quantidade total." />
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
              <StepGroups order={order.data} onPick={pick} onPickStep={pickStep} />
            </>
          )}
        </section>
      </div>
    </>
  );
}

/** Materials grouped by the step that consumes them, in routing order. */
function StepGroups({ order, onPick, onPickStep }: {
  order: OrderDetail;
  onPick: (m: OrderMaterial, picked: boolean) => void;
  onPickStep: (operationId: number) => void;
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
              const short = !done && m.stock < m.qty_required;
              return (
                <div key={m.id} className={`mat-row ${done ? 'is-picked' : ''}`}>
                  <div>
                    <div className="strong"><span className="mono">{m.code}</span> {m.description}</div>
                    <div className={`small ${short ? 'qty-short' : 'muted'}`}>
                      {done ? `separado por ${m.picked_by_name ?? '—'}` : `estoque ${fmtQty(m.stock)} ${m.unit}${short ? ' — insuficiente' : ''}`}
                    </div>
                  </div>
                  <div className="mat-qty">{fmtQty(m.qty_required)} {m.unit}</div>
                  <div>
                    {done
                      ? <button type="button" className="btn btn-sm btn-ghost" disabled={started} title={started ? 'A etapa já começou' : 'Devolver ao estoque'} onClick={() => onPick(m, false)}><Icon name="undo" size={14} /> Desfazer</button>
                      : <button type="button" className="btn btn-sm btn-ok" disabled={short} onClick={() => onPick(m, true)}><Icon name="check" size={14} /> Separar</button>}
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
