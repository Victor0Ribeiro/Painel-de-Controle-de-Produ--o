import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { TASK_STATUSES, TASK_STATUS_LABEL, type TaskScope, type TaskScopeDetail } from '../../../server/domain/tasks-types.ts';
import { api, qs } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { ScopeBar, TaskCard, useCanCreateTasks, useTaskMeta } from '../components/TaskUi.tsx';
import { attempt, ConfirmDialog, Empty, ErrorBox, Field, Modal, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate } from '../format.ts';

/** Create or edit a scope: name, what it is about, and (for the management) its sector. */
function ScopeForm({ scope, onClose, onSaved }: { scope?: TaskScope; onClose: () => void; onSaved: (s: TaskScopeDetail) => void }) {
  const meta = useTaskMeta();
  const [title, setTitle] = useState(scope?.title ?? '');
  const [description, setDescription] = useState(scope?.description ?? '');
  const [sectorId, setSectorId] = useState<number | ''>(scope?.sector_id ?? '');
  const [busy, setBusy] = useState(false);
  const sectors = meta.data?.sectors ?? [];
  const save = async () => {
    setBusy(true);
    const body = { title: title.trim(), description: description.trim() || null, sectorId: sectorId === '' ? null : sectorId };
    const saved = await attempt(() => (scope ? api.put<TaskScopeDetail>(`/task-scopes/${scope.id}`, body) : api.post<TaskScopeDetail>('/task-scopes', body)), 'Escopo salvo');
    setBusy(false);
    if (saved) onSaved(saved);
  };
  return (
    <Modal title={scope ? 'Editar escopo' : 'Novo escopo'} onClose={onClose}>
      <form className="form-stack" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void save(); }}>
        <Field label="Nome"><input className="input" autoFocus maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Inventário anual" /></Field>
        <Field label="Sobre o quê (opcional)"><textarea className="input" rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        {sectors.length > 1 && (
          <Field label="Setor (opcional)">
            <select className="input" value={sectorId} onChange={(e) => setSectorId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Sem setor</option>
              {sectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={!title.trim() || busy}><Icon name="check" size={16} /> Salvar</button>
        </div>
      </form>
    </Modal>
  );
}

/** Scopes (projects) with their progress: the average of their tasks' progress. */
export default function TaskScopes() {
  const canCreate = useCanCreateTasks();
  const navigate = useNavigate();
  const [closed, setClosed] = useState(false);
  const [creating, setCreating] = useState(false);
  const list = useLoad(() => api.get<TaskScope[]>(`/task-scopes${qs({ closed: closed ? '1' : undefined })}`), `task-scopes-${closed}`, { keep: true });
  const rows = list.data ?? [];
  return (
    <>
      <PageHeader
        title="Escopos"
        subtitle="Um escopo junta as tarefas de um mesmo objetivo; o progresso vem das subtarefas feitas."
        actions={(
          <>
            <Link to="/tarefas" className="btn"><Icon name="layers" size={16} /> Quadro</Link>
            {canCreate && <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Novo escopo</button>}
          </>
        )}
      />
      <div style={{ marginBottom: 12 }}>
        <Tabs value={closed ? 'closed' : 'open'} onChange={(v) => setClosed(v === 'closed')} options={[{ value: 'open', label: 'Em andamento' }, { value: 'closed', label: 'Encerrados' }]} />
      </div>
      <ErrorBox error={list.error} />
      {list.data && rows.length === 0 && (
        <section className="card"><Empty icon="target">{closed ? 'Nenhum escopo encerrado.' : canCreate ? 'Nenhum escopo. Crie um para juntar tarefas de um mesmo objetivo.' : 'Nenhum escopo com tarefas para você.'}</Empty></section>
      )}
      <div className="scope-grid">
        {rows.map((s) => (
          <Link key={s.id} to={`/tarefas/escopos/${s.id}`} className="card scope-card">
            <span className="scope-card-title">{s.title}</span>
            {s.description && <span className="muted small scope-card-desc">{s.description}</span>}
            <ScopeBar progress={s.progress} />
            <span className="small muted">
              {s.tasks_done} de {s.tasks_total} tarefas feitas{s.sector_name ? ` · ${s.sector_name}` : ''}{s.created_by_name ? ` · por ${s.created_by_name}` : ''}
            </span>
          </Link>
        ))}
      </div>
      {creating && <ScopeForm onClose={() => setCreating(false)} onSaved={(s) => navigate(`/tarefas/escopos/${s.id}`)} />}
    </>
  );
}

export function TaskScopePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const canCreate = useCanCreateTasks();
  const scope = useLoad(() => api.get<TaskScopeDetail>(`/task-scopes/${id}`), `task-scope-${id}`);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const s = scope.data;
  if (!s) return <><ErrorBox error={scope.error} />{!scope.error && <p className="empty">Carregando…</p>}</>;

  const toggleClosed = async () => {
    const next = await attempt(() => api.put<TaskScopeDetail>(`/task-scopes/${s.id}`, { closed: !s.closed_at }), s.closed_at ? 'Escopo reaberto' : 'Escopo encerrado');
    if (next) scope.setData(next);
  };
  const remove = async () => {
    if ((await attempt(() => api.delete(`/task-scopes/${s.id}`), 'Escopo apagado')) !== undefined) navigate('/tarefas/escopos');
  };

  return (
    <>
      <PageHeader
        back={{ to: '/tarefas/escopos', label: 'Escopos' }}
        title={s.title}
        subtitle={[s.sector_name, s.created_by_name && `criado por ${s.created_by_name} em ${fmtDate(s.created_at)}`, s.closed_at && `encerrado em ${fmtDate(s.closed_at)}`].filter(Boolean).join(' · ')}
        actions={(
          <>
            {canCreate && !s.closed_at && <Link to={`/tarefas/nova?escopo=${s.id}`} className="btn btn-primary"><Icon name="plus" size={16} /> Nova tarefa</Link>}
            {s.can_manage && <button type="button" className="btn" onClick={() => setEditing(true)}><Icon name="pencil" size={16} /> Editar</button>}
            {s.can_manage && <button type="button" className="btn" onClick={() => void toggleClosed()}><Icon name={s.closed_at ? 'undo' : 'check'} size={16} /> {s.closed_at ? 'Reabrir' : 'Encerrar'}</button>}
            {s.can_manage && <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)} aria-label="Apagar escopo"><Icon name="trash" size={16} /></button>}
          </>
        )}
      />
      <section className="card scope-summary">
        {s.description && <p className="pre-wrap">{s.description}</p>}
        <ScopeBar progress={s.progress} />
        <span className="small muted">{s.tasks_done} de {s.tasks_total} tarefas feitas</span>
      </section>
      {s.tasks.length === 0 && <section className="card"><Empty icon="clipboardCheck">Nenhuma tarefa neste escopo ainda.</Empty></section>}
      {TASK_STATUSES.map((status) => {
        const rows = s.tasks.filter((t) => t.status === status);
        return rows.length === 0 ? null : (
          <section key={status} className="task-group">
            <h2 className="task-group-title"><span className={`task-dot tstatus-${status.toLowerCase()}`} /> {TASK_STATUS_LABEL[status]} <span className="muted">{rows.length}</span></h2>
            <div className="task-grid">{rows.map((t) => <TaskCard key={t.id} task={t} showScope={false} />)}</div>
          </section>
        );
      })}
      {editing && <ScopeForm scope={s} onClose={() => setEditing(false)} onSaved={(next) => { scope.setData(next); setEditing(false); }} />}
      {deleting && (
        <ConfirmDialog title="Apagar escopo" confirmLabel="Apagar" tone="danger" onConfirm={() => void remove()} onClose={() => setDeleting(false)}>
          As tarefas continuam existindo, só deixam de pertencer a "{s.title}".
        </ConfirmDialog>
      )}
    </>
  );
}
