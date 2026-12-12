import { useCallback, useEffect, useState } from 'react';
import { flushReports, useOfflineQueue } from '../pwa.ts';
import { Icon } from './icons.tsx';
import { toast } from './ui.tsx';

const RETRY_MS = 30_000;

/**
 * Bar shown while production reports made without internet wait on this phone. They go by themselves
 * when the connection returns (and every 30 s); a report refused by the server is shown so nobody loses it.
 */
export function OfflineReports() {
  const queue = useOfflineQueue();
  const [online, setOnline] = useState(navigator.onLine);
  const [busy, setBusy] = useState(false);

  const send = useCallback(async () => {
    setBusy(true);
    try {
      const { sent, refused } = await flushReports();
      if (sent > 0) toast(`${sent} apontamento(s) guardado(s) enviado(s).`);
      for (const { report, message } of refused) toast(`Não foi possível lançar ${report.label}: ${message}`, 'error');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const up = () => { setOnline(true); void send(); };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [send]);

  useEffect(() => {
    if (queue.length === 0) return undefined;
    void send();
    const timer = window.setInterval(() => void send(), RETRY_MS);
    return () => window.clearInterval(timer);
  }, [queue.length, send]);

  if (queue.length === 0 && online) return null;
  return (
    <div className={`offline-bar ${online ? '' : 'is-offline'}`} role="status">
      <Icon name={online ? 'clock' : 'alert'} size={16} />
      <span className="grow">
        {!online && <strong>Sem internet. </strong>}
        {queue.length > 0
          ? `${queue.length} apontamento(s) guardado(s) neste aparelho: ${queue.map((r) => r.label).join('; ')}.`
          : 'Pode continuar apontando: fica guardado e vai quando a conexão voltar.'}
      </span>
      {queue.length > 0 && online && (
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void send()}>{busy ? 'Enviando…' : 'Enviar agora'}</button>
      )}
    </div>
  );
}
