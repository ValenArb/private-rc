import { useSyncExternalStore } from 'react';
import type { AppNotification, AuthState, Device, ServerMessage, Session } from '../types';
import { api, isAbort, setCsrf } from './api';
import { LiveSocket, type ConnectionStatus } from './socket';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error' | 'success';
  to?: string;
}

interface State {
  auth: AuthState | null;
  authError: unknown;
  devices: Device[] | null;
  sessions: Session[] | null;
  notifications: AppNotification[] | null;
  unread: number;
  connection: ConnectionStatus;
  loadError: unknown;
  toasts: Toast[];
}

const signedOut = { devices: null, sessions: null, notifications: null, unread: 0, loadError: null };
let state: State = { auth: null, authError: null, connection: 'connecting', toasts: [], ...signedOut };
const listeners = new Set<() => void>();

export const getState = () => state;

export function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function listen(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `select` must return a value that is stable while the state does not change. */
export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(listen, () => select(state));
}

let toastId = 0;
export function toast(text: string, tone: Toast['tone'] = 'info', to?: string): void {
  const id = ++toastId;
  setState({ toasts: [...state.toasts.slice(-2), { id, text, tone, to }] });
  setTimeout(() => dismissToast(id), tone === 'error' ? 8000 : 5000);
}

export function dismissToast(id: number): void {
  setState({ toasts: state.toasts.filter((item) => item.id !== id) });
}

const byActivity = (a: Session, b: Session) => Date.parse(b.last_activity_at) - Date.parse(a.last_activity_at);

export function putSession(session: Session): void {
  setState({ sessions: [session, ...(state.sessions ?? []).filter(({ id }) => id !== session.id)].sort(byActivity) });
}

export function dropSession(id: string): void {
  if (state.sessions) setState({ sessions: state.sessions.filter((session) => session.id !== id) });
}

export function putDevice(device: Device): void {
  const devices = state.devices ?? [];
  const known = devices.some(({ id }) => id === device.id);
  setState({ devices: known ? devices.map((item) => (item.id === device.id ? device : item)) : [...devices, device] });
}

export function dropDevice(id: string): void {
  if (state.devices) setState({ devices: state.devices.filter((device) => device.id !== id) });
}

export async function loadAuth(): Promise<AuthState | null> {
  try {
    const auth = await api.get<AuthState>('/api/auth/state');
    setCsrf(auth.csrf);
    setState({ auth, authError: null, ...(auth.authenticated ? {} : signedOut) });
    return auth;
  } catch (error) {
    setState({ authError: error });
    return null;
  }
}

export function signOutLocally(): void {
  setCsrf('');
  setState({ auth: { authenticated: false, csrf: '', user: null, reauth_fresh: false }, ...signedOut });
}

/** Loads the lists again. The socket keeps them current afterwards. */
export async function refresh(): Promise<void> {
  try {
    const [devices, sessions, notices] = await Promise.all([
      api.get<Device[]>('/api/devices'),
      api.get<Session[]>('/api/sessions'),
      api.get<{ items: AppNotification[]; unread: number }>('/api/notifications?limit=50'),
    ]);
    if (!state.auth?.authenticated) return;
    setState({ devices, sessions: sessions.sort(byActivity), notifications: notices.items, unread: notices.unread, loadError: null });
  } catch (error) {
    if (!isAbort(error)) setState({ loadError: error });
  }
}

export async function markRead(ids: string[] | 'all'): Promise<void> {
  const previous = { notifications: state.notifications, unread: state.unread };
  const notifications = (state.notifications ?? []).map((item) => (ids === 'all' || ids.includes(item.id) ? { ...item, read: true } : item));
  const changed = notifications.filter((item, i) => item.read !== previous.notifications?.[i]?.read).length;
  if (ids !== 'all' && changed === 0) return;
  setState({ notifications, unread: ids === 'all' ? 0 : Math.max(0, state.unread - changed) });
  try {
    await api.post('/api/notifications/read', { ids });
  } catch (error) {
    setState(previous);
    throw error;
  }
}

type LiveListener = (message: ServerMessage | { type: 'wake' } | { type: 'dropped' }) => void;
const liveListeners = new Set<LiveListener>();

/** Raw live messages, plus `wake` (page visible again) and `dropped` (connection lost). */
export function onLive(listener: LiveListener): () => void {
  liveListeners.add(listener);
  return () => liveListeners.delete(listener);
}

const emit: LiveListener = (message) => liveListeners.forEach((listener) => listener(message));

function onMessage(message: ServerMessage): void {
  switch (message.type) {
    case 'ready':
      void refresh();
      break;
    case 'session':
      putSession(message.session);
      break;
    case 'session_deleted':
      dropSession(message.session_id);
      break;
    case 'device':
      putDevice(message.device);
      break;
    case 'device_deleted':
      dropDevice(message.device_id);
      break;
    case 'notification': {
      const { notification } = message;
      if (state.notifications?.some(({ id }) => id === notification.id)) break;
      setState({
        notifications: [notification, ...(state.notifications ?? [])],
        unread: state.unread + (notification.read ? 0 : 1),
      });
      const to = notificationPath(notification);
      if (to !== location.pathname) toast(notification.title, notification.kind === 'failed' ? 'error' : 'info', to);
      break;
    }
  }
  emit(message);
}

export function notificationPath(item: AppNotification): string {
  if (item.session_id) return `/sessions/${item.session_id}`;
  if (item.kind === 'security') return '/settings/security';
  return item.device_id ? `/devices/${item.device_id}` : '/notifications';
}

// One instance for the page: screens may subscribe before the connection starts.
const socket = new LiveSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/app`, {
  message: onMessage,
  status: (connection) => {
    if (state.connection === 'online' && connection !== 'online') emit({ type: 'dropped' });
    if (state.connection !== connection) setState({ connection });
  },
  // Confirming identity can replace the login, so check before leaving. A failed check keeps retrying.
  loginEnded: async () => (await loadAuth())?.authenticated ?? true,
});

export const subscribeSession = (id: string, afterSeq: () => number) => socket.subscribe(id, afterSeq);

export function connect(): () => void {
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    socket.wake();
    void refresh();
    emit({ type: 'wake' });
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  socket.start();
  return () => {
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
    socket.stop();
  };
}
