import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PRIORITIES, PRIORITY_LABEL, type Machine, type MaintenancePlan, type PlanType } from '../../../server/domain/maintenance-types.ts';
import { api, qs } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';
import { daysFromToday, fmtDate, today } from '../format.ts';

const PLAN_TYPE_LABEL: Record<PlanType, string> = { PREVENTIVA: 'Preventiva', PREDITIVA: 'Preditiva' };

interface PlanForm {
  machineId: number | null; title: string; type: PlanType; intervalDays: string; leadDays: string; priority: number;
  nextDue: string; notes: string; active: boolean; items: string;
}

const toForm = (p?: MaintenancePlan): PlanForm => ({
  machineId: p?.machine_id ?? null, title: p?.title ?? '', type: p?.type ?? 'PREVENTIVA', intervalDays: String(p?.interval_days ?? 30),
  leadDays: String(p?.lead_days ?? 3), priority: p?.priority ?? 3, nextDue: p?.next_due ?? daysFromToday(7), notes: p?.notes ?? '',
  active: p ? p.active === 1 : true, items: (p?.items ?? []).join('\n'),
});

const daysUntil = (date: string): number => Math.round((Date.parse(`${date}T00:00:00`) - Date.parse(`${today()}T00:00:00`)) / 86_400_000);

function DueTag({ plan }: { plan: MaintenancePlan }) {
  if (!plan.active) return <span className="badge">Pausado</span>;
  const days = daysUntil(plan.next_due);
  if (days < 0) return <span className="badge urg-parou"><Icon name="alert" size={12} /> Atrasada {-days} dia(s)</span>;
  if (days <= plan.lead_days) return <span className="badge urg-reduzida"><Icon name="clock" size={12} /> {days === 0 ? 'Vence hoje' : `Vence em ${days} dia(s)`}</span>;
  return <span className="badge urg-segue">Em {days} dias</span>;
}

/** Preventive plans: every N days per machine; the ticket opens by itself a few days before, with its checklist. */
export default function MaintenancePlans() {
  const machines = useLoad(() => api.get<Machine[]>('/machines?active=1'), 'machines-active');
  const [machineId, setMachineId] = useState<number | null>(null);
  const list = useLoad(() => api.get<MaintenancePlan[]>(`/maintenance-plans${qs({ machineId })}`), `plans-${machineId ?? 'all'}`);
  const [editing, setEditing] = useState<MaintenancePlan | 'new' | null>(null);
  const plans = list.data ?? [];
  const overdue = plans.filter((p) => p.active && daysUntil(p.next_due) < 0).length;

  return (
    <>
      <PageHeader
        title="Preventiva programada"
        subtitle="Cada plano repete a cada tantos dias. O chamado abre sozinho alguns dias antes do vencimento, com o checklist; ao encerrar, a próxima é agendada."
        actions={<button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> Novo plano</button>}
      />
      <div className="row" style={{ marginBottom: 12 }}>
        <select className="input" style={{ maxWidth: 320 }} value={machineId ?? ''} onChange={(e) => setMachineId(e.target.value ? Number(e.target.value) : null)} aria-label="Filtrar por máquina">
          <option value="">Todas as máquinas</option>
          {(machines.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}
        </select>
        {overdue > 0 && <span className="badge urg-parou"><Icon name="alert" size={12} /> {overdue} atrasada(s)</span>}
      </div>
      <ErrorBox error={list.error ?? machines.error} />
      <section className="card">
        {list.data && plans.length === 0 ? <Empty icon="calendar">Nenhum plano ainda. Crie o primeiro, por exemplo “Lubrificação semanal” da dobradeira.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Máquina</th><th>Plano</th><th className="num">A cada</th><th>Próxima</th><th>Última feita</th><th>Chamado</th><th>Situação</th></tr></thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => setEditing(p)}>
                    <td><span className="mono strong">{p.machine_code}</span> <span className="small">{p.machine_name}</span></td>
                    <td>{p.title}<div className="small muted">{PLAN_TYPE_LABEL[p.type]} · {p.items.length} item(ns) no checklist</div></td>
                    <td className="num">{p.interval_days} dias</td>
                    <td>{fmtDate(p.next_due)}</td>
                    <td>{fmtDate(p.last_done_at)}</td>
                    <td onClick={(e) => e.stopPropagation()}>{p.open_order_id ? <Link to={`/manutencao/${p.open_order_id}`} className="mono nowrap">{p.open_order_number}</Link> : <span className="muted">—</span>}</td>
                    <td><DueTag plan={p} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editing && (
        <PlanModal plan={editing === 'new' ? undefined : editing} machines={machines.data ?? []} defaultMachine={machineId}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} />
      )}
    </>
  );
}

