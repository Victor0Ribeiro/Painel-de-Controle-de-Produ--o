import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { SalesOrderSummary, SalesStatus } from '../../../server/domain/sales.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Empty, ErrorBox, PageHeader, StatusBadge, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, SALES_STATUS_LABEL } from '../format.ts';

type Filter = 'TODOS' | SalesStatus;

const FILTERS: Filter[] = ['TODOS', 'RASCUNHO', 'ENVIADA', 'APROVADA', 'EXPEDIDA', 'REPROVADA', 'CANCELADA'];

/** Sales orders (OV): Comercial launches them; PPCP approves them in phase 2b-2. */
export default function SalesOrders() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const orders = useLoad(() => api.get<SalesOrderSummary[]>('/sales-orders'), 'sales-orders', { keep: true });
  const [filter, setFilter] = useState<Filter>('TODOS');
  const all = orders.data ?? [];
  const shown = filter === 'TODOS' ? all : all.filter((o) => o.status === filter);
  const count = (f: Filter) => (f === 'TODOS' ? all.length : all.filter((o) => o.status === f).length);

  return (
    <>
      <PageHeader
        title="Pedidos de venda"
        subtitle="O Comercial lança o pedido e envia ao PPCP, que aprova e programa a produção."
        actions={can('sales.write') && <Link to="/pedidos/novo" className="btn btn-primary">+ Pedido</Link>}
      />
      <ErrorBox error={orders.error} />
      <Tabs<Filter> value={filter} onChange={setFilter}
        options={FILTERS.map((f) => ({ value: f, label: f === 'TODOS' ? 'Todos' : SALES_STATUS_LABEL[f], count: count(f) }))} />
      <section className="card">
        {orders.data && shown.length === 0 ? <Empty icon="sheet">Nenhum pedido aqui.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Pedido</th><th>Cliente</th><th>Pedido do cliente</th><th>Prazo</th><th className="num">Itens</th><th>Situação</th><th>Lançado</th></tr></thead>
              <tbody>
                {shown.map((o) => (
                  <tr key={o.id} className="clickable" onClick={() => navigate(`/pedidos/${o.id}`)}>
                    <td className="mono strong">{o.number}</td><td>{o.customer_name}</td><td>{o.customer_ref ?? '—'}</td>
                    <td>{fmtDate(o.due_date)}</td><td className="num">{o.lines}</td><td><StatusBadge status={o.status} /></td>
                    <td className="muted">{fmtDateTime(o.created_at)}{o.created_by_name ? ` · ${o.created_by_name}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
