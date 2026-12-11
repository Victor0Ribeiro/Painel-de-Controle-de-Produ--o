import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Finish, ItemDetail, ItemSummary } from '../../../server/domain/items.ts';
import { FinishFields, MANUFACTURED_TYPES } from '../components/FinishFields.tsx';
import { api, qs } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { attempt, Empty, ErrorBox, Field, Loading, Modal, PageHeader, TypeTag, useLoad } from '../components/ui.tsx';
import { ITEM_TYPE_LABEL, fmtQty } from '../format.ts';

const MANUFACTURED = ['ACABADO', 'FABRICADO'];

export default function Items() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [creating, setCreating] = useState(false);
  const key = qs({ q: q.trim(), type });
  const { data, error, loading } = useLoad(() => api.get<ItemSummary[]>(`/items${key}`), key);

  return (
    <>
      <PageHeader
        title="Roteiros de item"
        subtitle="Cadastre a estrutura de materiais (consumo por unidade) e a sequência de processos de cada item."
        actions={<button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Novo item</button>}
      />
      <div className="card">
        <div className="toolbar">
          <Field label="Busca"><input className="input" placeholder="Código ou descrição" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          <Field label="Tipo">
            <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">Todos</option>
              {Object.entries(ITEM_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
        </div>
        <ErrorBox error={error} />
        <Loading show={loading && !data} />
        {data?.length === 0 && <Empty>Nenhum item encontrado.</Empty>}
        {data && data.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Código</th><th>Descrição</th><th>Tipo</th><th className="num">Estoque</th><th className="num">Materiais</th><th className="num">Etapas</th><th /></tr></thead>
              <tbody>
                {data.map((item) => (
                  <tr key={item.id} className="clickable" onClick={() => navigate(`/roteiros/${item.id}`)}>
                    <td className="mono strong">{item.code}</td>
                    <td>{item.description}{!item.active && <span className="badge" style={{ marginLeft: 6 }}>inativo</span>}</td>
                    <td><TypeTag type={item.type} /></td>
                    <td className={`num nowrap ${item.stock < 0 ? 'qty-short' : ''}`}>{fmtQty(item.stock)} {item.unit}</td>
                    <td className="num">{item.bom_count || '—'}</td>
                    <td className="num">{item.routing_count || '—'}</td>
                    <td className="right" onClick={(e) => e.stopPropagation()}>
                      {MANUFACTURED.includes(item.type) && <Link className="btn btn-sm" to={`/ordens/nova?item=${item.id}`}><Icon name="plus" size={14} /> Gerar OP</Link>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <NewItemModal onClose={() => setCreating(false)} onCreated={(item) => navigate(`/roteiros/${item.id}`)} />}
    </>
  );
}

function NewItemModal({ onClose, onCreated }: { onClose: () => void; onCreated: (item: ItemDetail) => void }) {
  const [form, setForm] = useState({ code: '', description: '', type: 'ACABADO', unit: 'un', stock: '0' });
  const [finish, setFinish] = useState<{ finish: Finish; paintId: number | null }>({ finish: 'SEM', paintId: null });
  const produced = MANUFACTURED_TYPES.includes(form.type);
  // Suggests the next free code; it can be changed.
  useEffect(() => {
    api.get<{ code: string }>('/items/next-code').then(({ code }) => setForm((f) => (f.code ? f : { ...f, code }))).catch(() => undefined);
  }, []);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const save = async () => {
    const body = { ...form, stock: Number(form.stock.replace(',', '.')) || 0, ...(produced ? finish : { finish: null, paintId: null }) };
    const item = await attempt(() => api.post<ItemDetail>('/items', body), 'Item cadastrado');
    if (item) onCreated(item);
  };
  return (
    <Modal title="Novo item" onClose={onClose}>
      <div className="form-grid">
        <Field label="Código" hint="6 números (sugerido o próximo livre)">
          <input autoFocus className="input mono" inputMode="numeric" maxLength={6} value={form.code} placeholder="000394"
            onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.replace(/\D/g, '') }))} />
        </Field>
        <Field label="Unidade"><input className="input" value={form.unit} onChange={set('unit')} placeholder="un, kg, m, l" /></Field>
      </div>
      <Field label="Descrição"><input className="input" value={form.description} onChange={set('description')} /></Field>
      <div className="form-grid">
        <Field label="Tipo">
          <select className="input" value={form.type} onChange={set('type')}>
            {Object.entries(ITEM_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field label="Estoque inicial"><input className="input" inputMode="decimal" value={form.stock} onChange={set('stock')} /></Field>
      </div>
      {produced && <FinishFields finish={finish.finish} paintId={finish.paintId} onChange={setFinish} />}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Cadastrar</button>
      </div>
    </Modal>
  );
}