function PlanModal({ plan, machines, defaultMachine, onClose, onSaved }: {
  plan?: MaintenancePlan; machines: Machine[]; defaultMachine: number | null; onClose: () => void; onSaved: () => void;
}) {
  const [form, setForm] = useState<PlanForm>(() => ({ ...toForm(plan), machineId: plan?.machine_id ?? defaultMachine }));
  const set = <K extends keyof PlanForm>(key: K, value: PlanForm[K]) => setForm({ ...form, [key]: value });
  const interval = Number(form.intervalDays);
  const lead = Number(form.leadDays);
  const invalid = !form.machineId || !form.title.trim() || !(interval >= 1) || !(lead >= 0) || lead >= interval || !form.nextDue;
  const save = async () => {
    const body = {
      machineId: form.machineId, title: form.title, type: form.type, intervalDays: interval, leadDays: lead, priority: form.priority,
      nextDue: form.nextDue, notes: form.notes.trim() || null, active: form.active,
      items: form.items.split('\n').map((line) => line.trim()).filter(Boolean),
    };
    const saved = await attempt(
      () => (plan ? api.put<MaintenancePlan>(`/maintenance-plans/${plan.id}`, body) : api.post<MaintenancePlan>('/maintenance-plans', body)),
      plan ? 'Plano atualizado' : 'Plano criado',
    );
    if (saved) onSaved();
  };
  return (
    <Modal title={plan ? `Plano: ${plan.title}` : 'Novo plano de manutenção'} onClose={onClose} wide>
      <div className="form-grid">
        <Field label="Máquina">
          <select className="input" value={form.machineId ?? ''} onChange={(e) => set('machineId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Escolha</option>
            {machines.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}
          </select>
        </Field>
        <Field label="Nome do plano"><input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Lubrificação semanal" /></Field>
        <Field label="Tipo">
          <select className="input" value={form.type} onChange={(e) => set('type', e.target.value as PlanType)}>
            {Object.entries(PLAN_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field label="Prioridade do chamado">
          <select className="input" value={form.priority} onChange={(e) => set('priority', Number(e.target.value))}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
          </select>
        </Field>
        <Field label="Repetir a cada (dias)"><input className="input num" inputMode="numeric" value={form.intervalDays} onChange={(e) => set('intervalDays', e.target.value)} /></Field>
        <Field label="Abrir o chamado quantos dias antes" hint="Precisa ser menor que o intervalo.">
          <input className="input num" inputMode="numeric" value={form.leadDays} onChange={(e) => set('leadDays', e.target.value)} />
        </Field>
        <Field label="Próxima manutenção"><input className="input" type="date" value={form.nextDue} onChange={(e) => set('nextDue', e.target.value)} /></Field>
      </div>
      <Field label="Checklist (um item por linha)" hint="Cada item é marcado OK, Problema ou Não se aplica antes de encerrar.">
        <textarea className="input" rows={6} value={form.items} onChange={(e) => set('items', e.target.value)} placeholder={'Lubrificar guias\nConferir nível de óleo\nLimpar filtro de ar'} />
      </Field>
      <Field label="Observações (vão na descrição do chamado)"><textarea className="input" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      <label className="row small" style={{ marginTop: 10 }}><input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} /> Plano ativo</label>
      {plan?.open_order_id && <p className="small muted">Há um chamado aberto deste plano ({plan.open_order_number}); as mudanças valem para os próximos.</p>}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Voltar</button>
        <button type="button" className="btn btn-primary" disabled={invalid} onClick={() => void save()}>Salvar</button>
      </div>
    </Modal>
  );
}
