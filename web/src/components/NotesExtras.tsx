import { useRef, useState } from 'react';
import type { NoteAttachment, NoteChecklistItem, NoteEntry } from '../../../server/domain/notes.ts';
import type { UploadTarget } from '../../../server/storage.ts';
import { api } from '../api.ts';
import { Icon } from './icons.tsx';
import { shrinkPhoto } from './MaintenanceUi.tsx';
import { attempt, toast } from './ui.tsx';

/* Checklist and attachments of the personal notes (used by NotesButton). */

/** What the file picker offers: photos (camera or gallery) and PDFs — the kinds the storage accepts. */
export const NOTE_FILE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

const fmtSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Sends one file straight to the storage and records it as a message of the note. */
export async function uploadNoteFile(noteId: number, file: File, body?: string): Promise<NoteEntry> {
  const blob = file.type === 'application/pdf' ? file : await shrinkPhoto(file);
  const contentType = blob.type || file.type;
  const slot = await api.post<{ path: string; upload: UploadTarget }>(`/notes/${noteId}/attachments/upload`, { contentType, size: blob.size });
  const response = await fetch(slot.upload.url, { method: slot.upload.method, headers: slot.upload.headers, body: blob }).catch(() => null);
  if (!response?.ok) throw new Error(`Não foi possível enviar "${file.name}". Tente de novo.`);
  const fileName = contentType === 'image/jpeg' ? file.name.replace(/\.\w+$/, '.jpg') : file.name;
  return api.post<NoteEntry>(`/notes/${noteId}/attachments`, { path: slot.path, fileName, body });
}

/** Sends several files in order; returns the messages that made it and says which did not. */
export async function uploadNoteFiles(noteId: number, files: File[], firstBody?: string): Promise<NoteEntry[]> {
  const sent: NoteEntry[] = [];
  for (const [index, file] of files.entries()) {
    try {
      sent.push(await uploadNoteFile(noteId, file, index === 0 ? firstBody : undefined));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }
  return sent;
}

/** Paperclip button that opens the camera/gallery/files. */
export function AttachButton({ onFiles, disabled }: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept={NOTE_FILE_ACCEPT} multiple hidden
        onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length) onFiles(files); }} />
      <button type="button" className="icon-btn" disabled={disabled} onClick={() => input.current?.click()} aria-label="Anexar foto ou PDF" title="Anexar foto ou PDF">
        <Icon name="paperclip" size={18} />
      </button>
    </>
  );
}

/** The file inside a chat bubble: a thumbnail for photos, a chip for PDFs; both open in a new tab. */
export function AttachmentView({ attachment }: { attachment: NoteAttachment }) {
  const href = `/api/notes/attachments/${attachment.id}`;
  if (attachment.content_type.startsWith('image/')) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className="notes-attach-img" title={`Abrir ${attachment.file_name}`}>
        <img src={href} alt={attachment.file_name} loading="lazy" />
      </a>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className="notes-attach-file" title={`Abrir ${attachment.file_name}`}>
      <Icon name="note" size={18} />
      <span className="notes-attach-name">{attachment.file_name}</span>
      <span className="muted small">{fmtSize(attachment.size_bytes)}</span>
    </a>
  );
}

