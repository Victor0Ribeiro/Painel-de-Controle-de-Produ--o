import { useMemo, useState } from 'react';
import {
  groupScore, personAverage, sectorScore, teamScore,
  type EvalPerson, type EvalSector, type EvalSkill, type GroupScore,
} from '../../../server/domain/evaluation.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { attempt, Empty, ErrorBox, PageHeader, useLoad } from '../components/ui.tsx';

interface EvaluationData {
  skills: EvalSkill[];
  sectors: EvalSector[];
  people: EvalPerson[];
}

const fmtScore = (value: number | null | undefined): string => (value === null || value === undefined ? '—' : value.toFixed(1).replace('.', ','));

/** Skill evaluations (0–10): PPCP/RH see everyone; a sector leader sees and scores their own sector. */
export default function Evaluations() {
  const { me, can } = useAuth();
  const data = useLoad(() => api.get<EvaluationData>('/evaluations'), 'evaluations');
  const [sectorId, setSectorId] = useState<number | 'all'>('all');
  const [selected, setSelected] = useState<number | null>(null);

  const skills = data.data?.skills ?? [];
  const sectors = data.data?.sectors ?? [];
  const skillIds = useMemo(() => skills.map((s) => s.id), [skills]);
  const people = (data.data?.people ?? []).filter((p) => sectorId === 'all' || p.sector_id === sectorId);
  const person = data.data?.people.find((p) => p.id === selected) ?? null;
  const canScore = (p: EvalPerson) => can('people.evaluate') || (me.ledSectorId !== null && p.sector_id === me.ledSectorId);

  const saveScore = async (p: EvalPerson, skillId: number, raw: string) => {
    const score = raw === '' ? null : Number(raw);
    if ((p.scores[skillId] ?? null) === score) return;
    const updated = await attempt(() => api.put<EvaluationData>(`/people/${p.id}/scores`, { scores: [{ skillId, score }] }));
    if (updated) data.reload();
  };

  return (
    <>
      <PageHeader title="Avaliações" subtitle="Notas de 0 a 10 por habilidade. Compare a pessoa com o time do líder e com o setor." />
      <ErrorBox error={data.error} />
      {sectors.length > 1 && (
        <div className="chips" style={{ marginBottom: 14 }}>
          <button type="button" className={`chip ${sectorId === 'all' ? 'active' : ''}`} onClick={() => setSectorId('all')}>Todos</button>
          {sectors.map((s) => (
            <button key={s.id} type="button" className={`chip ${sectorId === s.id ? 'active' : ''}`} onClick={() => setSectorId(s.id)}>{s.name}</button>
          ))}
        </div>
      )}

      <SectorSummary sectors={sectors.filter((s) => sectorId === 'all' || s.id === sectorId)} people={data.data?.people ?? []} skillIds={skillIds} />

      <section className="card">
        <h2>Notas</h2>
        {data.data && people.length === 0 ? <Empty icon="users">Ninguém para avaliar aqui.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Pessoa</th>{skills.map((s) => <th key={s.id} className="num">{s.name}</th>)}<th className="num">Média</th></tr></thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className={selected === p.id ? 'selected' : 'clickable'} onClick={() => setSelected(p.id)}>
                    <td className="strong">{p.name} <span className="muted mono small">{p.registration}</span></td>
                    {skills.map((s) => (
                      <td key={s.id} className="num" onClick={(e) => e.stopPropagation()}>
                        {canScore(p) ? (
                          <input className="input input-sm num" style={{ width: 64 }} type="number" min={0} max={10} step={1}
                            defaultValue={p.scores[s.id] ?? ''} aria-label={`${s.name} de ${p.name}`}
                            onBlur={(e) => void saveScore(p, s.id, e.target.value)} />
                        ) : (p.scores[s.id] ?? '—')}
                      </td>
                    ))}
                    <td className="num strong">{fmtScore(personAverage(p, skillIds))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {person && <Comparison person={person} sectors={sectors} people={data.data?.people ?? []} skills={skills} />}
    </>
  );
}

function SectorSummary({ sectors, people, skillIds }: { sectors: EvalSector[]; people: EvalPerson[]; skillIds: number[] }) {
  if (sectors.length === 0) return null;
  return (
    <section className="card">
      <h2>Setores</h2>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Setor</th><th className="num">Pessoas</th><th className="num">Média do setor</th><th className="num">Média do time do líder</th></tr></thead>
          <tbody>
            {sectors.map((s) => {
              const whole = sectorScore(s, people, skillIds);
              return (
                <tr key={s.id}>
                  <td className="strong">{s.name}</td><td className="num">{whole.members}</td>
                  <td className="num">{fmtScore(whole.average)}</td>
                  <td className="num">{s.leader_id ? fmtScore(teamScore(s, people, skillIds).average) : <span className="muted">sem líder</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** One person against the leader's team (leader excluded) and the whole sector, skill by skill. */
function Comparison({ person, sectors, people, skills }: { person: EvalPerson; sectors: EvalSector[]; people: EvalPerson[]; skills: EvalSkill[] }) {
  const skillIds = skills.map((s) => s.id);
  const sector = sectors.find((s) => s.id === person.sector_id);
  const series: Array<{ label: string; tone: string; score: GroupScore | null; own?: boolean }> = [
    { label: person.name, tone: 'var(--accent)', score: groupScore([person], skillIds), own: true },
    { label: 'Time do líder', tone: 'var(--info, #3b82f6)', score: sector?.leader_id ? teamScore(sector, people, skillIds) : null },
    { label: sector ? `Setor ${sector.name}` : 'Setor', tone: 'var(--muted)', score: sector ? sectorScore(sector, people, skillIds) : null },
  ];
  return (
    <section className="card">
      <h2>Comparação · {person.name}</h2>
      {!sector && <p className="muted">Esta pessoa não tem setor; cadastre um para comparar.</p>}
      <div className="row" style={{ gap: 16, flexWrap: 'wrap', marginBottom: 12 }}>
        {series.filter((s) => s.score).map((s) => (
          <span key={s.label} className="small"><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: s.tone, marginRight: 6 }} />{s.label}: <b>{fmtScore(s.score?.average)}</b></span>
        ))}
      </div>
      {skills.map((skill) => (
        <div key={skill.id} style={{ marginBottom: 10 }}>
          <div className="small strong">{skill.name}</div>
          {series.filter((s) => s.score).map((s) => {
            const value = s.score?.bySkill[skill.id] ?? null;
            return (
              <div key={s.label} className="row" style={{ gap: 8, alignItems: 'center' }}>
                <div style={{ flex: 1, height: 8, background: 'var(--surface-3)', borderRadius: 4 }} aria-hidden>
                  <div style={{ width: `${(value ?? 0) * 10}%`, height: '100%', background: s.tone, borderRadius: 4 }} />
                </div>
                <span className="small mono" style={{ width: 36, textAlign: 'right' }}>{fmtScore(value)}</span>
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
