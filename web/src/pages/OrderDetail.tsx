import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { OrderDetail as Order, OrderMaterial, OrderOperation } from '../../../server/domain/orders.ts';
import { api } from '../api.ts';
import { ExportMenu } from '../components/ExportMenu.tsx';
import { Icon, processIcon } from '../components/icons.tsx';
import { ReportDialog, type ReportTarget } from '../components/ReportDialog.tsx';
import {
  attempt, ConfirmDialog, Drawer, Empty, ErrorBox, Field, GateNotice, Loading, Modal, OperatorPicker, PageHeader, PriorityBadge,
  Progress, StatusBadge, useLoad,
} from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty, isLate, ORIGIN_LABEL } from '../format.ts';
import { useResources, WorkstationSelect } from '../resources.tsx';

type Tab = 'etapas' | 'materiais' | 'historico' | 'filhas';

export default function OrderDetail() {
  const { id = '' } = useParams();
  const { data: order, error, loading, setData } = useLoad(() => api.get<Order>(`/orders/${id}`), id);
  const [tab, setTab] = useState<Tab>('etapas');
  const [openStepId, setOpenStepId] = useState<number | null>(null);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [dialog, setDialog] = useState<'editar' | 'cancelar' | null>(null);

  if (!order) return <><ErrorBox error={error} /><Loading show={loading} /></>;

  const closed = order.status === 'CANCELADA' || order.status === 'CONCLUIDA';
  const late = isLate(order.due_date, order.status);
  const openStep = order.operations.find((op) => op.id === openStepId) ?? null;
  const start = async (op: OrderOperation) => {
    const updated = await attempt(() => api.post<Order>(`/operations/${op.id}/start`, {}), `${op.process_name} iniciada`);
    if (updated) setData(updated);
  };
  const report = (op: OrderOperation) => setReporting({
    operationId: op.id, processCode: op.process_code, processName: op.process_name, orderNumber: order.number,
    itemCode: order.item_code, itemDescription: order.item_description, quantity: order.quantity, unit: order.unit,
  });
  const tabs: Array<{ value: Tab; label: string; count?: number }> = [
    { value: 'etapas', label: 'Etapas', count: order.ops_total },
    { value: 'materiais', label: 'Materiais', count: order.materials_total },
    { value: 'historico', label: 'Histórico' },
    ...(order.children.length > 0 ? [{ value: 'filhas' as Tab, label: 'OPs filhas', count: order.children.length }] : []),
  ];

  return (
    <>
      <PageHeader
        back={{ to: '/ordens', label: 'Ordens de produção' }}
        title={<span className="row" style={{ gap: 10 }}>{order.number} <StatusBadge status={order.status} /> <PriorityBadge priority={order.priority} /></span>}
        subtitle={<><span className="mono strong">{order.item_code}</span> — {order.item_description}</>}
        actions={
          <>
            <ExportMenu ids={[order.id]} />
            <Link className="btn" to={`/ordens/${order.id}/imprimir`} target="_blank"><Icon name="printer" size={16} /> Imprimir</Link>
            {order.plates.some((p) => p.status === 'ATIVA') && (
              <a className="btn" href={`/placas/imprimir?codes=${order.plates.filter((p) => p.status === 'ATIVA').map((p) => p.code).join(',')}`} target="_blank" rel="noreferrer"><Icon name="tag" size={16} /> Etiqueta da placa</a>
            )}
            {!closed && <MoreMenu onEdit={() => setDialog('editar')} onCancel={() => setDialog('cancelar')} />}
          </>
        }
      />

      <section className="card">
        <div className="facts">
          <div><div className="fact-label"><Icon name="layers" size={14} /> Quantidade</div><div className="fact-value">{fmtQty(order.quantity)} {order.unit}</div></div>
          <div><div className="fact-label"><Icon name="calendar" size={14} /> Entrega</div><div className={`fact-value ${late ? 'danger' : ''}`}>{fmtDate(order.due_date)}{late && ' · atrasada'}</div></div>
          <div><div className="fact-label"><Icon name="sheet" size={14} /> Origem</div><div className="fact-value">{order.sales_order_id
            ? <Link to={`/pedidos/${order.sales_order_id}`}>{order.sales_order_number}</Link>
            : ORIGIN_LABEL[order.origin] ?? order.origin}{order.customer_name ? <span className="muted"> · {order.customer_name}</span> : null}</div></div>
          <div><div className="fact-label"><Icon name="clock" size={14} /> Emitida</div><div className="fact-value">{fmtDateTime(order.created_at)}</div></div>
          <div><div className="fact-label"><Icon name="check" size={14} /> Progresso</div><div style={{ marginTop: 6 }}><Progress done={order.ops_done} total={order.ops_total} /></div></div>
          {order.storage_location && <div><div className="fact-label"><Icon name="pin" size={14} /> Endereço</div><div className="fact-value mono"><Link to={`/enderecos/${order.storage_location}`}>{order.storage_location}</Link></div></div>}
          {order.plates.length > 0 && (
            <div><div className="fact-label"><Icon name="tag" size={14} /> Placas</div><div className="fact-value">
              {order.plates.map((p) => <div key={p.code} className="small"><Link className="mono" to={`/placas/${p.code}`}>{p.code}</Link> · {fmtQty(p.qty)} em {p.location_code}{p.status !== 'ATIVA' ? ' (encerrada)' : ''}</div>)}
            </div></div>
          )}
        </div>
        <NextAction order={order} onStart={start} onReport={report} onOpen={setOpenStepId} />
        {(order.parent_number || order.notes) && (
          <p className="muted small" style={{ margin: '12px 0 0' }}>
            {order.parent_number && <>OP filha de <Link to={`/ordens/${order.parent_order_id}`}>{order.parent_number}</Link>. </>}
            {order.notes && <>Obs.: {order.notes}</>}
          </p>
        )}
      </section>

      <div className="page-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.value} type="button" role="tab" className={`page-tab ${tab === t.value ? 'active' : ''}`} onClick={() => setTab(t.value)}>
            {t.label}{t.count !== undefined && <span className="tab-count">{t.count}</span>}
          </button>
        ))}
      </div>

      {tab === 'etapas' && (
        <div className="step-list">
          {order.operations.map((op) => <StepRow key={op.id} op={op} order={order} onOpen={() => setOpenStepId(op.id)} onStart={start} onReport={report} />)}
          <p className="muted small" style={{ margin: '6px 2px 0' }}>
            Toque em uma etapa para ver materiais, responsáveis e apontar. A separação acontece em paralelo, por etapa.
          </p>
        </div>
      )}
      {tab === 'materiais' && <MaterialsByStep order={order} />}
      {tab === 'historico' && (
        <section className="card">
          <ul className="feed">
            {order.events.map((e) => (
              <li key={e.id}><span className={`feed-dot t-${e.type}`} /><div><div>{e.message}</div><div className="feed-meta">{fmtDateTime(e.created_at)}</div></div></li>
            ))}
          </ul>
        </section>
      )}
      {tab === 'filhas' && (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
          {order.children.map((c) => (
            <Link key={c.id} to={`/ordens/${c.id}`} className="order-card">
              <div className="order-card-top"><strong>{c.number}</strong><StatusBadge status={c.status} /></div>
              <div className="small"><span className="mono">{c.item_code}</span> {c.item_description} · {fmtQty(c.quantity)} {c.unit}</div>
              <div style={{ marginTop: 8 }}><Progress done={c.ops_done} total={c.ops_total} /></div>
            </Link>
          ))}
        </div>
      )}

      {openStep && (
        <StepDrawer
          op={openStep} order={order} closed={closed}
          onClose={() => setOpenStepId(null)} onUpdated={setData}
          onStart={start} onReport={report}
        />
      )}
      {reporting && <ReportDialog target={reporting} onClose={() => setReporting(null)} onDone={(o) => { setData(o as Order); setReporting(null); }} />}
      {dialog === 'editar' && <EditHeaderModal order={order} onClose={() => setDialog(null)} onSaved={(o) => { setData(o); setDialog(null); }} />}
      {dialog === 'cancelar' && <CancelDialog order={order} onClose={() => setDialog(null)} onDone={(o) => { setData(o); setDialog(null); }} />}
    </>
  );
}

