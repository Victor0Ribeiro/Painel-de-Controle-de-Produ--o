import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { classifyScan, groupCode } from '../../../server/domain/codes.ts';
import type { PickingSource, PlateDetail } from '../../../server/domain/inventory-types.ts';
import type { OrderDetail, OrderMaterial } from '../../../server/domain/orders.ts';
import { api } from '../api.ts';
import { fmtQty } from '../format.ts';
import { Icon } from './icons.tsx';
import { QrScanner } from './QrScanner.tsx';
import { attempt, Modal } from './ui.tsx';

/*
 * Guided picking, one move at a time, confirmed by touch or by reading the QR:
 *   1. "Retire N de ITEM de ENDEREÇO · placa"  (reading another plate of the item offers to switch to it)
 *   2. "Coloque em ENTRADA_…"                   (only here the move is saved: closing before changes nothing)
 *   3. Summary: what was taken, from where, and where it went.
 * A material that comes from several plates repeats 1–2; "Separar tudo desta etapa" walks its materials in a row.
 */

interface Move { plate_code: string | null; location_code: string | null; qty: number }
interface DoneMove extends Move { to: string }
type Phase = 'loading' | 'take' | 'swap' | 'place' | 'summary';

const EPSILON = 1e-9;
const missingOf = (m: OrderMaterial): number => Math.max(0, m.qty_required - m.qty_picked);

function From({ move }: { move: Move }) {
  return move.plate_code
    ? <>de <strong className="mono">{move.location_code}</strong> · placa <span className="mono">{groupCode(move.plate_code)}</span></>
    : <>do <strong>saldo sem placa</strong> <span className="muted">(ainda sem endereço)</span></>;
}

