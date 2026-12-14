import { useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { OrderDetail } from '../../../server/domain/orders.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { ErrorBox, Loading, useLoad } from '../components/ui.tsx';
import { Qr, stepLink } from '../components/Qr.tsx';
import { groupCode } from '../../../server/domain/codes.ts';
import { FINISH_LABEL, fmtDate, fmtDateTime, fmtQty, ORIGIN_LABEL, PRIORITY_LABEL } from '../format.ts';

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
  const finish = order.item_finish ? `${FINISH_LABEL[order.item_finish] ?? order.item_finish}${order.paint_code ? ` — ${order.paint_code} ${order.paint_description ?? ''}` : ''}` : '—';
  const steps = order.operations.filter((op) => op.process_code !== 'SEPARACAO');
  return (
    <>
      <article className="print-sheet">
        <div className="print-head">
          <div>
            <div className="print-title">ORDEM DE PRODUÇÃO {order.number}</div>
            <div style={{ fontSize: 15 }}><strong>{order.item_code}</strong> — {order.item_description}</div>
            <div><strong>Acabamento / cor:</strong> {finish}</div>
          </div>
          <div className="right">
            <div className="print-qty">{fmtQty(order.quantity)} {order.unit}</div>
            <div>Prioridade: {PRIORITY_LABEL[order.priority]}</div>
          </div>
        </div>
        <div className="print-grid">
          <div><strong>Origem:</strong> {order.sales_order_number ? `${order.sales_order_number} · ${order.customer_name ?? ''}` : ORIGIN_LABEL[order.origin]}</div>
          <div><strong>Entrega:</strong> {fmtDate(order.due_date)}</div>
          <div><strong>Emissão:</strong> {fmtDateTime(order.created_at)}</div>
          <div><strong>OP mãe:</strong> {order.parent_number ?? '—'}</div>
        </div>
        {order.notes && <p><strong>Obs.:</strong> {order.notes}</p>}

        {order.materials.some((m) => m.operation_id === null) && <MaterialTable materials={order.materials.filter((m) => m.operation_id === null)} />}

        {steps.map((op) => {
          const materials = order.materials.filter((m) => m.operation_id === op.id);
          const minutes = op.std_minutes ? op.std_minutes * order.quantity : null;
          return (
            <section key={op.id} className="print-step">
              <div className="print-step-head">
                <div>
                  <div className="print-step-title">{op.seq} · {op.process_name}</div>
                  <div className="small">
                    {[op.workstation_name, op.operators.map((o) => o.name).join(', ') || null,
                      minutes ? `tempo estimado ${fmtQty(minutes)} min (${fmtQty(op.std_minutes)} min/un)` : null].filter(Boolean).join(' · ')}
                  </div>
                  {op.instructions && <div className="small"><em>{op.instructions}</em></div>}
                </div>
                <div className="print-step-qr"><Qr value={stepLink(op.qr_code)} size={74} title={`Apontar ${op.process_name}`} /><div className="tiny mono">{groupCode(op.qr_code)}</div></div>
              </div>
              {materials.length > 0 && <MaterialTable materials={materials} />}
              <table className="print-boxes">
                <thead><tr><th>Data</th><th>Boas</th><th>Retrabalho</th><th>Refugo / motivo</th><th>Operador</th><th>Visto</th></tr></thead>
                <tbody><tr><td /><td /><td /><td /><td /><td /></tr><tr><td /><td /><td /><td /><td /><td /></tr></tbody>
              </table>
            </section>
          );
        })}
        <p style={{ marginTop: 12 }}>Endereço final (cadastrado, ex.: M01_A): {order.storage_location ?? '____________________'}</p>
      </article>
      {order.drawings.length > 0 && (
        <article className="print-sheet print-drawings">
          <div className="print-title">DESENHOS — {order.number} · {order.item_code}</div>
          {order.drawings.map((d) => {
            const url = `/api/drawing-revisions/${d.revision_id}/file`;
            return (
              <figure key={d.revision_id} className="print-drawing">
                <figcaption><strong>{d.title}</strong> · revisão {d.revision} · {d.file_name}</figcaption>
                {d.content_type.startsWith('image/')
                  ? <img src={url} alt={d.title} />
                  : <div className="print-pdf"><Qr value={`${window.location.origin}${url}`} size={96} /><span>PDF: leia o QR ou abra pelo sistema (aba Desenhos do item).</span></div>}
              </figure>
            );
          })}
        </article>
      )}
    </>
  );
}

function MaterialTable({ materials }: { materials: OrderDetail['materials'] }) {
  return (
    <table>
      <thead><tr><th>Material</th><th>Descrição</th><th>Por un.</th><th>Necessário</th><th>Separado</th></tr></thead>
      <tbody>
        {materials.map((m) => (
          <tr key={m.id}>
            <td className="mono">{m.code}</td><td>{m.description}</td>
            <td>{fmtQty(m.qty_per_unit)} {m.unit}</td><td><strong>{fmtQty(m.qty_required)} {m.unit}</strong></td>
            <td className="sign">{m.qty_picked > 0 ? fmtQty(m.qty_picked) : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
