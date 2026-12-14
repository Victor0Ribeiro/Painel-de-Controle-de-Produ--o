import { useEffect, useState } from 'react';
import { classifyScan } from '../../../server/domain/codes.ts';
import type { Location, LocationKind } from '../../../server/domain/inventory-types.ts';
import { api } from '../api.ts';
import { Icon } from './icons.tsx';
import { QrScanner } from './QrScanner.tsx';
import { Field, Modal, toast } from './ui.tsx';

const CACHE_PREFIX = 'mrp.locations.';

/** Active locations of one kind; the last list stays on the phone so the form still works offline. */
export function useLocations(kind: LocationKind = 'ARMAZENAGEM'): Location[] {
  const key = `${CACHE_PREFIX}${kind}`;
  const [list, setList] = useState<Location[]>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? '[]') as Location[]; } catch { return []; }
  });
  useEffect(() => {
    let active = true;
    api.get<Location[]>(`/locations?kind=${kind}`)
      .then((rows) => {
        if (!active) return;
        setList(rows);
        localStorage.setItem(key, JSON.stringify(rows));
      })
      .catch(() => { /* offline: keep the cached list */ });
    return () => { active = false; };
  }, [kind, key]);
  return list;
}

/** Modal with the camera: reads a location QR (or any QR, the caller decides). */
export function ScanDialog({ title, onText, onClose }: { title: string; onText: (text: string) => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <QrScanner onScan={onText} />
    </Modal>
  );
}

/**
 * Choice of a registered storage location: a list (blocked ones marked) plus reading the QR on the shelf.
 * Only registered, active storage locations are accepted by the server.
 */
export function LocationPicker({ value, onChange, label = 'Endereço de armazenagem', hint, big, exclude }: {
  value: string;
  onChange: (code: string) => void;
  label?: string;
  hint?: string;
  big?: boolean;
  exclude?: string | null;
}) {
  const locations = useLocations('ARMAZENAGEM').filter((l) => l.code !== exclude);
  const [scanning, setScanning] = useState(false);
  const onText = (text: string) => {
    const scan = classifyScan(text);
    if (scan.kind !== 'location') { toast(scan.kind === 'invalid' ? scan.reason : 'Este QR não é de um endereço.', 'error'); return; }
    if (!locations.some((l) => l.code === scan.code)) { toast(`${scan.code} não é um endereço de armazenagem cadastrado.`, 'error'); return; }
    onChange(scan.code);
    setScanning(false);
  };
  return (
    <Field label={label} hint={hint ?? 'Escolha na lista ou leia o QR da prateleira'}>
      <div className="input-with-action">
        <select className={`input mono ${big ? 'input-lg' : ''}`} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Escolha o endereço</option>
          {locations.map((l) => (
            <option key={l.id} value={l.code}>{l.code} · {l.name}{l.blocked ? ' (bloqueado: não conta no estoque)' : ''}</option>
          ))}
        </select>
        <button type="button" className={`btn ${big ? 'btn-lg' : ''}`} onClick={() => setScanning(true)} aria-label="Ler QR do endereço">
          <Icon name="qr" size={18} /> Ler QR
        </button>
      </div>
      {scanning && <ScanDialog title="Ler QR do endereço" onText={onText} onClose={() => setScanning(false)} />}
    </Field>
  );
}
