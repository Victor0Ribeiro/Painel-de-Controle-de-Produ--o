import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ReplacementRequest } from '../../../server/domain/quality.ts';
import type { ApprovalLine, Customer, SalesOrder } from '../../../server/domain/sales.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { attempt, ConfirmDialog, ErrorBox, Field, ItemSearch, Loading, PageHeader, StatusBadge, useLoad } from '../components/ui.tsx';
import { daysFromToday, fmtDate, fmtDateTime, fmtQty, today } from '../format.ts';

interface Line { itemId: number; code: string; description: string; unit: string; quantity: string }
interface Draft { customerId: number | null; customerRef: string; dueDate: string; notes: string; lines: Line[] }

const DEFAULT_LEAD_DAYS = 30;
const newDraft = (): Draft => ({ customerId: null, customerRef: '', dueDate: daysFromToday(DEFAULT_LEAD_DAYS), notes: '', lines: [] });

const toDraft = (o: SalesOrder): Draft => ({
  customerId: o.customer_id, customerRef: o.customer_ref ?? '', dueDate: o.due_date, notes: o.notes ?? '',
  lines: o.items.map((l) => ({ itemId: l.item_id, code: l.item_code, description: l.item_description, unit: l.unit, quantity: String(l.quantity) })),
});

const toBody = (d: Draft) => ({
  customerId: d.customerId, customerRef: d.customerRef, dueDate: d.dueDate, notes: d.notes,
  lines: d.lines.map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity.replace(',', '.')) })),
});

