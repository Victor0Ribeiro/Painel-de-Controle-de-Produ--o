import { useState } from 'react';
import type { ParetoRow, QualityReport, QualityRow, QualityTotals } from '../../../server/domain/quality.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, Field, Kpi, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { daysFromToday, fmtQty, today } from '../format.ts';

type Group = 'by_process' | 'by_person' | 'by_item';
const pct = (value: number): string => `${(value * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

const SLICES = [
  { key: 'good', label: 'Boas de primeira', color: 'var(--ok)' },
  { key: 'rework', label: 'Retrabalho', color: 'var(--warn)' },
  { key: 'scrap', label: 'Refugo', color: 'var(--danger)' },
] as const;

/** Donut of pieces by result. Each slice is labelled with its share, so colour is never the only cue. */
function Donut({ totals }: { totals: QualityTotals }) {
  const radius = 60;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div style={{ display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap' }}>
      <svg width="160" height="160" viewBox="0 0 160 160" role="img" aria-label="Peças por resultado">
        <g transform="rotate(-90 80 80)">
          {SLICES.map((s) => {
            const share = totals.total > 0 ? totals[s.key] / totals.total : 0;
            const dash = share * circumference;
            const el = <circle key={s.key} cx="80" cy="80" r={radius} fill="none" stroke={s.color} strokeWidth="26" strokeDasharray={`${dash} ${circumference - dash}`} strokeDashoffset={-offset} />;
            offset += dash;
            return el;
          })}
        </g>
        <text x="80" y="76" textAnchor="middle" fontSize="20" fontWeight="700" fill="currentColor">{fmtQty(totals.total)}</text>
        <text x="80" y="96" textAnchor="middle" fontSize="11" fill="currentColor" opacity="0.7">peças</text>
      </svg>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
        {SLICES.map((s) => (
          <li key={s.key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ width: 12, height: 12, borderRadius: 3, background: s.color }} />
            <span>{s.label}: <strong>{fmtQty(totals[s.key])}</strong> ({pct(totals.total > 0 ? totals[s.key] / totals.total : 0)})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Pareto of pieces per reason: bars sorted from the biggest cause, with its share and the running total.
 * The causes that add up to the first 80% are flagged: fixing those removes most of the loss.
 */
function Pareto({ title, rows, color, unitLabel }: { title: string; rows: ParetoRow[]; color: string; unitLabel: string }) {
  const max = rows[0]?.quantity ?? 0;
  return (
    <section className="card">
      <div className="card-head"><h2>{title}</h2></div>
      {rows.length === 0 ? <Empty icon="check">Nenhuma peça {unitLabel} no período.</Empty> : (
        <ol className="pareto">
          {rows.map((r, i) => {
            const vital = i === 0 || rows[i - 1].cumulative < 0.8;
            return (
              <li key={r.key} className={vital ? 'pareto-row vital' : 'pareto-row'} title={`${r.label}: ${fmtQty(r.quantity)} peças · ${pct(r.share)} · acumulado ${pct(r.cumulative)}`}>
                <span className="pareto-label">{r.label}</span>
                <span className="pareto-track"><span className="pareto-bar" style={{ width: `${max > 0 ? (r.quantity / max) * 100 : 0}%`, background: color }} /></span>
                <span className="pareto-value"><strong>{fmtQty(r.quantity)}</strong> <span className="muted">{pct(r.share)}</span></span>
                <span className="pareto-cum muted">acum. {pct(r.cumulative)}</span>
              </li>
            );
          })}
        </ol>
      )}
      {rows.length > 1 && <p className="muted small">Em destaque: os motivos que somam os primeiros 80% das peças.</p>}
    </section>
  );
}

interface DefectReason { id: number; name: string; position: number; active: number }

/** Reasons the operators choose when they report scrap or rework (PPCP / Engenharia keep the list). */
function ReasonsCard() {
  const reasons = useLoad(() => api.get<DefectReason[]>('/defect-reasons?all=1'), 'defect-reasons-all');
  const [name, setName] = useState('');
  const add = async () => {
    const created = await attempt(() => api.post('/defect-reasons', { name: name.trim() }), 'Motivo cadastrado');
    if (created) { setName(''); reasons.reload(); }
  };
  const toggle = async (r: DefectReason) => {
    const done = await attempt(() => api.put(`/defect-reasons/${r.id}`, { name: r.name, active: !r.active }), r.active ? 'Motivo desativado' : 'Motivo reativado');
    if (done) reasons.reload();
  };
  return (
    <section className="card">
      <div className="card-head"><h2>Motivos de refugo e retrabalho</h2></div>
      <ErrorBox error={reasons.error} />
      <div className="chips">
        {reasons.data?.map((r) => (
          <button type="button" key={r.id} className={`chip ${r.active ? '' : 'chip-off'}`} onClick={() => void toggle(r)} title={r.active ? 'Clique para desativar' : 'Clique para reativar'}>
            {r.name}{r.active ? '' : ' (inativo)'}
          </button>
        ))}
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <input className="input" style={{ maxWidth: 280 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Novo motivo" maxLength={60} />
        <button type="button" className="btn" disabled={!name.trim()} onClick={() => void add()}>Adicionar</button>
      </div>
      <p className="muted small">Desativar tira o motivo da lista do apontamento; o histórico continua com o nome.</p>
    </section>
  );
}

/** Quality indicators from the shop-floor reports: rework %, scrap %, first pass yield, Pareto of reasons. */
export default function Quality() {
  const [from, setFrom] = useState(daysFromToday(-30));
  const [to, setTo] = useState(today());
  const [group, setGroup] = useState<Group>('by_process');
  const { can } = useAuth();
  const report = useLoad(() => api.get<QualityReport>(`/quality?from=${from}&to=${to}`), `quality-${from}-${to}`, { keep: true });
  const t = report.data?.totals;
  const rows: QualityRow[] = report.data?.[group] ?? [];

  return (
    <>
      <PageHeader title="Indicadores de qualidade" subtitle="Tudo vem dos apontamentos: boas, retrabalho e refugo. FPY = boas de primeira ÷ total apontado." />
      <section className="card">
        <div className="form-grid">
          <Field label="De"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Até"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
      </section>
      <ErrorBox error={report.error} />
      {t && (t.total === 0 ? <section className="card"><Empty icon="target">Nenhum apontamento no período.</Empty></section> : (
        <>
          <div className="kpis">
            <Kpi label="FPY (boas de primeira)" value={pct(t.fpy)} icon="check" tone="ok" />
            <Kpi label="Retrabalho" value={pct(t.rework_rate)} icon="rotate" tone="warn" />
            <Kpi label="Refugo" value={pct(t.scrap_rate)} icon="trash" tone="danger" />
            <Kpi label="Peças apontadas" value={fmtQty(t.total)} icon="layers" />
          </div>
          <section className="card"><div className="card-head"><h2>Peças por resultado</h2></div><Donut totals={t} /></section>
          <div className="grid-2">
            <Pareto title="Refugo por motivo" rows={report.data?.scrap_reasons ?? []} color="var(--danger)" unitLabel="refugada" />
            <Pareto title="Retrabalho por motivo" rows={report.data?.rework_reasons ?? []} color="var(--warn)" unitLabel="para retrabalho" />
          </div>
          <section className="card">
            <Tabs<Group> value={group} onChange={setGroup} options={[{ value: 'by_process', label: 'Por processo' }, { value: 'by_person', label: 'Por pessoa' }, { value: 'by_item', label: 'Por item' }]} />
            <div className="table-wrap">
              <table>
                <thead><tr><th>{group === 'by_process' ? 'Processo' : group === 'by_person' ? 'Pessoa' : 'Item'}</th><th className="num">Total</th><th className="num">Boas</th><th className="num">Retrabalho</th><th className="num">Refugo</th><th className="num">FPY</th><th className="num">% retrabalho</th><th className="num">% refugo</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key}>
                      <td className="strong">{r.label}</td><td className="num">{fmtQty(r.total)}</td><td className="num">{fmtQty(r.good)}</td>
                      <td className="num">{fmtQty(r.rework)}</td><td className="num">{fmtQty(r.scrap)}</td><td className="num strong">{pct(r.fpy)}</td>
                      <td className="num">{pct(r.rework_rate)}</td><td className="num">{pct(r.scrap_rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ))}
      {can('quality.reasons') && <ReasonsCard />}
    </>
  );
}
