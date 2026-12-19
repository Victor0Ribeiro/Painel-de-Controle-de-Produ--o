import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { addDaysIso, TASK_STATUSES, TASK_STATUS_LABEL, taskProgress, type TaskSummary } from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { AssigneeStack } from '../components/TaskUi.tsx';
import { Empty, ErrorBox, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate, today } from '../format.ts';

/*
 * Timeline: one bar per task, from its start (or the day it was created) to its deadline (or the day it was
 * finished). Colour = situation, as on the board; a red outline = late; a dashed end = no deadline yet.
 */

type GroupBy = 'escopo' | 'pessoa' | 'setor';
const RANGES = [{ days: 14, label: '2 semanas' }, { days: 42, label: '6 semanas' }, { days: 91, label: '3 meses' }] as const;
const DAY_MS = 86_400_000;

interface Span { task: TaskSummary; start: string; end: string; openEnd: boolean; late: boolean }

const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);
const mondayOf = (date: string): string => addDaysIso(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));
const dayMonth = (date: string): string => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

function spanOf(task: TaskSummary, now: string): Span {
  const created = task.created_at.slice(0, 10);
  const finished = task.done_at?.slice(0, 10) ?? null;
  const end = task.due_date ?? finished ?? (now > created ? now : created);
  const start = task.start_date ?? created;
  return {
    task, start: start > end ? end : start, end,
    openEnd: !task.due_date && task.status !== 'FEITA',
    late: task.status !== 'FEITA' && task.due_date !== null && task.due_date < now,
  };
}

function groupsOf(spans: Span[], by: GroupBy): Array<{ name: string; spans: Span[] }> {
  const map = new Map<string, Span[]>();
  const add = (name: string, span: Span) => map.set(name, [...(map.get(name) ?? []), span]);
  for (const span of spans) {
    if (by === 'escopo') add(span.task.scope_title ?? 'Sem escopo', span);
    else if (by === 'setor') add(span.task.sector_name ?? 'Sem setor', span);
    else if (span.task.assignees.length === 0) add('Sem pessoa', span);
    else for (const p of span.task.assignees) add(p.name, span);
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, spans: list.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)) }))
    .sort((a, b) => Number(a.name.startsWith('Sem ')) - Number(b.name.startsWith('Sem ')) || a.name.localeCompare(b.name, 'pt-BR'));
}

/** Day and week marks of the window: every day for short windows, Mondays for long ones. */
function ticks(from: string, days: number): Array<{ date: string; label: string; week: boolean }> {
  const list = [];
  for (let i = 0; i < days; i += 1) {
    const date = addDaysIso(from, i);
    const week = new Date(`${date}T12:00:00Z`).getUTCDay() === 1;
    if (days <= 42 || week) list.push({ date, label: days <= 14 ? dayMonth(date) : week ? dayMonth(date) : '', week });
  }
  return list;
}

