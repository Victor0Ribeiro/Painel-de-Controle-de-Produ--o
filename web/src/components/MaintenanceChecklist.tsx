import { useState } from 'react';
import { CHECK_RESULT_LABEL, CHECK_RESULTS, type CheckResult, type ChecklistItem, type MaintenanceDetail } from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { fmtDateTime } from '../format.ts';
import { Icon } from './icons.tsx';
import { attempt } from './ui.tsx';

const RESULT_CLASS: Record<CheckResult, string> = { OK: 'check-ok', PROBLEMA: 'check-problem', NA: 'check-na' };

/** Checklist of a preventive ticket: each item is answered OK, Problema (with what was found) or Não se aplica. */
export function Checklist({ order, editable, onChange }: { order: MaintenanceDetail; editable: boolean; onChange: (next: MaintenanceDetail) => void }) {
  const done = order.checklist.filter((c) => c.result).length;
  return (
    <section className="card">
      <div className="card-head">
        <h2><Icon name="check" size={18} /> Checklist</h2>
        <span className={`badge ${done === order.checklist.length ? 'urg-segue' : 'urg-reduzida'}`}>{done} de {order.checklist.length}</span>
      </div>
      <ol className="checklist">
        {order.checklist.map((item) => <ChecklistRow key={item.id} orderId={order.id} item={item} editable={editable} onChange={onChange} />)}
      </ol>
    </section>
  );
}

function ChecklistRow({ orderId, item, editable, onChange }: { orderId: number; item: ChecklistItem; editable: boolean; onChange: (next: MaintenanceDetail) => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState(item.note ?? '');
  const save = async (result: CheckResult | null, withNote: string | null = null) => {
    const next = await attempt(() => api.put<MaintenanceDetail>(`/maintenance/${orderId}/checklist/${item.id}`, { result, note: withNote }));
    if (next) {
      setAsking(false);
      onChange(next);
    }
  };
  const choose = (result: CheckResult) => (result === 'PROBLEMA' ? setAsking(true) : void save(result));
  return (
    <li className={`checklist-row ${item.result ? RESULT_CLASS[item.result] : ''}`}>
      <div className="grow">
        <div className="strong">{item.label}</div>
        {item.result && (
          <div className="small muted">
            {CHECK_RESULT_LABEL[item.result]}{item.note ? ` — ${item.note}` : ''} · {item.checked_by_name ?? '—'} {fmtDateTime(item.checked_at)}
          </div>
        )}
        {asking && (
          <div className="row" style={{ marginTop: 6 }}>
            <input className="input grow" autoFocus placeholder="O que foi encontrado?" value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="button" className="btn btn-sm btn-primary" disabled={!note.trim()} onClick={() => void save('PROBLEMA', note.trim())}>Salvar</button>
            <button type="button" className="btn btn-sm" onClick={() => setAsking(false)}>Voltar</button>
          </div>
        )}
      </div>
      {editable && !asking && (
        <div className="seg" role="group" aria-label={`Resultado de ${item.label}`}>
          {CHECK_RESULTS.map((result) => (
            <button key={result} type="button" className={`seg-btn ${item.result === result ? 'is-on' : ''}`} aria-pressed={item.result === result}
              onClick={() => (item.result === result ? void save(null) : choose(result))}>
              {CHECK_RESULT_LABEL[result]}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
