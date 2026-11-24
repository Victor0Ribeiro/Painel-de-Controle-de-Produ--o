import { useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { OrderDetail } from '../../../server/domain/orders.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { ErrorBox, Loading, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty, ORDER_STATUS_LABEL, PRIORITY_LABEL } from '../format.ts';

/**
 * Printable production order sheets ("fichas"). Accepts a single order (/ordens/:id/imprimir)
 * or a batch (/ordens/imprimir?ids=1,2,3) — one sheet per page; "Salvar como PDF" in the print dialog.
 */
export default function OrderPrint() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const ids = (id ?? params.get('ids') ?? '').split(',').filter((v) => /^\d+$/.test(v));
  const key = ids.join(',');
  const { data: orders, error, loading } = useLoad(() => Promise.all(ids.map((orderId) => api.get<OrderDetail>(`/orders/${orderId}`))), key);

  useEffect(() => {
    if (!orders) return;
    document.title = orders.length === 1 ? `${orders[0]?.number} — Ficha` : `${orders.length} fichas de OP`;
  }, [orders]);

  return (
    <>
      <div className="print-toolbar no-print">
        <button type="button" className="btn btn-primary" disabled={!orders} onClick={() => window.print()}><Icon name="printer" size={16} /> Imprimir / salvar PDF</button>
        <button type="button" className="btn" onClick={() => window.close()}>Fechar</button>
        <span className="muted small">{orders ? `${orders.length} ficha(s) · no diálogo, escolha “Salvar como PDF” para gerar o arquivo` : ''}</span>
      </div>
      {ids.length === 0 && <div className="print-sheet">Nenhuma OP informada.</div>}
      <div className="no-print" style={{ maxWidth: 900, margin: '12px auto' }}><ErrorBox error={error} /><Loading show={loading} /></div>
      {orders?.map((order) => <Sheet key={order.id} order={order} />)}
    </>
  );
}

function Sheet({ order }: { order: OrderDetail }) {
  return (
    <article className="print-sheet">
      <div className="print-head">
        <div>
          <div className="print-title">ORDEM DE PRODUÇÃO {order.number}</div>
          <div style={{ fontSize: 14 }}><strong>{order.item_code}</strong> — {order.item_description}</div>
        </div>
        <div className="right">
          <div className="print-qty">{fmtQty(order.quantity)} {order.unit}</div>
          <div>Prioridade: {PRIORITY_LABEL[order.priority]}</div>
        </div>
      </div>
      <div className="print-grid">
        <div><strong>Emissão:</strong> {fmtDateTime(order.created_at)}</div>
        <div><strong>Entrega:</strong> {fmtDate(order.due_date)}</div>
        <div><strong>Situação:</strong> {ORDER_STATUS_LABEL[order.status]}</div>
        <div><strong>OP mãe:</strong> {order.parent_number ?? '—'}</div>
      </div>
      {order.notes && <p><strong>Obs.:</strong> {order.notes}</p>}

      <h2>Materiais</h2>
      <table>
        <thead><tr><th>Código</th><th>Descrição</th><th>Por un.</th><th>Necessário</th><th>Separado</th><th>Visto</th></tr></thead>
        <tbody>
          {order.materials.length === 0 && <tr><td colSpan={6}>Sem materiais</td></tr>}
          {order.materials.map((m) => (
            <tr key={m.id}>
              <td>{m.code}</td><td>{m.description}</td>
              <td>{fmtQty(m.qty_per_unit)} {m.unit}</td><td><strong>{fmtQty(m.qty_required)} {m.unit}</strong></td>
              <td className="sign">{m.qty_picked > 0 ? fmtQty(m.qty_picked) : ''}</td><td className="sign" />
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Roteiro / apontamento</h2>
      <table>
        <thead><tr><th>Seq</th><th>Etapa</th><th>Posto</th><th>Operador(es)</th><th>Início</th><th>Fim</th><th>Qtd</th><th>Visto</th></tr></thead>
        <tbody>
          {order.operations.map((op) => (
            <tr key={op.id}>
              <td>{op.seq}</td>
              <td>{op.process_name}{op.instructions && <div style={{ fontSize: 10 }}>{op.instructions}</div>}</td>
              <td>{op.workstation_name ?? ''}</td>
              <td>{op.operators.map((o) => `${o.name} (${o.registration})`).join(', ')}</td>
              <td className="sign">{op.started_at ? fmtDateTime(op.started_at) : ''}</td>
              <td className="sign">{op.finished_at ? fmtDateTime(op.finished_at) : ''}</td>
              <td className="sign">{op.status === 'CONCLUIDA' ? fmtQty(op.qty_done) : ''}</td><td className="sign" />
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ marginTop: 18 }}>Endereço final: {order.storage_location ?? '____________________'}</p>
    </article>
  );
}
