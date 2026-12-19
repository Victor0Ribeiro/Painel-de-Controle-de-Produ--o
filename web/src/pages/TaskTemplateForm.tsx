import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  describeRepeat, repeatOnOrAfter, WEEKDAY_SHORT, WORKDAYS, type RepeatRule, type TaskDetail, type TaskRepeat, type TaskTemplate,
} from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { EMPTY_TASK_FIELDS, TaskFields, teamWithoutSector, useSingleSector, type TaskFieldsDraft } from '../components/TaskFields.tsx';
import { useTaskMeta } from '../components/TaskUi.tsx';
import { attempt, ErrorBox, Field, PageHeader } from '../components/ui.tsx';
import { fmtDate, today } from '../format.ts';

interface Draft extends TaskFieldsDraft {
  /** Days from the task's date to its deadline; empty = no deadline. */
  dueDays: string;
  repeat: TaskRepeat;
  weekdays: number[];
  monthDay: string;
  startsOn: string;
  paused: boolean;
}

const EMPTY: Draft = { ...EMPTY_TASK_FIELDS, dueDays: '', repeat: 'NAO', weekdays: [...WORKDAYS], monthDay: '1', startsOn: '', paused: false };

const fromTemplate = (t: TaskTemplate): Draft => ({
  title: t.title, description: t.description ?? '', scopeId: t.scope_id ?? '', priority: t.priority, sectorId: t.sector_id ?? '',
  visibility: t.visibility, assigneeIds: t.assignees.map((a) => a.id), items: t.items,
  dueDays: t.due_days === null ? '' : String(t.due_days), repeat: t.repeat,
  weekdays: t.weekdays.length ? t.weekdays : [...WORKDAYS], monthDay: String(t.month_day ?? 1), startsOn: t.next_run ?? '', paused: t.paused,
});

/** "Save as template" from a task: the same task, with all its subtasks open again. */
const fromTask = (t: TaskDetail): Partial<Draft> => ({
  title: t.title, description: t.description ?? '', scopeId: t.scope_id ?? '', priority: t.priority, sectorId: t.sector_id ?? '',
  visibility: t.visibility, assigneeIds: t.assignees.map((a) => a.id), items: t.items.map((i) => i.body),
});

const REPEAT_OPTIONS: Array<{ value: TaskRepeat; label: string; hint: string }> = [
  { value: 'NAO', label: 'Não repete', hint: 'Só um modelo: você cria a tarefa quando precisar, com um toque.' },
  { value: 'SEMANAL', label: 'Toda semana', hint: 'Nos dias da semana marcados (todo dia útil, por exemplo).' },
  { value: 'MENSAL', label: 'Todo mês', hint: 'Num dia do mês; nos meses mais curtos, no último dia.' },
];

const ruleOf = (d: Draft): RepeatRule => ({ repeat: d.repeat, weekdays: d.weekdays, monthDay: Number(d.monthDay) || null });

function RepeatFields({ draft, set }: { draft: Draft; set: <K extends keyof Draft>(key: K, value: Draft[K]) => void }) {
  const rule = ruleOf(draft);
  const from = draft.startsOn && draft.startsOn > today() ? draft.startsOn : today();
  const next = repeatOnOrAfter(rule, from);
  const toggleDay = (day: number) => set('weekdays', draft.weekdays.includes(day) ? draft.weekdays.filter((d) => d !== day) : [...draft.weekdays, day].sort());
  return (
    <fieldset className="task-repeat">
      <legend className="field-label">Repetição</legend>
      <div className="task-repeat-options">
        {REPEAT_OPTIONS.map((o) => (
          <label key={o.value} className={`task-vis-option ${draft.repeat === o.value ? 'active' : ''}`}>
            <input type="radio" name="repeat" checked={draft.repeat === o.value} onChange={() => set('repeat', o.value)} />
            <span><strong>{o.label}</strong><span className="muted small">{o.hint}</span></span>
          </label>
        ))}
      </div>
      {draft.repeat === 'SEMANAL' && (
        <div className="weekday-picker">
          <div className="chips" role="group" aria-label="Dias da semana">
            {WEEKDAY_SHORT.map((label, day) => (
              <button key={label} type="button" className={`chip ${draft.weekdays.includes(day) ? 'active' : ''}`} aria-pressed={draft.weekdays.includes(day)} onClick={() => toggleDay(day)}>
                {label}
              </button>
            ))}
          </div>
          <div className="row small">
            <button type="button" className="link-button" onClick={() => set('weekdays', [...WORKDAYS])}>dias úteis</button>
            <button type="button" className="link-button" onClick={() => set('weekdays', [0, 1, 2, 3, 4, 5, 6])}>todos os dias</button>
          </div>
        </div>
      )}
      {draft.repeat !== 'NAO' && (
        <div className="form-grid">
          {draft.repeat === 'MENSAL' && (
            <Field label="Dia do mês">
              <input className="input" type="number" min={1} max={31} value={draft.monthDay} onChange={(e) => set('monthDay', e.target.value)} />
            </Field>
          )}
          <Field label="A partir de">
            <input className="input" type="date" min={today()} value={draft.startsOn} onChange={(e) => set('startsOn', e.target.value)} />
          </Field>
          <label className="check-row">
            <input type="checkbox" checked={draft.paused} onChange={(e) => set('paused', e.target.checked)} /> Pausada (não cria tarefas)
          </label>
        </div>
      )}
      {draft.repeat !== 'NAO' && (
        <p className="small task-repeat-preview">
          <Icon name="calendar" size={14} />{' '}
          {next ? <>{describeRepeat(rule)}. {draft.paused ? 'Pausada.' : <>Próxima tarefa: <strong>{fmtDate(next)}</strong>.</>}</> : 'Escolha ao menos um dia.'}
          {' '}Enquanto a anterior não estiver feita, não cria outra.
        </p>
      )}
    </fieldset>
  );
}

