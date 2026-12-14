import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MOVEMENT_LABEL, MOVEMENT_TYPES, type Movement, type MovementType } from '../../../server/domain/inventory-types.ts';
import { api, qs } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { MovementTable } from '../components/MovementTable.tsx';
import { Empty, ErrorBox, Field, Loading, PageHeader, toast, useLoad } from '../components/ui.tsx';
import { daysFromToday, fmtDateTime, today } from '../format.ts';

const PAGE_LIMIT = 500;
const FILTERS = ['q', 'type', 'location', 'plate', 'from', 'to', 'item', 'order'] as const;

const csvCell = (value: string | number | null): string => {
  const text = value === null ? '' : String(value);
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Spreadsheet-friendly file (";" and decimal comma, as Excel in Portuguese expects). */
function exportCsv(rows: Movement[]): void {
  const header = ['Data', 'Movimento', 'Item', 'Descrição', 'Qtd', 'Unidade', 'Efeito no estoque', 'Saldo depois', 'Placa', 'Placa destino', 'De', 'Para', 'Documento', 'Quem', 'Observação'];
  const decimal = (v: number) => String(v).replace('.', ',');
  const lines = rows.map((m) => [
    fmtDateTime(m.created_at), MOVEMENT_LABEL[m.type] ?? m.type, m.item_code, m.item_description, decimal(m.qty), m.unit,
    decimal(m.stock_delta), decimal(m.stock_after), m.plate_code, m.to_plate_code, m.from_location_code, m.to_location_code,
    m.document, m.person_name, m.note,
  ].map(csvCell).join(';'));
  const blob = new Blob([`﻿${[header.join(';'), ...lines].join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `movimentacoes-${today()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

/** /movimentacoes: every stock movement (entries, consumption, transfers, sales, adjustments), with filters. */
export default function Movements() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const filters = Object.fromEntries(FILTERS.map((f) => [f, params.get(f)]));
  const key = qs({ ...filters, from: filters.from ?? daysFromToday(-30), limit: PAGE_LIMIT });
  const list = useLoad(() => api.get<Movement[]>(`/movements${key}`), `movements-${key}`, { keep: true });
  const rows = list.data ?? [];

  const set = (patch: Partial<Record<(typeof FILTERS)[number], string>>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, value]) => { if (value) next.set(k, value); else next.delete(k); });
    setParams(next, { replace: true });
  };
  const clear = () => { setQ(''); setParams({}, { replace: true }); };
  const filtered = FILTERS.some((f) => params.get(f));

  return (
    <>
      <PageHeader
        title="Movimentações de estoque"
        subtitle="Histórico de tudo o que entrou, saiu ou mudou de lugar: recebimento, produção, separação, consumo da OP, expedição, transferência, ajuste e manutenção."
        actions={<button type="button" className="btn" disabled={rows.length === 0} onClick={() => { exportCsv(rows); toast(`${rows.length} movimentações exportadas`); }}><Icon name="download" size={16} /> Exportar CSV</button>}
      />
      <ErrorBox error={list.error} />
      <section className="card">
        <form className="toolbar" style={{ flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() }); }}>
          <div className="grow-field search-box">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Item, documento (OP, OV, NF, AJ) ou pessoa" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => set({ q: q.trim() })} />
          </div>
          <Field label="Movimento">
            <select className="input" value={params.get('type') ?? ''} onChange={(e) => set({ type: e.target.value })}>
              <option value="">Todos</option>
              {MOVEMENT_TYPES.map((t: MovementType) => <option key={t} value={t}>{MOVEMENT_LABEL[t]}</option>)}
            </select>
          </Field>
          <Field label="Endereço"><input className="input mono" style={{ maxWidth: 150 }} value={params.get('location') ?? ''} onChange={(e) => set({ location: e.target.value.toUpperCase() })} placeholder="M01_A" /></Field>
          <Field label="Placa"><input className="input mono" style={{ maxWidth: 150 }} inputMode="numeric" value={params.get('plate') ?? ''} onChange={(e) => set({ plate: e.target.value.replace(/\D/g, '').slice(0, 11) })} placeholder="11 dígitos" /></Field>
          <Field label="De"><input className="input" type="date" value={params.get('from') ?? daysFromToday(-30)} onChange={(e) => set({ from: e.target.value })} /></Field>
          <Field label="Até"><input className="input" type="date" value={params.get('to') ?? ''} onChange={(e) => set({ to: e.target.value })} /></Field>
          {filtered && <button type="button" className="btn btn-ghost" onClick={clear}>Limpar filtros</button>}
        </form>
        {(params.get('plate')?.length ?? 11) < 11 && <p className="muted small">A placa tem 11 dígitos.</p>}
        <Loading show={list.loading && !list.data} />
        {list.data && rows.length === 0 && <Empty icon="history">Nenhuma movimentação com esses filtros.</Empty>}
        {rows.length > 0 && <MovementTable movements={rows} />}
        {rows.length >= PAGE_LIMIT && <p className="muted small">Mostrando as {PAGE_LIMIT} mais recentes: refine os filtros (datas, item, endereço) para ver as demais.</p>}
      </section>
    </>
  );
}
