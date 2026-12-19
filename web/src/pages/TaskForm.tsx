import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { NoteThreadDetail } from '../../../server/domain/notes.ts';
import {
  TASK_VISIBILITIES, TASK_VISIBILITY_HINT, TASK_VISIBILITY_LABEL, type TaskDetail, type TaskVisibility,
} from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { ChecklistDraft } from '../components/NotesExtras.tsx';
import { PeoplePicker, useTaskMeta } from '../components/TaskUi.tsx';
import { attempt, ErrorBox, Field, PageHeader } from '../components/ui.tsx';
import { PRIORITY_LABEL } from '../format.ts';

interface Draft {
  title: string;
  description: string;
  scopeId: number | '';
  priority: number;
  dueDate: string;
  sectorId: number | '';
  visibility: TaskVisibility;
  assigneeIds: number[];
  items: string[];
  linkPath: string | null;
  linkLabel: string | null;
}

const EMPTY: Draft = {
  title: '', description: '', scopeId: '', priority: 2, dueDate: '', sectorId: '', visibility: 'PUBLICA', assigneeIds: [], items: [], linkPath: null, linkLabel: null,
};

const fromTask = (t: TaskDetail): Draft => ({
  title: t.title, description: t.description ?? '', scopeId: t.scope_id ?? '', priority: t.priority, dueDate: t.due_date ?? '',
  sectorId: t.sector_id ?? '', visibility: t.visibility, assigneeIds: t.assignees.map((a) => a.id), items: [], linkPath: t.link_path, linkLabel: t.link_label,
});

/** A personal note turned into a task: its title, its written messages, its screen and the checklist items still open. */
const fromNote = (n: NoteThreadDetail): Partial<Draft> => ({
  title: n.title,
  description: n.entries.filter((e) => !e.attachment).map((e) => e.body).join('\n\n').slice(0, 4000),
  items: n.checklist.filter((c) => !c.done_at).map((c) => c.body),
  linkPath: n.link_path, linkLabel: n.link_label,
});