/** One sales order: editable while a draft (Comercial/PPCP), read-only after it is sent. */
export default function SalesOrderEdit() {
  const { id } = useParams();
  const isNew = !id;
  const { can } = useAuth();
  const navigate = useNavigate();
  const order = useLoad(() => (id ? api.get<SalesOrder>(`/sales-orders/${id}`) : Promise.resolve(undefined)), `sales-order-${id ?? 'new'}`);
  const customers = useLoad(() => api.get<Customer[]>('/customers'), 'customers');
  const nextNumber = useLoad(() => (isNew ? api.get<{ number: string }>('/sales-orders/next-number') : Promise.resolve(null)), `sales-next-number-${isNew}`);
  const [draft, setDraft] = useState<Draft>(newDraft);
  const [confirm, setConfirm] = useState<'send' | 'cancel' | 'approve' | 'reject' | null>(null);
  const [reason, setReason] = useState('');
  const replacements = useLoad(() => (id ? api.get<ReplacementRequest[]>(`/replacements?salesOrderId=${id}`) : Promise.resolve([])), `sales-replacements-${id ?? 'new'}`);
  const canApprove = can('sales.approve') && order.data?.status === 'ENVIADA';
  const plan = useLoad(() => (canApprove ? api.get<ApprovalLine[]>(`/sales-orders/${id}/approval`) : Promise.resolve([])), `approval-${id}-${canApprove}`);

  useEffect(() => { if (order.data) setDraft(toDraft(order.data)); }, [order.data]);

  const status = order.data?.status ?? 'RASCUNHO';
  const editable = can('sales.write') && status === 'RASCUNHO';
  const cancellable = (can('sales.write') && (status === 'RASCUNHO' || status === 'ENVIADA')) || (can('sales.approve') && status === 'APROVADA');
  const validLines = draft.lines.length > 0 && draft.lines.every((l) => Number(l.quantity.replace(',', '.')) > 0);
  const ready = draft.customerId !== null && !!draft.dueDate && validLines;

  const save = async (): Promise<SalesOrder | undefined> => {
    const body = toBody(draft);
    const saved = await attempt(() => (isNew ? api.post<SalesOrder>('/sales-orders', body) : api.put<SalesOrder>(`/sales-orders/${id}`, body)), 'Pedido salvo');
    if (saved && isNew) navigate(`/pedidos/${saved.id}`, { replace: true });
    if (saved && !isNew) order.setData(saved);
    return saved;
  };

  const send = async () => {
    const saved = await save();
    if (!saved) return;
    const sent = await attempt(() => api.post<SalesOrder>(`/sales-orders/${saved.id}/send`, {}), `Pedido ${saved.number} enviado ao PPCP`);
    setConfirm(null);
    if (sent) navigate(`/pedidos/${sent.id}`, { replace: true });
    if (sent && !isNew) order.setData(sent);
  };

  const cancel = async () => {
    const done = await attempt(() => api.post<SalesOrder>(`/sales-orders/${id}/cancel`, {}), 'Pedido cancelado');
    setConfirm(null);
    if (done) order.setData(done);
  };

  const decide = async (action: 'approve' | 'reject') => {
    const body = action === 'reject' ? { reason } : {};
    const done = await attempt(() => api.post<SalesOrder>(`/sales-orders/${id}/${action}`, body), action === 'approve' ? 'Pedido aprovado' : 'Pedido reprovado');
    setConfirm(null);
    if (done) order.setData(done);
  };

  const setLine = (index: number, quantity: string) =>
    setDraft({ ...draft, lines: draft.lines.map((l, i) => (i === index ? { ...l, quantity } : l)) });
  const removeLine = (index: number) => setDraft({ ...draft, lines: draft.lines.filter((_, i) => i !== index) });
  const addItem = (item: { id: number; code: string; description: string; unit: string }) => {
    if (draft.lines.some((l) => l.itemId === item.id)) return;
    setDraft({ ...draft, lines: [...draft.lines, { itemId: item.id, code: item.code, description: item.description, unit: item.unit, quantity: '1' }] });
  };

  const showProgress = status === 'APROVADA' || status === 'EXPEDIDA';
  const activeCustomers = (customers.data ?? []).filter((c) => c.active || c.id === draft.customerId);
  const title = isNew ? 'Novo pedido de venda' : order.data?.number ?? 'Pedido de venda';

  return (
    <>
      <PageHeader
        back={{ to: '/pedidos', label: 'Pedidos de venda' }}
        title={<>{title} {!isNew && order.data && <StatusBadge status={status} />}</>}
        subtitle={order.data
          ? `Lançado em ${fmtDateTime(order.data.created_at)}${order.data.created_by_name ? ` por ${order.data.created_by_name}` : ''}${order.data.sent_at ? ` · enviado ao PPCP em ${fmtDateTime(order.data.sent_at)}` : ''}`
          : 'Escolha o cliente, o prazo e os produtos. Salve como rascunho ou envie direto ao PPCP.'}
        actions={<>
          {cancellable && !isNew && <button type="button" className="btn btn-danger" onClick={() => setConfirm('cancel')}>Cancelar pedido</button>}
          {editable && <button type="button" className="btn" disabled={!ready} onClick={() => void save()}>Salvar rascunho</button>}
          {editable && <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => setConfirm('send')}>Enviar ao PPCP</button>}
        </>}
      />
      <ErrorBox error={order.error ?? customers.error} />
      <Loading show={!isNew && !order.data && !order.error} />

      {order.data?.status === 'REPROVADA' && (
        <div className="error-box" role="alert">
          <strong>Reprovado pelo PPCP{order.data.decided_by_name ? ` (${order.data.decided_by_name})` : ''}:</strong> {order.data.rejection_reason}
        </div>
      )}

      {canApprove && plan.data && (
        <section className="card">
          <div className="card-head">
            <h2>Aprovação do PPCP</h2>
            <div className="page-actions">
              <button type="button" className="btn btn-danger" onClick={() => setConfirm('reject')}>Reprovar</button>
              <button type="button" className="btn btn-primary" onClick={() => setConfirm('approve')}>Aprovar e emitir OPs</button>
            </div>
          </div>
          <p className="muted">O que tem livre no estoque fica reservado para este pedido; o resto vira OP (com as OPs filhas dos componentes), com o prazo do pedido.</p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Produto</th><th className="num">Pedido</th><th className="num">Livre no estoque</th><th className="num">Reservar</th><th className="num">Produzir</th></tr></thead>
              <tbody>
                {plan.data.map((l) => (
                  <tr key={l.line_id}>
                    <td><span className="mono strong">{l.item_code}</span> {l.item_description}</td>
                    <td className="num">{fmtQty(l.quantity)} {l.unit}</td>
                    <td className="num">{fmtQty(l.available)}</td>
                    <td className="num">{fmtQty(l.reserve)}</td>
                    <td className="num strong">{l.produce > 0 ? fmtQty(l.produce) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(replacements.data?.length ?? 0) > 0 && (
        <section className="card">
          <div className="card-head"><h2>Refugo e reposição</h2></div>
          <ul className="plain-list">
            {replacements.data?.map((r) => (
              <li key={r.id} className={r.status === 'REPROVADA' ? 'error-box' : undefined}>
                <strong>{fmtQty(r.quantity)} {r.unit} de {r.item_code}</strong> refugadas em {r.process_name} ({r.order_number}) — <StatusBadge status={r.status} />
                {r.status === 'APROVADA' && r.replacement_order_number ? ` reposição na ${r.replacement_order_number}` : ''}
                {r.status === 'REPROVADA' ? ` sem reposição: ${r.decision_note ?? ''}` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}

      {order.data && order.data.orders.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Ordens de produção do pedido</h2></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>OP</th><th>Item</th><th className="num">Qtd.</th><th>Situação</th></tr></thead>
              <tbody>
                {order.data.orders.map((o) => (
                  <tr key={o.id}>
                    <td className="mono strong"><Link to={`/ordens/${o.id}`}>{o.number}</Link>{o.parent_order_id ? <span className="muted"> (filha)</span> : null}{o.origin === 'OR' ? <span className="badge badge-wait no-dot"> reposição</span> : null}</td>
                    <td className="mono">{o.item_code}</td><td className="num">{fmtQty(o.quantity)}</td><td><StatusBadge status={o.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(isNew || order.data) && (
        <>
          <section className="card">
            <div className="form-grid">
              <Field label="Número" hint={isNew ? 'Gerado automaticamente, em sequência, ao salvar' : undefined}>
                <input className="input mono" readOnly disabled value={isNew ? nextNumber.data?.number ?? 'OV-…' : order.data?.number ?? ''} />
              </Field>
              <Field label="Cliente" hint={customers.data?.length === 0 ? 'Cadastre o cliente na tela Clientes' : undefined}>
                <select className="input" disabled={!editable} value={draft.customerId ?? ''}
                  onChange={(e) => setDraft({ ...draft, customerId: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">Selecionar cliente</option>
                  {activeCustomers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.city ? ` — ${c.city}` : ''}</option>)}
                </select>
              </Field>
              <Field label="Pedido do cliente" hint="Número da ordem de compra dele (opcional)">
                <input className="input" disabled={!editable} value={draft.customerRef} onChange={(e) => setDraft({ ...draft, customerRef: e.target.value })} />
              </Field>
              <Field label="Prazo de entrega">
                {editable
                  ? <input className="input" type="date" min={today()} value={draft.dueDate} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })} />
                  : <div className="fact-value">{fmtDate(draft.dueDate)}</div>}
              </Field>
            </div>
            <Field label="Observações">
              <textarea className="input" rows={2} disabled={!editable} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
            </Field>
          </section>

          <section className="card">
            <div className="card-head"><h2>Produtos</h2></div>
            {editable && <ItemSearch types={['ACABADO']} placeholder="Adicionar produto acabado por código ou descrição" onSelect={addItem} />}
            {draft.lines.length === 0 ? <p className="muted">Nenhum produto no pedido ainda.</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>#</th><th>Código</th><th>Descrição</th><th className="num">Quantidade</th><th>Un.</th>{showProgress && <><th className="num">Reservado do estoque</th><th className="num">Expedido</th></>}{editable && <th />}</tr></thead>
                  <tbody>
                    {draft.lines.map((l, i) => (
                      <tr key={l.itemId}>
                        <td className="muted">{i + 1}</td><td className="mono strong">{l.code}</td><td>{l.description}</td>
                        <td className="num">
                          {editable
                            ? <input className="input num" style={{ maxWidth: 110 }} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, e.target.value)} />
                            : fmtQty(Number(l.quantity))}
                        </td>
                        <td>{l.unit}</td>
                        {showProgress && <><td className="num">{fmtQty(order.data?.items[i]?.reserved_qty ?? 0)}</td><td className="num">{fmtQty(order.data?.items[i]?.shipped_qty ?? 0)}</td></>}
                        {editable && <td><button type="button" className="btn-icon" title="Remover" aria-label={`Remover ${l.code}`} onClick={() => removeLine(i)}><Icon name="trash" size={16} /></button></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {confirm === 'send' && (
        <ConfirmDialog title="Enviar ao PPCP?" confirmLabel="Enviar" onConfirm={send} onClose={() => setConfirm(null)}>
          <p>Depois de enviado, o pedido não pode mais ser alterado — só cancelado. O PPCP vai analisar estoque e programar a produção.</p>
        </ConfirmDialog>
      )}
      {confirm === 'approve' && (
        <ConfirmDialog title={`Aprovar ${order.data?.number ?? ''}?`} confirmLabel="Aprovar e emitir OPs" tone="ok" onConfirm={() => decide('approve')} onClose={() => setConfirm(null)}>
          <p>Reserva o estoque livre para este pedido e emite as OPs do que falta.</p>
        </ConfirmDialog>
      )}
      {confirm === 'reject' && (
        <ConfirmDialog title={`Reprovar ${order.data?.number ?? ''}?`} confirmLabel="Reprovar" tone="danger" disabled={!reason.trim()} onConfirm={() => decide('reject')} onClose={() => setConfirm(null)}>
          <Field label="Motivo (o Comercial vai ver)"><textarea autoFocus className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </ConfirmDialog>
      )}
      {confirm === 'cancel' && (
        <ConfirmDialog title={`Cancelar ${order.data?.number ?? 'pedido'}?`} confirmLabel="Cancelar pedido" tone="danger" onConfirm={cancel} onClose={() => setConfirm(null)}>
          <p>O pedido fica registrado como cancelado e não pode ser reaberto.{status === 'APROVADA' ? ' As OPs dele também serão canceladas (só é possível se nenhuma começou).' : ''}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
