import { useState } from 'react';
import type { Drawing, DrawingKind } from '../../../server/domain/drawings.ts';
import type { ItemDetail } from '../../../server/domain/items.ts';
import type { Process } from '../../../server/domain/resources.ts';
import type { UploadTarget } from '../../../server/storage.ts';
import { api } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Icon } from '../components/icons.tsx';
import { attempt, Empty, ErrorBox, Field, Loading, Modal, useLoad } from '../components/ui.tsx';
import { fmtDateTime } from '../format.ts';

const ACCEPT = 'application/pdf,image/png,image/jpeg,image/webp';
const MAX_BYTES = 20 * 1024 * 1024;

const fileUrl = (revisionId: number) => `/api/drawing-revisions/${revisionId}/file`;
const fmtSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Sends the file straight to the storage with a short-lived link from the server. */
async function uploadFile(itemId: number, file: File): Promise<string> {
  const slot = await api.post<{ path: string; upload: UploadTarget }>(`/items/${itemId}/drawings/upload`, { contentType: file.type, size: file.size });
  let response: Response;
  try {
    response = await fetch(slot.upload.url, { method: slot.upload.method, headers: slot.upload.headers, body: file });
  } catch {
    throw new Error('Sem conexão para enviar o arquivo.');
  }
  if (!response.ok) throw new Error('Não foi possível enviar o arquivo. Tente de novo.');
  return slot.path;
}

interface UploadForm {
  /** Set when adding a revision to an existing drawing. */
  drawing: Drawing | null;
  kind: DrawingKind;
  processId: number | null;
  title: string;
  notes: string;
  file: File | null;
}

