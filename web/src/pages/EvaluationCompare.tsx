import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  groupScore, sectorScore,
  type EvalPerson, type EvalSector, type EvalSkill, type GroupScore,
} from '../../../server/domain/evaluation.ts';
import type { BehaviorNote } from '../../../server/domain/people.ts';
import { api } from '../api.ts';
import { RADAR_MAX_SERIES, RadarChart, SeriesSwatch, type RadarSeries } from '../components/RadarChart.tsx';
import { Icon } from '../components/icons.tsx';
import { fmtDateTime } from '../format.ts';

/*
 * "Comparar": radar (teia) chart of several people or several sectors, skill by skill.
 * Each selected entity keeps its color slot while it stays selected (color follows the entity,
 * never its position). "Exportar PDF" prints a report with the chart, legend, table and notes.
 */

type Mode = 'people' | 'sectors';
interface Picked { id: number; slot: number }
type NotesState = Record<number, BehaviorNote[] | 'erro'>;
interface Entity { id: number; label: string; detail: string; score: GroupScore }

export const fmtScore = (value: number | null | undefined): string => (value === null || value === undefined ? '—' : value.toFixed(1).replace('.', ','));

/** Lowest free color slot, so a removed entity frees its color for the next one. */
function freeSlot(picked: readonly Picked[]): number {
  const used = new Set(picked.map((p) => p.slot));
  for (let slot = 0; slot < RADAR_MAX_SERIES; slot += 1) if (!used.has(slot)) return slot;
  return -1;
}

