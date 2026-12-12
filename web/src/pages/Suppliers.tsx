import { useState } from 'react';
import type { Supplier } from '../../../server/domain/purchasing.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';

interface Form { id?: number; name: string; document: string; contact: string; phone: string; email: string; active: boolean }
const EMPTY: Form = { name: '', document: '', contact: '', phone: '', email: '', active: true };

/** Supplier register used by purchase orders. Compras and PPCP edit. */
export default function Suppliers() {
  const { can } = useAuth();
  const list = useLoad(() => api.get<Supplier[]>('/suppliers'), 'suppliers', { keep: true });
  const [form, setForm] = useState<Form | null>(null);
  const writable = can('purchases.write');
  const save = async () => {
    if (!form) return;
    const { id, ...body } = form;
    if (await attempt(() => (id ? api.put(`/suppliers/${id}`, body) : api.post('/suppliers', body)), 'Fornecedor salvo')) { setForm(null); list.reload(); }
  };
  const input = (key: keyof Omit<Form, 'id' | 'active'>, label: string) => (
    <Field label={label}><input className="input" value={form?.[key] ?? ''} onChange={(e) => form && setForm({ ...form, [key]: e.target.value })} /></Field>
  );
  return (
    <>
      <PageHeader title="Fornecedores" subtitle="De quem compramos. O fornecedor padrão de cada item fica em Compras → Parâmetros."
        actions={writable && <button type="button" className="btn btn-primary" onClick={() => setForm(EMPTY)}>+ Fornecedor</button>} />
      <ErrorBox error={list.error} />
      <section className="card">
        {list.data?.length === 0 ? <Empty icon="package">Nenhum fornecedor cadastrado.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Fornecedor</th><th>CNPJ</th><th>Contato</th><th>Telefone</th><th>E-mail</th><th className="num">OCs abertas</th></tr></thead>
              <tbody>
                {list.data?.map((s) => (
                  <tr key={s.id} className={writable ? 'clickable' : undefined} style={s.active ? undefined : { opacity: 0.5 }}
                    onClick={writable ? () => setForm({ id: s.id, name: s.name, document: s.document ?? '', contact: s.contact ?? '', phone: s.phone ?? '', email: s.email ?? '', active: !!s.active }) : undefined}>
                    <td className="strong">{s.name}</td><td className="mono">{s.document ?? '—'}</td><td>{s.contact ?? '—'}</td>
                    <td>{s.phone ?? '—'}</td><td>{s.email ?? '—'}</td><td className="num">{s.open_orders}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {form && (
        <Modal title={form.id ? 'Editar fornecedor' : 'Novo fornecedor'} onClose={() => setForm(null)}>
          {input('name', 'Nome')}{input('document', 'CNPJ (opcional)')}{input('contact', 'Contato (opcional)')}
          {input('phone', 'Telefone (opcional)')}{input('email', 'E-mail (opcional)')}
          <label className="check"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Ativo</label>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button>
            <button type="button" className="btn btn-primary" disabled={!form.name.trim()} onClick={() => void save()}>Salvar</button>
          </div>
        </Modal>
      )}
    </>
  );
}
