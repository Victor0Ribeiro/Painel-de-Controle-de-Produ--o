import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { BomLine, ExplosionNode, Finish, Item, ItemDetail } from '../../../server/domain/items.ts';
import { FinishFields, MANUFACTURED_TYPES } from '../components/FinishFields.tsx';
import { FINISH_LABEL } from '../format.ts';
import ItemDrawings from './ItemDrawings.tsx';
import type { Process } from '../../../server/domain/resources.ts';
import { api, qs } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { attempt, ConfirmDialog, Empty, ErrorBox, Field, ItemSearch, Loading, Modal, PageHeader, TypeTag, useLoad } from '../components/ui.tsx';
import { ITEM_TYPE_LABEL, fmtQty } from '../format.ts';
import { useResources, WorkstationSelect, type Resources } from '../resources.tsx';

interface Mat { key: number; componentItemId: number; code: string; description: string; unit: string; type: string; qty: number; notes: string }
interface Step { key: number; processId: number; workstationId: number | null; stdMinutes: number | null; instructions: string; materials: Mat[] }
type Tab = 'roteiro' | 'dados' | 'desenhos' | 'arvore' | 'uso';

const MANUFACTURED = ['ACABADO', 'FABRICADO'];
const UNASSIGNED = -1;
let keySeq = 0;
const nextKey = () => ++keySeq;

const toMat = (b: BomLine): Mat => ({
  key: nextKey(), componentItemId: b.component_item_id, code: b.code, description: b.description, unit: b.unit, type: b.type,
  qty: b.qty_per_unit, notes: b.notes ?? '',
});

function fromItem(item: ItemDetail): { steps: Step[]; unassigned: Mat[] } {
  const steps = item.routing.map((r): Step => ({
    key: nextKey(), processId: r.process_id, workstationId: r.workstation_id, stdMinutes: r.std_minutes, instructions: r.instructions ?? '',
    materials: item.bom.filter((b) => b.routing_step_id === r.id).map(toMat),
  }));
  return { steps, unassigned: item.bom.filter((b) => b.routing_step_id === null).map(toMat) };
}

function move<T>(list: T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const copy = [...list];
  [copy[index], copy[target]] = [copy[target] as T, copy[index] as T];
  return copy;
}

