import { useState } from 'react';
import type { Paint } from '../../../server/domain/paints.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';

interface PaintForm { id?: number; code: string; description: string; active: boolean }

/** Paint register: the painted items pick their paint from here. PPCP and Engenharia edit. */
export default function Paints() {
  const { can } = useAuth();
  const paints = useLoad(() => api.get<Paint[]>('/paints'), 'paints', { keep: true });
  const [form, setForm] = useState<PaintForm | null>(null);
  const writable = can('paints.write');

  const save = async () => {
    if (!form) return;
    const { id, ...body } = form;
    const ok = await attempt(() => (id ? api.put(`/paints/${id}`, body) : api.post('/paints', body)), 'Tinta salva');
    if (ok) { setForm(null); paints.reload(); }
  };

  return (
    <>
      <PageHeader
        title="Tintas"
        subtitle="Código e descrição das tintas usadas nas peças pintadas (ex.: P27 — Tinta HIB preto fosco de alta dureza)."
        actions={writable && <button type="button" className="btn btn-primary" onClick={() => setForm({ code: '', description: '', active: true })}>+ Tinta</button>}
      />
      <ErrorBox error={paints.error} />
      <section className="card">
        {paints.data?.length === 0 ? <Empty icon="brush">Nenhuma tinta cadastrada.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Código</th><th>Descrição</th><th className="num">Itens</th><th /></tr></thead>
              <tbody>
                {paints.data?.map((p) => (
                  <tr key={p.id} className={writable ? 'clickable' : undefined} style={p.active ? undefined : { opacity: 0.5 }}
                    onClick={writable ? () => setForm({ id: p.id, code: p.code, description: p.description, active: !!p.active }) : undefined}>
                    <td className="mono strong">{p.code}</td><td>{p.description}</td><td className="num">{p.items}</td>
                    <td>{!p.active && <span className="badge">inativa</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {form && (
        <Modal title={form.id ? 'Editar tinta' : 'Nova tinta'} onClose={() => setForm(null)}>
          <Field label="Código" hint="Ex.: P27"><input autoFocus className="input mono" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Descrição"><input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <label className="check"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Ativa</label>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button>
            <button type="button" className="btn btn-primary" onClick={() => void save()}>Salvar</button>
          </div>
        </Modal>
      )}
    </>
  );
}
