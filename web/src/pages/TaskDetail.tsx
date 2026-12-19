import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  TASK_STATUSES, TASK_STATUS_LABEL, TASK_VISIBILITY_HINT, TASK_VISIBILITY_LABEL, taskProgress,
  type TaskDetail as Task, type TaskEvent, type TaskItem, type TaskStatus,
} from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { Icon, type IconName } from '../components/icons.tsx';
import { AssigneeStack, DueTag, ScopeBar, TaskStatusBadge, useCanCreateTasks } from '../components/TaskUi.tsx';
import { attempt, ConfirmDialog, ErrorBox, Modal, PageHeader, PriorityBadge, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, PRIORITY_LABEL } from '../format.ts';

const EVENT_ICON: Record<TaskEvent['kind'], IconName> = {
  CRIADA: 'plus', EDITADA: 'pencil', STATUS: 'transfer', ATRIBUIDA: 'users', SUBTAREFA: 'listCheck', COMENTARIO: 'note',
};

/** Status buttons for whoever works on the task; "Aguardando" asks what it is waiting for. */
function StatusControl({ task, onChange }: { task: Task; onChange: (t: Task) => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const change = async (status: TaskStatus, why?: string) => {
    const next = await attempt(() => api.put<Task>(`/tasks/${task.id}/status`, { status, note: why || undefined }), `Agora: ${TASK_STATUS_LABEL[status]}`);
    if (next) onChange(next);
  };
  return (
    <>
      <div className="segmented task-status-control" role="group" aria-label="Situação da tarefa">
        {TASK_STATUSES.map((s) => (
          <button key={s} type="button" className={task.status === s ? 'active' : ''} aria-pressed={task.status === s}
            onClick={() => { if (s === task.status) return; if (s === 'AGUARDANDO') setAsking(true); else void change(s); }}>
            {TASK_STATUS_LABEL[s]}
          </button>
        ))}
      </div>
      {asking && (
        <Modal title="Aguardando o quê?" onClose={() => setAsking(false)}>
          <form className="form-stack" onSubmit={(e) => { e.preventDefault(); setAsking(false); void change('AGUARDANDO', note.trim()); setNote(''); }}>
            <input className="input" autoFocus maxLength={300} placeholder="Ex.: chegar a chapa, resposta do fornecedor (opcional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => setAsking(false)}>Cancelar</button>
              <button type="submit" className="btn btn-primary"><Icon name="clock" size={16} /> Marcar aguardando</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

/** Subtasks: tick (at once, undone if saving fails), add and remove — for whoever works on the task. */
function Subtasks({ task, onChange }: { task: Task; onChange: (items: TaskItem[]) => void }) {
  const [draft, setDraft] = useState('');
  const items = task.items;
  const can = task.permissions.work;
  const toggle = async (item: TaskItem) => {
    const optimistic = items.map((i) => (i.id === item.id ? { ...i, done_at: item.done_at ? null : 'agora' } : i));
    onChange(optimistic);
    const next = await attempt(() => api.put<TaskItem>(`/tasks/${task.id}/items/${item.id}`, { done: !item.done_at }));
    onChange(optimistic.map((i) => (i.id === item.id ? next ?? item : i)));
  };
  const add = async () => {
    const body = draft.trim();
    if (!body) return;
    setDraft('');
    const item = await attempt(() => api.post<TaskItem>(`/tasks/${task.id}/items`, { body }));
    if (item) onChange([...items, item]); else setDraft(body);
  };
  const remove = async (item: TaskItem) => {
    if ((await attempt(() => api.delete(`/tasks/${task.id}/items/${item.id}`))) !== undefined) onChange(items.filter((i) => i.id !== item.id));
  };
  const done = items.filter((i) => i.done_at).length;
  if (items.length === 0 && !can) return null;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Subtarefas</h2>
        {items.length > 0 && <span className="muted small">{done} de {items.length} feitas</span>}
      </div>
      {items.length > 0 && <ScopeBar progress={taskProgress({ status: 'A_FAZER', items_total: items.length, items_done: done })} />}
      <ul className="task-items">
        {items.map((item) => (
          <li key={item.id} className={item.done_at ? 'done' : ''}>
            <label>
              <input type="checkbox" checked={!!item.done_at} disabled={!can} onChange={() => void toggle(item)} />
              <span className="grow">{item.body}</span>
            </label>
            {item.done_at && item.done_by_name && <span className="muted small">{item.done_by_name}</span>}
            {can && <button type="button" className="icon-btn" onClick={() => void remove(item)} aria-label={`Apagar "${item.body}"`}><Icon name="x" size={14} /></button>}
          </li>
        ))}
      </ul>
      {can && (
        <form className="row task-item-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input className="input input-sm grow" maxLength={200} placeholder="Nova subtarefa (Enter adiciona)" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" className="btn btn-sm" disabled={!draft.trim()}><Icon name="plus" size={14} /> Adicionar</button>
        </form>
      )}
    </section>
  );
}

/** History and comments in one timeline; anyone who sees the task may comment. */
function Timeline({ task, onComment }: { task: Task; onComment: (e: TaskEvent) => void }) {
  const [text, setText] = useState('');
  const send = async () => {
    const message = text.trim();
    if (!message) return;
    setText('');
    const event = await attempt(() => api.post<TaskEvent>(`/tasks/${task.id}/comments`, { message }));
    if (event) onComment(event); else setText(message);
  };
  return (
    <section className="card">
      <div className="card-head"><h2>Comentários e histórico</h2></div>
      <ol className="task-timeline">
        {task.events.map((e) => (
          <li key={e.id} className={`task-event kind-${e.kind.toLowerCase()}`}>
            <span className="task-event-icon"><Icon name={EVENT_ICON[e.kind]} size={13} /></span>
            <div className="grow">
              <div className="small"><strong>{e.operator_name ?? '—'}</strong> <span className="muted">· {fmtDateTime(e.created_at)}</span></div>
              <div className={e.kind === 'COMENTARIO' ? 'task-comment' : 'muted small'}>{e.message}</div>
            </div>
          </li>
        ))}
      </ol>
      <form className="task-comment-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea className="input" rows={2} maxLength={2000} placeholder="Escreva um comentário…" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}><Icon name="send" size={16} /> Comentar</button>
      </form>
    </section>
  );
}

export default function TaskDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const load = useLoad(() => api.get<Task>(`/tasks/${id}`), `task-${id}`);
  const [deleting, setDeleting] = useState(false);
  const canCreate = useCanCreateTasks();
  const task = load.data;
  if (!task) return <><ErrorBox error={load.error} />{!load.error && <p className="empty">Carregando…</p>}</>;
  const update = (patch: Partial<Task>) => load.setData({ ...task, ...patch });
  const remove = async () => {
    if ((await attempt(() => api.delete(`/tasks/${task.id}`), 'Tarefa apagada')) !== undefined) navigate('/tarefas');
  };

  return (
    <>
      <PageHeader
        back={{ to: '/tarefas', label: 'Quadro de tarefas' }}
        title={<>{task.title} <TaskStatusBadge status={task.status} /></>}
        subtitle={`${task.code} · criada por ${task.created_by_name ?? '—'} em ${fmtDateTime(task.created_at)}${task.done_at ? ` · feita em ${fmtDateTime(task.done_at)}` : ''}`}
        actions={task.permissions.manage ? (
          <>
            {canCreate && <Link to={`/tarefas/modelos/novo?de=${task.id}`} className="btn" title="Guardar esta tarefa como modelo, para repetir ou criar de novo"><Icon name="rotate" size={16} /> Salvar como modelo</Link>}
            <Link to={`/tarefas/${task.id}/editar`} className="btn"><Icon name="pencil" size={16} /> Editar</Link>
            <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)} aria-label="Apagar tarefa"><Icon name="trash" size={16} /></button>
          </>
        ) : undefined}
      />
      {task.permissions.work
        ? <StatusControl task={task} onChange={(t) => load.setData(t)} />
        : <p className="muted small">Você acompanha esta tarefa; quem foi atribuído muda a situação e marca as subtarefas.</p>}
      <div className="task-detail">
        <div className="task-detail-main">
          {task.link_path && (
            <Link to={task.link_path} className="notes-link-bar task-link"><Icon name="link" size={14} /> Abrir {task.link_label ?? task.link_path}</Link>
          )}
          {task.description && <section className="card"><p className="pre-wrap">{task.description}</p></section>}
          <Subtasks task={task} onChange={(items) => update({ items, items_total: items.length, items_done: items.filter((i) => i.done_at).length })} />
          <Timeline task={task} onComment={(e) => update({ events: [...task.events, e] })} />
        </div>
        <aside className="card task-facts">
          <dl>
            <dt>Pessoas</dt>
            <dd>{task.assignees.length ? <><AssigneeStack people={task.assignees} max={6} /><span className="small">{task.assignees.map((a) => a.name).join(', ')}</span></> : <span className="muted">Ninguém ainda</span>}</dd>
            {task.start_date && <><dt>Início</dt><dd>{fmtDate(task.start_date)}</dd></>}
            <dt>Prazo</dt><dd>{task.due_date ? <DueTag due={task.due_date} status={task.status} /> : <span className="muted">Sem prazo</span>}</dd>
            <dt>Prioridade</dt><dd><PriorityBadge priority={task.priority} />{task.priority === 2 && PRIORITY_LABEL[2]}</dd>
            <dt>Escopo</dt><dd>{task.scope_id ? <Link to={`/tarefas/escopos/${task.scope_id}`}>{task.scope_title}</Link> : <span className="muted">Sem escopo</span>}</dd>
            <dt>Setor</dt><dd>{task.sector_name ?? <span className="muted">Sem setor</span>}</dd>
            {task.template_title && (
              <><dt>Modelo</dt><dd>{canCreate ? <Link to="/tarefas/modelos">{task.template_title}</Link> : task.template_title}</dd></>
            )}
            <dt>Quem vê</dt><dd title={TASK_VISIBILITY_HINT[task.visibility]}>{TASK_VISIBILITY_LABEL[task.visibility]}<div className="muted small">{TASK_VISIBILITY_HINT[task.visibility]}</div></dd>
          </dl>
        </aside>
      </div>
      {deleting && (
        <ConfirmDialog title="Apagar tarefa" confirmLabel="Apagar" tone="danger" onConfirm={() => void remove()} onClose={() => setDeleting(false)}>
          Apagar {task.code} "{task.title}" com as subtarefas e o histórico? Não dá para desfazer.
        </ConfirmDialog>
      )}
    </>
  );
}
