import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { NOTE_LINK_PATTERN } from '../../../server/domain/codes.ts';
import type { NoteEntry, NoteThread, NoteThreadDetail } from '../../../server/domain/notes.ts';
import { api } from '../api.ts';
import { fmtDateTime } from '../format.ts';
import { usePersisted } from '../usePersisted.ts';
import { Icon } from './icons.tsx';
import { AttachButton, AttachmentView, ChecklistBlock, ChecklistDraft, ChecklistProgress, uploadNoteFiles } from './NotesExtras.tsx';
import { attempt } from './ui.tsx';

type Corner = 'tl' | 'tr' | 'bl' | 'br';
type View = { kind: 'list' } | { kind: 'new' } | { kind: 'thread'; id: number };

/** Movement (px) after which pressing the button counts as dragging, not as a tap. */
const DRAG_THRESHOLD = 6;

/** The corner closest to where the button was dropped. */
const nearestCorner = (x: number, y: number): Corner =>
  `${y < window.innerHeight / 2 ? 't' : 'b'}${x < window.innerWidth / 2 ? 'l' : 'r'}` as Corner;

/**
 * Floating button of personal notes: each person sees only their own. It can be dragged to any corner (kept
 * per person on this device) and opens a window of mini chats, each optionally linked to a screen.
 */
export function NotesButton({ userId, canCreateTasks }: { userId: number; canCreateTasks: boolean }) {
  const [corner, setCorner] = usePersisted<Corner>(`mrp.notes.corner.${userId}`, 'tr');
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const refreshCount = () => { api.get<{ open: number }>('/notes/count').then((r) => setCount(r.open)).catch(() => undefined); };
  useEffect(refreshCount, []);

  const onDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    start.current = { x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const s = start.current;
    if (!s) return;
    if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_THRESHOLD) return;
    s.moved = true;
    setDrag({ x: e.clientX, y: e.clientY });
  };
  const onUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const s = start.current;
    start.current = null;
    if (s?.moved) { setCorner(nearestCorner(e.clientX, e.clientY)); setDrag(null); return; }
    setOpen((o) => !o);
  };
  const close = () => { setOpen(false); refreshCount(); };

  return (
    <>
      <button
        type="button"
        className={`notes-fab notes-fab-${corner} ${drag ? 'dragging' : ''} ${open ? 'open' : ''}`}
        style={drag ? { left: drag.x - 26, top: drag.y - 26, right: 'auto', bottom: 'auto' } : undefined}
        aria-label={`Minhas anotações${count ? ` (${count} abertas)` : ''}. Arraste para mudar de canto.`}
        title="Minhas anotações — arraste para outro canto"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } }}
      >
        <Icon name="note" size={22} />
        {count > 0 && <span className="notes-count">{count > 99 ? '99+' : count}</span>}
      </button>
      {open && <NotesPanel corner={corner} onClose={close} onCount={setCount} canCreateTasks={canCreateTasks} />}
    </>
  );
}