export function PickWizard({ order: initial, materialIds, operatorId, onChange, onClose }: {
  order: OrderDetail;
  materialIds: number[];
  operatorId: number | null;
  onChange: (order: OrderDetail) => void;
  onClose: () => void;
}) {
  const [order, setOrder] = useState(initial);
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const [route, setRoute] = useState<PickingSource | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [swap, setSwap] = useState<PlateDetail | null>(null);
  const [done, setDone] = useState<DoneMove[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const material = order.materials.find((m) => m.id === materialIds[index]);
  const destination = route?.destination_code ?? '';

  /** Where the rest of the current material comes from (fresh: stock may have moved meanwhile). */
  const loadRoute = useCallback(async (current: OrderDetail) => {
    const id = materialIds[index];
    const target = current.materials.find((m) => m.id === id);
    setScanning(false);
    setError(null);
    if (!target || missingOf(target) <= EPSILON) { setPhase('summary'); return; }
    setPhase('loading');
    const routes = await attempt(() => api.get<PickingSource[]>(`/orders/${current.id}/picking-sources`));
    const found = routes?.find((r) => r.order_material_id === id) ?? null;
    setRoute(found);
    const next = found?.sources[0];
    if (!found || found.destination_missing || !next) { setMove(null); setPhase('summary'); return; }
    setMove(next);
    setPhase('take');
  }, [index, materialIds]);

  useEffect(() => { setDone([]); void loadRoute(order); }, [index]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!material) return null;
  const unit = material.unit;
  const covered = route?.sources.reduce((sum, s) => sum + s.qty, 0) ?? 0;
  const lacking = missingOf(material) - covered;

  const onTakeScan = async (text: string) => {
    const scan = classifyScan(text);
    if (scan.kind !== 'plate') { setError('Leia a etiqueta da placa de licença (11 dígitos).'); return; }
    if (move?.plate_code === scan.code) { setScanning(false); setError(null); setPhase('place'); return; }
    const plate = await attempt(() => api.get<PlateDetail>(`/plates/${scan.code}`));
    if (!plate) return;
    if (plate.item_id !== material.item_id) { setError(`A placa ${plate.code} é de ${plate.item_code}, não de ${material.code}.`); return; }
    if (plate.status !== 'ATIVA' || plate.qty <= EPSILON) { setError(`A placa ${plate.code} está vazia.`); return; }
    if (plate.location_blocked) { setError(`A placa ${plate.code} está em ${plate.location_code}, que está bloqueado.`); return; }
    setScanning(false);
    setError(null);
    setSwap(plate);
    setPhase('swap');
  };

  const useSwap = () => {
    if (!swap) return;
    setMove({ plate_code: swap.code, location_code: swap.location_code, qty: Math.min(swap.qty, missingOf(material)) });
    setSwap(null);
    setPhase('place');
  };

  const confirmPlace = async () => {
    if (!move) return;
    setBusy(true);
    const before = material.qty_picked;
    const updated = await attempt(() => api.put<OrderDetail>(`/materials/${material.id}/pick`, {
      picked: true, operatorId, ...(move.plate_code ? { plateCode: move.plate_code } : { loose: true }),
    }));
    setBusy(false);
    if (!updated) return;
    const after = updated.materials.find((m) => m.id === material.id);
    setOrder(updated);
    onChange(updated);
    setDone((list) => [...list, { ...move, qty: (after?.qty_picked ?? before) - before, to: destination }]);
    if (after && missingOf(after) > EPSILON) await loadRoute(updated);
    else setPhase('summary');
  };

  const onPlaceScan = (text: string) => {
    const scan = classifyScan(text);
    if (scan.kind === 'location' && scan.code === destination) { setScanning(false); setError(null); void confirmPlace(); return; }
    setError(scan.kind === 'location' ? `Esse é o ${scan.code}: o material vai para ${destination}.` : `Leia a etiqueta do endereço ${destination}.`);
  };

  const header = (
    <div className="wizard-head">
      <div><span className="mono strong">{material.code}</span> {material.description}</div>
      <div className="muted small">
        {materialIds.length > 1 && `Material ${index + 1} de ${materialIds.length} · `}
        separado {fmtQty(material.qty_picked)} de {fmtQty(material.qty_required)} {unit}
      </div>
    </div>
  );

  const scanner = (onScan: (text: string) => void, hint: string) => scanning && (
    <div className="wizard-scan">
      <QrScanner onScan={onScan} />
      <p className="muted small" style={{ margin: '6px 0 0' }}>{hint}</p>
    </div>
  );

  return (
    <Modal title="Separar material" onClose={onClose}>
      {header}
      {error && <p className="error-box" style={{ margin: 0 }}>{error}</p>}

      {phase === 'loading' && <p className="muted">Procurando de onde tirar…</p>}

      {phase === 'take' && move && (
        <>
          {done.length > 0 && <p className="ok-box small" style={{ margin: 0 }}><Icon name="check" size={14} /> {done.length} retirada(s) feita(s); falta mais esta.</p>}
          <div className="wizard-card">
            <div className="wizard-step">1 · Retirar</div>
            <div className="wizard-big">Retire <strong>{fmtQty(move.qty)} {unit}</strong> de <strong>{material.code}</strong></div>
            <div className="wizard-where"><Icon name="pin" size={16} /> <From move={move} /></div>
          </div>
          {lacking > EPSILON && done.length === 0 && (
            <p className="warn-box small" style={{ margin: 0 }}><Icon name="alert" size={14} /> O estoque livre só cobre {fmtQty(covered)} de {fmtQty(missingOf(material))} {unit}: separe o que há; o resto fica pendente.</p>
          )}
          {scanner((t) => void onTakeScan(t), 'Leia a etiqueta da placa. Se ler outra placa do mesmo item, dá para trocar a retirada para ela.')}
          <div className="wizard-actions">
            <button type="button" className="btn btn-lg" onClick={() => { setError(null); setScanning((v) => !v); }}><Icon name="qr" size={18} /> {scanning ? 'Fechar câmera' : 'Ler QR da placa'}</button>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => { setScanning(false); setError(null); setPhase('place'); }}><Icon name="check" size={18} /> Confirmar retirada</button>
          </div>
          <div className="wizard-links small">
            <button type="button" className="link-button" onClick={() => { setError(null); setScanning(true); }}>Não está aí? Leia outra placa deste item</button>
            {move.plate_code && <Link to={`/estoque/ajustes?placa=${move.plate_code}`} onClick={onClose}>Pedir ajuste desta placa</Link>}
          </div>
        </>
      )}

      {phase === 'swap' && swap && move && (
        <>
          <div className="wizard-card">
            <div className="wizard-step">Trocar a localização?</div>
            <div className="wizard-big">Você leu a placa <span className="mono">{groupCode(swap.code)}</span> em <strong className="mono">{swap.location_code}</strong></div>
            <div className="wizard-where">Ela tem {fmtQty(swap.qty)} {unit}: daria para tirar <strong>{fmtQty(Math.min(swap.qty, missingOf(material)))} {unit}</strong> dela.</div>
            <div className="muted small">A sugestão era tirar {fmtQty(move.qty)} {unit} <From move={move} />.</div>
          </div>
          <div className="wizard-actions">
            <button type="button" className="btn btn-lg" onClick={() => { setSwap(null); setPhase('take'); }}>Manter a sugerida</button>
            <button type="button" className="btn btn-primary btn-lg" onClick={useSwap}><Icon name="transfer" size={18} /> Usar esta placa</button>
          </div>
        </>
      )}

      {phase === 'place' && move && (
        <>
          <div className="wizard-card wizard-card-to">
            <div className="wizard-step">2 · Colocar</div>
            <div className="wizard-big">Coloque em <strong className="mono">{destination}</strong></div>
            <div className="wizard-where">{fmtQty(move.qty)} {unit} de {material.code} · <From move={move} /></div>
          </div>
          {scanner(onPlaceScan, `Leia a etiqueta do endereço ${destination}.`)}
          <div className="wizard-actions">
            <button type="button" className="btn btn-lg" disabled={busy} onClick={() => { setError(null); setScanning((v) => !v); }}><Icon name="qr" size={18} /> {scanning ? 'Fechar câmera' : 'Ler QR do endereço'}</button>
            <button type="button" className="btn btn-ok btn-lg" disabled={busy} onClick={() => { setScanning(false); void confirmPlace(); }}><Icon name="check" size={18} /> {busy ? 'Gravando…' : 'Confirmar'}</button>
          </div>
          <div className="wizard-links small"><button type="button" className="link-button" disabled={busy} onClick={() => { setScanning(false); setPhase('take'); }}>Voltar</button></div>
        </>
      )}

      {phase === 'summary' && (
        <>
          {done.length === 0 && (
            <p className="error-box" style={{ margin: 0 }}>
              {route?.destination_missing ?? (missingOf(material) <= EPSILON ? 'Este material já está separado.' : `Não há ${material.code} livre no estoque para separar.`)}
            </p>
          )}
          {done.map((d, i) => (
            <div key={i} className="wizard-summary">
              <div className="wizard-step">Retirado</div>
              <div><strong className="mono">{material.code}</strong> {material.description} · <strong>{fmtQty(d.qty)} {unit}</strong></div>
              <div className="muted small"><From move={d} /></div>
              <div className="wizard-arrow"><Icon name="arrowRight" size={18} /></div>
              <div className="wizard-step">Colocado em</div>
              <div><strong className="mono">{d.to}</strong></div>
            </div>
          ))}
          {done.length > 0 && missingOf(material) > EPSILON && (
            <p className="warn-box small" style={{ margin: 0 }}><Icon name="alert" size={14} /> Ainda faltam {fmtQty(missingOf(material))} {unit}: o estoque livre não cobre.</p>
          )}
          <div className="wizard-actions">
            {index < materialIds.length - 1
              ? <><button type="button" className="btn btn-lg" onClick={onClose}>Parar aqui</button><button type="button" className="btn btn-primary btn-lg" onClick={() => setIndex((i) => i + 1)}>Próximo material ({index + 2} de {materialIds.length})</button></>
              : <button type="button" className="btn btn-primary btn-lg" onClick={onClose}><Icon name="check" size={18} /> Concluir</button>}
          </div>
        </>
      )}
    </Modal>
  );
}
