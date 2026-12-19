import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { TaskSummary } from '../../../server/domain/tasks-types.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { PushToggle } from '../components/MaintenanceUi.tsx';
import { TaskCard, useCanCreateTasks } from '../components/TaskUi.tsx';
import { Empty, ErrorBox, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { daysFromToday, today } from '../format.ts';

type View = 'atribuidas' | 'criadas';

const TASK_PUSH_HINTS = {
  off: 'Receba no celular as tarefas passadas para você, comentários e, de manhã, o que está atrasado ou vence hoje.',
  on: 'Este aparelho recebe os avisos das suas tarefas.',
};
const NEXT_DAYS = 7;

interface Group { key: string; title: string; tone?: string; rows: TaskSummary[] }

/** Open tasks by when they are due: late, today, this week, later, no date; then the recently finished. */
function groups(rows: TaskSummary[]): Group[] {
  const now = today();
  const week = daysFromToday(NEXT_DAYS);
  const open = rows.filter((t) => t.status !== 'FEITA');
  const list: Group[] = [
    { key: 'late', title: 'Atrasadas', tone: 'danger', rows: open.filter((t) => t.due_date && t.due_date < now) },
    { key: 'today', title: 'Para hoje', tone: 'warn', rows: open.filter((t) => t.due_date === now) },
    { key: 'week', title: `Próximos ${NEXT_DAYS} dias`, rows: open.filter((t) => t.due_date && t.due_date > now && t.due_date <= week) },
    { key: 'later', title: 'Mais adiante', rows: open.filter((t) => t.due_date && t.due_date > week) },
    { key: 'none', title: 'Sem prazo', rows: open.filter((t) => !t.due_date) },
    { key: 'done', title: 'Feitas nos últimos 30 dias', rows: rows.filter((t) => t.status === 'FEITA') },
  ];
  return list.filter((g) => g.rows.length > 0);
}

/** What is on my plate: the tasks assigned to me (and, for whoever creates tasks, the ones I created). */
export default function MyTasks() {
  const { me } = useAuth();
  const canCreate = useCanCreateTasks();
  const [view, setView] = useState<View>('atribuidas');
  const mine = useLoad(() => api.get<TaskSummary[]>('/tasks?mine=1'), 'tasks-mine', { keep: true });
  const everything = useLoad(() => (canCreate ? api.get<TaskSummary[]>('/tasks') : Promise.resolve([])), `tasks-created-${canCreate}`, { keep: true });
  const created = (everything.data ?? []).filter((t) => t.created_by === me.id);
  const rows = view === 'atribuidas' ? mine.data ?? [] : created;
  const loaded = view === 'atribuidas' ? mine.data : everything.data;
  const openCount = (list: TaskSummary[]) => list.filter((t) => t.status !== 'FEITA').length;

  return (
    <>
      <PageHeader
        title="Minhas tarefas"
        subtitle="O que foi atribuído a você, pelo prazo. Toque numa tarefa para marcar as subtarefas e mudar a situação."
        actions={(
          <>
            <PushToggle hints={TASK_PUSH_HINTS} />
            {canCreate && <Link to="/tarefas/nova" className="btn btn-primary"><Icon name="plus" size={16} /> Nova tarefa</Link>}
          </>
        )}
      />
      {canCreate && (
        <div style={{ marginBottom: 12 }}>
          <Tabs value={view} onChange={setView} options={[
            { value: 'atribuidas', label: 'Atribuídas a mim', count: openCount(mine.data ?? []) },
            { value: 'criadas', label: 'Criadas por mim', count: openCount(created) },
          ]} />
        </div>
      )}
      <ErrorBox error={mine.error ?? everything.error} />
      {loaded && rows.length === 0 && (
        <section className="card">
          <Empty icon="clipboardCheck">{view === 'atribuidas' ? 'Nenhuma tarefa atribuída a você.' : 'Você ainda não criou tarefas.'}</Empty>
        </section>
      )}
      {groups(rows).map((g) => (
        <section key={g.key} className="task-group">
          <h2 className={`task-group-title ${g.tone ? `tone-${g.tone}` : ''}`}>{g.title} <span className="muted">{g.rows.length}</span></h2>
          <div className="task-grid">
            {g.rows.map((t) => <TaskCard key={t.id} task={t} />)}
          </div>
        </section>
      ))}
    </>
  );
}