/** Progress of a checklist: "2/5" with a thin bar. */
export function ChecklistProgress({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  return (
    <span className={`notes-check-progress ${done === total ? 'complete' : ''}`} title={`${done} de ${total} itens feitos`}>
      <Icon name="listCheck" size={12} /> {done}/{total}
      <span className="notes-check-bar" aria-hidden="true"><span style={{ width: `${(done / total) * 100}%` }} /></span>
    </span>
  );
}

/** The checklist of an open note: tick, rename (tap the text), remove and add items. */
export function ChecklistBlock({ noteId, items, onChange }: { noteId: number; items: NoteChecklistItem[]; onChange: (items: NoteChecklistItem[]) => void }) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null);
  const replace = (item: NoteChecklistItem) => onChange(items.map((i) => (i.id === item.id ? item : i)));
  const add = async () => {
    const body = draft.trim();
    if (!body) return;
    setDraft('');
    const item = await attempt(() => api.post<NoteChecklistItem>(`/notes/${noteId}/checklist`, { body }));
    if (item) onChange([...items, item]);
    else setDraft(body);
  };
  /** Ticks at once (the server is far away) and undoes it if saving fails. */
  const toggle = async (item: NoteChecklistItem) => {
    const optimistic = items.map((i) => (i.id === item.id ? { ...i, done_at: item.done_at ? null : 'agora' } : i));
    onChange(optimistic);
    const next = await attempt(() => api.put<NoteChecklistItem>(`/notes/${noteId}/checklist/${item.id}`, { done: !item.done_at }));
    onChange(optimistic.map((i) => (i.id === item.id ? next ?? item : i)));
  };
  const rename = async () => {
    if (!editing) return;
    const current = items.find((i) => i.id === editing.id);
    if (current && editing.body.trim() && editing.body.trim() !== current.body) {
      const next = await attempt(() => api.put<NoteChecklistItem>(`/notes/${noteId}/checklist/${editing.id}`, { body: editing.body.trim() }));
      if (next) replace(next);
    }
    setEditing(null);
  };
  const remove = async (itemId: number) => {
    if ((await attempt(() => api.delete(`/notes/${noteId}/checklist/${itemId}`))) === undefined) return;
    onChange(items.filter((i) => i.id !== itemId));
  };
  const done = items.filter((i) => i.done_at).length;

  return (
    <div className="notes-checklist">
      <div className="notes-checklist-head">
        <strong className="small">Checklist</strong>
        <ChecklistProgress done={done} total={items.length} />
      </div>
      <ul className="notes-checklist-items">
        {items.map((item) => (
          <li key={item.id} className={item.done_at ? 'done' : ''}>
            <input type="checkbox" checked={!!item.done_at} onChange={() => void toggle(item)} aria-label={`Marcar "${item.body}"`} />
            {editing?.id === item.id
              ? <input className="input input-sm" autoFocus maxLength={200} value={editing.body} onChange={(e) => setEditing({ id: item.id, body: e.target.value })}
                  onBlur={() => void rename()} onKeyDown={(e) => { if (e.key === 'Enter') void rename(); if (e.key === 'Escape') setEditing(null); }} />
              : <button type="button" className="notes-check-text" onClick={() => setEditing({ id: item.id, body: item.body })} title="Editar">{item.body}</button>}
            <button type="button" className="icon-btn" onClick={() => void remove(item.id)} aria-label={`Apagar "${item.body}"`}><Icon name="x" size={14} /></button>
          </li>
        ))}
      </ul>
      <form className="notes-checklist-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input className="input input-sm" maxLength={200} placeholder="Novo item (Enter adiciona)" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" className="icon-btn" disabled={!draft.trim()} aria-label="Adicionar item"><Icon name="plus" size={16} /></button>
      </form>
    </div>
  );
}

/** Checklist typed before the note exists (new-note form): plain text items, saved together with the note. */
export function ChecklistDraft({ items, onChange, title = 'Checklist', max = 50 }: { items: string[]; onChange: (items: string[]) => void; title?: string; max?: number }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const body = draft.trim();
    if (!body || items.length >= max) return;
    onChange([...items, body]);
    setDraft('');
  };
  return (
    <div className="notes-checklist">
      <div className="notes-checklist-head"><strong className="small">{title}</strong></div>
      <ul className="notes-checklist-items">
        {items.map((body, index) => (
          <li key={`${index}-${body}`}>
            <input type="checkbox" disabled aria-hidden="true" />
            <span className="notes-check-text">{body}</span>
            <button type="button" className="icon-btn" onClick={() => onChange(items.filter((_, i) => i !== index))} aria-label={`Tirar "${body}"`}><Icon name="x" size={14} /></button>
          </li>
        ))}
      </ul>
      <div className="notes-checklist-add">
        <input className="input input-sm" maxLength={200} placeholder="Novo item (Enter adiciona)" value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <button type="button" className="icon-btn" disabled={!draft.trim()} onClick={add} aria-label="Adicionar item"><Icon name="plus" size={16} /></button>
      </div>
    </div>
  );
}