export default function TaskTimeline() {
  const now = today();
  const [by, setBy] = useState<GroupBy>('escopo');
  const [rangeDays, setRangeDays] = useState<number>(42);
  const [from, setFrom] = useState(() => addDaysIso(mondayOf(now), -7));
  const [mine, setMine] = useState(false);
  const list = useLoad(() => api.get<TaskSummary[]>(`/tasks?done=all${mine ? '&mine=1' : ''}`), `tasks-timeline-${mine}`, { keep: true });
  const to = addDaysIso(from, rangeDays - 1);
  const scroller = useRef<HTMLDivElement>(null);

  const { groups, outside } = useMemo(() => {
    const spans = (list.data ?? []).map((t) => spanOf(t, now));
    const inside = spans.filter((s) => s.end >= from && s.start <= to);
    return { groups: groupsOf(inside, by), outside: spans.length - inside.length };
  }, [list.data, now, from, to, by]);

  const pct = (date: string, edge: 'start' | 'end') => {
    const offset = daysBetween(from, date) + (edge === 'end' ? 1 : 0);
    return Math.min(100, Math.max(0, (offset / rangeDays) * 100));
  };
  const step = Math.max(7, Math.round(rangeDays / 2 / 7) * 7);
  const todayPos = now >= from && now <= to ? pct(now, 'start') + 50 / rangeDays : null;
  const marks = ticks(from, rangeDays);
  const loaded = list.data !== undefined;

  // On a narrow screen the chart scrolls sideways: start with today in view, not the past week.
  useEffect(() => {
    const box = scroller.current;
    const track = box?.querySelector<HTMLElement>('.tl-head .tl-track');
    if (!box || !track || todayPos === null || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = Math.max(0, track.offsetLeft + (track.clientWidth * todayPos) / 100 - box.clientWidth / 2);
  }, [loaded, from, rangeDays, by, todayPos]);

  return (
    <>
      <PageHeader
        title="Linha do tempo"
        subtitle="Cada barra vai do início da tarefa ao prazo. Toque numa barra para abrir a tarefa."
      />
      <div className="task-filters">
        <Tabs value={by} onChange={setBy} options={[{ value: 'escopo', label: 'Por escopo' }, { value: 'pessoa', label: 'Por pessoa' }, { value: 'setor', label: 'Por setor' }]} />
        <select className="input input-sm" value={rangeDays} onChange={(e) => setRangeDays(Number(e.target.value))} aria-label="Período">
          {RANGES.map((r) => <option key={r.days} value={r.days}>{r.label}</option>)}
        </select>
        <div className="row tl-nav">
          <button type="button" className="icon-btn" onClick={() => setFrom(addDaysIso(from, -step))} aria-label="Período anterior"><Icon name="arrowLeft" size={16} /></button>
          <button type="button" className="btn btn-sm" onClick={() => setFrom(addDaysIso(mondayOf(now), -7))}>Hoje</button>
          <button type="button" className="icon-btn" onClick={() => setFrom(addDaysIso(from, step))} aria-label="Próximo período"><Icon name="arrowRight" size={16} /></button>
          <span className="small muted">{fmtDate(from)} a {fmtDate(to)}</span>
        </div>
        <button type="button" className={`chip ${mine ? 'active' : ''}`} onClick={() => setMine(!mine)} aria-pressed={mine}><Icon name="user" size={13} /> Só as minhas</button>
      </div>
      <ErrorBox error={list.error} />
      <div className="tl-legend small" aria-label="Legenda">
        {TASK_STATUSES.map((s) => <span key={s}><span className={`tl-swatch tl-${s.toLowerCase()}`} /> {TASK_STATUS_LABEL[s]}</span>)}
        <span><span className="tl-swatch tl-late-swatch" /> Atrasada</span>
        <span><span className="tl-swatch tl-open-swatch" /> Sem prazo</span>
      </div>
      {list.data && groups.length === 0 ? (
        <section className="card"><Empty icon="calendar">Nenhuma tarefa neste período.{outside > 0 ? ` ${outside} fora dele: use as setas.` : ''}</Empty></section>
      ) : (
        <section className="card tl-card">
          <div className="tl-scroll" ref={scroller}>
            <div className="tl">
              <div className="tl-head">
                <div className="tl-label tl-head-label">Tarefa</div>
                <div className="tl-track">
                  {marks.map((m) => (
                    <span key={m.date} className={`tl-tick ${m.week ? 'is-week' : ''} ${m.date === now ? 'is-today' : ''}`} style={{ left: `${pct(m.date, 'start')}%` }}>
                      {m.label}
                    </span>
                  ))}
                </div>
              </div>
              {groups.map((g) => (
                <div key={g.name} className="tl-group">
                  <div className="tl-group-name"><span>{g.name} <span className="muted">{g.spans.length}</span></span></div>
                  {g.spans.map((s) => {
                    const left = pct(s.start, 'start');
                    const width = Math.max(pct(s.end, 'end') - left, 100 / rangeDays / 2);
                    const tip = `${s.task.code} · ${s.task.title}\n${dayMonth(s.start)} → ${s.openEnd ? 'sem prazo' : dayMonth(s.end)} · ${TASK_STATUS_LABEL[s.task.status]}${s.late ? ' (atrasada)' : ''}`
                      + (s.task.items_total ? `\n${s.task.items_done}/${s.task.items_total} subtarefas` : '');
                    return (
                      <div key={`${g.name}-${s.task.id}`} className="tl-row">
                        <Link to={`/tarefas/${s.task.id}`} className="tl-label" title={s.task.title}>
                          <span className="tl-title">{s.task.title}</span>
                          {s.task.assignees.length > 0 && <AssigneeStack people={s.task.assignees} max={2} />}
                        </Link>
                        <div className="tl-track">
                          {todayPos !== null && <span className="tl-today" style={{ left: `${todayPos}%` }} aria-hidden="true" />}
                          <Link
                            to={`/tarefas/${s.task.id}`}
                            className={`tl-bar tl-${s.task.status.toLowerCase()} ${s.late ? 'is-late' : ''} ${s.openEnd ? 'is-open' : ''}`}
                            style={{ left: `${left}%`, width: `${width}%` }}
                            title={tip}
                            aria-label={tip.replace(/\n/g, ' · ')}
                          >
                            <span className="tl-bar-fill" style={{ width: `${taskProgress(s.task)}%` }} />
                            {(width / 100) * rangeDays >= 3 && <span className="tl-bar-text">{s.task.code}</span>}
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          {outside > 0 && <p className="small muted tl-outside">{outside} tarefa(s) fora deste período.</p>}
        </section>
      )}
    </>
  );
}