/* ---------- next action callout ---------- */

function NextAction({ order, onStart, onReport, onOpen }: {
  order: Order; onStart: (op: OrderOperation) => void; onReport: (op: OrderOperation) => void; onOpen: (id: number) => void;
}) {
  if (order.status === 'CANCELADA') return <div className="next-action tone-danger"><Icon name="x" /> Esta OP foi cancelada.</div>;
  if (order.status === 'CONCLUIDA') return <div className="next-action tone-ok"><Icon name="check" /> OP concluída{order.storage_location ? ` e armazenada em ${order.storage_location}` : ''}.</div>;
  const next = order.operations.find((op) => op.process_code !== 'SEPARACAO' && op.status !== 'CONCLUIDA');
  if (!next) return null;
  const blocked = next.waiting_for.length > 0 || next.missing_materials.length > 0;
  return (
    <div className={`next-action ${blocked ? 'tone-warn' : 'tone-info'}`}>
      <Icon name={processIcon(next.process_code)} />
      <div className="grow">
        <div className="strong">Próximo passo: {next.process_name}{next.status === 'EM_ANDAMENTO' ? ' (em andamento)' : ''}</div>
        <div className="small">
          {next.missing_materials.length > 0
            ? `Aguardando separação de ${next.missing_materials.join(', ')}`
            : next.status === 'EM_ANDAMENTO' ? 'Quando terminar, aponte a quantidade total.' : `Pronta para iniciar${next.operators.length ? ` · ${next.operators.map((o) => o.name).join(', ')}` : ''}`}
        </div>
      </div>
      {next.missing_materials.length > 0 && <Link className="btn btn-sm" to={`/almoxarifado?op=${order.id}`}><Icon name="package" size={14} /> Separar</Link>}
      {!blocked && next.status === 'PENDENTE' && <button type="button" className="btn btn-sm btn-primary" onClick={() => onStart(next)}><Icon name="play" size={14} /> Iniciar</button>}
      {!blocked && next.status === 'EM_ANDAMENTO' && <button type="button" className="btn btn-sm btn-ok" onClick={() => onReport(next)}><Icon name="check" size={14} /> Apontar</button>}
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpen(next.id)}>Detalhes</button>
    </div>
  );
}

