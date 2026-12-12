import { useState } from 'react';
import type { Customer } from '../../../server/domain/sales.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Field, Modal, PageHeader, useLoad } from '../components/ui.tsx';

interface CustomerForm { id?: number; name: string; document: string; city: string; active: boolean }

const EMPTY_FORM: CustomerForm = { name: '', document: '', city: '', active: true };

/** Customer register used by the sales orders. Comercial and PPCP edit. */
export default function Customers() {
  const { can } = useAuth();
  const customers = useLoad(() => api.get<Customer[]>('/customers'), 'customers', { keep: true });
  const [form, setForm] = useState<CustomerForm | null>(null);
  const [filter, setFilter] = useState('');
  const writable = can('sales.write');

  const save = async () => {
    if (!form) return;
    const { id, ...body } = form;
    const ok = await attempt(() => (id ? api.put(`/customers/${id}`, body) : api.post('/customers', body)), 'Cliente salvo');
    if (ok) { setForm(null); customers.reload(); }
  };

  const term = filter.trim().toLowerCase();
  const shown = (customers.data ?? []).filter((c) => !term || `${c.name} ${c.document ?? ''} ${c.city ?? ''}`.toLowerCase().includes(term));

  return (
    <>
      <PageHeader
        title="Clientes"
        subtitle="Quem compra: escolhido ao lançar um pedido de venda."
        actions={writable && <button type="button" className="btn btn-primary" onClick={() => setForm(EMPTY_FORM)}>+ Cliente</button>}
      />
      <ErrorBox error={customers.error} />
      <section className="card">
        <div className="card-head">
          <input className="input" placeholder="Buscar por nome, documento ou cidade" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        {customers.data?.length === 0 ? <Empty icon="users">Nenhum cliente cadastrado.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Cliente</th><th>CNPJ/CPF</th><th>Cidade</th><th className="num">Pedidos</th><th /></tr></thead>
              <tbody>
                {shown.map((c) => (
                  <tr key={c.id} className={writable ? 'clickable' : undefined} style={c.active ? undefined : { opacity: 0.5 }}
                    onClick={writable ? () => setForm({ id: c.id, name: c.name, document: c.document ?? '', city: c.city ?? '', active: !!c.active }) : undefined}>
                    <td className="strong">{c.name}</td><td className="mono">{c.document ?? '—'}</td><td>{c.city ?? '—'}</td>
                    <td className="num">{c.orders}</td><td>{!c.active && <span className="badge">inativo</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {form && (
        <Modal title={form.id ? 'Editar cliente' : 'Novo cliente'} onClose={() => setForm(null)}>
          <Field label="Nome"><input autoFocus className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="CNPJ ou CPF" hint="Opcional"><input className="input mono" value={form.document} onChange={(e) => setForm({ ...form, document: e.target.value })} /></Field>
          <Field label="Cidade" hint="Opcional"><input className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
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