function NotesPanel({ corner, onClose, onCount, canCreateTasks }: { corner: Corner; onClose: () => void; onCount: (n: number) => void; canCreateTasks: boolean }) {
  const [view, setView] = useState<View>({ kind: 'list' });
  const toList = useCallback(() => setView({ kind: 'list' }), []);
  const toThread = useCallback((id: number) => setView({ kind: 'thread', id }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <section className={`notes-panel notes-panel-${corner}`} role="dialog" aria-label="Minhas anotações">
      {view.kind === 'list' && <ThreadList onOpen={toThread} onNew={() => setView({ kind: 'new' })} onClose={onClose} onCount={onCount} />}
      {view.kind === 'new' && <NewThread onBack={toList} onCreated={toThread} />}
      {view.kind === 'thread' && <ThreadView id={view.id} onBack={toList} onClose={onClose} canCreateTasks={canCreateTasks} />}
    </section>
  );
}

function ThreadList({ onOpen, onNew, onClose, onCount }: { onOpen: (id: number) => void; onNew: () => void; onClose: () => void; onCount: (n: number) => void }) {
  const [done, setDone] = useState(false);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<NoteThread[] | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ ...(done ? { done: '1' } : {}), ...(q.trim() ? { q: q.trim() } : {}) }).toString();
      void attempt(() => api.get<NoteThread[]>(`/notes${params ? `?${params}` : ''}`)).then((r) => {
        setRows(r ?? []);
        if (r && !done && !q.trim()) onCount(r.length);
      });
    }, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [done, q, onCount]);
  return (
    <>
      <header className="notes-head">
        <strong>Minhas anotações</strong>
        <button type="button" className="btn btn-sm btn-primary" onClick={onNew}><Icon name="plus" size={14} /> Nova</button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar"><Icon name="x" size={18} /></button>
      </header>
      <div className="notes-tools">
        <div className="notes-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!done} className={!done ? 'active' : ''} onClick={() => setDone(false)}>Abertas</button>
          <button type="button" role="tab" aria-selected={done} className={done ? 'active' : ''} onClick={() => setDone(true)}>Resolvidas</button>
        </div>
        <input className="input input-sm" placeholder="Buscar" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar nas anotações" />
      </div>
      <div className="notes-body">
        {rows === null && <p className="muted small notes-empty">Carregando…</p>}
        {rows?.length === 0 && (
          <p className="muted small notes-empty">{q ? 'Nada encontrado.' : done ? 'Nenhuma anotação resolvida.' : 'Nenhuma anotação. Toque em "Nova" para começar — só você vê o que escrever aqui.'}</p>
        )}
        {rows?.map((t) => (
          <button key={t.id} type="button" className="notes-item" onClick={() => onOpen(t.id)}>
            <span className="notes-item-title">
              {t.pinned === 1 && <Icon name="star" size={13} />} {t.title}
              <span className="muted small notes-item-time">{fmtDateTime(t.updated_at)}</span>
            </span>
            {(t.link_label || t.checklist_total > 0 || t.attachments > 0) && (
              <span className="notes-item-chips">
                {t.link_label && <span className="notes-link-chip"><Icon name="link" size={12} /> {t.link_label}</span>}
                <ChecklistProgress done={t.checklist_done} total={t.checklist_total} />
                {t.attachments > 0 && <span className="notes-attach-count" title={`${t.attachments} anexo(s)`}><Icon name="paperclip" size={12} /> {t.attachments}</span>}
              </span>
            )}
            <span className="muted small notes-item-preview">{t.last_body ?? 'sem mensagens'}{t.entries > 1 ? ` · ${t.entries} mensagens` : ''}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** The screen being looked at, when it can be linked (an address inside the system). */
function currentScreenLink(pathname: string, search: string): { path: string; label: string } | null {
  if (pathname === '/') return null;
  const path = NOTE_LINK_PATTERN.test(pathname + search) ? pathname + search : pathname;
  if (!NOTE_LINK_PATTERN.test(path) || path.length > 200) return null;
  // Only the title itself, without the status badges next to it.
  const h1 = document.querySelector('.content .page-header h1')?.cloneNode(true) as HTMLElement | undefined;
  h1?.querySelectorAll('.badge').forEach((badge) => badge.remove());
  const heading = h1?.textContent?.replace(/\s+/g, ' ').trim();
  return { path, label: (heading || path).slice(0, 80) };
}

function NewThread({ onBack, onCreated }: { onBack: () => void; onCreated: (id: number) => void }) {
  const location = useLocation();
  const screen = currentScreenLink(location.pathname, location.search);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState(screen !== null);
  const [checklist, setChecklist] = useState<string[] | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const created = await attempt(() => api.post<NoteThreadDetail>('/notes', {
      title: title.trim(), body: body.trim() || undefined,
      linkPath: link && screen ? screen.path : null, linkLabel: link && screen ? screen.label : null,
      checklist: checklist?.length ? checklist : undefined,
    }));
    if (created && files.length) await uploadNoteFiles(created.id, files);
    setBusy(false);
    if (created) onCreated(created.id);
  };
  return (
    <>
      <header className="notes-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Voltar"><Icon name="arrowLeft" size={18} /></button>
        <strong>Nova anotação</strong>
      </header>
      <form className="notes-body notes-form" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void save(); }}>
        <input className="input" autoFocus maxLength={80} placeholder="Título (ex.: Pendências compras)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea className="input" rows={4} maxLength={2000} placeholder="Primeira anotação (opcional)" value={body} onChange={(e) => setBody(e.target.value)} />
        {checklist !== null && <ChecklistDraft items={checklist} onChange={setChecklist} />}
        {files.length > 0 && (
          <ul className="notes-file-list">
            {files.map((f, index) => (
              <li key={`${index}-${f.name}`}>
                <Icon name="paperclip" size={13} /> <span className="grow">{f.name}</span>
                <button type="button" className="icon-btn" onClick={() => setFiles(files.filter((_, i) => i !== index))} aria-label={`Tirar ${f.name}`}><Icon name="x" size={14} /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="row notes-form-extras">
          {checklist === null && (
            <button type="button" className="btn btn-sm" onClick={() => setChecklist([])}><Icon name="listCheck" size={14} /> Checklist</button>
          )}
          <AttachButton onFiles={(picked) => setFiles([...files, ...picked])} />
          <span className="muted small">Foto ou PDF</span>
        </div>
        {screen && (
          <label className="row small notes-link-option">
            <input type="checkbox" checked={link} onChange={(e) => setLink(e.target.checked)} />
            Ligar a esta tela: <strong>{screen.label}</strong>
          </label>
        )}
        <button type="submit" className="btn btn-primary" disabled={!title.trim() || busy}><Icon name="check" size={16} /> {busy && files.length ? 'Enviando anexos…' : 'Criar'}</button>
      </form>
    </>
  );
}

function ThreadView({ id, onBack, onClose, canCreateTasks }: { id: number; onBack: () => void; onClose: () => void; canCreateTasks: boolean }) {
  const navigate = useNavigate();
  const [thread, setThread] = useState<NoteThreadDetail | null>(null);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [showChecklist, setShowChecklist] = useState(false);
  const [uploading, setUploading] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void attempt(() => api.get<NoteThreadDetail>(`/notes/${id}`)).then((t) => {
      if (!t) { onBack(); return; }
      setThread(t);
      setShowChecklist(t.checklist.length > 0);
    });
  }, [id, onBack]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [thread?.entries.length]);
  if (!thread) return <p className="muted small notes-empty">Carregando…</p>;

  const update = async (patch: { title?: string; pinned?: boolean; done?: boolean }) => {
    const next = await attempt(() => api.put<NoteThreadDetail>(`/notes/${id}`, patch));
    if (next) setThread(next);
    return next;
  };
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText('');
    const entry = await attempt(() => api.post<NoteEntry>(`/notes/${id}/entries`, { body }));
    if (entry) setThread((t) => (t ? { ...t, entries: [...t.entries, entry] } : t));
    else setText(body);
  };
  const attach = async (files: File[]) => {
    const caption = text.trim() || undefined;
    setUploading(true);
    const sent = await uploadNoteFiles(id, files, caption);
    setUploading(false);
    if (sent.length === 0) return;
    if (caption) setText('');
    setThread((t) => (t ? { ...t, entries: [...t.entries, ...sent] } : t));
  };
  const removeEntry = async (entryId: number) => {
    if ((await attempt(() => api.delete(`/notes/${id}/entries/${entryId}`))) === undefined) return;
    setThread((t) => (t ? { ...t, entries: t.entries.filter((e) => e.id !== entryId) } : t));
  };
  const removeThread = async () => {
    if (!window.confirm(`Apagar a anotação "${thread.title}" e todas as mensagens dela?`)) return;
    if ((await attempt(() => api.delete(`/notes/${id}`), 'Anotação apagada')) !== undefined) onBack();
  };
  const saveTitle = async () => {
    if (editing === null) return;
    if (editing.trim() && editing.trim() !== thread.title) await update({ title: editing.trim() });
    setEditing(null);
  };

  return (
    <>
      <header className="notes-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Voltar"><Icon name="arrowLeft" size={18} /></button>
        {editing === null
          ? <button type="button" className="notes-title" onClick={() => setEditing(thread.title)} title="Renomear">{thread.title}</button>
          : <input className="input input-sm" autoFocus maxLength={80} value={editing} onChange={(e) => setEditing(e.target.value)}
              onBlur={() => void saveTitle()} onKeyDown={(e) => { if (e.key === 'Enter') void saveTitle(); if (e.key === 'Escape') setEditing(null); }} />}
        <button type="button" className={`icon-btn ${showChecklist ? 'is-on' : ''}`} onClick={() => setShowChecklist((s) => !s)}
          aria-label={showChecklist ? 'Esconder checklist' : 'Mostrar checklist'} title="Checklist" aria-pressed={showChecklist}><Icon name="listCheck" size={17} /></button>
        <button type="button" className={`icon-btn ${thread.pinned ? 'is-on' : ''}`} onClick={() => void update({ pinned: !thread.pinned })}
          aria-label={thread.pinned ? 'Desafixar' : 'Fixar no topo'} title={thread.pinned ? 'Desafixar' : 'Fixar no topo'}><Icon name="star" size={17} /></button>
        <button type="button" className="icon-btn" onClick={() => void update({ done: !thread.done_at }).then((t) => { if (t?.done_at) onBack(); })}
          aria-label={thread.done_at ? 'Reabrir' : 'Marcar como resolvida'} title={thread.done_at ? 'Reabrir' : 'Marcar como resolvida'}>
          <Icon name={thread.done_at ? 'undo' : 'check'} size={17} />
        </button>
        {canCreateTasks && (
          <button type="button" className="icon-btn" onClick={() => { navigate(`/tarefas/nova?nota=${id}`); onClose(); }}
            aria-label="Virar tarefa" title="Virar tarefa (título, texto, checklist e tela vão para a tarefa)"><Icon name="clipboardCheck" size={17} /></button>
        )}
        <button type="button" className="icon-btn" onClick={() => void removeThread()} aria-label="Apagar anotação" title="Apagar"><Icon name="trash" size={17} /></button>
      </header>
      {thread.link_path && (
        <button type="button" className="notes-link-bar" onClick={() => { navigate(thread.link_path!); onClose(); }}>
          <Icon name="link" size={14} /> Abrir {thread.link_label ?? thread.link_path}
        </button>
      )}
      {showChecklist && (
        <ChecklistBlock noteId={id} items={thread.checklist} onChange={(checklist) => setThread((t) => (t ? { ...t, checklist } : t))} />
      )}
      <div className="notes-body notes-chat">
        {thread.entries.length === 0 && <p className="muted small notes-empty">Escreva abaixo a primeira anotação.</p>}
        {thread.entries.map((e) => (
          <div key={e.id} className="notes-bubble">
            {e.attachment && <AttachmentView attachment={e.attachment} />}
            {(!e.attachment || e.body !== e.attachment.file_name) && <div className="notes-bubble-text">{e.body}</div>}
            <div className="notes-bubble-meta">
              <span>{fmtDateTime(e.created_at)}</span>
              <button type="button" className="link-button" onClick={() => void removeEntry(e.id)} aria-label="Apagar mensagem">apagar</button>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form className="notes-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <AttachButton onFiles={(files) => void attach(files)} disabled={uploading} />
        <textarea className="input" rows={2} maxLength={2000} placeholder={uploading ? 'Enviando anexo…' : 'Escreva… (Enter envia, Shift+Enter quebra linha)'} value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <button type="submit" className="btn btn-primary" disabled={!text.trim()} aria-label="Enviar"><Icon name="send" size={16} /></button>
      </form>
    </>
  );
}
