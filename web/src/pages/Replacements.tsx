import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ReplacementRequest } from '../../../server/domain/quality.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, ConfirmDialog, Empty, ErrorBox, Field, PageHeader, StatusBadge, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDateTime, fmtQty } from '../format.ts';

type Filter = 'PENDENTE' | 'APROVADA' | 'REPROVADA';

/** Scrap replacement requests: PPCP approves (new order, origin OR) or rejects with a reason for Comercial. */
export default function Replacements() {
  const { can } = useAuth();
  const [filter, setFilter] = useState<Filter>('PENDENTE');
  const list = useLoad(() => api.get<ReplacementRequest[]>(`/replacements?status=${filter}`), `replacements-${filter}`, { keep: true });
  const [deciding, setDeciding] = useState<{ request: ReplacementRequest; action: 'approve' | 'reject' } | null>(null);
  const [note, setNote] = useState('');

  const decide = async () => {
    if (!deciding) return;
    const ok = await attempt(() => api.post(`/replacements/${deciding.request.id}/${deciding.action}`, { note }), deciding.action === 'approve' ? 'Reposição aprovada: OP emitida' : 'Reposição reprovada');
    setDeciding(null); setNote('');
    if (ok) list.reload();
  };

  return (
    <>
      <PageHeader title="Reposição de refugo" subtitle="Peças refugadas no apontamento. Aprovar emite uma OP de reposição (prioridade alta) ligada ao mesmo pedido; reprovar avisa o Comercial." />
      <ErrorBox error={list.error} />
      <Tabs<Filter> value={filter} onChange={setFilter} options={[{ value: 'PENDENTE', label: 'Aguardando' }, { value: 'APROVADA', label: 'Aprovadas' }, { value: 'REPROVADA', label: 'Reprovadas' }]} />
      <section className="card">
        {list.data?.length === 0 ? <Empty icon="check">Nada aqui.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Quando</th><th>OP / etapa</th><th>Item</th><th className="num">Refugo</th><th>Motivo</th><th>Pedido</th><th>{filter === 'PENDENTE' ? '' : 'Decisão'}</th></tr></thead>
              <tbody>
                {list.data?.map((r) => (
                  <tr key={r.id}>
                    <td className="muted">{fmtDateTime(r.created_at)}{r.created_by_name ? ` · ${r.created_by_name}` : ''}</td>
                    <td><Link to={`/ordens/${r.order_id}`} className="mono strong">{r.order_number}</Link> · {r.process_name}</td>
                    <td><span className="mono">{r.item_code}</span> {r.item_description}</td>
                    <td className="num strong">{fmtQty(r.quantity)} {r.unit}</td>
                    <td>{r.reason ?? '—'}</td>
                    <td>{r.sales_order_id ? <Link to={`/pedidos/${r.sales_order_id}`}>{r.sales_order_number}</Link> : '—'}{r.customer_name ? <div className="muted small">{r.customer_name}</div> : null}</td>
                    <td>
                      {r.status === 'PENDENTE' && can('replacements.decide') && (
                        <div className="page-actions">
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => setDeciding({ request: r, action: 'reject' })}>Reprovar</button>
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => setDeciding({ request: r, action: 'approve' })}>Aprovar</button>
                        </div>
                      )}
                      {r.status !== 'PENDENTE' && (
                        <div><StatusBadge status={r.status} />{r.replacement_order_id ? <> <Link to={`/ordens/${r.replacement_order_id}`} className="mono">{r.replacement_order_number}</Link></> : null}
                          <div className="muted small">{r.decided_by_name}{r.decision_note ? ` — ${r.decision_note}` : ''}</div></div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {deciding && (
        <ConfirmDialog
          title={deciding.action === 'approve' ? `Repor ${fmtQty(deciding.request.quantity)} ${deciding.request.unit} de ${deciding.request.item_code}?` : 'Reprovar reposição?'}
          confirmLabel={deciding.action === 'approve' ? 'Aprovar e emitir OP' : 'Reprovar'}
          tone={deciding.action === 'approve' ? 'ok' : 'danger'}
          disabled={deciding.action === 'reject' && !note.trim()}
          onConfirm={decide} onClose={() => setDeciding(null)}>
          <Field label={deciding.action === 'approve' ? 'Observação (opcional)' : 'Motivo (o Comercial vai ver no pedido)'}>
            <textarea autoFocus className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </ConfirmDialog>
      )}
    </>
  );
}
