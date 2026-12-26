import { api } from './api';
import { load, save } from './storage';

export type PushStatus = 'unsupported' | 'needs-install' | 'server-off' | 'denied' | 'off' | 'on';

export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

function decodeKey(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function registration(): Promise<ServiceWorkerRegistration> {
  const found = await navigator.serviceWorker.getRegistration();
  if (!found) throw new Error('La app todavía no terminó de instalarse en el navegador. Recargá y probá de nuevo.');
  return found.active ? found : navigator.serviceWorker.ready;
}

export async function pushStatus(signal?: AbortSignal): Promise<PushStatus> {
  if (isIos() && !isStandalone()) return 'needs-install';
  if (!supported()) return 'unsupported';
  const { public_key } = await api.get<{ public_key: string | null }>('/api/push/key', signal);
  if (!public_key) return 'server-off';
  if (Notification.permission === 'denied') return 'denied';
  const current = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  return current && load('push') ? 'on' : 'off';
}

async function subscribe(): Promise<void> {
  const { public_key } = await api.get<{ public_key: string | null }>('/api/push/key');
  if (!public_key) throw new Error('El servidor no tiene configuradas las notificaciones push.');
  const { pushManager } = await registration();
  const options = { userVisibleOnly: true, applicationServerKey: decodeKey(public_key) };
  let subscription: PushSubscription;
  try {
    subscription = await pushManager.subscribe(options);
  } catch (error) {
    // The server key changed since the last subscription.
    const old = await pushManager.getSubscription();
    if (!old) throw error;
    await old.unsubscribe();
    subscription = await pushManager.subscribe(options);
  }
  await api.post('/api/push/subscriptions', { subscription: subscription.toJSON() });
  save('push', '1');
}

export async function enablePush(): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('El navegador no dio permiso para mostrar notificaciones.');
  await subscribe();
}

export async function disablePush(): Promise<void> {
  save('push', null);
  const subscription = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
  if (!subscription) return;
  await api.del('/api/push/subscriptions', { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

/** Browsers replace subscriptions on their own; send the current one again on start. */
export async function renewPush(): Promise<void> {
  if (load('push') && supported() && Notification.permission === 'granted') await subscribe();
}