/** New task (also from a scope or from a note) and editing an existing one. */
export default function TaskForm() {
  const { id } = useParams();
  const editing = id !== undefined;
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const meta = useTaskMeta();
  const [draft, setDraft] = useState<Draft | null>(editing ? null : { ...EMPTY, scopeId: Number(search.get('escopo')) || '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));

  useEffect(() => {
    if (editing) {
      api.get<TaskDetail>(`/tasks/${id}`).then((t) => setDraft(fromTask(t))).catch((e: Error) => setError(e.message));
      return;
    }
    const noteId = Number(search.get('nota'));
    if (noteId) api.get<NoteThreadDetail>(`/notes/${noteId}`).then((n) => setDraft((d) => ({ ...(d ?? EMPTY), ...fromNote(n) }))).catch(() => undefined);
  }, [editing, id, search]);

  // A leader has a single sector: it is the task's, always.
  const sectors = meta.data?.sectors ?? [];
  useEffect(() => {
    if (sectors.length === 1 && draft && draft.sectorId === '') set('sectorId', sectors[0]!.id);
  }, [sectors, draft]);

  if (meta.data && !meta.data.canCreate && !editing) {
    return <><PageHeader title="Nova tarefa" back={{ to: '/tarefas', label: 'Tarefas' }} /><ErrorBox error="Só líderes de setor, PPCP e TI criam tarefas." /></>;
  }
  if (!draft || !meta.data) return <><ErrorBox error={error ?? meta.error} />{!error && <p className="empty">Carregando…</p>}</>;

  const save = async () => {
    setBusy(true);
    const body = {
      title: draft.title.trim(), description: draft.description.trim() || null, scopeId: draft.scopeId || null, priority: draft.priority,
      dueDate: draft.dueDate || null, sectorId: draft.sectorId || null, visibility: draft.visibility, assigneeIds: draft.assigneeIds,
      linkPath: draft.linkPath, linkLabel: draft.linkLabel, ...(editing ? {} : { items: draft.items }),
    };
    const saved = await attempt(() => (editing ? api.put<TaskDetail>(`/tasks/${id}`, body) : api.post<TaskDetail>('/tasks', body)), editing ? 'Tarefa salva' : 'Tarefa criada');
    setBusy(false);
    if (saved) navigate(`/tarefas/${saved.id}`, { replace: true });
  };
  const teamWithoutSector = draft.visibility === 'TIME' && draft.sectorId === '';

  return (
    <>
      <PageHeader title={editing ? 'Editar tarefa' : 'Nova tarefa'} back={editing ? { to: `/tarefas/${id}`, label: 'Tarefa' } : { to: '/tarefas', label: 'Tarefas' }} />
      <form className="card task-form" onSubmit={(e) => { e.preventDefault(); if (draft.title.trim() && !teamWithoutSector) void save(); }}>
        <Field label="Título">
          <input className="input" autoFocus={!editing} maxLength={120} value={draft.title} onChange={(e) => set('title', e.target.value)} placeholder="Ex.: Organizar o almoxarifado" />
        </Field>
        <Field label="Descrição (opcional)">
          <textarea className="input" rows={4} maxLength={4000} value={draft.description} onChange={(e) => set('description', e.target.value)} placeholder="O que precisa ser feito, onde, cuidados…" />
        </Field>
        <div className="form-grid">
          <Field label="Escopo">
            <select className="input" value={draft.scopeId} onChange={(e) => set('scopeId', e.target.value ? Number(e.target.value) : '')}>
              <option value="">Sem escopo</option>
              {meta.data.scopes.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select>
          </Field>
          <Field label="Prioridade">
            <select className="input" value={draft.priority} onChange={(e) => set('priority', Number(e.target.value))}>
              {[1, 2, 3].map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </select>
          </Field>
          <Field label="Prazo (opcional)">
            <input className="input" type="date" value={draft.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
          </Field>
          <Field label="Setor" hint={sectors.length === 1 ? 'Como líder, suas tarefas são do seu setor.' : undefined}>
            <select className="input" value={draft.sectorId} disabled={sectors.length === 1} onChange={(e) => set('sectorId', e.target.value ? Number(e.target.value) : '')}>
              {sectors.length > 1 && <option value="">Sem setor</option>}
              {sectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        </div>
        <fieldset className="task-visibility">
          <legend className="field-label">Quem vê</legend>
          {TASK_VISIBILITIES.map((vis) => (
            <label key={vis} className={`task-vis-option ${draft.visibility === vis ? 'active' : ''}`}>
              <input type="radio" name="visibility" checked={draft.visibility === vis} onChange={() => set('visibility', vis)} />
              <span><strong>{TASK_VISIBILITY_LABEL[vis]}</strong><span className="muted small">{TASK_VISIBILITY_HINT[vis]}</span></span>
            </label>
          ))}
          {teamWithoutSector && <p className="small tone-danger">Escolha o setor para deixar "só o time".</p>}
        </fieldset>
        <Field label="Pessoas atribuídas">
          <PeoplePicker people={meta.data.people} sectors={sectors} value={draft.assigneeIds} onChange={(ids) => set('assigneeIds', ids)} />
        </Field>
        {!editing && <ChecklistDraft title="Subtarefas" max={100} items={draft.items} onChange={(items) => set('items', items)} />}
        {draft.linkPath && (
          <div className="row small task-form-link">
            <Icon name="link" size={14} /> Ligada a <strong>{draft.linkLabel ?? draft.linkPath}</strong>
            <button type="button" className="link-button" onClick={() => setDraft({ ...draft, linkPath: null, linkLabel: null })}>tirar</button>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => navigate(-1)}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={!draft.title.trim() || teamWithoutSector || busy}>
            <Icon name="check" size={16} /> {editing ? 'Salvar' : 'Criar tarefa'}
          </button>
        </div>
      </form>
    </>
  );
}
