import { useParams } from 'react-router-dom';
import type { OrderDetail } from '../../../server/domain/orders.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Qr } from '../components/Qr.tsx';
import { ErrorBox, Loading, useLoad } from '../components/ui.tsx';
import { fmtDateTime, fmtQty } from '../format.ts';

/** Transfer / storage label printed when the order finishes: what, how much, where, for whom. */
export default function OrderLabel() {
  const { id } = useParams();
  const { data: order, error, loading } = useLoad(() => api.get<OrderDetail>(`/orders/${id}`), `label-${id}`);
  return (
    <>
      <div className="print-toolbar no-print">
        <button type="button" className="btn btn-primary" disabled={!order} onClick={() => window.print()}><Icon name="printer" size={16} /> Imprimir etiqueta</button>
        <button type="button" className="btn" onClick={() => window.close()}>Fechar</button>
      </div>
      <div className="no-print" style={{ maxWidth: 600, margin: '12px auto' }}><ErrorBox error={error} /><Loading show={loading} /></div>
      {order && (
        <article className="label-sheet">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div className="big mono">{order.item_code}</div>
              <div>{order.item_description}</div>
            </div>
            <Qr value={`${window.location.origin}/ordens/${order.id}`} size={80} />
          </div>
          <div className="big" style={{ marginTop: 6 }}>{fmtQty(order.produced_qty ?? order.quantity)} {order.unit}</div>
          <div><strong>Endereço:</strong> <span className="big mono">{order.storage_location ?? '________'}</span></div>
          <div><strong>{order.number}</strong>{order.sales_order_number ? ` · ${order.sales_order_number} · ${order.customer_name ?? ''}` : ''}</div>
          <div className="tiny">Concluída em {fmtDateTime(order.finished_at)}</div>
        </article>
      )}
    </>
  );
}
