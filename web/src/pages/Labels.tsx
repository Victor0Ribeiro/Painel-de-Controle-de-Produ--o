import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { groupCode } from '../../../server/domain/codes.ts';
import { LOCATION_KIND_LABEL, type Location, type Plate } from '../../../server/domain/inventory-types.ts';
import { api } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { locationLink, plateLink, Qr } from '../components/Qr.tsx';
import { ErrorBox, Loading, useLoad } from '../components/ui.tsx';
import { fmtDate, fmtQty } from '../format.ts';
import { usePersisted } from '../usePersisted.ts';

/*
 * Labels for thermal printers (Zebra, Elgin, Argox… through the system's print dialog).
 * One label per page, the page is the label size: choose the size once, it is kept on this computer.
 * In the print dialog: margins "Nenhuma", scale 100 %, and the paper size of the label roll.
 */

interface LabelSize { id: string; width: number; height: number }

const LABEL_SIZES: LabelSize[] = [
  { id: '100x50', width: 100, height: 50 },
  { id: '100x75', width: 100, height: 75 },
  { id: '100x100', width: 100, height: 100 },
  { id: '80x50', width: 80, height: 50 },
  { id: '60x40', width: 60, height: 40 },
  { id: '50x30', width: 50, height: 30 },
];
const DEFAULT_SIZE = '100x50';
const PADDING_MM = 2.5;

function useLabelSize(): [LabelSize, (id: string) => void] {
  const [id, setId] = usePersisted<string>('mrp.label-size', DEFAULT_SIZE);
  return [LABEL_SIZES.find((s) => s.id === id) ?? LABEL_SIZES[0]!, setId];
}

function LabelSheet({ title, count, error, loading, children }: { title: string; count: number; error: string | null; loading: boolean; children: (size: LabelSize) => ReactNode }) {
  const [size, setSize] = useLabelSize();
  return (
    <>
      <style>{`@media print { @page { size: ${size.width}mm ${size.height}mm; margin: 0; } html, body { margin: 0; padding: 0; } }`}</style>
      <div className="print-toolbar no-print">
        <button type="button" className="btn btn-primary" disabled={count === 0} onClick={() => window.print()}><Icon name="printer" size={16} /> Imprimir {count} {count === 1 ? 'etiqueta' : 'etiquetas'}</button>
        <label className="small">Tamanho{' '}
          <select className="input" style={{ width: 'auto', display: 'inline-block' }} value={size.id} onChange={(e) => setSize(e.target.value)}>
            {LABEL_SIZES.map((s) => <option key={s.id} value={s.id}>{s.width} × {s.height} mm</option>)}
          </select>
        </label>
        <span className="muted small">{title} · na impressão: margens “Nenhuma” e escala 100 %.</span>
        <button type="button" className="btn" onClick={() => window.close()}>Fechar</button>
      </div>
      <div className="no-print" style={{ maxWidth: 600, margin: '12px auto' }}><ErrorBox error={error} /><Loading show={loading} /></div>
      <div className="thermal-labels">{children(size)}</div>
    </>
  );
}

/** QR side of the label: as big as the label height allows, at most 45 % of its width. */
const qrMm = (size: LabelSize): number => Math.min(size.height - PADDING_MM * 2, size.width * 0.45);
const small = (size: LabelSize): boolean => size.height < 45;
const GAP_MM = 2.5;
/** Bold sans capitals are about 0.72 em wide: the location code fills the text column on one line. */
const CHAR_WIDTH_EM = 0.72;
const locationFontMm = (size: LabelSize, code: string): number => {
  const textWidth = size.width - qrMm(size) - PADDING_MM * 2 - GAP_MM;
  return Math.max(3, Math.min(small(size) ? 6 : 10, textWidth / (code.length * CHAR_WIDTH_EM)));
};

function Label({ size, qr, children }: { size: LabelSize; qr: string; children: ReactNode }) {
  const side = qrMm(size);
  return (
    <article className={`thermal-label ${small(size) ? 'thermal-small' : ''}`} style={{ width: `${size.width}mm`, height: `${size.height}mm`, padding: `${PADDING_MM}mm` }}>
      <div className="thermal-qr" style={{ width: `${side}mm`, height: `${side}mm` }}><Qr value={qr} size={256} /></div>
      <div className="thermal-text">{children}</div>
    </article>
  );
}

/** /placas/imprimir?codes=… : one label per license plate. */
export function PlateLabels() {
  const [params] = useSearchParams();
  const codes = params.get('codes') ?? '';
  const { data, error, loading } = useLoad(() => api.get<Plate[]>(`/plates/labels?codes=${encodeURIComponent(codes)}`), `plate-labels-${codes}`);
  const plates = data ?? [];
  return (
    <LabelSheet title="Placas de licença" count={plates.length} error={error} loading={loading}>
      {(size) => plates.map((p) => (
        <Label key={p.code} size={size} qr={plateLink(p.code)}>
          <div className="thermal-code">{groupCode(p.code)}</div>
          <div className="thermal-item"><strong>{p.item_code}</strong> {p.item_description}</div>
          <div className="thermal-qty">{fmtQty(p.qty)} {p.unit}</div>
          <div className="thermal-meta">
            <strong>{p.location_code}</strong>
            {p.order_number ? ` · ${p.order_number}` : ''}{p.receipt_number ? ` · ${p.receipt_number}` : ''} · {fmtDate(p.created_at)}
          </div>
        </Label>
      ))}
    </LabelSheet>
  );
}

/** /enderecos/imprimir?ids=… : one label per location (shelf or station entry). */
export function LocationLabels() {
  const [params] = useSearchParams();
  const ids = params.get('ids') ?? '';
  const { data, error, loading } = useLoad(() => api.get<Location[]>(`/locations/labels?ids=${encodeURIComponent(ids)}`), `location-labels-${ids}`);
  const locations = data ?? [];
  return (
    <LabelSheet title="Endereços" count={locations.length} error={error} loading={loading}>
      {(size) => locations.map((l) => (
        <Label key={l.id} size={size} qr={locationLink(l.code)}>
          <div className="thermal-location" style={{ fontSize: `${locationFontMm(size, l.code)}mm` }}>{l.code}</div>
          <div className="thermal-item">{l.name}</div>
          <div className="thermal-meta">{l.kind === 'CONSUMO' ? `Entrada · ${l.process_name ?? ''}${l.workstation_name ? ` · ${l.workstation_name}` : ''}` : LOCATION_KIND_LABEL[l.kind]}</div>
        </Label>
      ))}
    </LabelSheet>
  );
}
