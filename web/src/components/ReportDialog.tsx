import { useEffect, useState } from 'react';
import type { DefectReason } from '../../../server/domain/defect-reasons.ts';
import type { OrderDetail, OrderOperation } from '../../../server/domain/orders.ts';
import { api } from '../api.ts';
import { fmtQty } from '../format.ts';
import { Icon, processIcon } from './icons.tsx';
import { attempt, Field, Modal, toast } from './ui.tsx';
import { isOffline, queueReport } from '../pwa.ts';
import { LocationPicker } from './LocationPicker.tsx';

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

const toNumber = (value: string): number => Number(value.replace(',', '.')) || 0;

const REASONS_CACHE = 'mrp.defect-reasons';

/** Active scrap/rework reasons; the last list is kept on the phone so reporting works offline. */
function useDefectReasons(): DefectReason[] {
  const [reasons, setReasons] = useState<DefectReason[]>(() => {
    try { return JSON.parse(localStorage.getItem(REASONS_CACHE) ?? '[]') as DefectReason[]; } catch { return []; }
  });
  useEffect(() => {
    let active = true;
    api.get<DefectReason[]>('/defect-reasons')
      .then((list) => {
        if (!active) return;
        setReasons(list);
        localStorage.setItem(REASONS_CACHE, JSON.stringify(list));
      })
      .catch(() => { /* offline: keep the cached list */ });
    return () => { active = false; };
  }, []);
  return reasons;
}

function ReasonSelect({ label, value, onChange, reasons }: { label: string; value: string; onChange: (v: string) => void; reasons: DefectReason[] }) {
  return (
    <Field label={label}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Escolha o motivo</option>
        {reasons.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
    </Field>
  );
}

const reasonId = (value: string): number | null => (value ? Number(value) : null);

/** Step data straight from the server: how many pieces reached it and how many are left to report. */
export function useStep(operationId: number) {
  const [state, setState] = useState<{ order: OrderDetail; op: OrderOperation } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api.get<{ order: OrderDetail }>(`/operations/${operationId}`)
      .then(({ order }) => {
        const op = order.operations.find((o) => o.id === operationId);
        if (active && op) setState({ order, op });
      })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : String(err)); });
    return () => { active = false; };
  }, [operationId]);
  return { state, error };
}

/** Step opened by the 14 digits of its QR (the phone camera or the in-app reader). */
export function useStepByCode(code: string) {
  const [state, setState] = useState<{ order: OrderDetail; op: OrderOperation } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setState(null);
    setError(null);
    api.get<{ operationId: number; order: OrderDetail }>(`/steps/${encodeURIComponent(code)}`)
      .then(({ operationId, order }) => {
        const op = order.operations.find((o) => o.id === operationId);
        if (active && op) setState({ order, op });
      })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : String(err)); });
    return () => { active = false; };
  }, [code]);
  return { state, error };
}

/**
 * Reporting of a step. Pending rework (if any) comes first: its result releases the recovered pieces.
 * Then the normal report of what is still left at the step.
 */
export function ReportForm({ order, op, operatorId, onDone, big }: {
  order: OrderDetail;
  op: OrderOperation;
  operatorId?: number | null;
  onDone: (result: OrderDetail) => void;
  big?: boolean;
}) {
  return (
    <div className="report-form">
      {op.qty_rework_pending > 0 && <ReworkForm order={order} op={op} operatorId={operatorId} onDone={onDone} big={big} />}
      {op.qty_remaining > 0 && <ProductionForm order={order} op={op} operatorId={operatorId} onDone={onDone} big={big} />}
      {op.qty_remaining <= 0 && op.qty_rework_pending <= 0 && <p className="muted" style={{ margin: 0 }}>Nada a apontar agora: aguarde as peças da etapa anterior.</p>}
    </div>
  );
}

