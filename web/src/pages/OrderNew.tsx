import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Item } from '../../../server/domain/items.ts';
import type { OrderDetail, OrderPreview, PlannedMaterial } from '../../../server/domain/orders.ts';
import { api, qs } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { attempt, Empty, ErrorBox, Field, ItemSearch, OperatorPicker, PageHeader, Stepper, TypeTag, useLoad } from '../components/ui.tsx';
import { PRIORITY_LABEL, daysFromToday, fmtDate, fmtQty } from '../format.ts';
import { useResources, WorkstationSelect } from '../resources.tsx';

interface Assignment {
  workstationId: number | null;
  operatorIds: number[];
}

const MANUFACTURED = ['ACABADO', 'FABRICADO'];
const STEPS = ['Produto', 'Materiais', 'Responsáveis', 'Revisar e emitir'];

export default function OrderNew() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const res = useResources();
  const [step, setStep] = useState(0);
  const [item, setItem] = useState<Item | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [dueDate, setDueDate] = useState(daysFromToday(7));
  const [priority, setPriority] = useState(2);
  const [notes, setNotes] = useState('');
  const [generateChildren, setGenerateChildren] = useState(true);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [saving, setSaving] = useState(false);

  const preselected = params.get('item');
  useEffect(() => {
    if (preselected) api.get<Item>(`/items/${preselected}`).then(setItem).catch(() => undefined);
  }, [preselected]);

  const qty = Number(quantity.replace(',', '.'));
  const validQty = Number.isFinite(qty) && qty > 0;
  const previewKey = item && validQty ? `${item.id}-${qty}-${generateChildren}` : '';
  const preview = useLoad<OrderPreview | null>(
    () => (item && validQty
      ? api.get<OrderPreview>(`/items/${item.id}/order-preview${qs({ quantity: qty, generateChildren: generateChildren ? '1' : '0' })}`)
      : Promise.resolve(null)),
    previewKey,
  );
  const ops = preview.data?.operations ?? [];
  const opsKey = ops.map((o) => `${o.process_id}:${o.workstation_id}`).join('|');
  useEffect(() => {
    setAssignments(ops.map((op) => ({ workstationId: op.workstation_id, operatorIds: [] })));
    // reset only when the planned operations change
  }, [opsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (index: number, patch: Partial<Assignment>) => setAssignments((list) => list.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  const canContinue = step === 0 ? !!item && validQty && !!preview.data : true;

  const submit = async () => {
    if (!item || !validQty) return;
    setSaving(true);
    const order = await attempt(() => api.post<OrderDetail>('/orders', {
      itemId: item.id, quantity: qty, dueDate: dueDate || null, priority, notes: notes.trim() || null, generateChildren, operations: assignments,
    }), 'Ordem de produção emitida');
    setSaving(false);
    if (order) navigate(`/ordens/${order.id}`);
  };

  return (
    <>
      <PageHeader back={{ to: '/ordens', label: 'Ordens de produção' }} title="Nova ordem de produção" subtitle="Siga os passos: o consumo e as etapas vêm do roteiro do item." />
      <Stepper steps={STEPS} current={step} onSelect={setStep} />
      <ErrorBox error={res.error ?? preview.error} />

      {step === 0 && (
        <section className="card wizard-card">
          <h2>Qual produto vai ser fabricado?</h2>
          {item ? (
            <div className="picked-item">
              <span className="kpi-icon" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}><Icon name="layers" size={20} /></span>
              <div className="grow"><div className="strong"><span className="mono">{item.code}</span> {item.description}</div><TypeTag type={item.type} /></div>
              <button type="button" className="btn btn-sm" onClick={() => setItem(null)}>Trocar</button>
            </div>
          ) : (
            <ItemSearch autoFocus types={MANUFACTURED} onSelect={setItem} placeholder="Digite o código ou o nome (ex.: 000394)" />
          )}
          <div className="form-grid" style={{ marginTop: 18 }}>
            <Field label={`Quantidade${item ? ` (${item.unit})` : ''}`}>
              <input className="input input-lg" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </Field>
            <Field label="Entrega"><input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
            <Field label="Prioridade">
              <div className="segmented">
                {[1, 2, 3].map((p) => (
                  <button key={p} type="button" className={priority === p ? 'active' : ''} onClick={() => setPriority(p)}>{PRIORITY_LABEL[p]}</button>
                ))}
              </div>
            </Field>
          </div>
          <div style={{ marginTop: 14 }}>
            <Field label="Observações (opcional)"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Pedido, cliente…" /></Field>
          </div>
          <label className="check" style={{ marginTop: 14 }}>
            <input type="checkbox" checked={generateChildren} onChange={(e) => setGenerateChildren(e.target.checked)} />
            Gerar OPs filhas para componentes fabricados internamente
          </label>
        </section>
      )}

      {step === 1 && preview.data && <MaterialsStep preview={preview.data} quantity={qty} />}

      {step === 2 && (
        <section className="card wizard-card">
          <h2>Quem faz cada etapa?</h2>
          <p className="muted" style={{ marginTop: 4 }}>A etapa entra no fim da fila de cada pessoa escolhida. Dá para deixar em branco e atribuir depois.</p>
          <div className="assign-list">
            {ops.map((op, index) => (
              <div key={`${op.process_id}-${index}`} className="assign-row">
                <span className="route-seq"><Icon name={processIcon(op.process_code)} size={18} /></span>
                <div className="assign-name"><strong>{op.process_name}</strong><div className="small muted">etapa {(index + 1) * 10}{op.process_code === 'SEPARACAO' ? ' · em paralelo' : ''}</div></div>
                <WorkstationSelect workstations={res.workstations} processId={op.process_id} value={assignments[index]?.workstationId ?? null}
                  onChange={(workstationId) => update(index, { workstationId })} />
                <OperatorPicker operators={res.operators} value={assignments[index]?.operatorIds ?? []}
                  onChange={(operatorIds) => update(index, { operatorIds })} placeholder="Escolher operador" />
              </div>
            ))}
          </div>
        </section>
      )}

      {step === 3 && preview.data && item && (
        <section className="card wizard-card">
          <h2>Confira e emita</h2>
          <div className="review-grid">
            <div><div className="fact-label">Produto</div><div className="fact-value"><span className="mono">{item.code}</span> {item.description}</div></div>
            <div><div className="fact-label">Quantidade</div><div className="fact-value">{fmtQty(qty)} {item.unit}</div></div>
            <div><div className="fact-label">Entrega</div><div className="fact-value">{fmtDate(dueDate)}</div></div>
            <div><div className="fact-label">Prioridade</div><div className="fact-value">{PRIORITY_LABEL[priority]}</div></div>
          </div>
          <div className="section-title" style={{ marginTop: 18 }}><Icon name="routing" size={14} /> Etapas</div>
          <div className="stack" style={{ gap: 6 }}>
            {ops.map((op, index) => {
              const a = assignments[index];
              const station = res.workstations.find((w) => w.id === a?.workstationId)?.name;
              const people = res.operators.filter((o) => a?.operatorIds.includes(o.id)).map((o) => o.name).join(', ');
              return (
                <div key={`${op.process_id}-${index}`} className="route-mat">
                  <Icon name={processIcon(op.process_code)} size={16} />
                  <span className="grow strong">{op.process_name}</span>
                  <span className="muted small">{station ?? 'sem posto'} · {people || <span className="qty-short">sem operador</span>}</span>
                </div>
              );
            })}
          </div>
          {preview.data.children.length > 0 && (
            <p className="muted small" style={{ marginTop: 14 }}>
              Também serão emitidas {preview.data.children.length} OP(s) filha(s): {preview.data.children.map((c) => `${c.item.code} (${fmtQty(c.quantity)} ${c.item.unit})`).join(', ')}.
            </p>
          )}
        </section>
      )}

      <div className="wizard-foot">
        <button type="button" className="btn" disabled={step === 0} onClick={() => setStep((s) => s - 1)}><Icon name="arrowLeft" size={16} /> Voltar</button>
        {step < STEPS.length - 1
          ? <button type="button" className="btn btn-primary" disabled={!canContinue} onClick={() => setStep((s) => s + 1)}>Continuar <Icon name="chevronRight" size={16} /></button>
          : <button type="button" className="btn btn-primary btn-lg" disabled={saving} onClick={() => void submit()}><Icon name="check" size={18} /> {saving ? 'Emitindo…' : 'Emitir ordem de produção'}</button>}
      </div>
    </>
  );
}

/** Materials of the order grouped by the step where they are consumed. */
function MaterialsStep({ preview, quantity }: { preview: OrderPreview; quantity: number }) {
  if (preview.materials.length === 0) return <section className="card"><Empty icon="package">Este item não tem estrutura de materiais.</Empty></section>;
  const firstStep = preview.operations.find((o) => o.process_code !== 'SEPARACAO')?.process_name ?? '1ª etapa';
  const groups = new Map<string, PlannedMaterial[]>();
  preview.materials.forEach((m) => {
    const key = m.step_process_name ?? firstStep;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  });
  const shortages = preview.materials.filter((m) => m.shortage > 0);
  return (
    <section className="card wizard-card">
      <div className="card-head">
        <h2>Material que a OP vai consumir</h2>
        <span className="muted small">quantidade por unidade × {fmtQty(quantity)}</span>
      </div>
      {shortages.length > 0 && <div className="warn-box"><Icon name="alert" size={16} /> Estoque insuficiente hoje para: {shortages.map((m) => `${m.code} (falta ${fmtQty(m.shortage)} ${m.unit})`).join(', ')}. A OP pode ser emitida, mas a etapa só começa depois que o material for separado.</div>}
      {[...groups.entries()].map(([stepName, materials]) => {
        const code = preview.operations.find((o) => o.process_name === stepName)?.process_code ?? '';
        return (
          <div key={stepName} className="mat-group">
            <div className="mat-group-head"><Icon name={processIcon(code)} /><strong>Consumido em {stepName}</strong></div>
            {materials.map((m) => (
              <div key={m.item_id} className="mat-row">
                <div>
                  <div className="strong"><span className="mono">{m.code}</span> {m.description}</div>
                  <div className="small muted">{fmtQty(m.qty_per_unit)} {m.unit} por unidade · estoque {fmtQty(m.stock)}</div>
                </div>
                <div className="mat-qty">{fmtQty(m.qty_required)} {m.unit}</div>
                <div>{m.shortage > 0 ? <span className="badge badge-cancelada">falta {fmtQty(m.shortage)}</span> : <span className="badge badge-concluida">disponível</span>}</div>
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}