export function EvaluationCompare({ skills, sectors, people, onClose }: {
  skills: EvalSkill[];
  sectors: EvalSector[];
  people: EvalPerson[];
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>('people');
  const [picked, setPicked] = useState<Record<Mode, Picked[]>>({ people: [], sectors: [] });
  const [query, setQuery] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const notes = usePeopleNotes(mode === 'people' ? picked.people.map((p) => p.id) : []);

  const skillIds = useMemo(() => skills.map((s) => s.id), [skills]);
  const sectorName = (id: number | null) => sectors.find((s) => s.id === id)?.name ?? 'sem setor';
  const current = picked[mode];

  const entities: Entity[] = current.map(({ id }) => {
    if (mode === 'people') {
      const person = people.find((p) => p.id === id);
      return { id, label: person?.name ?? `#${id}`, detail: person ? `${person.registration} · ${sectorName(person.sector_id)}` : '', score: groupScore(person ? [person] : [], skillIds) };
    }
    const sector = sectors.find((s) => s.id === id);
    const score = sector ? sectorScore(sector, people, skillIds) : groupScore([], skillIds);
    return { id, label: sector?.name ?? `#${id}`, detail: peopleCount(score.members), score };
  });
  const series: RadarSeries[] = entities.map((e, i) => ({ key: `${mode}-${e.id}`, label: e.label, slot: current[i].slot, values: e.score.bySkill }));
  const focus = hover ?? pinned;

  const toggle = (id: number) => {
    setPicked((prev) => {
      const list = prev[mode];
      if (list.some((p) => p.id === id)) return { ...prev, [mode]: list.filter((p) => p.id !== id) };
      const slot = freeSlot(list);
      return slot < 0 ? prev : { ...prev, [mode]: [...list, { id, slot }] };
    });
  };
  const switchMode = (next: Mode) => { setMode(next); setHover(null); setPinned(null); setQuery(''); };

  usePrint(printing, () => setPrinting(false));

  const options = mode === 'people'
    ? people.filter((p) => matches(`${p.name} ${p.registration} ${sectorName(p.sector_id)}`, query)).map((p) => ({ id: p.id, label: p.name, detail: `${p.registration} · ${sectorName(p.sector_id)}` }))
    : sectors.filter((s) => matches(s.name, query)).map((s) => ({ id: s.id, label: s.name, detail: peopleCount(people.filter((p) => p.sector_id === s.id).length) }));
  const full = current.length >= RADAR_MAX_SERIES;

  return (
    <section className="card compare-card">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Comparar no gráfico de teia</h2>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm" disabled={entities.length === 0} onClick={() => setPrinting(true)} title="Abre a impressão: escolha “Salvar como PDF”">
            <Icon name="download" size={15} /> Exportar PDF
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Fechar</button>
        </div>
      </div>

      <div className="chips" style={{ marginBottom: 12 }}>
        <button type="button" className={`chip ${mode === 'people' ? 'active' : ''}`} onClick={() => switchMode('people')}>Colaboradores</button>
        <button type="button" className={`chip ${mode === 'sectors' ? 'active' : ''}`} onClick={() => switchMode('sectors')}>Setores (médias)</button>
      </div>

      <div className="compare-layout">
        <div className="compare-picker">
          <input className="input input-sm" placeholder={mode === 'people' ? 'Buscar pessoa, matrícula ou setor' : 'Buscar setor'} value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="small muted">{current.length} de {RADAR_MAX_SERIES} selecionados</div>
          <ul className="compare-options">
            {options.map((o) => {
              const slot = current.find((p) => p.id === o.id)?.slot;
              const checked = slot !== undefined;
              return (
                <li key={o.id}>
                  <label className={!checked && full ? 'disabled' : ''}>
                    <input type="checkbox" checked={checked} disabled={!checked && full} onChange={() => toggle(o.id)} />
                    {checked ? <SeriesSwatch slot={slot} /> : <span className="swatch-gap" />}
                    <span><span className="strong">{o.label}</span> <span className="muted small">{o.detail}</span></span>
                  </label>
                </li>
              );
            })}
            {options.length === 0 && <li className="muted small">Nada encontrado.</li>}
          </ul>
        </div>

        <div className="compare-chart">
          {entities.length === 0 ? (
            <p className="muted">Selecione {mode === 'people' ? 'colaboradores' : 'setores'} ao lado para ver o comparativo. Cada um recebe uma cor.</p>
          ) : (
            <>
              <Legend entities={entities} series={series} focus={focus} onHover={setHover} onPin={(key) => setPinned((p) => (p === key ? null : key))} />
              <RadarChart axes={skills.map((s) => ({ id: s.id, label: s.name }))} series={series} focus={focus} onFocus={setHover} />
              {entities.length > 3 && <p className="small muted">Com mais de 3 linhas, passe o mouse ou toque num nome da legenda para destacar só ele.</p>}
            </>
          )}
        </div>
      </div>

      {entities.length > 0 && <ScoreTable skills={skills} entities={entities} series={series} />}
      {mode === 'people' && entities.length > 0 && <NotesBlock entities={entities} series={series} notes={notes} />}

      {printing && createPortal(
        <PrintReport mode={mode} skills={skills} entities={entities} series={series} notes={notes} />,
        document.body,
      )}
    </section>
  );
}

const peopleCount = (n: number) => `${n} ${n === 1 ? 'pessoa' : 'pessoas'}`;
const normalize = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const matches = (text: string, query: string) => normalize(text).includes(normalize(query.trim()));

function Legend({ entities, series, focus, onHover, onPin }: {
  entities: Entity[]; series: RadarSeries[]; focus: string | null;
  onHover: (key: string | null) => void; onPin: (key: string) => void;
}) {
  return (
    <ul className="radar-legend">
      {entities.map((e, i) => {
        const s = series[i];
        return (
          <li key={s.key}>
            <button type="button" className={focus && focus !== s.key ? 'dim' : ''} aria-pressed={focus === s.key}
              onMouseEnter={() => onHover(s.key)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(s.key)} onBlur={() => onHover(null)}
              onClick={() => onPin(s.key)}>
              <SeriesSwatch slot={s.slot} />
              <span className="strong">{e.label}</span>
              <span className="muted small">média {fmtScore(e.score.average)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Table view of the same numbers: required next to the chart (colors alone are not enough). */
function ScoreTable({ skills, entities, series }: { skills: EvalSkill[]; entities: Entity[]; series: RadarSeries[] }) {
  return (
    <div className="table-wrap" style={{ marginTop: 14 }}>
      <table>
        <thead>
          <tr>
            <th>Habilidade</th>
            {entities.map((e, i) => <th key={series[i].key} className="num"><span className="th-series"><SeriesSwatch slot={series[i].slot} />{e.label}</span></th>)}
          </tr>
        </thead>
        <tbody>
          {skills.map((skill) => (
            <tr key={skill.id}>
              <td>{skill.name}</td>
              {entities.map((e, i) => <td key={series[i].key} className="num">{fmtScore(e.score.bySkill[skill.id])}</td>)}
            </tr>
          ))}
          <tr className="strong">
            <td>Média</td>
            {entities.map((e, i) => <td key={series[i].key} className="num">{fmtScore(e.score.average)}</td>)}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function NotesBlock({ entities, series, notes }: { entities: Entity[]; series: RadarSeries[]; notes: NotesState }) {
  return (
    <div className="compare-notes">
      <h3>Observações de comportamento</h3>
      {entities.map((e, i) => {
        const list = notes[e.id];
        return (
          <div key={series[i].key} className="compare-note-group">
            <div className="row" style={{ gap: 8, alignItems: 'center' }}><SeriesSwatch slot={series[i].slot} /><span className="strong">{e.label}</span></div>
            {list === undefined && <p className="muted small">Carregando…</p>}
            {list === 'erro' && <p className="muted small">Sem acesso às observações desta pessoa.</p>}
            {Array.isArray(list) && list.length === 0 && <p className="muted small">Nenhuma observação registrada.</p>}
            {Array.isArray(list) && list.length > 0 && (
              <ul className="note-list">
                {list.map((n) => (
                  <li key={n.id}>
                    <div className="small muted">{fmtDateTime(n.created_at)}{n.author_name ? ` · ${n.author_name}` : ''}</div>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{n.note}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Printable report, rendered straight under <body> only while printing (see styles.css). */
function PrintReport({ mode, skills, entities, series, notes }: {
  mode: Mode; skills: EvalSkill[]; entities: Entity[]; series: RadarSeries[]; notes: NotesState;
}) {
  return (
    <div className="print-portal viz-root">
      <h1>Comparativo de avaliações · {mode === 'people' ? 'Colaboradores' : 'Setores'}</h1>
      <p className="muted small">Gerado em {new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · notas de 0 a 10{mode === 'sectors' ? ' · média de todas as pessoas de cada setor' : ''}</p>
      <ul className="radar-legend">
        {entities.map((e, i) => (
          <li key={series[i].key}><span className="legend-item"><SeriesSwatch slot={series[i].slot} /><span className="strong">{e.label}</span><span className="muted small">{e.detail} · média {fmtScore(e.score.average)}</span></span></li>
        ))}
      </ul>
      <div className="print-chart"><RadarChart axes={skills.map((s) => ({ id: s.id, label: s.name }))} series={series} /></div>
      <h2>Avaliações</h2>
      <ScoreTable skills={skills} entities={entities} series={series} />
      {mode === 'people' && <NotesBlock entities={entities} series={series} notes={notes} />}
    </div>
  );
}

/** Loads each selected person's notes once and keeps them while the panel is open. */
function usePeopleNotes(ids: number[]): NotesState {
  const [notes, setNotes] = useState<NotesState>({});
  const key = ids.join(',');
  useEffect(() => {
    for (const id of ids) {
      if (notes[id] !== undefined) continue;
      api.get<BehaviorNote[]>(`/people/${id}/notes`)
        .then((list) => setNotes((prev) => ({ ...prev, [id]: list })))
        .catch(() => setNotes((prev) => ({ ...prev, [id]: 'erro' })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return notes;
}

/** Puts the report alone on the page, opens the print dialog (where "Salvar como PDF" lives) and cleans up. */
function usePrint(active: boolean, onDone: () => void) {
  useEffect(() => {
    if (!active) return undefined;
    const previousTitle = document.title;
    const stamp = new Date().toISOString().slice(0, 10);
    document.title = `Comparativo de avaliações ${stamp}`;
    document.body.classList.add('printing-report');
    window.addEventListener('afterprint', onDone);
    const frame = requestAnimationFrame(() => window.print());
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('afterprint', onDone);
      document.body.classList.remove('printing-report');
      document.title = previousTitle;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
