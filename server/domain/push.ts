import webpush from 'web-push';
import type { Db } from '../db.ts';
import { all, nowStamp, run } from './common.ts';
import { URGENCY_LABEL, type MaintenanceDetail } from './maintenance-types.ts';

/*
 * Phone notifications (Web Push). Anyone may turn them on per phone. Urgent maintenance tickets reach every
 * phone of the maintenance team; tasks reach the people involved (task-notify.ts).
 * Keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (generate once with `npx web-push generate-vapid-keys`).
 */

export interface PushSubscriptionInput { endpoint: string; keys: { p256dh: string; auth: string } }
export interface PushMessage { title: string; body: string; url: string; tag: string }

/** Sends one message; resolves the HTTP status (410/404 = the phone unsubscribed). */
export type PushSender = (subscription: PushSubscriptionInput, message: PushMessage) => Promise<number>;

export interface PushService { publicKey: string | null; send: PushSender | null }

const URGENT = new Set(['PAROU_PRODUCAO', 'SEGURANCA']);
const SEND_TIMEOUT_MS = 4000;
const GONE = new Set([404, 410]);

export function pushFromEnv(env: NodeJS.ProcessEnv = process.env): PushService {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return { publicKey: null, send: null };
  const subject = env.VAPID_SUBJECT?.trim() || 'https://painel-controle-producao-eight.vercel.app';
  webpush.setVapidDetails(subject, publicKey, privateKey);
  return {
    publicKey,
    send: async (subscription, message) => {
      try {
        return (await webpush.sendNotification(subscription, JSON.stringify(message), { TTL: 3600, urgency: 'high' })).statusCode;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status) return status;
        throw error;
      }
    },
  };
}

export async function saveSubscription(db: Db, operatorId: number, input: PushSubscriptionInput): Promise<void> {
  await run(
    db,
    `INSERT INTO mrp.push_subscriptions (operator_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET operator_id = EXCLUDED.operator_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    operatorId, input.endpoint, input.keys.p256dh, input.keys.auth, nowStamp(),
  );
}

export async function removeSubscription(db: Db, operatorId: number, endpoint: string): Promise<void> {
  await run(db, 'DELETE FROM mrp.push_subscriptions WHERE operator_id = ? AND endpoint = ?', operatorId, endpoint);
}

export const isUrgent = (urgency: string): boolean => URGENT.has(urgency);

export function urgentMessage(order: Pick<MaintenanceDetail, 'id' | 'number' | 'urgency' | 'machine_code' | 'machine_name' | 'sector_name' | 'description'>): PushMessage {
  const place = order.machine_code ? `${order.machine_code} ${order.machine_name ?? ''}`.trim() : order.sector_name ?? 'Sem máquina';
  return {
    title: `${order.number} — ${URGENCY_LABEL[order.urgency]}`,
    body: `${place}: ${order.description.slice(0, 140)}`,
    url: `/manutencao/${order.id}`,
    tag: order.number,
  };
}

/**
 * Tells the maintenance team's phones about an urgent ticket. Never fails the request that opened it:
 * a phone that is gone is forgotten, anything else is only logged. Returns how many phones got it.
 */
export async function notifyUrgent(db: Db, push: PushService, order: Parameters<typeof urgentMessage>[0]): Promise<number> {
  if (!push.send || !isUrgent(order.urgency)) return 0;
  const subscriptions = await all<StoredSubscription>(
    db,
    `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM mrp.push_subscriptions s JOIN mrp.operators o ON o.id = s.operator_id
     WHERE o.active = 1 AND (o.is_master = 1 OR EXISTS (SELECT 1 FROM mrp.operator_roles r WHERE r.operator_id = o.id AND r.role = 'MANUTENCAO'))`,
  );
  return deliver(db, push, subscriptions, urgentMessage(order));
}

/** Sends one message to every phone of these people (active ones). Returns how many phones got it. */
export async function notifyPeople(db: Db, push: PushService, personIds: number[], message: PushMessage): Promise<number> {
  const ids = [...new Set(personIds)];
  if (!push.send || ids.length === 0) return 0;
  const subscriptions = await all<StoredSubscription>(
    db,
    `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM mrp.push_subscriptions s JOIN mrp.operators o ON o.id = s.operator_id
     WHERE o.active = 1 AND s.operator_id IN (${ids.map(() => '?').join(', ')})`,
    ...ids,
  );
  return deliver(db, push, subscriptions, message);
}

interface StoredSubscription { id: number; endpoint: string; p256dh: string; auth: string }

/**
 * Never fails the request that triggered it: a phone that is gone is forgotten, anything else is only logged.
 */
async function deliver(db: Db, push: PushService, subscriptions: StoredSubscription[], message: PushMessage): Promise<number> {
  const send = push.send;
  if (!send || subscriptions.length === 0) return 0;
  const results = await Promise.allSettled(subscriptions.map(async (s) => {
    const timeout = new Promise<number>((_, reject) => setTimeout(() => reject(new Error('tempo esgotado')), SEND_TIMEOUT_MS));
    const status = await Promise.race([send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, message), timeout]);
    if (GONE.has(status)) await run(db, 'DELETE FROM mrp.push_subscriptions WHERE id = ?', s.id);
    return status;
  }));
  let delivered = 0;
  for (const result of results) {
    if (result.status === 'fulfilled' && result.value >= 200 && result.value < 300) delivered += 1;
    else if (result.status === 'rejected') console.warn('[push] aviso não enviado:', (result.reason as Error).message);
  }
  return delivered;
}