/* ---------- step row & drawer ---------- */

function stepState(op: OrderOperation, order: Order): string {
  if (op.process_code === 'SEPARACAO') return `is-parallel ${op.status === 'CONCLUIDA' ? 'is-done' : op.status === 'EM_ANDAMENTO' ? 'is-active' : ''}`;
  if (op.status === 'CONCLUIDA') return 'is-done';
  if (op.status === 'EM_ANDAMENTO') return 'is-active';
  const next = order.operations.find((o) => o.process_code !== 'SEPARACAO' && o.status !== 'CONCLUIDA');
  return next?.id === op.id ? 'is-next' : '';
}

function StepRow({ op, order, onOpen, onStart, onReport }: {
  op: OrderOperation; order: Order; onOpen: () => void; onStart: (op: OrderOperation) => void; onReport: (op: OrderOperation) => void;
}) {
  const closed = order.status === 'CANCELADA' || order.status === 'CONCLUIDA';
  const ready = op.waiting_for.length === 0 && op.missing_materials.length === 0;
  const isSeparation = op.process_code === 'SEPARACAO';
  const materials = order.materials.filter((m) => m.operation_id === op.id).length;
  return (
    <div className={`step-row ${stepState(op, order)}`} role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <span className="tl-node"><Icon name={op.status === 'CONCLUIDA' ? 'check' : processIcon(op.process_code)} size={18} /></span>
      <div className="step-main">
        <div className="step-name">
          {op.process_name}
          {op.status !== 'PENDENTE' && <StatusBadge status={op.status} />}
          {op.status === 'PENDENTE' && !isSeparation && !closed && <GateNotice compact waitingFor={op.waiting_for} missingMaterials={op.missing_materials} />}
          {isSeparation && <span className="badge no-dot">em paralelo</span>}
          {op.qty_rework_pending > 0 && <span className="badge badge-wait no-dot">{fmtQty(op.qty_rework_pending)} em retrabalho</span>}
        </div>
        <div className="step-meta">
          {isSeparation
            ? `${order.materials_picked} de ${order.materials_total} materiais separados`
            : [op.workstation_name ?? 'sem posto', op.operators.map((o) => o.name).join(', ') || 'sem operador', materials > 0 ? `${materials} material(is)` : null].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div onClick={(e) => e.stopPropagation()}>
        {!closed && !isSeparation && op.status === 'PENDENTE' && ready && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onStart(op)}><Icon name="play" size={14} /> Iniciar</button>
        )}
        {!closed && !isSeparation && op.status === 'EM_ANDAMENTO' && (
          <button type="button" className="btn btn-sm btn-ok" onClick={() => onReport(op)}><Icon name="check" size={14} /> Apontar</button>
        )}
        {op.status === 'CONCLUIDA' && op.finished_at && <span className="muted small nowrap">{fmtDateTime(op.finished_at)}</span>}
      </div>
      <Icon name="chevronRight" className="action-arrow" />
    </div>
  );
}