/** New template (also from a task: "save as template") and editing one. */
export default function TaskTemplateForm() {
  const { id } = useParams();
  const editing = id !== undefined;
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const meta = useTaskMeta();
  const [draft, setDraft] = useState<Draft | null>(editing ? null : EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d)), []);

  useEffect(() => {
    if (editing) {
      api.get<TaskTemplate>(`/task-templates/${id}`).then((t) => setDraft(fromTemplate(t))).catch((e: Error) => setError(e.message));
      return;
    }
    const taskId = Number(search.get('de'));
    if (taskId) api.get<TaskDetail>(`/tasks/${taskId}`).then((t) => setDraft((d) => ({ ...(d ?? EMPTY), ...fromTask(t) }))).catch(() => undefined);
  }, [editing, id, search]);

  useSingleSector(meta.data ?? null, draft, set);

  if (meta.data && !meta.data.canCreate) {
    return <><PageHeader title="Modelo de tarefa" back={{ to: '/tarefas/modelos', label: 'Modelos' }} /><ErrorBox error="Só líderes de setor, PPCP e TI criam modelos de tarefa." /></>;
  }
  if (!draft || !meta.data) return <><ErrorBox error={error ?? meta.error} />{!error && <p className="empty">Carregando…</p>}</>;

  const noDays = draft.repeat === 'SEMANAL' && draft.weekdays.length === 0;
  const invalid = !draft.title.trim() || teamWithoutSector(draft) || noDays;
  const save = async () => {
    setBusy(true);
    const body = {
      title: draft.title.trim(), description: draft.description.trim() || null, scopeId: draft.scopeId || null, priority: draft.priority,
      sectorId: draft.sectorId || null, visibility: draft.visibility, assigneeIds: draft.assigneeIds, items: draft.items,
      dueDays: draft.dueDays === '' ? null : Number(draft.dueDays), repeat: draft.repeat, weekdays: draft.weekdays,
      monthDay: draft.repeat === 'MENSAL' ? Number(draft.monthDay) : null, startsOn: draft.startsOn || null, paused: draft.paused,
    };
    const saved = await attempt(
      () => (editing ? api.put<TaskTemplate>(`/task-templates/${id}`, body) : api.post<TaskTemplate>('/task-templates', body)),
      editing ? 'Modelo salvo' : 'Modelo criado',
    );
    setBusy(false);
    if (saved) navigate('/tarefas/modelos', { replace: true });
  };

  return (
    <>
      <PageHeader
        title={editing ? 'Editar modelo' : 'Novo modelo de tarefa'}
        subtitle="Um molde para criar a mesma tarefa de novo, com um toque ou sozinha nas datas da repetição."
        back={{ to: '/tarefas/modelos', label: 'Modelos' }}
      />
      <form className="card task-form" onSubmit={(e) => { e.preventDefault(); if (!invalid) void save(); }}>
        <TaskFields
          draft={draft} set={set} meta={meta.data} showItems autoFocus={!editing} titlePlaceholder="Ex.: Ronda de 5S no setor"
          dates={(
            <Field label="Prazo (dias)" hint="Depois da data da tarefa. 0 = no mesmo dia; vazio = sem prazo.">
              <input className="input" type="number" min={0} max={365} value={draft.dueDays} onChange={(e) => set('dueDays', e.target.value)} placeholder="Sem prazo" />
            </Field>
          )}
        />
        <RepeatFields draft={draft} set={set} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => navigate(-1)}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={invalid || busy}>
            <Icon name="check" size={16} /> {editing ? 'Salvar' : 'Criar modelo'}
          </button>
        </div>
      </form>
    </>
  );
}
