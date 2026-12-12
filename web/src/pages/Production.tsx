import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { BoardTicket } from '../../../server/domain/reports.ts';
import { api } from '../api.ts';
import { Icon, processIcon } from '../components/icons.tsx';
import { ReportDialog, type ReportTarget } from '../components/ReportDialog.tsx';
import { attempt, Empty, ErrorBox, PageHeader, PriorityBadge, StatusBadge, Tabs, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtDateTime, fmtQty, isLate } from '../format.ts';
import { useResources } from '../resources.tsx';
import { usePersisted } from '../usePersisted.ts';

const REFRESH_MS = 20_000;

/** Why a ticket cannot move yet, in plain words. */
export function blockReason(t: { waiting_for: string | null; materials_pending: number; machine_down?: string | null }): string | null {
  if (t.machine_down) return `máquina parada (${t.machine_down})`;
  if (t.waiting_for) return `aguarda ${t.waiting_for}`;
  if (t.materials_pending > 0) return 'falta separar material';
  return null;
}

export default function Production() {
  const res = useResources();
  const board = useLoad(() => api.get<BoardTicket[]>('/reports/board'), 'board');
  const [processFilter, setProcessFilter] = usePersisted<string>('mrp.board.process', '');
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [showBlocked, setShowBlocked] = usePersisted<boolean>('mrp.board.blocked', false);

  useEffect(() => {
    const timer = setInterval(board.reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [board.reload]);

  const production = (board.data ?? []).filter((t) => t.process_code !== 'SEPARACAO');
  const blockedCount = production.filter((t) => t.status === 'PENDENTE' && blockReason(t)).length;
  const tickets = showBlocked ? production : production.filter((t) => t.status === 'EM_ANDAMENTO' || !blockReason(t));
  const busy = res.processes.filter((p) => p.code !== 'SEPARACAO' && tickets.some((t) => t.process_id === p.id));
  const lanes = busy
    .filter((p) => !processFilter || String(p.id) === processFilter)
    .map((p) => ({ process: p, tickets: tickets.filter((t) => t.process_id === p.id) }));

  const start = async (t: BoardTicket) => {
    if (await attempt(() => api.post(`/operations/${t.operation_id}/start`, {}), 'Etapa iniciada')) board.reload();
  };
  const report = (t: BoardTicket, processCode: string, processName: string) => setReporting({
    operationId: t.operation_id, processCode, processName, orderNumber: t.order_number,
    itemCode: t.item_code, itemDescription: t.item_description, quantity: t.quantity, unit: t.unit,
  });

  return (
    <>
      <PageHeader
        title="Linha de produção"
        subtitle={showBlocked ? 'Todas as etapas abertas, inclusive as que aguardam etapa anterior ou material.' : 'O que pode ser feito agora: etapas em andamento e liberadas. Atualiza a cada 20 s.'}
        actions={
          <button type="button" className={`btn ${showBlocked ? 'btn-ghost' : ''}`} onClick={() => setShowBlocked(!showBlocked)}>
            <Icon name="layers" size={16} /> {showBlocked ? 'Só o que pode andar' : `Ver bloqueadas (${blockedCount})`}
          </button>
        }
      />
      <ErrorBox error={board.error ?? res.error} />
      <Tabs
        value={processFilter}
        onChange={setProcessFilter}
        options={[
          { value: '', label: 'Todos os setores', count: tickets.length },
          ...busy.map((p) => ({ value: String(p.id), label: p.name, count: tickets.filter((t) => t.process_id === p.id).length })),
        ]}
      />
      {board.data && lanes.length === 0 && (
        <div className="card"><Empty icon="check">{showBlocked ? 'Nenhuma etapa aberta na produção.' : 'Nada liberado agora — as etapas abertas aguardam etapa anterior ou separação de material.'}</Empty></div>
      )}
      <div className="board">
        {lanes.map(({ process, tickets: list }) => (
          <section key={process.id} className="lane">
            <div className="lane-head"><span><Icon name={processIcon(process.code)} size={16} /> {process.name}</span><span className="count">{list.length}</span></div>
            {list.map((t) => {
              const reason = blockReason(t);
              return (
                <article key={t.operation_id} className={`ticket ${t.status === 'EM_ANDAMENTO' ? 'is-active' : ''} ${reason ? 'is-blocked' : ''}`}>
                  <div className="ticket-top">
                    <Link to={`/ordens/${t.order_id}`} className="strong nowrap">{t.order_number}</Link>
                    <span className="row" style={{ gap: 4 }}>
                      <PriorityBadge priority={t.priority} />
                      {t.status === 'EM_ANDAMENTO' ? <StatusBadge status={t.status} /> : reason ? <span className="badge badge-wait">{reason}</span> : <span className="badge badge-ready">liberada</span>}
                    </span>
                  </div>
                  <div><span className="mono strong">{t.item_code}</span> · <strong>{fmtQty(t.quantity)} {t.unit}</strong></div>
                  <div className="small muted ellipsis">{t.item_description}</div>
                  <div className="small">{t.workstation_name ?? 'sem posto'} — {t.operators ?? <span className="qty-short">sem operador</span>}</div>
                  {t.machine_down && <MachineDownNotice number={t.machine_down} />}
                  <div className={`small ${isLate(t.due_date, 'ABERTA') ? 'qty-short' : 'muted'}`}>
                    entrega {fmtDate(t.due_date)}{t.started_at && ` · início ${fmtDateTime(t.started_at)}`}
                  </div>
                  {t.status === 'EM_ANDAMENTO' && (
                    <button type="button" className="btn btn-ok btn-sm" style={{ marginTop: 6 }} onClick={() => report(t, process.code, process.name)}>
                      <Icon name="check" size={14} /> Apontar {fmtQty(t.quantity)} {t.unit}
                    </button>
                  )}
                  {t.status === 'PENDENTE' && !reason && (
                    <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 6 }} onClick={() => void start(t)}><Icon name="play" size={14} /> Iniciar</button>
                  )}
                  {t.status === 'PENDENTE' && t.materials_pending > 0 && !t.waiting_for && (
                    <Link className="btn btn-sm" style={{ marginTop: 6 }} to={`/almoxarifado?op=${t.order_id}`}><Icon name="package" size={14} /> Ir separar</Link>
                  )}
                </article>
              );
            })}
          </section>
        ))}
      </div>
      {reporting && <ReportDialog target={reporting} onClose={() => setReporting(null)} onDone={() => { setReporting(null); board.reload(); }} />}
    </>
  );
}

/** The workstation's machine has an open "parou a produção" ticket. */
export function MachineDownNotice({ number }: { number: string }) {
  return (
    <div className="machine-down" role="status">
      <Icon name="wrench" size={14} /> Máquina parada — chamado {number}
    </div>
  );
}
