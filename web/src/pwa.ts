import { useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';

/*
 * Phone features of the app: the service worker (web/public/sw.js), notifications of urgent maintenance
 * tickets (Web Push) and the queue of production reports made while the connection was down.
 */

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error: Error) => console.warn('[sw] não registrado:', error.message));
  });
}

/* ---------- notifications ---------- */

export type PushState = 'unsupported' | 'unconfigured' | 'denied' | 'off' | 'on';

const base64ToBytes = (base64: string): Uint8Array<ArrayBuffer> => {
  const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

export async function pushState(): Promise<PushState> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  const { publicKey } = await api.get<{ publicKey: string | null }>('/push/key');
  if (!publicKey) return 'unconfigured';
  if (Notification.permission === 'denied') return 'denied';
  return (await currentSubscription()) ? 'on' : 'off';
}

/** Asks permission, subscribes this phone and tells the server. */
export async function enablePush(): Promise<PushState> {
  const { publicKey } = await api.get<{ publicKey: string | null }>('/push/key');
  if (!publicKey) return 'unconfigured';
  if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  const registration = await navigator.serviceWorker.ready;
  const subscription = (await registration.pushManager.getSubscription())
    ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ToBytes(publicKey) }));
  await api.post('/push/subscribe', subscription.toJSON());
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  const subscription = await currentSubscription();
  if (subscription) {
    await api.post('/push/unsubscribe', { endpoint: subscription.endpoint }).catch(() => undefined);
    await subscription.unsubscribe();
  }
  return 'off';
}

/* ---------- offline production reports ---------- */

const QUEUE_KEY = 'mrp.offline-reports';
const QUEUE_EVENT = 'mrp-offline-queue';

export interface QueuedReport {
  clientKey: string;
  operationId: number;
  label: string;
  body: Record<string, unknown>;
  savedAt: string;
}

const readQueue = (): QueuedReport[] => {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as QueuedReport[];
  } catch {
    return [];
  }
};
const writeQueue = (queue: QueuedReport[]): void => {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  window.dispatchEvent(new Event(QUEUE_EVENT));
};

/** True when the request never reached the server (no connection), so it is safe to keep and resend. */
export const isOffline = (error: unknown): boolean => error instanceof ApiError && error.status === 0;

export function queueReport(report: Omit<QueuedReport, 'savedAt'>): void {
  writeQueue([...readQueue().filter((r) => r.clientKey !== report.clientKey), { ...report, savedAt: new Date().toISOString() }]);
}

let flushing = false;

/**
 * Sends the saved reports in order. A report the server refuses (e.g. the step was closed meanwhile)
 * leaves the queue and is returned, so the person sees what did not go; the same key never counts twice.
 */
export async function flushReports(): Promise<{ sent: number; refused: Array<{ report: QueuedReport; message: string }> }> {
  const result = { sent: 0, refused: [] as Array<{ report: QueuedReport; message: string }> };
  if (flushing) return result;
  flushing = true;
  try {
    for (const report of readQueue()) {
      try {
        await api.post(`/operations/${report.operationId}/report`, { ...report.body, clientKey: report.clientKey });
        result.sent += 1;
      } catch (error) {
        if (isOffline(error)) break;
        result.refused.push({ report, message: error instanceof Error ? error.message : String(error) });
      }
      writeQueue(readQueue().filter((r) => r.clientKey !== report.clientKey));
    }
  } finally {
    flushing = false;
  }
  return result;
}

/** Reports waiting to be sent, updated as the queue changes. */
export function useOfflineQueue(): QueuedReport[] {
  const [queue, setQueue] = useState(readQueue);
  useEffect(() => {
    const update = () => setQueue(readQueue());
    window.addEventListener(QUEUE_EVENT, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(QUEUE_EVENT, update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return queue;
}
