import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { describeRepeat, type TaskDetail, type TaskTemplate } from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { AssigneeStack, TaskStatusBadge, useCanCreateTasks, VisibilityTag } from '../components/TaskUi.tsx';
import { attempt, ConfirmDialog, Empty, ErrorBox, PageHeader, PriorityBadge, useLoad } from '../components/ui.tsx';
import { fmtDate } from '../format.ts';

const ruleOf = (t: TaskTemplate) => ({ repeat: t.repeat, weekdays: t.weekdays, monthDay: t.month_day });

function RepeatLine({ template }: { template: TaskTemplate }) {
  if (template.repeat === 'NAO') return <span className="muted small"><Icon name="clipboardCheck" size={12} /> Só modelo</span>;
  return (
    <span className={`small template-repeat ${template.paused ? 'is-paused' : ''}`}>
      <Icon name="rotate" size={12} /> {describeRepeat(ruleOf(template))}
      {template.paused ? ' · pausada' : template.next_run ? ` · próxima ${fmtDate(template.next_run)}` : ''}
    </span>
  );
}

function TemplateCard({ template, onRun, onDelete }: { template: TaskTemplate; onRun: () => void; onDelete: () => void }) {
  const due = template.due_days === null ? 'sem prazo' : template.due_days === 0 ? 'prazo no dia' : `prazo em ${template.due_days} dia${template.due_days === 1 ? '' : 's'}`;
  return (
    <article className="card template-card">
      <div className="tcard-top">
        <PriorityBadge priority={template.priority} />
        <VisibilityTag visibility={template.visibility} sector={template.sector_name} />
        <span className="grow" />
        <RepeatLine template={template} />
      </div>
      <h3 className="template-title">{template.title}</h3>
      <p className="muted small">
        {[template.sector_name ?? 'Sem setor', template.scope_title, due, template.items.length ? `${template.items.length} subtarefa(s)` : null].filter(Boolean).join(' · ')}
      </p>
      <div className="row small">
        <AssigneeStack people={template.assignees} />
        <span className="grow" />
        {template.last_task && (
          <Link to={`/tarefas/${template.last_task.id}`} className="row small" title="A tarefa mais recente feita com este modelo">
            <span className="mono">{template.last_task.code}</span> <TaskStatusBadge status={template.last_task.status} />
          </Link>
        )}
      </div>
      {template.can_manage && (
        <div className="row template-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={onRun}><Icon name="plus" size={14} /> Criar agora</button>
          <Link to={`/tarefas/nova?modelo=${template.id}`} className="btn btn-sm">Criar com ajustes</Link>
          <span className="grow" />
          <Link to={`/tarefas/modelos/${template.id}/editar`} className="icon-btn" aria-label={`Editar ${template.title}`}><Icon name="pencil" size={15} /></Link>
          <button type="button" className="icon-btn" onClick={onDelete} aria-label={`Apagar ${template.title}`}><Icon name="trash" size={15} /></button>
        </div>
      )}
    </article>
  );
}

/** Templates and repeating tasks: who manages tasks keeps their routines here. */
export default function TaskTemplates() {
  const canCreate = useCanCreateTasks();
  const navigate = useNavigate();
  const list = useLoad(() => api.get<TaskTemplate[]>('/task-templates'), 'task-templates', { keep: true });
  const [deleting, setDeleting] = useState<TaskTemplate | null>(null);
  const rows = list.data ?? [];
  const repeating = rows.filter((t) => t.repeat !== 'NAO');
  const plain = rows.filter((t) => t.repeat === 'NAO');

  const run = async (t: TaskTemplate) => {
    const task = await attempt(() => api.post<TaskDetail>(`/task-templates/${t.id}/run`), `Tarefa criada a partir de "${t.title}"`);
    if (task) navigate(`/tarefas/${task.id}`);
  };
  const remove = async () => {
    if (!deleting) return;
    const ok = await attempt(() => api.delete(`/task-templates/${deleting.id}`), 'Modelo apagado');
    setDeleting(null);
    if (ok !== undefined) list.reload();
  };
  const grid = (items: TaskTemplate[]) => (
    <div className="scope-grid">
      {items.map((t) => <TemplateCard key={t.id} template={t} onRun={() => void run(t)} onDelete={() => setDeleting(t)} />)}
    </div>
  );

  if (!canCreate) {
    return (
      <>
        <PageHeader title="Modelos e repetições" />
        <section className="card"><Empty icon="rotate">Só líderes de setor, PPCP e TI criam modelos e tarefas que se repetem.</Empty></section>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Modelos e repetições"
        subtitle="Tarefas que voltam sempre: crie com um toque ou deixe o sistema criar sozinho nos dias certos."
        actions={<Link to="/tarefas/modelos/novo" className="btn btn-primary"><Icon name="plus" size={16} /> Novo modelo</Link>}
      />
      <ErrorBox error={list.error} />
      {list.data && rows.length === 0 && (
        <section className="card">
          <Empty icon="rotate">Nenhum modelo ainda. Numa tarefa, use "Salvar como modelo", ou crie um aqui.</Empty>
        </section>
      )}
      {repeating.length > 0 && (
        <section className="task-group">
          <h2 className="task-group-title">Se repetem <span className="muted">{repeating.length}</span></h2>
          {grid(repeating)}
        </section>
      )}
      {plain.length > 0 && (
        <section className="task-group">
          <h2 className="task-group-title">Só modelos <span className="muted">{plain.length}</span></h2>
          {grid(plain)}
        </section>
      )}
      {deleting && (
        <ConfirmDialog title="Apagar modelo" confirmLabel="Apagar" tone="danger" onConfirm={() => void remove()} onClose={() => setDeleting(null)}>
          Apagar o modelo "{deleting.title}"? As tarefas já criadas com ele continuam; só deixam de se repetir.
        </ConfirmDialog>
      )}
    </>
  );
}
