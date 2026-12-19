import { useEffect, type ReactNode } from 'react';
import { TASK_VISIBILITIES, TASK_VISIBILITY_HINT, TASK_VISIBILITY_LABEL, type TaskMeta, type TaskVisibility } from '../../../server/domain/tasks-types.ts';
import { PRIORITY_LABEL } from '../format.ts';
import { ChecklistDraft } from './NotesExtras.tsx';
import { PeoplePicker } from './TaskUi.tsx';
import { Field } from './ui.tsx';

/* The fields a task and a task template share: what, where, who sees, who does it, the subtasks. */

export interface TaskFieldsDraft {
  title: string;
  description: string;
  scopeId: number | '';
  priority: number;
  sectorId: number | '';
  visibility: TaskVisibility;
  assigneeIds: number[];
  items: string[];
}

/** The form's setter, seen only on the shared fields (each form's draft has more fields than these). */
export type SetField = (key: keyof TaskFieldsDraft, value: TaskFieldsDraft[keyof TaskFieldsDraft]) => void;

export const EMPTY_TASK_FIELDS: TaskFieldsDraft = {
  title: '', description: '', scopeId: '', priority: 2, sectorId: '', visibility: 'PUBLICA', assigneeIds: [], items: [],
};

/** A leader has a single sector: it is always the task's. */
export function useSingleSector(meta: TaskMeta | null, draft: TaskFieldsDraft | null, set: SetField): void {
  const sectors = meta?.sectors ?? [];
  useEffect(() => {
    if (sectors.length === 1 && draft && draft.sectorId === '') set('sectorId', sectors[0]!.id);
  }, [sectors, draft, set]);
}

export const teamWithoutSector = (d: TaskFieldsDraft): boolean => d.visibility === 'TIME' && d.sectorId === '';

export function TaskFields({ draft, set, meta, dates, showItems, autoFocus, titlePlaceholder }: {
  draft: TaskFieldsDraft;
  set: SetField;
  meta: TaskMeta;
  /** Date fields of the form (deadline, start, days to the deadline…), in the same row as priority and sector. */
  dates?: ReactNode;
  showItems: boolean;
  autoFocus?: boolean;
  titlePlaceholder?: string;
}) {
  const sectors = meta.sectors;
  return (
    <>
      <Field label="Título">
        <input className="input" autoFocus={autoFocus} maxLength={120} value={draft.title} onChange={(e) => set('title', e.target.value)} placeholder={titlePlaceholder ?? 'Ex.: Organizar o almoxarifado'} />
      </Field>
      <Field label="Descrição (opcional)">
        <textarea className="input" rows={4} maxLength={4000} value={draft.description} onChange={(e) => set('description', e.target.value)} placeholder="O que precisa ser feito, onde, cuidados…" />
      </Field>
      <div className="form-grid">
        <Field label="Escopo">
          <select className="input" value={draft.scopeId} onChange={(e) => set('scopeId', e.target.value ? Number(e.target.value) : '')}>
            <option value="">Sem escopo</option>
            {meta.scopes.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </Field>
        <Field label="Prioridade">
          <select className="input" value={draft.priority} onChange={(e) => set('priority', Number(e.target.value))}>
            {[1, 2, 3].map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
          </select>
        </Field>
        {dates}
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
        {teamWithoutSector(draft) && <p className="small tone-danger">Escolha o setor para deixar "só o time".</p>}
      </fieldset>
      <Field label="Pessoas atribuídas">
        <PeoplePicker people={meta.people} sectors={sectors} value={draft.assigneeIds} onChange={(ids) => set('assigneeIds', ids)} />
      </Field>
      {showItems && <ChecklistDraft title="Subtarefas" max={100} items={draft.items} onChange={(items) => set('items', items)} />}
    </>
  );
}
