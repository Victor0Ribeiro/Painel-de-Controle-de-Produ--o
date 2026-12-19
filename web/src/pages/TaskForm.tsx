import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { NoteThreadDetail } from '../../../server/domain/notes.ts';
import { addDaysIso, describeRepeat, type TaskDetail, type TaskTemplate } from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { EMPTY_TASK_FIELDS, TaskFields, teamWithoutSector, useSingleSector, type TaskFieldsDraft } from '../components/TaskFields.tsx';
import { useTaskMeta } from '../components/TaskUi.tsx';
import { attempt, ErrorBox, Field, PageHeader, useLoad } from '../components/ui.tsx';
import { today } from '../format.ts';

interface Draft extends TaskFieldsDraft {
  dueDate: string;
  startDate: string;
  linkPath: string | null;
  linkLabel: string | null;
  /** The template it starts from, if any (kept on the task). */
  templateId: number | null;
}

const EMPTY: Draft = { ...EMPTY_TASK_FIELDS, dueDate: '', startDate: '', linkPath: null, linkLabel: null, templateId: null };

const fromTask = (t: TaskDetail): Draft => ({
  title: t.title, description: t.description ?? '', scopeId: t.scope_id ?? '', priority: t.priority, dueDate: t.due_date ?? '',
  startDate: t.start_date ?? '', sectorId: t.sector_id ?? '', visibility: t.visibility, assigneeIds: t.assignees.map((a) => a.id), items: [],
  linkPath: t.link_path, linkLabel: t.link_label, templateId: t.template_id,
});

/** A personal note turned into a task: its title, its written messages, its screen and the checklist items still open. */
const fromNote = (n: NoteThreadDetail): Partial<Draft> => ({
  title: n.title,
  description: n.entries.filter((e) => !e.attachment).map((e) => e.body).join('\n\n').slice(0, 4000),
  items: n.checklist.filter((c) => !c.done_at).map((c) => c.body),
  linkPath: n.link_path, linkLabel: n.link_label,
});

/** Everything the template says, with the due date counted from today. */
const fromTemplate = (t: TaskTemplate): Partial<Draft> => ({
  title: t.title, description: t.description ?? '', scopeId: t.scope_id ?? '', priority: t.priority, sectorId: t.sector_id ?? '',
  visibility: t.visibility, assigneeIds: t.assignees.map((a) => a.id), items: t.items,
  dueDate: t.due_days === null ? '' : addDaysIso(today(), t.due_days), templateId: t.id,
});

/** New task (also from a scope, a note or a template) and editing an existing one. */
export default function TaskForm() {
  const { id } = useParams();
  const editing = id !== undefined;
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const meta = useTaskMeta();
  const templates = useLoad(() => (editing ? Promise.resolve([]) : api.get<TaskTemplate[]>('/task-templates')), `task-templates-${editing}`);
  const [draft, setDraft] = useState<Draft | null>(editing ? null : { ...EMPTY, scopeId: Number(search.get('escopo')) || '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d)), []);

  useEffect(() => {
    if (editing) {
      api.get<TaskDetail>(`/tasks/${id}`).then((t) => setDraft(fromTask(t))).catch((e: Error) => setError(e.message));
      return;
    }
    const noteId = Number(search.get('nota'));
    if (noteId) api.get<NoteThreadDetail>(`/notes/${noteId}`).then((n) => setDraft((d) => ({ ...(d ?? EMPTY), ...fromNote(n) }))).catch(() => undefined);
    const templateId = Number(search.get('modelo'));
    if (templateId) api.get<TaskTemplate>(`/task-templates/${templateId}`).then((t) => setDraft((d) => ({ ...(d ?? EMPTY), ...fromTemplate(t) }))).catch(() => undefined);
  }, [editing, id, search]);

  useSingleSector(meta.data ?? null, draft, set);

  if (meta.data && !meta.data.canCreate && !editing) {
    return <><PageHeader title="Nova tarefa" back={{ to: '/tarefas', label: 'Tarefas' }} /><ErrorBox error="Só líderes de setor, PPCP e TI criam tarefas." /></>;
  }
  if (!draft || !meta.data) return <><ErrorBox error={error ?? meta.error} />{!error && <p className="empty">Carregando…</p>}</>;

  const startAfterDue = draft.startDate !== '' && draft.dueDate !== '' && draft.startDate > draft.dueDate;
  const invalid = !draft.title.trim() || teamWithoutSector(draft) || startAfterDue;
  const save = async () => {
    setBusy(true);
    const body = {
      title: draft.title.trim(), description: draft.description.trim() || null, scopeId: draft.scopeId || null, priority: draft.priority,
      dueDate: draft.dueDate || null, startDate: draft.startDate || null, sectorId: draft.sectorId || null, visibility: draft.visibility,
      assigneeIds: draft.assigneeIds, linkPath: draft.linkPath, linkLabel: draft.linkLabel,
      ...(editing ? {} : { items: draft.items, templateId: draft.templateId }),
    };
    const saved = await attempt(() => (editing ? api.put<TaskDetail>(`/tasks/${id}`, body) : api.post<TaskDetail>('/tasks', body)), editing ? 'Tarefa salva' : 'Tarefa criada');
    setBusy(false);
    if (saved) navigate(`/tarefas/${saved.id}`, { replace: true });
  };
  const pickTemplate = (value: string) => {
    const chosen = templates.data?.find((t) => t.id === Number(value));
    setDraft(chosen ? { ...EMPTY, ...fromTemplate(chosen) } : { ...EMPTY });
  };

  return (
    <>
      <PageHeader title={editing ? 'Editar tarefa' : 'Nova tarefa'} back={editing ? { to: `/tarefas/${id}`, label: 'Tarefa' } : { to: '/tarefas', label: 'Tarefas' }} />
      <form className="card task-form" onSubmit={(e) => { e.preventDefault(); if (!invalid) void save(); }}>
        {!editing && (templates.data?.length ?? 0) > 0 && (
          <Field label="Começar de um modelo (opcional)" hint="Preenche tudo com o que o modelo diz; dá para mudar antes de criar.">
            <select className="input" value={draft.templateId ?? ''} onChange={(e) => pickTemplate(e.target.value)}>
              <option value="">Em branco</option>
              {templates.data!.map((t) => <option key={t.id} value={t.id}>{t.title}{t.repeat !== 'NAO' ? ` — ${describeRepeat({ repeat: t.repeat, weekdays: t.weekdays, monthDay: t.month_day }).toLowerCase()}` : ''}</option>)}
            </select>
          </Field>
        )}
        <TaskFields
          draft={draft} set={set} meta={meta.data} showItems={!editing} autoFocus={!editing}
          dates={(
            <>
              <Field label="Início (opcional)" hint="Para a linha do tempo.">
                <input className="input" type="date" value={draft.startDate} onChange={(e) => set('startDate', e.target.value)} />
              </Field>
              <Field label="Prazo (opcional)">
                <input className="input" type="date" value={draft.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
              </Field>
            </>
          )}
        />
        {startAfterDue && <p className="small tone-danger">O início não pode ser depois do prazo.</p>}
        {draft.linkPath && (
          <div className="row small task-form-link">
            <Icon name="link" size={14} /> Ligada a <strong>{draft.linkLabel ?? draft.linkPath}</strong>
            <button type="button" className="link-button" onClick={() => setDraft({ ...draft, linkPath: null, linkLabel: null })}>tirar</button>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => navigate(-1)}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={invalid || busy}>
            <Icon name="check" size={16} /> {editing ? 'Salvar' : 'Criar tarefa'}
          </button>
        </div>
      </form>
    </>
  );
}
