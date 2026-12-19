import { useMemo, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { TASK_STATUSES, TASK_STATUS_LABEL, type TaskDetail, type TaskStatus, type TaskSummary } from '../../../server/domain/tasks-types.ts';
import { api, qs } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { TaskCard, useCanCreateTasks } from '../components/TaskUi.tsx';
import { attempt, Empty, ErrorBox, PageHeader, Tabs, useLoad } from '../components/ui.tsx';
import { usePersisted } from '../usePersisted.ts';

const DRAG_TYPE = 'text/x-task-id';

/** Distinct {id, name} pairs from the tasks on screen (the filters offer only what exists). */
function options<T extends TaskSummary>(rows: T[], pick: (row: T) => Array<{ id: number; name: string }>): Array<{ id: number; name: string }> {
  const map = new Map<number, string>();
  rows.forEach((row) => pick(row).forEach((o) => map.set(o.id, o.name)));
  return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * The task board: four columns (A fazer, Fazendo, Aguardando, Feita). On the computer a card is dragged to
 * another column; on the phone each column is a tab and the status changes inside the task.
 * Each person sees only the tasks they may see; finished tasks stay on the board for 30 days.
 */
export default function TaskBoard() {
  const canCreate = useCanCreateTasks();
  const [q, setQ] = useState('');
  const [mine, setMine] = usePersisted('mrp.tasks.mine', false);
  const [scope, setScope] = useState<number | ''>('');
  const [sector, setSector] = useState<number | ''>('');
  const [person, setPerson] = useState<number | ''>('');
  const [tab, setTab] = useState<TaskStatus>('A_FAZER');
  const [over, setOver] = useState<TaskStatus | null>(null);
  const query = { q: q.trim() || undefined, mine: mine ? '1' : undefined };
  const list = useLoad(() => api.get<TaskSummary[]>(`/tasks${qs(query)}`), `tasks-${JSON.stringify(query)}`, { keep: true });
  const all = list.data ?? [];

  const scopes = useMemo(() => options(all, (t) => (t.scope_id ? [{ id: t.scope_id, name: t.scope_title ?? '' }] : [])), [all]);
  const sectors = useMemo(() => options(all, (t) => (t.sector_id ? [{ id: t.sector_id, name: t.sector_name ?? '' }] : [])), [all]);
  const people = useMemo(() => options(all, (t) => t.assignees), [all]);
  const rows = all.filter((t) => (!scope || t.scope_id === scope) && (!sector || t.sector_id === sector) && (!person || t.assignees.some((a) => a.id === person)));
  const byStatus = (s: TaskStatus) => rows.filter((t) => t.status === s);

  const move = async (taskId: number, status: TaskStatus) => {
    const task = all.find((t) => t.id === taskId);
    if (!task || task.status === status) return;
    list.setData(all.map((t) => (t.id === taskId ? { ...t, status } : t)));
    const done = await attempt(() => api.put<TaskDetail>(`/tasks/${taskId}/status`, { status }), `${task.code} → ${TASK_STATUS_LABEL[status]}`);
    if (!done) list.reload();
  };
  const onDrop = (status: TaskStatus) => (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setOver(null);
    const id = Number(e.dataTransfer.getData(DRAG_TYPE));
    if (id) void move(id, status);
  };
  const filtered = scope !== '' || sector !== '' || person !== '';

  return (
    <>
      <PageHeader
        title="Quadro de tarefas"
        subtitle="Arraste um cartão para outra coluna para mudar a situação. Só quem foi atribuído (ou quem gere a tarefa) consegue mudar."
        actions={(
          <>
            <Link to="/tarefas/escopos" className="btn"><Icon name="target" size={16} /> Escopos</Link>
            {canCreate && <Link to="/tarefas/nova" className="btn btn-primary"><Icon name="plus" size={16} /> Nova tarefa</Link>}
          </>
        )}
      />
      <div className="task-filters">
        <input className="input input-sm" placeholder="Buscar título, descrição ou subtarefa" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar tarefas" />
        <button type="button" className={`chip ${mine ? 'active' : ''}`} onClick={() => setMine(!mine)} aria-pressed={mine}><Icon name="user" size={13} /> Só as minhas</button>
        {scopes.length > 0 && (
          <select className="input input-sm" value={scope} onChange={(e) => setScope(e.target.value ? Number(e.target.value) : '')} aria-label="Escopo">
            <option value="">Todos os escopos</option>
            {scopes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        {sectors.length > 0 && (
          <select className="input input-sm" value={sector} onChange={(e) => setSector(e.target.value ? Number(e.target.value) : '')} aria-label="Setor">
            <option value="">Todos os setores</option>
            {sectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        {!mine && people.length > 0 && (
          <select className="input input-sm" value={person} onChange={(e) => setPerson(e.target.value ? Number(e.target.value) : '')} aria-label="Pessoa">
            <option value="">Todas as pessoas</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        {filtered && <button type="button" className="link-button" onClick={() => { setScope(''); setSector(''); setPerson(''); }}>Limpar filtros</button>}
      </div>
      <ErrorBox error={list.error} />
      {list.data && all.length === 0 ? (
        <section className="card">
          <Empty icon="clipboardCheck">
            {q || mine ? 'Nenhuma tarefa encontrada.' : canCreate ? 'Nenhuma tarefa ainda. Crie a primeira em "Nova tarefa".' : 'Nenhuma tarefa para você por enquanto.'}
          </Empty>
        </section>
      ) : (
        <>
          <div className="task-tabs">
            <Tabs value={tab} onChange={setTab} options={TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_LABEL[s], count: byStatus(s).length }))} />
          </div>
          <div className="task-board">
            {TASK_STATUSES.map((s) => (
              <section
                key={s}
                className={`task-col task-col-${s.toLowerCase()} ${tab === s ? 'is-tab' : ''} ${over === s ? 'is-over' : ''}`}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(s); } }}
                onDragLeave={() => setOver((o) => (o === s ? null : o))}
                onDrop={onDrop(s)}
                aria-label={TASK_STATUS_LABEL[s]}
              >
                <header className="task-col-head">
                  <span className={`task-dot tstatus-${s.toLowerCase()}`} /> {TASK_STATUS_LABEL[s]} <span className="muted">{byStatus(s).length}</span>
                </header>
                <div className="task-col-body">
                  {byStatus(s).map((t) => (
                    <TaskCard key={t.id} task={t} draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, String(t.id)); e.dataTransfer.effectAllowed = 'move'; }} />
                  ))}
                  {byStatus(s).length === 0 && <p className="muted small task-col-empty">{s === 'FEITA' ? 'Nada feito nos últimos 30 dias.' : 'Nada aqui.'}</p>}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
