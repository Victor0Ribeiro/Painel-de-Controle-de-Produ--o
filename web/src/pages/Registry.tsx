import { useState } from 'react';
import type { Operator, Workstation } from '../../../server/domain/resources.ts';
import { api } from '../api.ts';
import { attempt, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';
import { SHIFT_LABEL, WORKSTATION_KIND_LABEL } from '../format.ts';
import { useResources } from '../resources.tsx';

interface OperatorForm { id?: number; registration: string; name: string; shift: number; processId: number | null; active: boolean }
interface StationForm { id?: number; name: string; kind: string; processId: number | null; active: boolean }

export default function Registry() {
  const { processes } = useResources();
  const operators = useLoad(() => api.get<Operator[]>('/operators?all=1'), 'ops');
  const stations = useLoad(() => api.get<Workstation[]>('/workstations?all=1'), 'ws');
  const [opForm, setOpForm] = useState<OperatorForm | null>(null);
  const [wsForm, setWsForm] = useState<StationForm | null>(null);

  const saveOperator = async (form: OperatorForm) => {
    const { id, ...body } = form;
    const ok = await attempt(() => (id ? api.put(`/operators/${id}`, body) : api.post('/operators', body)), 'Operador salvo');
    if (ok) { setOpForm(null); operators.reload(); }
  };
  const saveStation = async (form: StationForm) => {
    const { id, ...body } = form;
    const ok = await attempt(() => (id ? api.put(`/workstations/${id}`, body) : api.post('/workstations', body)), 'Posto salvo');
    if (ok) { setWsForm(null); stations.reload(); }
  };

  return (
    <>
      <PageHeader title="Operadores e postos" subtitle="Cadastro de pessoas (matrícula e turno) e de máquinas, bancadas e cabines." />
      <ErrorBox error={operators.error ?? stations.error} />
      <div className="grid grid-2">
        <section className="card">
          <div className="card-head">
            <h2>Operadores</h2>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setOpForm({ registration: '', name: '', shift: 1, processId: null, active: true })}>+ Operador</button>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Matrícula</th><th>Nome</th><th>Turno</th><th>Setor</th><th /></tr></thead>
              <tbody>
                {operators.data?.map((o) => (
                  <tr key={o.id} className="clickable" style={o.active ? undefined : { opacity: 0.5 }}
                    onClick={() => setOpForm({ id: o.id, registration: o.registration, name: o.name, shift: o.shift, processId: o.process_id, active: !!o.active })}>
                    <td className="mono">{o.registration}</td><td className="strong">{o.name}</td>
                    <td>{SHIFT_LABEL(o.shift)}</td><td>{o.process_name ?? '—'}</td>
                    <td>{!o.active && <span className="badge">inativo</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Máquinas, bancadas e postos</h2>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setWsForm({ name: '', kind: 'BANCADA', processId: null, active: true })}>+ Posto</button>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Nome</th><th>Tipo</th><th>Setor</th><th /></tr></thead>
              <tbody>
                {stations.data?.map((w) => (
                  <tr key={w.id} className="clickable" style={w.active ? undefined : { opacity: 0.5 }}
                    onClick={() => setWsForm({ id: w.id, name: w.name, kind: w.kind, processId: w.process_id, active: !!w.active })}>
                    <td className="strong">{w.name}</td><td>{WORKSTATION_KIND_LABEL[w.kind]}</td><td>{w.process_name ?? '—'}</td>
                    <td>{!w.active && <span className="badge">inativo</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {opForm && (
        <Modal title={opForm.id ? 'Editar operador' : 'Novo operador'} onClose={() => setOpForm(null)}>
          <div className="form-grid">
            <Field label="Matrícula"><input autoFocus className="input mono" value={opForm.registration} onChange={(e) => setOpForm({ ...opForm, registration: e.target.value })} /></Field>
            <Field label="Turno">
              <select className="input" value={opForm.shift} onChange={(e) => setOpForm({ ...opForm, shift: Number(e.target.value) })}>
                {[1, 2, 3].map((s) => <option key={s} value={s}>{SHIFT_LABEL(s)}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Nome"><input className="input" value={opForm.name} onChange={(e) => setOpForm({ ...opForm, name: e.target.value })} /></Field>
          <Field label="Setor principal">
            <select className="input" value={opForm.processId ?? ''} onChange={(e) => setOpForm({ ...opForm, processId: e.target.value ? Number(e.target.value) : null })}>
              <option value="">—</option>
              {processes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <label className="check"><input type="checkbox" checked={opForm.active} onChange={(e) => setOpForm({ ...opForm, active: e.target.checked })} /> Ativo</label>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setOpForm(null)}>Cancelar</button>
            <button type="button" className="btn btn-primary" onClick={() => void saveOperator(opForm)}>Salvar</button>
          </div>
        </Modal>
      )}

      {wsForm && (
        <Modal title={wsForm.id ? 'Editar posto' : 'Novo posto'} onClose={() => setWsForm(null)}>
          <Field label="Nome"><input autoFocus className="input" value={wsForm.name} placeholder="Ex.: Bancada 07, Triumph 3, T3" onChange={(e) => setWsForm({ ...wsForm, name: e.target.value })} /></Field>
          <div className="form-grid">
            <Field label="Tipo">
              <select className="input" value={wsForm.kind} onChange={(e) => setWsForm({ ...wsForm, kind: e.target.value })}>
                {Object.entries(WORKSTATION_KIND_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <Field label="Setor">
              <select className="input" value={wsForm.processId ?? ''} onChange={(e) => setWsForm({ ...wsForm, processId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">—</option>
                {processes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          </div>
          <label className="check"><input type="checkbox" checked={wsForm.active} onChange={(e) => setWsForm({ ...wsForm, active: e.target.checked })} /> Ativo</label>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setWsForm(null)}>Cancelar</button>
            <button type="button" className="btn btn-primary" onClick={() => void saveStation(wsForm)}>Salvar</button>
          </div>
        </Modal>
      )}
    </>
  );
}