export default function ItemEdit() {
  const { id = '' } = useParams();
  const { data: item, error, loading, setData } = useLoad(() => api.get<ItemDetail>(`/items/${id}`), id);
  const res = useResources();
  const [tab, setTab] = useState<Tab>('roteiro');
  const [steps, setSteps] = useState<Step[]>([]);
  const [unassigned, setUnassigned] = useState<Mat[]>([]);
  const [dirty, setDirty] = useState(false);
  const [stepModal, setStepModal] = useState<{ index: number | null } | null>(null);
  const [matModal, setMatModal] = useState<{ stepKey: number; mat: Mat | null } | null>(null);
  const [removeStep, setRemoveStep] = useState<number | null>(null);

  const reset = (detail: ItemDetail) => {
    const state = fromItem(detail);
    setSteps(state.steps);
    setUnassigned(state.unassigned);
    setDirty(false);
  };
  useEffect(() => { if (item) reset(item); }, [item]);
  useEffect(() => { if (item && !MANUFACTURED.includes(item.type)) setTab('dados'); }, [item]);

  if (!item) return <><ErrorBox error={error} /><Loading show={loading} /></>;
  const manufactured = MANUFACTURED.includes(item.type);

  const editSteps = (next: Step[]) => { setSteps(next); setDirty(true); };
  const allMaterials = [...steps.flatMap((s) => s.materials), ...unassigned];

  const saveMaterial = (mat: Mat, targetStepKey: number) => {
    const without = (list: Mat[]) => list.filter((m) => m.key !== mat.key);
    const nextSteps = steps.map((s) => ({ ...s, materials: s.key === targetStepKey ? [...without(s.materials), mat] : without(s.materials) }));
    setSteps(nextSteps);
    setUnassigned(targetStepKey === UNASSIGNED ? [...without(unassigned), mat] : without(unassigned));
    setDirty(true);
    setMatModal(null);
  };
  const deleteMaterial = (mat: Mat) => {
    setSteps(steps.map((s) => ({ ...s, materials: s.materials.filter((m) => m.key !== mat.key) })));
    setUnassigned(unassigned.filter((m) => m.key !== mat.key));
    setDirty(true);
  };
  const save = async () => {
    const line = (m: Mat) => ({ componentItemId: m.componentItemId, qtyPerUnit: m.qty, notes: m.notes.trim() || null });
    const updated = await attempt(() => api.put<ItemDetail>(`/items/${item.id}/process`, {
      steps: steps.map((s) => ({
        processId: s.processId, workstationId: s.workstationId, stdMinutes: s.stdMinutes, instructions: s.instructions.trim() || null,
        materials: s.materials.map(line),
      })),
      unassigned: unassigned.map(line),
    }), 'Roteiro e materiais salvos');
    if (updated) setData(updated);
  };

  const tabs: Array<{ value: Tab; label: string }> = manufactured
    ? [{ value: 'roteiro', label: 'Roteiro e materiais' }, { value: 'dados', label: 'Dados do item' }, { value: 'desenhos', label: 'Desenhos' }, { value: 'arvore', label: 'Árvore completa' }, { value: 'uso', label: 'Onde é usado' }]
    : [{ value: 'dados', label: 'Dados do item' }, { value: 'desenhos', label: 'Desenhos' }, { value: 'uso', label: 'Onde é usado' }];
  const finishLabel = item.finish && item.finish !== 'SEM'
    ? `${FINISH_LABEL[item.finish]}${item.paint_code ? ` ${item.paint_code} — ${item.paint_description ?? ''}` : ''}`
    : null;

  return (
    <>
      <PageHeader
        back={{ to: '/roteiros', label: 'Roteiros de item' }}
        title={<span><span className="mono">{item.code}</span> — {item.description}</span>}
        subtitle={<span className="row" style={{ gap: 8 }}><TypeTag type={item.type} /> estoque {fmtQty(item.stock)} {item.unit}{finishLabel && <> · {finishLabel}</>}</span>}
        actions={manufactured && <Link className="btn btn-primary" to={`/ordens/nova?item=${item.id}`}><Icon name="plus" size={16} /> Gerar OP</Link>}
      />
      <div className="page-tabs">
        {tabs.map((t) => <button key={t.value} type="button" className={`page-tab ${tab === t.value ? 'active' : ''}`} onClick={() => setTab(t.value)}>{t.label}</button>)}
      </div>

      {tab === 'roteiro' && (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            A ordem dos cartões é a ordem de fabricação. Dentro de cada etapa ficam os materiais consumidos nela: a etapa só pode ser apontada depois que esse material for separado.
            Separação (início) e endereçamento (fim) entram automaticamente na OP.
          </p>
          {steps.length === 0 && <div className="card"><Empty icon="routing">Nenhuma etapa ainda. Comece adicionando a primeira.</Empty></div>}
          {steps.map((s, index) => {
            const process = res.processes.find((p) => p.id === s.processId);
            const station = res.workstations.find((w) => w.id === s.workstationId)?.name;
            return (
              <div key={s.key} className="route-card">
                <div className="route-head">
                  <span className="route-seq"><Icon name={processIcon(process?.code ?? '')} size={18} /></span>
                  <div className="grow">
                    <div className="strong">{(index + 1) * 10} · {process?.name ?? '—'}</div>
                    <div className="small muted">{[station ?? 'sem posto padrão', s.stdMinutes ? `${s.stdMinutes} min/un` : null, s.instructions || null].filter(Boolean).join(' · ')}</div>
                  </div>
                  <button type="button" className="btn-icon" title="Subir" disabled={index === 0} onClick={() => editSteps(move(steps, index, -1))}><Icon name="arrowUp" size={16} /></button>
                  <button type="button" className="btn-icon" title="Descer" disabled={index === steps.length - 1} onClick={() => editSteps(move(steps, index, 1))}><Icon name="arrowDown" size={16} /></button>
                  <button type="button" className="btn-icon" title="Editar etapa" onClick={() => setStepModal({ index })}><Icon name="pencil" size={16} /></button>
                  <button type="button" className="btn-icon btn-danger" title="Remover etapa" onClick={() => setRemoveStep(index)}><Icon name="trash" size={16} /></button>
                </div>
                <div className="route-body">
                  {s.materials.length === 0 && <div className="route-empty">Não consome material.</div>}
                  {s.materials.map((m) => <MatLine key={m.key} m={m} unit={item.unit} onEdit={() => setMatModal({ stepKey: s.key, mat: m })} onDelete={() => deleteMaterial(m)} />)}
                  <div><button type="button" className="btn btn-sm btn-ghost" onClick={() => setMatModal({ stepKey: s.key, mat: null })}><Icon name="plus" size={14} /> Material nesta etapa</button></div>
                </div>
              </div>
            );
          })}
          {unassigned.length > 0 && (
            <div className="route-card" style={{ borderStyle: 'dashed' }}>
              <div className="route-head">
                <span className="route-seq" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}><Icon name="alert" size={18} /></span>
                <div className="grow"><div className="strong">Materiais sem etapa</div><div className="small muted">Serão consumidos na primeira etapa de produção. Edite para escolher a etapa.</div></div>
              </div>
              <div className="route-body">
                {unassigned.map((m) => <MatLine key={m.key} m={m} unit={item.unit} onEdit={() => setMatModal({ stepKey: UNASSIGNED, mat: m })} onDelete={() => deleteMaterial(m)} />)}
              </div>
            </div>
          )}
          <button type="button" className="btn add-step" onClick={() => setStepModal({ index: null })}><Icon name="plus" size={16} /> Adicionar etapa</button>

          {dirty && (
            <div className="save-bar">
              <Icon name="alert" size={18} />
              <span className="grow">Você tem alterações não salvas no roteiro.</span>
              <button type="button" className="btn btn-ghost" style={{ color: '#fff' }} onClick={() => reset(item)}>Descartar</button>
              <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar alterações</button>
            </div>
          )}
        </>
      )}

      {tab === 'dados' && <ItemDataForm item={item} onSaved={setData} />}
      {tab === 'desenhos' && <ItemDrawings item={item} processes={res.processes} />}
      {tab === 'arvore' && <TreeTab itemId={item.id} unit={item.unit} />}
      {tab === 'uso' && (
        <section className="card">
          {item.used_in.length === 0 ? <Empty>Este item não é usado na estrutura de outros itens.</Empty> : (
            <div className="chips">
              {item.used_in.map((p) => <Link key={p.id} className="chip" to={`/roteiros/${p.id}`}><Icon name="layers" size={14} /> {p.code} · {fmtQty(p.qty_per_unit)} {item.unit}/un</Link>)}
            </div>
          )}
        </section>
      )}

      {stepModal && (
        <StepModal
          res={res}
          step={stepModal.index === null ? null : steps[stepModal.index] ?? null}
          onClose={() => setStepModal(null)}
          onSave={(data) => {
            if (stepModal.index === null) editSteps([...steps, { key: nextKey(), materials: [], ...data }]);
            else editSteps(steps.map((s, i) => (i === stepModal.index ? { ...s, ...data } : s)));
            setStepModal(null);
          }}
        />
      )}
      {matModal && (
        <MaterialModal
          parentId={item.id}
          steps={steps}
          processes={res.processes}
          initialStepKey={matModal.stepKey}
          mat={matModal.mat}
          taken={allMaterials.filter((m) => m.key !== matModal.mat?.key).map((m) => m.componentItemId)}
          onClose={() => setMatModal(null)}
          onSave={saveMaterial}
        />
      )}
      {removeStep !== null && (
        <ConfirmDialog title="Remover etapa?" confirmLabel="Remover" tone="danger" onClose={() => setRemoveStep(null)}
          onConfirm={() => {
            const removed = steps[removeStep];
            if (removed && removed.materials.length > 0) setUnassigned([...unassigned, ...removed.materials]);
            editSteps(steps.filter((_, i) => i !== removeStep));
            setRemoveStep(null);
          }}>
          <p style={{ margin: 0 }}>Os materiais desta etapa vão para “Materiais sem etapa”, para você realocar.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function MatLine({ m, unit, onEdit, onDelete }: { m: Mat; unit: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="route-mat">
      <Icon name="package" size={16} />
      <span className="grow">
        {MANUFACTURED.includes(m.type) ? <Link to={`/roteiros/${m.componentItemId}`} className="mono strong">{m.code}</Link> : <span className="mono strong">{m.code}</span>}
        {' '}{m.description}{MANUFACTURED.includes(m.type) && <span className="tag type-fabricado" style={{ marginLeft: 6 }}>fabricado</span>}
        {m.notes && <span className="muted small"> · {m.notes}</span>}
      </span>
      <span className="nowrap strong">{fmtQty(m.qty)} {m.unit}<span className="muted small">/{unit}</span></span>
      <button type="button" className="btn-icon" title="Editar" onClick={onEdit}><Icon name="pencil" size={14} /></button>
      <button type="button" className="btn-icon btn-danger" title="Remover" onClick={onDelete}><Icon name="trash" size={14} /></button>
    </div>
  );
}

function StepModal({ res, step, onClose, onSave }: {
  res: Resources;
  step: Step | null;
  onClose: () => void;
  onSave: (data: Omit<Step, 'key' | 'materials'>) => void;
}) {
  const routable = res.processes.filter((p) => p.code !== 'SEPARACAO' && p.code !== 'ENDERECAMENTO');
  const [processId, setProcessId] = useState<number | null>(step?.processId ?? null);
  const [workstationId, setWorkstationId] = useState<number | null>(step?.workstationId ?? null);
  const [stdMinutes, setStdMinutes] = useState(step?.stdMinutes == null ? '' : String(step.stdMinutes));
  const [instructions, setInstructions] = useState(step?.instructions ?? '');
  const choose = (p: Process) => {
    setProcessId(p.id);
    if (!step) setWorkstationId(res.workstations.find((w) => w.process_id === p.id)?.id ?? null);
  };
  const minutes = stdMinutes.trim() ? Number(stdMinutes.replace(',', '.')) : null;
  return (
    <Modal title={step ? 'Editar etapa' : 'Nova etapa'} onClose={onClose} wide>
      <Field label="Processo">
        <div className="process-grid">
          {routable.map((p) => (
            <button key={p.id} type="button" className={`process-option ${processId === p.id ? 'active' : ''}`} onClick={() => choose(p)}>
              <Icon name={processIcon(p.code)} size={20} /><span>{p.name}</span>
            </button>
          ))}
        </div>
      </Field>
      <div className="form-grid">
        <Field label="Posto / máquina padrão"><WorkstationSelect workstations={res.workstations} processId={processId} value={workstationId} onChange={setWorkstationId} /></Field>
        <Field label="Tempo padrão (min por unidade)"><input className="input" inputMode="decimal" value={stdMinutes} onChange={(e) => setStdMinutes(e.target.value)} placeholder="opcional" /></Field>
      </div>
      <Field label="Instrução para o operador"><input className="input" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="opcional — aparece na OP e na ficha" /></Field>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={processId === null || (minutes !== null && !(minutes >= 0))}
          onClick={() => processId !== null && onSave({ processId, workstationId, stdMinutes: minutes, instructions })}>
          {step ? 'Aplicar' : 'Adicionar etapa'}
        </button>
      </div>
    </Modal>
  );
}

function MaterialModal({ parentId, steps, processes, initialStepKey, mat, taken, onClose, onSave }: {
  parentId: number;
  steps: Step[];
  processes: Process[];
  initialStepKey: number;
  mat: Mat | null;
  taken: number[];
  onClose: () => void;
  onSave: (mat: Mat, stepKey: number) => void;
}) {
  const [component, setComponent] = useState<Pick<Mat, 'componentItemId' | 'code' | 'description' | 'unit' | 'type'> | null>(mat);
  const [qty, setQty] = useState(mat ? String(mat.qty) : '');
  const [notes, setNotes] = useState(mat?.notes ?? '');
  const [stepKey, setStepKey] = useState(initialStepKey);
  const value = Number(qty.replace(',', '.'));
  const valid = !!component && value > 0;
  const pick = (i: Item) => {
    if (i.id === parentId) return;
    if (taken.includes(i.id)) { window.alert(`${i.code} já está na estrutura deste item.`); return; }
    setComponent({ componentItemId: i.id, code: i.code, description: i.description, unit: i.unit, type: i.type });
  };
  return (
    <Modal title={mat ? `Material ${mat.code}` : 'Adicionar material'} onClose={onClose}>
      {component ? (
        <div className="picked-item">
          <Icon name="package" size={20} />
          <div className="grow"><div className="strong"><span className="mono">{component.code}</span> {component.description}</div><div className="small muted">{ITEM_TYPE_LABEL[component.type]}</div></div>
          {!mat && <button type="button" className="btn btn-sm" onClick={() => setComponent(null)}>Trocar</button>}
        </div>
      ) : (
        <ItemSearch autoFocus onSelect={pick} placeholder="Buscar material: código ou nome (ex.: chapa, 000912)" />
      )}
      <div className="form-grid">
        <Field label={`Quantidade por unidade${component ? ` (${component.unit})` : ''}`}>
          <input className="input input-lg" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="ex.: 20" />
        </Field>
        <Field label="Consumido na etapa">
          <select className="input" value={stepKey} onChange={(e) => setStepKey(Number(e.target.value))}>
            {steps.map((s, i) => <option key={s.key} value={s.key}>{(i + 1) * 10} · {processes.find((p) => p.id === s.processId)?.name}</option>)}
            <option value={UNASSIGNED}>Sem etapa (1ª etapa de produção)</option>
          </select>
        </Field>
      </div>
      <Field label="Observação"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="opcional" /></Field>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={!valid}
          onClick={() => component && onSave({ key: mat?.key ?? nextKey(), ...component, qty: value, notes }, stepKey)}>
          {mat ? 'Aplicar' : 'Adicionar'}
        </button>
      </div>
    </Modal>
  );
}

const toDataForm = (item: ItemDetail) => ({
  code: item.code, description: item.description, type: item.type as string, unit: item.unit, active: !!item.active,
  finish: (item.finish ?? 'SEM') as Finish, paintId: item.paint_id,
});

function ItemDataForm({ item, onSaved }: { item: ItemDetail; onSaved: (i: ItemDetail) => void }) {
  const [form, setForm] = useState(() => toDataForm(item));
  useEffect(() => setForm(toDataForm(item)), [item]);
  const produced = MANUFACTURED_TYPES.includes(form.type);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const save = async () => {
    const body = { ...form, finish: produced ? form.finish : null, paintId: produced ? form.paintId : null };
    const updated = await attempt(() => api.put<ItemDetail>(`/items/${item.id}`, body), 'Dados salvos');
    if (updated) onSaved(updated);
  };
  return (
    <section className="card">
      <div className="form-grid">
        <Field label="Código" hint="6 números"><input className="input mono" inputMode="numeric" maxLength={6} value={form.code} onChange={(e) => set('code', e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Unidade"><input className="input" value={form.unit} onChange={(e) => set('unit', e.target.value)} /></Field>
        <Field label="Tipo">
          <select className="input" value={form.type} onChange={(e) => set('type', e.target.value)}>
            {Object.entries(ITEM_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field label="Saldo em estoque" hint="Muda só por recebimento, produção ou ajuste aprovado">
          <div className="row"><strong>{fmtQty(item.stock)} {item.unit}</strong><Link className="btn btn-sm" to={`/estoque/ajustes?item=${item.id}`}>Pedir ajuste</Link></div>
        </Field>
      </div>
      <div style={{ marginTop: 14 }}><Field label="Descrição"><input className="input" value={form.description} onChange={(e) => set('description', e.target.value)} /></Field></div>
      {produced && <div style={{ marginTop: 14 }}><FinishFields finish={form.finish} paintId={form.paintId} onChange={(v) => setForm((f) => ({ ...f, ...v }))} /></div>}
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
        <label className="check"><input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} /> Item ativo</label>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar dados</button>
      </div>
    </section>
  );
}

function TreeTab({ itemId, unit }: { itemId: number; unit: string }) {
  const { data, error } = useLoad(() => api.get<ExplosionNode>(`/items/${itemId}/explosion${qs({ quantity: 1 })}`), String(itemId));
  return (
    <section className="card">
      <p className="muted small" style={{ marginTop: 0 }}>Tudo o que é preciso para fazer 1 {unit}, em todos os níveis.</p>
      <ErrorBox error={error} />
      {data ? <ul className="tree tree-root"><TreeNode node={data} root /></ul> : <Loading show />}
    </section>
  );
}

function TreeNode({ node, root }: { node: ExplosionNode; root?: boolean }) {
  return (
    <li>
      <span className="mono strong">{node.item.code}</span> {node.item.description}{' '}
      {!root && <span className="muted">— {fmtQty(node.qty_total)} {node.item.unit}</span>}
      {node.routing.length > 0 && <div className="small muted"><Icon name="routing" size={12} /> {node.routing.join(' → ')}</div>}
      {node.children.length > 0 && <ul className="tree">{node.children.map((c) => <TreeNode key={c.item.id} node={c} />)}</ul>}
    </li>
  );
}
