import { useState } from 'react';
import type { QualityReport, QualityRow, QualityTotals } from '../../../server/domain/quality.ts';
import { api } from '../api.ts';
import { Empty, ErrorBox, Field, Kpi, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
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

/** Quality indicators from the shop-floor reports: rework %, scrap %, first pass yield. */
export default function Quality() {
  const [from, setFrom] = useState(daysFromToday(-30));
  const [to, setTo] = useState(today());
  const [group, setGroup] = useState<Group>('by_process');
  const report = useLoad(() => api.get<QualityReport>(`/quality?from=${from}&to=${to}`), `quality-${from}-${to}`);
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
    </>
  );
}
