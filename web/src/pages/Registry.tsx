import { useState } from 'react';
import type { Workstation } from '../../../server/domain/resources.ts';
import { api } from '../api.ts';
import { attempt, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';
import { WORKSTATION_KIND_LABEL } from '../format.ts';
import { useResources } from '../resources.tsx';

interface StationForm { id?: number; name: string; kind: string; processId: number | null; active: boolean }

/** Machines, benches and booths. People are registered on the "Colaboradores" screen. */
export default function Registry() {
  const { processes } = useResources();
  const stations = useLoad(() => api.get<Workstation[]>('/workstations?all=1'), 'ws');
  const [wsForm, setWsForm] = useState<StationForm | null>(null);

  const saveStation = async (form: StationForm) => {
    const { id, ...body } = form;
    const ok = await attempt(() => (id ? api.put(`/workstations/${id}`, body) : api.post('/workstations', body)), 'Posto salvo');
    if (ok) { setWsForm(null); stations.reload(); }
  };

  return (
    <>
      <PageHeader title="Postos e máquinas" subtitle="Cadastro de máquinas, bancadas, cabines e postos de trabalho." />
      <ErrorBox error={stations.error} />
      <section className="card">
        <div className="card-head">
          <h2>Máquinas, bancadas e postos</h2>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setWsForm({ name: '', kind: 'BANCADA', processId: null, active: true })}>+ Posto</button>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Nome</th><th>Tipo</th><th>Processo</th><th /></tr></thead>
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

      {wsForm && (
        <Modal title={wsForm.id ? 'Editar posto' : 'Novo posto'} onClose={() => setWsForm(null)}>
          <Field label="Nome"><input autoFocus className="input" value={wsForm.name} placeholder="Ex.: Bancada 07, Triumph 3, T3" onChange={(e) => setWsForm({ ...wsForm, name: e.target.value })} /></Field>
          <div className="form-grid">
            <Field label="Tipo">
              <select className="input" value={wsForm.kind} onChange={(e) => setWsForm({ ...wsForm, kind: e.target.value })}>
                {Object.entries(WORKSTATION_KIND_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Field>
            <Field label="Processo">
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
