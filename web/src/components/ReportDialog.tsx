import { useState } from 'react';
import { api } from '../api.ts';
import { fmtQty } from '../format.ts';
import { Icon, processIcon } from './icons.tsx';
import { attempt, ConfirmDialog, Field } from './ui.tsx';

export interface ReportTarget {
  operationId: number;
  processCode: string;
  processName: string;
  orderNumber: string;
  itemCode: string;
  itemDescription: string;
  quantity: number;
  unit: string;
}

/**
 * Confirms "apontamento" of a step. Reporting is always for the full order quantity; the
 * Endereçamento step also asks for the storage location.
 */
export function ReportDialog({ target, operatorId, onClose, onDone }: {
  target: ReportTarget;
  operatorId?: number | null;
  onClose: () => void;
  onDone: (result: unknown) => void;
}) {
  const [location, setLocation] = useState('');
  const isStorage = target.processCode === 'ENDERECAMENTO';
  const confirm = async () => {
    const result = await attempt(() => api.post(`/operations/${target.operationId}/finish`, {
      operatorId: operatorId ?? null, qtyDone: target.quantity, storageLocation: isStorage ? location.trim() : null,
    }), `${target.processName} apontada`);
    if (result) onDone(result);
  };
  return (
    <ConfirmDialog
      title={`Apontar ${target.processName}`}
      confirmLabel={`Apontar ${fmtQty(target.quantity)} ${target.unit}`}
      tone="ok"
      disabled={isStorage && !location.trim()}
      onConfirm={confirm}
      onClose={onClose}
    >
      <div className="report-summary">
        <span className="report-icon"><Icon name={processIcon(target.processCode)} size={22} /></span>
        <div>
          <div className="strong">{target.orderNumber} · {target.processName}</div>
          <div className="muted small"><span className="mono">{target.itemCode}</span> {target.itemDescription}</div>
        </div>
        <div className="report-qty">{fmtQty(target.quantity)}<small>{target.unit}</small></div>
      </div>
      <p className="muted small" style={{ margin: 0 }}>O apontamento é sempre da quantidade total da OP. Depois de apontar, a próxima etapa fica liberada.</p>
      {isStorage && (
        <Field label="Endereço de armazenagem" hint="Ex.: A-03-02 (rua-prédio-nível)">
          <input autoFocus className="input mono" value={location} onChange={(e) => setLocation(e.target.value.toUpperCase())} />
        </Field>
      )}
    </ConfirmDialog>
  );
}
