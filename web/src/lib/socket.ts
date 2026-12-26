import type { ServerMessage } from '../types';

export type ConnectionStatus = 'connecting' | 'online' | 'offline';

/** Exponential delay up to 30 s; the random half keeps clients from reconnecting in step. */
export function backoffDelay(attempt: number, random = Math.random()): number {
  const ceiling = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 10));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

interface Handlers {
  message: (message: ServerMessage) => void;
  status: (status: ConnectionStatus) => void;
  /** Closed with 4401: the login ended. Return true to keep reconnecting. */
  loginEnded: () => Promise<boolean>;
}

const PING_EVERY = 25_000;
const PONG_WITHIN = 10_000;
const LOGIN_ENDED = 4401;

/** The /ws/app connection: reconnects by itself and restores subscriptions. */
export class LiveSocket {
  private ws: WebSocket | null = null;
  private ready = false;
  private attempt = 0;
  private stopped = true;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly subscriptions = new Map<string, () => number>();

  constructor(private readonly url: string, private readonly handlers: Handlers) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.discard();
    clearTimeout(this.retryTimer);
    this.handlers.status('offline');
  }

  /** Call when the page becomes visible or the network returns: checks the link right away. */
  wake(): void {
    if (this.stopped) return;
    if (this.ready) this.ping(4000);
    else if (!this.ws) {
      clearTimeout(this.retryTimer);
      this.attempt = 0;
      this.open();
    }
  }

  /** `afterSeq` is read again on every reconnection. */
  subscribe(sessionId: string, afterSeq: () => number): () => void {
    this.subscriptions.set(sessionId, afterSeq);
    if (this.ready) this.sendSubscribe(sessionId, afterSeq);
    return () => {
      if (this.subscriptions.get(sessionId) !== afterSeq) return;
      this.subscriptions.delete(sessionId);
      if (this.ready) this.send({ type: 'unsubscribe', session_id: sessionId });
    };
  }

  private open(): void {
    this.handlers.status('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onmessage = ({ data }) => {
      if (ws !== this.ws) return;
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
      let message: ServerMessage;
      try {
        message = JSON.parse(String(data)) as ServerMessage;
      } catch {
        return;
      }
      if (message.type === 'ready') this.onReady();
      this.handlers.message(message);
    };
    ws.onclose = ({ code }) => {
      if (ws === this.ws) void this.onClosed(code);
    };
  }

  private onReady(): void {
    this.ready = true;
    this.attempt = 0;
    this.handlers.status('online');
    for (const [id, afterSeq] of this.subscriptions) this.sendSubscribe(id, afterSeq);
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => this.ping(PONG_WITHIN), PING_EVERY);
  }

  private async onClosed(code: number): Promise<void> {
    this.discard();
    if (this.stopped) return;
    this.handlers.status('offline');
    if (code === LOGIN_ENDED && !(await this.handlers.loginEnded())) {
      this.stopped = true;
      return;
    }
    if (this.stopped || this.ws) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), backoffDelay(this.attempt++));
  }

  private discard(): void {
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
    ws?.close();
  }

  private ping(within: number): void {
    this.send({ type: 'ping' });
    if (this.pongTimer !== undefined) return;
    this.pongTimer = setTimeout(() => {
      this.attempt = 0;
      void this.onClosed(0);
    }, within);
  }

  private sendSubscribe(sessionId: string, afterSeq: () => number): void {
    this.send({ type: 'subscribe', session_id: sessionId, after_seq: afterSeq() });
  }

  private send(message: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }
}