/** "Desenhos" tab: process drawings first (routing order), the final item's drawing last. */
export default function ItemDrawings({ item, processes }: { item: ItemDetail; processes: Process[] }) {
  const { can } = useAuth();
  const drawings = useLoad(() => api.get<Drawing[]>(`/items/${item.id}/drawings`), `drawings-${item.id}`);
  const [form, setForm] = useState<UploadForm | null>(null);
  const [history, setHistory] = useState<number | null>(null);
  const writable = can('drawings.write');

  // Processes of this item's routing come first in the list.
  const routingIds = new Set(item.routing.map((r) => r.process_id));
  const processOptions = [...processes.filter((p) => routingIds.has(p.id)), ...processes.filter((p) => !routingIds.has(p.id))]
    .filter((p) => p.code !== 'SEPARACAO' && p.code !== 'ENDERECAMENTO');

  const newDrawing = () => setForm({ drawing: null, kind: 'PROCESSO', processId: processOptions[0]?.id ?? null, title: '', notes: '', file: null });

  return (
    <section className="card">
      <div className="card-head">
        <h2>Desenhos técnicos</h2>
        {writable && <button type="button" className="btn btn-sm btn-primary" onClick={newDrawing}><Icon name="plus" size={14} /> Novo desenho</button>}
      </div>
      <ErrorBox error={drawings.error} />
      <Loading show={drawings.loading && !drawings.data} />
      {drawings.data?.length === 0 && <Empty icon="layers">Nenhum desenho ainda. Envie PDF ou imagem (até 20 MB).</Empty>}
      {drawings.data?.map((d) => {
        const current = d.revisions[0];
        return (
          <div key={d.id} className="route-card">
            <div className="route-head">
              <span className="route-seq"><Icon name={d.kind === 'FINAL' ? 'check' : 'layers'} size={18} /></span>
              <div className="grow">
                <div className="strong">{d.title} {current && <span className="badge badge-ready">rev. {current.revision}</span>}</div>
                {current && (
                  <div className="small muted">
                    {current.file_name} · {fmtSize(current.size_bytes)} · {fmtDateTime(current.uploaded_at)}{current.uploaded_by_name ? ` · ${current.uploaded_by_name}` : ''}
                    {current.notes && <> · {current.notes}</>}
                  </div>
                )}
              </div>
              {current && <a className="btn btn-sm" href={fileUrl(current.id)} target="_blank" rel="noreferrer">Abrir</a>}
              {writable && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setForm({ drawing: d, kind: d.kind, processId: d.process_id, title: d.title, notes: '', file: null })}>
                  Nova revisão
                </button>
              )}
              {d.revisions.length > 1 && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setHistory(history === d.id ? null : d.id)}>
                  Histórico ({d.revisions.length - 1})
                </button>
              )}
            </div>
            {history === d.id && (
              <div className="route-body">
                {d.revisions.slice(1).map((r) => (
                  <div key={r.id} className="route-mat">
                    <span className="mono strong">rev. {r.revision}</span>
                    <span className="grow small">{r.file_name} · {fmtDateTime(r.uploaded_at)}{r.uploaded_by_name ? ` · ${r.uploaded_by_name}` : ''}{r.notes ? ` · ${r.notes}` : ''}</span>
                    <a className="btn btn-sm btn-ghost" href={fileUrl(r.id)} target="_blank" rel="noreferrer">Abrir</a>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {form && (
        <UploadDialog
          item={item}
          form={form}
          processOptions={processOptions}
          onClose={() => setForm(null)}
          onSaved={(list) => { drawings.setData(list); setForm(null); }}
        />
      )}
    </section>
  );
}

function UploadDialog({ item, form: initial, processOptions, onClose, onSaved }: {
  item: ItemDetail;
  form: UploadForm;
  processOptions: Process[];
  onClose: () => void;
  onSaved: (drawings: Drawing[]) => void;
}) {
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<UploadForm>) => setForm({ ...form, ...patch });
  const tooBig = !!form.file && form.file.size > MAX_BYTES;

  const save = async () => {
    const file = form.file;
    if (!file) return;
    setBusy(true);
    const saved = await attempt(async () => {
      const path = await uploadFile(item.id, file);
      const body = form.drawing
        ? { drawingId: form.drawing.id, path, fileName: file.name, notes: form.notes.trim() || null }
        : { kind: form.kind, processId: form.kind === 'PROCESSO' ? form.processId : null, title: form.title.trim() || undefined, path, fileName: file.name, notes: form.notes.trim() || null };
      return api.post<Drawing[]>(`/items/${item.id}/drawings`, body);
    }, form.drawing ? 'Nova revisão enviada' : 'Desenho enviado');
    setBusy(false);
    if (saved) onSaved(saved);
  };

  return (
    <Modal title={form.drawing ? `Nova revisão · ${form.drawing.title}` : 'Novo desenho'} onClose={onClose}>
      {!form.drawing && (
        <>
          <Field label="Desenho de">
            <select className="input" value={form.kind === 'FINAL' ? 'FINAL' : String(form.processId ?? '')}
              onChange={(e) => (e.target.value === 'FINAL' ? set({ kind: 'FINAL', processId: null }) : set({ kind: 'PROCESSO', processId: Number(e.target.value) }))}>
              {processOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="FINAL">Item final (aparece por último)</option>
            </select>
          </Field>
          <Field label="Título" hint="Opcional; padrão: nome do processo ou “Item final”">
            <input className="input" value={form.title} onChange={(e) => set({ title: e.target.value })} />
          </Field>
        </>
      )}
      <Field label="Arquivo" hint="PDF ou imagem (PNG, JPG, WEBP), até 20 MB">
        <input type="file" accept={ACCEPT} onChange={(e) => set({ file: e.target.files?.[0] ?? null })} />
      </Field>
      {tooBig && <ErrorBox error="O arquivo passa de 20 MB." />}
      <Field label="Observação da revisão" hint="Ex.: alterado furo de 10 para 12 mm">
        <input className="input" value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
      </Field>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button type="button" className="btn btn-primary" disabled={busy || !form.file || tooBig} onClick={() => void save()}>{busy ? 'Enviando…' : 'Enviar'}</button>
      </div>
    </Modal>
  );
}
