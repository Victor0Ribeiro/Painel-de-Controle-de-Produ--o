import { useState } from 'react';
import type { Item } from '../../../server/domain/items.ts';
import {
  CAUSE_LABEL, CAUSES, isExternal, RESOURCE_KIND_LABEL, RESOURCE_KINDS,
  type Cause, type MaintenanceDetail, type ResourceKind,
} from '../../../server/domain/maintenance-types.ts';
import type { Operator } from '../../../server/domain/resources.ts';
import { api } from '../api.ts';
import { fmtQty } from '../format.ts';
import { Icon } from './icons.tsx';
import { fmtHours, fmtMoney, PhotoButton, PhotoGallery } from './MaintenanceUi.tsx';
import { attempt, ErrorBox, Field, ItemSearch, OperatorPicker, useLoad } from './ui.tsx';

/*
 * Closing documentation of a ticket: what was done, by whom and for how long, when, parts from
 * the warehouse (leave the stock), parts bought outside and outside services (cost), photos of
 * the finished job, and the loss of a stopped machine. Nothing can be closed without it.
 */

interface ResourceRow { key: number; kind: ResourceKind; item: Item | null; description: string; quantity: string; unitCost: string; supplier: string }

const pad = (n: number) => String(n).padStart(2, '0');
/** "Now" for a datetime-local field, in the browser's time (the factory's). */
function localNow(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const toInput = (stamp: string | null): string => (stamp ? stamp.slice(0, 16).replace(' ', 'T') : '');
const num = (value: string): number => Number(value.replace(',', '.'));
const hoursFrom = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 3_600_000;

let rowKey = 0;
const emptyRow = (kind: ResourceKind): ResourceRow => ({ key: ++rowKey, kind, item: null, description: '', quantity: '1', unitCost: '', supplier: '' });

export function CloseForm({ order, onClosed, onCancel, onPhotos }: {
  order: MaintenanceDetail;
  onClosed: (detail: MaintenanceDetail) => void;
  onCancel: () => void;
  onPhotos: (detail: MaintenanceDetail) => void;
}) {
  const operators = useLoad(() => api.get<Operator[]>('/maintenance/workers'), 'maintenance-workers');
  const [solution, setSolution] = useState('');
  const [cause, setCause] = useState<Cause>(order.reported_cause);
  const [workStart, setWorkStart] = useState(toInput(order.started_at) || localNow());
  const [workEnd, setWorkEnd] = useState(localNow());
  const [releasedAt, setReleasedAt] = useState(localNow());
  const [rate, setRate] = useState(order.machine_downtime_cost_per_hour?.toString() ?? '');
  const [workerIds, setWorkerIds] = useState<number[]>([]);
  const [hours, setHours] = useState<Record<number, string>>({});
  const [rows, setRows] = useState<ResourceRow[]>([]);
  const [busy, setBusy] = useState(false);

  const closingPhotos = order.photos.filter((p) => p.stage === 'ENCERRAMENTO');
  const defaultHours = Math.max(0, Math.round(hoursFrom(workStart, workEnd) * 10) / 10);
  const hoursOf = (id: number): number => num(hours[id] ?? String(defaultHours));
  const externalCost = rows.filter((r) => isExternal(r.kind)).reduce((sum, r) => sum + (num(r.quantity) || 0) * (num(r.unitCost) || 0), 0);
  const stoppedHours = order.machine_stopped ? Math.max(0, (Date.parse(releasedAt) - Date.parse(order.opened_at.replace(' ', 'T'))) / 3_600_000) : 0;
  const loss = order.machine_stopped && rate ? stoppedHours * num(rate) : null;
  const update = (key: number, patch: Partial<ResourceRow>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const missing = [
    !solution.trim() && 'o que foi feito',
    workerIds.length === 0 && 'quem trabalhou',
    workerIds.some((id) => !(hoursOf(id) > 0)) && 'as horas de cada pessoa',
    closingPhotos.length === 0 && 'uma foto do serviço',
    order.checklist.some((c) => !c.result) && 'o checklist completo',
    rows.some((r) => (r.kind === 'PECA_ESTOQUE' ? !r.item : !r.description.trim() || r.unitCost === '')) && 'os dados das peças/serviços',
  ].filter(Boolean) as string[];

  const submit = async () => {
    setBusy(true);
    const body = {
      solution, confirmedCause: cause, workStart, workEnd,
      releasedAt: order.machine_stopped ? releasedAt : null,
      downtimeCostPerHour: order.machine_stopped && rate !== '' ? num(rate) : null,
      workers: workerIds.map((id) => ({ operatorId: id, hours: hoursOf(id) })),
      resources: rows.map((r) => ({
        kind: r.kind, itemId: r.item?.id ?? null, description: r.description || null, quantity: num(r.quantity),
        unitCost: isExternal(r.kind) ? num(r.unitCost) : null, supplier: r.supplier || null,
      })),
    };
    const closed = await attempt(() => api.post<MaintenanceDetail>(`/maintenance/${order.id}/close`, body), `Chamado ${order.number} encerrado`);
    setBusy(false);
    if (closed) onClosed(closed);
  };

  return (
    <section className="card close-card">
      <div className="card-head"><h2><Icon name="check" size={18} /> Encerrar chamado</h2></div>
      <ErrorBox error={operators.error} />
      <div className="stack" style={{ gap: 16 }}>
        <Field label="O que foi feito">
          <textarea className="input" rows={4} maxLength={4000} value={solution} onChange={(e) => setSolution(e.target.value)} placeholder="Ex.: troca do rolamento do eixo principal, lubrificação e teste de 30 min" />
        </Field>
        <div className="form-grid">
          <Field label="Causa confirmada">
            <select className="input" value={cause} onChange={(e) => setCause(e.target.value as Cause)}>
              {CAUSES.map((c) => <option key={c} value={c}>{CAUSE_LABEL[c]}</option>)}
            </select>
          </Field>
          <Field label="Início do serviço"><input className="input" type="datetime-local" value={workStart} onChange={(e) => setWorkStart(e.target.value)} /></Field>
          <Field label="Fim do serviço"><input className="input" type="datetime-local" value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} /></Field>
        </div>

        <div className="field">
          <span className="field-label">Com quem (e horas de cada um)</span>
          <OperatorPicker operators={operators.data ?? []} value={workerIds} onChange={setWorkerIds} placeholder="Selecionar quem trabalhou" />
          {workerIds.length > 0 && (
            <div className="worker-hours">
              {workerIds.map((id) => (
                <label key={id} className="row small">
                  <span className="grow">{operators.data?.find((o) => o.id === id)?.name ?? `#${id}`}</span>
                  <input className="input input-sm num" style={{ width: 90 }} inputMode="decimal" value={hours[id] ?? String(defaultHours)}
                    onChange={(e) => setHours({ ...hours, [id]: e.target.value })} aria-label="Horas" /> h
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="field">
          <span className="field-label">Peças e serviços</span>
          {rows.map((r) => (
            <div key={r.key} className="resource-row">
              <select className="input input-sm" value={r.kind} onChange={(e) => update(r.key, { kind: e.target.value as ResourceKind, item: null })} aria-label="Tipo">
                {RESOURCE_KINDS.map((k) => <option key={k} value={k}>{RESOURCE_KIND_LABEL[k]}</option>)}
              </select>
              {r.kind === 'PECA_ESTOQUE' ? (
                r.item
                  ? <span className="grow small"><b className="mono">{r.item.code}</b> {r.item.description} <span className="muted">· estoque {fmtQty(r.item.stock)} {r.item.unit}</span></span>
                  : <div className="grow"><ItemSearch onSelect={(item) => update(r.key, { item })} placeholder="Buscar peça no almoxarifado" /></div>
              ) : (
                <>
                  <input className="input input-sm grow" placeholder={r.kind === 'SERVICO_EXTERNO' ? 'Serviço (ex.: rebobinar motor)' : 'Peça (ex.: rolamento 6205)'} value={r.description} onChange={(e) => update(r.key, { description: e.target.value })} />
                  <input className="input input-sm" style={{ width: 150 }} placeholder="Fornecedor" value={r.supplier} onChange={(e) => update(r.key, { supplier: e.target.value })} />
                </>
              )}
              <input className="input input-sm num" style={{ width: 80 }} inputMode="decimal" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} aria-label="Quantidade" />
              {isExternal(r.kind) && (
                <input className="input input-sm num" style={{ width: 110 }} inputMode="decimal" placeholder="R$ unitário" value={r.unitCost} onChange={(e) => update(r.key, { unitCost: e.target.value })} aria-label="Custo unitário" />
              )}
              <button type="button" className="btn-icon" onClick={() => setRows(rows.filter((x) => x.key !== r.key))} aria-label="Remover"><Icon name="trash" size={16} /></button>
            </div>
          ))}
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => setRows([...rows, emptyRow('PECA_ESTOQUE')])}><Icon name="plus" size={14} /> Peça do almoxarifado</button>
            <button type="button" className="btn btn-sm" onClick={() => setRows([...rows, emptyRow('PECA_EXTERNA')])}><Icon name="plus" size={14} /> Peça comprada fora</button>
            <button type="button" className="btn btn-sm" onClick={() => setRows([...rows, emptyRow('SERVICO_EXTERNO')])}><Icon name="plus" size={14} /> Serviço de terceiro</button>
          </div>
          <span className="field-hint">Peças do almoxarifado saem do estoque ao encerrar e não entram no custo; peças e serviços de fora entram no custo.</span>
        </div>

        {order.machine_stopped === 1 && (
          <div className="form-grid">
            <Field label="Máquina liberada em" hint={`Parada desde a abertura: ${fmtHours(stoppedHours)}`}>
              <input className="input" type="datetime-local" value={releasedAt} onChange={(e) => setReleasedAt(e.target.value)} />
            </Field>
            <Field label="Prejuízo por hora parada (R$)" hint={order.machine_downtime_cost_per_hour == null ? 'Sem valor no cadastro da máquina' : 'Do cadastro da máquina'}>
              <input className="input num" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
            </Field>
          </div>
        )}

        <div className="field">
          <span className="field-label">Fotos do serviço feito (obrigatório)</span>
          <PhotoGallery photos={closingPhotos} />
          <div><PhotoButton orderId={order.id} stage="ENCERRAMENTO" label="Tirar ou escolher foto" onDone={onPhotos} /></div>
        </div>

        <div className="close-summary">
          <span>Custo externo: <b>{fmtMoney(externalCost)}</b></span>
          {order.machine_stopped === 1 && <span>Prejuízo da parada: <b>{loss === null ? '—' : fmtMoney(loss)}</b></span>}
          <span>Total para a empresa: <b>{fmtMoney(externalCost + (loss ?? 0))}</b></span>
        </div>
        {missing.length > 0 && <p className="small muted">Falta informar: {missing.join(', ')}.</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onCancel}>Voltar</button>
          <button type="button" className="btn btn-primary" disabled={busy || missing.length > 0} onClick={() => void submit()}>{busy ? 'Encerrando…' : 'Encerrar chamado'}</button>
        </div>
      </div>
    </section>
  );
}
