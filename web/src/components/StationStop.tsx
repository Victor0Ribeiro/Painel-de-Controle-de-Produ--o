import { useState } from 'react';
import { STOP_REASON_LABEL, STOP_REASONS, type StopReason } from '../../../server/domain/maintenance-types.ts';
import { api } from '../api.ts';
import { Icon } from './icons.tsx';
import { attempt, Field, Modal } from './ui.tsx';

/**
 * Stop of the operator's workstation for a reason that is not a machine breakdown (that one is a
 * maintenance ticket): missing material, setup… Shows the open stop with "Voltar a produzir", or a
 * button to register one. Counts as lost time in the OEE.
 */
export function StationStop({ workstationId, workstationName, stopReason, stopId, onChange }: {
  workstationId: number;
  workstationName: string;
  stopReason: StopReason | null;
  stopId: number | null;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<StopReason | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const register = async () => {
    if (!reason) return;
    setBusy(true);
    const done = await attempt(() => api.post('/workstation-stops', { workstationId, reason, notes: notes.trim() || null }), `${workstationName}: parada registrada`);
    setBusy(false);
    if (done) { setOpen(false); setReason(null); setNotes(''); onChange(); }
  };
  const resume = async () => {
    if (!stopId) return;
    setBusy(true);
    const done = await attempt(() => api.post(`/workstation-stops/${stopId}/close`, {}), `${workstationName}: de volta à produção`);
    setBusy(false);
    if (done) onChange();
  };

  if (stopReason) {
    return (
      <div className="station-stop">
        <Icon name="alert" size={20} />
        <div className="station-stop-text"><strong>{workstationName} parado</strong> · {STOP_REASON_LABEL[stopReason]}</div>
        <button type="button" className="btn btn-ok" disabled={busy} onClick={() => void resume()}><Icon name="play" size={16} /> Voltar a produzir</button>
      </div>
    );
  }
  return (
    <>
      <button type="button" className="btn station-stop-btn" onClick={() => setOpen(true)}><Icon name="clock" size={16} /> Registrar parada do posto</button>
      {open && (
        <Modal title={`Parada · ${workstationName}`} onClose={() => setOpen(false)}>
          <p className="muted small" style={{ marginTop: 0 }}>Máquina quebrada é chamado de manutenção. Aqui é parada por outro motivo; ela conta no OEE.</p>
          <div className="stop-reasons">
            {STOP_REASONS.map((r) => (
              <button key={r} type="button" className={`btn ${reason === r ? 'btn-primary' : ''}`} aria-pressed={reason === r} onClick={() => setReason(r)}>{STOP_REASON_LABEL[r]}</button>
            ))}
          </div>
          <Field label={reason === 'OUTRO' ? 'O que aconteceu?' : 'Observação (opcional)'}>
            <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: sem chapa 3 mm" />
          </Field>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={() => setOpen(false)}>Cancelar</button>
            <button type="button" className="btn btn-danger" disabled={!reason || busy || (reason === 'OUTRO' && !notes.trim())} onClick={() => void register()}>Parar o posto</button>
          </div>
        </Modal>
      )}
    </>
  );
}
