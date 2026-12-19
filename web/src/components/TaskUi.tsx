import { useMemo, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  TASK_STATUS_LABEL, TASK_VISIBILITY_LABEL, taskProgress, type TaskMeta, type TaskPerson, type TaskStatus, type TaskSummary, type TaskVisibility,
} from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { fmtDate, today } from '../format.ts';
import { Icon } from './icons.tsx';
import { Avatar, PriorityBadge, useLoad } from './ui.tsx';

/* Pieces shared by the task screens: badges, card, progress, people picker. */

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return <span className={`badge tstatus-${status.toLowerCase()}`}>{TASK_STATUS_LABEL[status]}</span>;
}

/** Only the restricted ones get a tag: public is the default and would be noise on every card. */
export function VisibilityTag({ visibility, sector }: { visibility: TaskVisibility; sector?: string | null }) {
  if (visibility === 'PUBLICA') return null;
  return (
    <span className="badge tvis" title={TASK_VISIBILITY_LABEL[visibility]}>
      <Icon name={visibility === 'TIME' ? 'users' : 'user'} size={11} /> {visibility === 'TIME' ? sector ?? 'Time' : 'Privada'}
    </span>
  );
}

/** Due date: red when late, amber when it is today. */
export function DueTag({ due, status }: { due: string | null; status: TaskStatus }) {
  if (!due) return null;
  const open = status !== 'FEITA';
  const tone = open && due < today() ? 'late' : open && due === today() ? 'today' : '';
  return (
    <span className={`tdue ${tone}`} title={tone === 'late' ? 'Atrasada' : tone === 'today' ? 'Vence hoje' : 'Prazo'}>
      <Icon name="calendar" size={12} /> {tone === 'today' ? 'Hoje' : fmtDate(due)}
    </span>
  );
}

export function AssigneeStack({ people, max = 3 }: { people: TaskPerson[]; max?: number }) {
  if (people.length === 0) return <span className="muted small">Sem pessoa</span>;
  return (
    <span className="tassignees" title={people.map((p) => p.name).join(', ')}>
      {people.slice(0, max).map((p) => <Avatar key={p.id} name={p.name} />)}
      {people.length > max && <span className="avatar avatar-more">+{people.length - max}</span>}
    </span>
  );
}

/** Subtasks done / total with a bar; nothing when the task has no subtasks. */
export function SubtaskProgress({ task }: { task: Pick<TaskSummary, 'status' | 'items_total' | 'items_done'> }) {
  if (task.items_total === 0) return null;
  const pct = taskProgress(task);
  return (
    <span className={`tprogress ${pct === 100 ? 'complete' : ''}`} title={`${task.items_done} de ${task.items_total} subtarefas feitas`}>
      <Icon name="listCheck" size={12} /> {task.items_done}/{task.items_total}
      <span className="tprogress-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
    </span>
  );
}

/** Scope progress (0–100) as a wide bar with the number. */
export function ScopeBar({ progress }: { progress: number }) {
  return (
    <div className="scope-bar" title={`${progress}% concluído`}>
      <div className="scope-bar-track"><div className={`scope-bar-fill ${progress === 100 ? 'complete' : ''}`} style={{ width: `${progress}%` }} /></div>
      <span className="scope-bar-text">{progress}%</span>
    </div>
  );
}

export function TaskCard({ task, draggable, onDragStart, showScope = true }: {
  task: TaskSummary; draggable?: boolean; onDragStart?: (e: DragEvent<HTMLAnchorElement>) => void; showScope?: boolean;
}) {
  return (
    <Link to={`/tarefas/${task.id}`} className={`tcard prio-edge-${task.priority} ${task.status === 'FEITA' ? 'is-done' : ''}`} draggable={draggable} onDragStart={onDragStart}>
      <span className="tcard-top">
        <span className="mono small muted">{task.code}</span>
        <PriorityBadge priority={task.priority} />
        <VisibilityTag visibility={task.visibility} sector={task.sector_name} />
      </span>
      <span className="tcard-title">{task.title}</span>
      {showScope && task.scope_title && <span className="tcard-scope"><Icon name="target" size={12} /> {task.scope_title}</span>}
      <span className="tcard-foot">
        <SubtaskProgress task={task} />
        <DueTag due={task.due_date} status={task.status} />
        {task.comments > 0 && <span className="tcomments" title={`${task.comments} comentário(s)`}><Icon name="note" size={12} /> {task.comments}</span>}
        <span className="grow" />
        <AssigneeStack people={task.assignees} />
      </span>
    </Link>
  );
}

/** Whether this person may create tasks: the management (PPCP, TI) or a sector leader. */
export function useCanCreateTasks(): boolean {
  const { me, can } = useAuth();
  return can('tasks.manage') || me.ledSectorId !== null;
}

export function useTaskMeta() {
  return useLoad(() => api.get<TaskMeta>('/tasks/meta'), 'tasks-meta');
}

/** Pick people from a list, with a search: chips for the chosen ones, a checklist for the rest. */
export function PeoplePicker({ people, value, onChange, sectors }: {
  people: TaskMeta['people']; value: number[]; onChange: (ids: number[]) => void; sectors: TaskMeta['sectors'];
}) {
  const [q, setQ] = useState('');
  const sectorName = useMemo(() => new Map(sectors.map((s) => [s.id, s.name])), [sectors]);
  const chosen = people.filter((p) => value.includes(p.id));
  const term = q.trim().toLowerCase();
  const options = people.filter((p) => !value.includes(p.id) && (!term || p.name.toLowerCase().includes(term))).slice(0, 40);
  return (
    <div className="people-picker">
      {chosen.length > 0 && (
        <div className="chips">
          {chosen.map((p) => (
            <button key={p.id} type="button" className="chip active" onClick={() => onChange(value.filter((id) => id !== p.id))} aria-label={`Tirar ${p.name}`}>
              {p.name} <Icon name="x" size={12} />
            </button>
          ))}
        </div>
      )}
      <input className="input input-sm" placeholder="Buscar pessoa" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="people-options">
        {options.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => { onChange([...value, p.id]); setQ(''); }}>
              <Avatar name={p.name} /> <span className="grow">{p.name}</span>
              {p.sector_id !== null && <span className="muted small">{sectorName.get(p.sector_id) ?? ''}</span>}
              <Icon name="plus" size={14} />
            </button>
          </li>
        ))}
        {options.length === 0 && <li className="muted small">{term ? 'Ninguém com esse nome.' : 'Todas as pessoas já foram escolhidas.'}</li>}
      </ul>
    </div>
  );
}