function StepDrawer({ op, order, closed, onClose, onUpdated, onStart, onReport }: {
  op: OrderOperation; order: Order; closed: boolean;
  onClose: () => void; onUpdated: (o: Order) => void; onStart: (op: OrderOperation) => void; onReport: (op: OrderOperation) => void;
}) {
  const [assigning, setAssigning] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const isSeparation = op.process_code === 'SEPARACAO';
  const materials = isSeparation ? order.materials : order.materials.filter((m) => m.operation_id === op.id);
  const ready = op.waiting_for.length === 0 && op.missing_materials.length === 0;
  const lastDone = [...order.operations].reverse().find((o) => o.process_code !== 'SEPARACAO' && o.status !== 'PENDENTE');
  const canUndo = !isSeparation && op.status !== 'PENDENTE' && order.status !== 'CANCELADA' && lastDone?.id === op.id;
  const pickStep = async () => {
    const updated = await attempt(() => api.post<Order>(`/orders/${order.id}/pick-all`, { operationId: op.id }), 'Material da etapa separado');
    if (updated) onUpdated(updated);
  };

  const footer = closed ? undefined : isSeparation ? (
    <Link className="btn btn-primary" to={`/almoxarifado?op=${order.id}`}><Icon name="package" size={16} /> Abrir no almoxarifado</Link>
  ) : (
    <>
      {canUndo && <button type="button" className="btn" onClick={() => setConfirmUndo(true)}><Icon name="undo" size={16} /> Estornar</button>}
      {op.status === 'PENDENTE' && (
        <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => onStart(op)}><Icon name="play" size={16} /> Iniciar etapa</button>
      )}
      {op.status === 'EM_ANDAMENTO' && (
        <button type="button" className="btn btn-ok" onClick={() => onReport(op)}><Icon name="check" size={16} /> Apontar {fmtQty(order.quantity)} {order.unit}</button>
      )}
    </>
  );

  return (
    <Drawer
      title={<span className="row" style={{ gap: 8 }}><Icon name={processIcon(op.process_code)} /> {op.process_name} <StatusBadge status={op.status} /></span>}
      subtitle={`${order.number} · etapa ${op.seq}`}
      onClose={onClose}
      footer={footer}
    >
      {!isSeparation && op.status === 'PENDENTE' && !closed && (
        ready
          ? <div className="gate ok"><Icon name="check" size={18} /><div><strong>Liberada</strong>Etapas anteriores concluídas e material separado.</div></div>
          : <GateNotice waitingFor={op.waiting_for} missingMaterials={op.missing_materials} />
      )}
      {isSeparation && (
        <div className="gate ok" style={{ background: 'var(--purple-soft)', color: 'var(--purple)' }}>
          <Icon name="package" size={18} />
          <div><strong>Separação em paralelo</strong>O almoxarifado separa o material de cada etapa antes dela começar. Conclui sozinha quando tudo estiver separado.</div>
        </div>
      )}

      <section className="drawer-section">
        <h3><Icon name="users" size={14} /> Responsáveis</h3>
        <dl className="kv">
          <dt>Posto / máquina</dt><dd>{op.workstation_name ?? <span className="muted">não definido</span>}</dd>
          <dt>Operador(es)</dt><dd>{op.operators.map((o) => `${o.name} (${o.registration})`).join(', ') || <span className="muted">ninguém</span>}</dd>
          {op.std_minutes ? <><dt>Tempo padrão</dt><dd>{op.std_minutes} min/un</dd></> : null}
          {op.started_at && <><dt>Início</dt><dd>{fmtDateTime(op.started_at)}</dd></>}
          {op.finished_at && <><dt>Fim</dt><dd>{fmtDateTime(op.finished_at)}</dd></>}
        </dl>
        {!closed && op.status !== 'CONCLUIDA' && (
          <button type="button" className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => setAssigning(true)}><Icon name="pencil" size={14} /> Alterar responsáveis</button>
        )}
      </section>

      {op.instructions && (
        <section className="drawer-section">
          <h3><Icon name="alert" size={14} /> Instruções</h3>
          <p style={{ margin: 0 }}>{op.instructions}</p>
        </section>
      )}

      <section className="drawer-section">
        <h3><Icon name="package" size={14} /> {isSeparation ? 'Todos os materiais da OP' : 'Material consumido nesta etapa'}</h3>
        {materials.length === 0 ? <div className="muted small">Esta etapa não consome material.</div> : (
          <div className="stack" style={{ gap: 6 }}>
            {materials.map((m) => <MaterialLine key={m.id} m={m} showStep={isSeparation} />)}
          </div>
        )}
        {!closed && !isSeparation && op.missing_materials.length > 0 && (
          <button type="button" className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => void pickStep()}><Icon name="package" size={14} /> Separar material desta etapa</button>
        )}
      </section>

      {assigning && <AssignModal op={op} onClose={() => setAssigning(false)} onSaved={(o) => { onUpdated(o); setAssigning(false); }} />}
      {confirmUndo && (
        <ConfirmDialog title={`Estornar ${op.process_name}?`} confirmLabel="Estornar etapa" tone="danger" onClose={() => setConfirmUndo(false)}
          onConfirm={async () => {
            const updated = await attempt(() => api.post<Order>(`/operations/${op.id}/reopen`, {}), 'Etapa estornada');
            if (updated) onUpdated(updated);
            setConfirmUndo(false);
          }}>
          <p style={{ margin: 0 }}>A etapa volta para pendente e o apontamento é desfeito. Só a última etapa apontada pode ser estornada.</p>
        </ConfirmDialog>
      )}
    </Drawer>
  );
}