/** Result of the rework waiting at the step: recovered pieces go on, the rest is scrap. */
function ReworkForm({ order, op, operatorId, onDone, big }: {
  order: OrderDetail;
  op: OrderOperation;
  operatorId?: number | null;
  onDone: (result: OrderDetail) => void;
  big?: boolean;
}) {
  const [good, setGood] = useState(String(op.qty_rework_pending));
  const [scrap, setScrap] = useState('0');
  const [scrapReason, setScrapReason] = useState('');
  const [notes, setNotes] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const reasons = useDefectReasons();
  const total = toNumber(good) + toNumber(scrap);
  const tooMuch = total > op.qty_rework_pending + 1e-9;
  const needsLocation = op.is_last && toNumber(good) > 0;
  const invalid = total <= 0 || tooMuch || (toNumber(scrap) > 0 && !scrapReason) || (needsLocation && !location);
  const submit = async () => {
    setBusy(true);
    const result = await attempt(() => api.post<OrderDetail>(`/operations/${op.id}/rework`, {
      operatorId: operatorId ?? null, good: toNumber(good), scrap: toNumber(scrap), notes: notes.trim() || null,
      scrapReasonId: toNumber(scrap) > 0 ? reasonId(scrapReason) : null,
      storageLocation: needsLocation ? location : null,
    }), 'Retrabalho apontado');
    setBusy(false);
    if (result) onDone(result);
  };
  const field = (label: string, value: string, set: (v: string) => void, hint?: string) => (
    <Field label={label} hint={hint}>
      <input className={`input num ${big ? 'input-lg' : ''}`} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} onFocus={(e) => e.target.select()} />
    </Field>
  );
  return (
    <div className="rework-box">
      <div className="report-summary">
        <span className="report-icon"><Icon name="wrench" size={22} /></span>
        <div>
          <div className="strong">Retrabalho pendente · {op.process_name}</div>
          <div className="muted small">Aponte o resultado quando terminar: as boas seguem para a próxima etapa.</div>
        </div>
        <div className="report-qty">{fmtQty(op.qty_rework_pending)}<small>{order.unit} em retrabalho</small></div>
      </div>
      <div className="form-grid">
        {field('Ficaram boas', good, setGood, 'Seguem para a próxima etapa')}
        {field('Refugo', scrap, setScrap, 'Sem conserto: vai para reposição')}
      </div>
      {toNumber(scrap) > 0 && (
        <>
          <ReasonSelect label="Motivo do refugo" value={scrapReason} onChange={setScrapReason} reasons={reasons} />
          <Field label="Observação (opcional)"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: empenou na solda" /></Field>
        </>
      )}
      {needsLocation && <LocationPicker value={location} onChange={setLocation} big={big} />}
      {tooMuch && <p className="error-box" style={{ margin: 0 }}>Só há {fmtQty(op.qty_rework_pending)} {order.unit} aguardando retrabalho.</p>}
      <button type="button" className={`btn btn-ok ${big ? 'btn-lg' : ''}`} disabled={invalid || busy} onClick={() => void submit()}>
        {busy ? 'Aguarde…' : `Apontar retrabalho (${fmtQty(total)} ${order.unit})`}
      </button>
    </div>
  );
}

