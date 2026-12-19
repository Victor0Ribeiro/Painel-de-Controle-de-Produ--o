import { useEffect, useRef, useState } from 'react';
import {
  MAINTENANCE_STATUS_LABEL, PRIORITY_LABEL, URGENCY_LABEL,
  type MaintenanceDetail, type MaintenancePhoto, type MaintenanceStatus, type PhotoStage, type Urgency,
} from '../../../server/domain/maintenance-types.ts';
import type { UploadTarget } from '../../../server/storage.ts';
import { api } from '../api.ts';
import { fmtDateTime } from '../format.ts';
import { Icon } from './icons.tsx';
import { toast } from './ui.tsx';
import { disablePush, enablePush, pushState, type PushState } from '../pwa.ts';

/* Pieces shared by the maintenance screens: badges, photo upload and gallery, money. */

const URGENCY_TONE: Record<Urgency, string> = {
  SEGURANCA: 'urg-seguranca', PAROU_PRODUCAO: 'urg-parou', PRODUCAO_REDUZIDA: 'urg-reduzida', SEGUE_PRODUZINDO: 'urg-segue',
};
const URGENCY_ICON: Record<Urgency, 'alert' | 'x' | 'clock' | 'check'> = {
  SEGURANCA: 'alert', PAROU_PRODUCAO: 'x', PRODUCAO_REDUZIDA: 'clock', SEGUE_PRODUZINDO: 'check',
};

/** Urgency always shows icon + text, so colour is never the only cue. */
export function UrgencyBadge({ urgency }: { urgency: Urgency }) {
  return <span className={`badge ${URGENCY_TONE[urgency]}`}><Icon name={URGENCY_ICON[urgency]} size={12} /> {URGENCY_LABEL[urgency]}</span>;
}

export function MaintenanceStatusBadge({ status }: { status: MaintenanceStatus }) {
  return <span className={`badge mstatus-${status.toLowerCase()}`}>{MAINTENANCE_STATUS_LABEL[status]}</span>;
}

export function PriorityTag({ priority }: { priority: number }) {
  return <span className={`badge prio-${priority}`}>{PRIORITY_LABEL[priority] ?? priority}</span>;
}

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const fmtMoney = (value: number | null | undefined): string => (value == null ? '—' : money.format(value));
export const fmtHours = (value: number | null | undefined): string => {
  if (value == null) return '—';
  if (value < 1) return `${Math.round(value * 60)} min`;
  if (value >= 48) return `${(value / 24).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} dias`;
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h`;
};

/** Age of an open ticket ("há 3 h", "há 2 dias"), from a factory timestamp. */
export function ageOf(stamp: string): string {
  const hours = (Date.now() - Date.parse(stamp.replace(' ', 'T'))) / 3_600_000;
  return hours < 0 ? 'agora' : `há ${fmtHours(hours)}`;
}

const MAX_SIDE = 1600;
const JPEG_QUALITY = 0.82;

/** Phone photos are large: scale them down to 1600 px JPEG before upload (keeps the original if it fails). */
export async function shrinkPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

/** Asks the server for an upload link, sends the photo straight to the storage and records it. */
export async function uploadMaintenancePhoto(orderId: number, file: File, stage: PhotoStage): Promise<MaintenanceDetail> {
  const blob = await shrinkPhoto(file);
  const contentType = blob.type || file.type;
  const slot = await api.post<{ path: string; upload: UploadTarget }>(`/maintenance/${orderId}/photos/upload`, { contentType, size: blob.size, stage });
  const response = await fetch(slot.upload.url, { method: slot.upload.method, headers: slot.upload.headers, body: blob }).catch(() => null);
  if (!response?.ok) throw new Error('Não foi possível enviar a foto. Tente de novo.');
  const name = contentType === 'image/jpeg' ? file.name.replace(/\.\w+$/, '.jpg') : file.name;
  return api.post<MaintenanceDetail>(`/maintenance/${orderId}/photos`, { path: slot.path, fileName: name, stage });
}

/** Button that opens the camera/gallery and uploads one or more photos. */
export function PhotoButton({ orderId, stage, label, onDone }: { orderId: number; stage: PhotoStage; label: string; onDone: (detail: MaintenanceDetail) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const send = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      let last: MaintenanceDetail | null = null;
      for (const file of Array.from(files)) last = await uploadMaintenancePhoto(orderId, file, stage);
      if (last) { onDone(last); toast(files.length > 1 ? `${files.length} fotos enviadas` : 'Foto enviada'); }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => void send(e.target.files)} />
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}>
        <Icon name="plus" size={14} /> {busy ? 'Enviando…' : label}
      </button>
    </>
  );
}

/** Thumbnails; each opens the full photo in a new tab (short-lived signed link). */
export function PhotoGallery({ photos }: { photos: MaintenancePhoto[] }) {
  if (photos.length === 0) return <p className="muted small">Nenhuma foto.</p>;
  return (
    <div className="photo-grid">
      {photos.map((p) => (
        <a key={p.id} href={`/api/maintenance-photos/${p.id}`} target="_blank" rel="noreferrer" className="photo-thumb" title={`${p.file_name} · ${fmtDateTime(p.uploaded_at)}`}>
          <img src={`/api/maintenance-photos/${p.id}`} alt={p.file_name} loading="lazy" />
          <span className="small muted">{fmtDateTime(p.uploaded_at)}{p.uploaded_by_name ? ` · ${p.uploaded_by_name}` : ''}</span>
        </a>
      ))}
    </div>
  );
}

const PUSH_HINT: Record<PushState, string> = {
  unsupported: 'Este aparelho não recebe avisos. No iPhone, adicione o site à tela de início e abra por lá.',
  unconfigured: 'Os avisos ainda não foram configurados no servidor.',
  denied: 'Os avisos estão bloqueados nas configurações do navegador para este site.',
  off: 'Receba no celular os chamados que pararem a produção ou comprometerem a segurança.',
  on: 'Este aparelho recebe os chamados urgentes.',
};

/**
 * Turns on/off the phone notifications for this device. One sign-up serves everything: urgent tickets (only the
 * maintenance team gets them) and tasks (only the people involved). `hints` words it for the screen it is on.
 */
export function PushToggle({ hints }: { hints?: Partial<Record<PushState, string>> } = {}) {
  const hint = { ...PUSH_HINT, ...hints };
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { pushState().then(setState).catch(() => setState('unsupported')); }, []);
  if (!state) return null;
  const toggle = async () => {
    setBusy(true);
    try {
      const next = state === 'on' ? await disablePush() : await enablePush();
      setState(next);
      toast(next === 'on' ? 'Avisos ligados neste aparelho' : next === 'off' ? 'Avisos desligados neste aparelho' : hint[next], next === 'on' || next === 'off' ? 'ok' : 'error');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };
  const canToggle = state === 'on' || state === 'off';
  return (
    <button type="button" className={`btn ${state === 'on' ? 'btn-ok' : ''}`} title={hint[state]} disabled={busy || !canToggle} onClick={() => void toggle()}>
      <Icon name="alert" size={15} /> {state === 'on' ? 'Avisos ligados' : 'Ativar avisos'}
    </button>
  );
}