function MaterialLine({ m, showStep }: { m: OrderMaterial; showStep?: boolean }) {
  const done = m.qty_picked >= m.qty_required;
  return (
    <div className="route-mat" style={done ? { background: 'var(--ok-soft)', borderColor: 'transparent' } : undefined}>
      <Icon name={done ? 'check' : 'package'} size={16} />
      <span className="grow"><span className="mono strong">{m.code}</span> {m.description}{showStep && m.operation_name && <span className="muted small"> · {m.operation_name}</span>}</span>
      <span className="nowrap strong">{fmtQty(m.qty_required)} {m.unit}</span>
    </div>
  );
}

function AssignModal({ op, onClose, onSaved }: { op: OrderOperation; onClose: () => void; onSaved: (o: Order) => void }) {
  const res = useResources();
  const [workstationId, setWorkstationId] = useState<number | null>(op.workstation_id);
  const [operatorIds, setOperatorIds] = useState<number[]>(op.operators.map((o) => o.id));
  const save = async () => {
    const updated = await attempt(() => api.put<Order>(`/operations/${op.id}/assignment`, { workstationId, operatorIds }), 'Responsáveis atualizados');
    if (updated) onSaved(updated);
  };
  return (
    <Modal title={`Responsáveis — ${op.process_name}`} onClose={onClose}>
      <Field label="Posto / máquina">
        <WorkstationSelect workstations={res.workstations} processId={op.process_id} value={workstationId} onChange={setWorkstationId} />
      </Field>
      <Field label="Operador(es)" hint="Novos operadores recebem a etapa no fim da fila deles.">
        <OperatorPicker operators={res.operators} value={operatorIds} onChange={setOperatorIds} placeholder="Escolher operadores" />
      </Field>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}

/* ---------- materials tab ---------- */

function MaterialsByStep({ order }: { order: Order }) {
  if (order.materials.length === 0) return <Empty icon="package">Esta OP não consome material.</Empty>;
  const groups = order.operations
    .map((op) => ({ op, materials: order.materials.filter((m) => m.operation_id === op.id) }))
    .filter((g) => g.materials.length > 0);
  return (
    <>
      {groups.map(({ op, materials }) => (
        <div key={op.id} className="mat-group">
          <div className="mat-group-head">
            <Icon name={processIcon(op.process_code)} />
            <strong className="grow">{op.process_name}</strong>
            <StatusBadge status={op.status} />
          </div>
          {materials.map((m) => (
            <div key={m.id} className={`mat-row ${m.qty_picked >= m.qty_required ? 'is-picked' : ''}`}>
              <div>
                <div className="strong"><span className="mono">{m.code}</span> {m.description}</div>
                <div className="small muted">{fmtQty(m.qty_per_unit)} {m.unit} por unidade{m.picked_by_name && ` · separado por ${m.picked_by_name} em ${fmtDateTime(m.picked_at)}`}</div>
              </div>
              <div className="mat-qty">{fmtQty(m.qty_required)} {m.unit}</div>
              <div>{m.qty_picked >= m.qty_required ? <span className="badge badge-concluida">separado</span> : <span className="badge badge-pendente">a separar</span>}</div>
            </div>
          ))}
        </div>
      ))}
      {order.materials_picked < order.materials_total && order.status !== 'CANCELADA' && (
        <Link className="btn" style={{ marginTop: 14 }} to={`/almoxarifado?op=${order.id}`}><Icon name="package" size={16} /> Separar no almoxarifado</Link>
      )}
    </>
  );
}

/* ---------- header actions ---------- */

function MoreMenu({ onEdit, onCancel }: { onEdit: () => void; onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button type="button" className="btn" aria-label="Mais ações" onClick={() => setOpen((v) => !v)}><Icon name="more" size={18} /></button>
      {open && (
        <div className="menu-panel" role="menu" style={{ minWidth: 220 }}>
          <button type="button" className="menu-item" onClick={() => { setOpen(false); onEdit(); }}><Icon name="pencil" className="menu-icon" /><span><strong>Editar dados</strong><small>Entrega, prioridade, observações</small></span></button>
          <button type="button" className="menu-item" onClick={() => { setOpen(false); onCancel(); }}><Icon name="x" className="menu-icon" /><span><strong style={{ color: 'var(--danger)' }}>Cancelar OP</strong><small>Devolve o material separado</small></span></button>
        </div>
      )}
    </div>
  );
}

function CancelDialog({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: (o: Order) => void }) {
  const [reason, setReason] = useState('');
  return (
    <ConfirmDialog title={`Cancelar ${order.number}?`} confirmLabel="Cancelar OP" tone="danger" onClose={onClose}
      onConfirm={async () => {
        const updated = await attempt(() => api.post<Order>(`/orders/${order.id}/cancel`, { reason: reason.trim() || null }), 'Ordem cancelada');
        if (updated) onDone(updated);
      }}>
      <p style={{ margin: 0 }}>As OPs filhas em aberto também serão canceladas e o material já separado volta para o estoque.</p>
      <Field label="Motivo (opcional)"><input autoFocus className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </ConfirmDialog>
  );
}

function EditHeaderModal({ order, onClose, onSaved }: { order: Order; onClose: () => void; onSaved: (o: Order) => void }) {
  const [dueDate, setDueDate] = useState(order.due_date ?? '');
  const [priority, setPriority] = useState(order.priority);
  const [notes, setNotes] = useState(order.notes ?? '');
  const save = async () => {
    const updated = await attempt(() => api.patch<Order>(`/orders/${order.id}`, { dueDate: dueDate || null, priority, notes: notes.trim() || null }), 'OP atualizada');
    if (updated) onSaved(updated);
  };
  return (
    <Modal title={`Editar ${order.number}`} onClose={onClose}>
      <div className="form-grid">
        <Field label="Entrega"><input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
        <Field label="Prioridade">
          <select className="input" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
            <option value={1}>Alta</option><option value={2}>Normal</option><option value={3}>Baixa</option>
          </select>
        </Field>
      </div>
      <Field label="Observações"><textarea className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}