/** Normal report: good, rework (stays pending here) and scrap. Endereçamento also asks for the location. */
function ProductionForm({ order, op, operatorId, onDone, big }: {
  order: OrderDetail;
  op: OrderOperation;
  operatorId?: number | null;
  onDone: (result: OrderDetail) => void;
  big?: boolean;
}) {
  const [good, setGood] = useState(String(op.qty_remaining));
  const [rework, setRework] = useState('0');
  const [scrap, setScrap] = useState('0');
  const [scrapReason, setScrapReason] = useState('');
  const [reworkReason, setReworkReason] = useState('');
  const [notes, setNotes] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const reasons = useDefectReasons();
  const isStorage = op.process_code === 'ENDERECAMENTO';
  const total = toNumber(good) + toNumber(rework) + toNumber(scrap);
  const tooMuch = total > op.qty_remaining + 1e-9;
  const missingReason = (toNumber(scrap) > 0 && !scrapReason) || (toNumber(rework) > 0 && !reworkReason);
  // The last step puts the good pieces on a license plate at a registered storage location.
  const needsLocation = (op.is_last || isStorage) && toNumber(good) > 0;
  const invalid = total <= 0 || tooMuch || (needsLocation && !location.trim()) || missingReason;

  const submit = async () => {
    setBusy(true);
    // The key lets the report be resent after a dropped connection without counting twice.
    const clientKey = crypto.randomUUID();
    const body = {
      operatorId: operatorId ?? null, good: toNumber(good), rework: toNumber(rework), scrap: toNumber(scrap),
      notes: notes.trim() || null, storageLocation: needsLocation ? location.trim() : null,
      scrapReasonId: toNumber(scrap) > 0 ? reasonId(scrapReason) : null,
      reworkReasonId: toNumber(rework) > 0 ? reasonId(reworkReason) : null,
    };
    try {
      const result = await api.post<OrderDetail>(`/operations/${op.id}/report`, { ...body, clientKey });
      toast(`${op.process_name} apontada`);
      onDone(result);
    } catch (error) {
      if (isOffline(error)) {
        queueReport({ clientKey, operationId: op.id, label: `${order.number} · ${op.process_name} · ${fmtQty(total)} ${order.unit}`, body });
        toast('Sem internet: o apontamento ficou guardado neste aparelho e vai sozinho quando a conexão voltar.', 'error');
        onDone(order);
      } else {
        toast(error instanceof Error ? error.message : String(error), 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const qtyInput = (label: string, value: string, set: (v: string) => void, hint?: string) => (
    <Field label={label} hint={hint}>
      <input className={`input num ${big ? 'input-lg' : ''}`} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} onFocus={(e) => e.target.select()} />
    </Field>
  );

  return (
    <div className="report-form">
      <div className="report-summary">
        <span className="report-icon"><Icon name={processIcon(op.process_code)} size={22} /></span>
        <div>
          <div className="strong">{order.number} · {op.process_name}</div>
          <div className="muted small"><span className="mono">{order.item_code}</span> {order.item_description}</div>
        </div>
        <div className="report-qty">{fmtQty(op.qty_remaining)}<small>{order.unit} a apontar</small></div>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Chegaram {fmtQty(op.qty_input)} {order.unit} · boas {fmtQty(op.qty_done)}
        {op.qty_scrap > 0 ? ` · refugo ${fmtQty(op.qty_scrap)}` : ''}{op.qty_rework_pending > 0 ? ` · em retrabalho ${fmtQty(op.qty_rework_pending)}` : ''}.
        Pode apontar só uma parte: as boas já ficam liberadas para a próxima etapa.
      </p>
      <div className="form-grid">
        {qtyInput('Boas', good, setGood)}
        {!isStorage && qtyInput('Retrabalho', rework, setRework, 'Ficam aqui até apontar o retrabalho')}
        {qtyInput('Refugo', scrap, setScrap, 'Perdidas: vai para reposição')}
      </div>
      {toNumber(rework) > 0 && <ReasonSelect label="Motivo do retrabalho" value={reworkReason} onChange={setReworkReason} reasons={reasons} />}
      {toNumber(scrap) > 0 && <ReasonSelect label="Motivo do refugo" value={scrapReason} onChange={setScrapReason} reasons={reasons} />}
      {(toNumber(scrap) > 0 || toNumber(rework) > 0) && (
        <Field label="Observação (opcional)"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: trinca na solda" /></Field>
      )}
      {needsLocation && <LocationPicker value={location} onChange={setLocation} big={big} />}
      {tooMuch && <p className="error-box" style={{ margin: 0 }}>Só há {fmtQty(op.qty_remaining)} {order.unit} para apontar nesta etapa.</p>}
      <button type="button" className={`btn btn-ok ${big ? 'btn-lg' : ''}`} disabled={invalid || busy} onClick={() => void submit()}>
        {busy ? 'Aguarde…' : `Apontar ${fmtQty(total)} ${order.unit}`}
      </button>
    </div>
  );
}

/** Modal used by Meu posto, Linha de produção and the order page. */
export function ReportDialog({ target, operatorId, onClose, onDone }: {
  target: ReportTarget;
  operatorId?: number | null;
  onClose: () => void;
  onDone: (result: unknown) => void;
}) {
  const { state, error } = useStep(target.operationId);
  return (
    <Modal title={`Apontar ${target.processName}`} onClose={onClose}>
      {error && <p className="error-box">{error}</p>}
      {!state && !error && <p className="muted">Carregando…</p>}
      {state && <ReportForm order={state.order} op={state.op} operatorId={operatorId} onDone={onDone} />}
    </Modal>
  );
}
