import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorText, setApiHooks, setCsrf } from '../src/lib/api';
import { backoffDelay, LiveSocket } from '../src/lib/socket';

const reply = (status: number, body: unknown, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const failure = (status: number, code: string) => reply(status, { error: { code, message: code } });

describe('api', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const headersOf = (call: number) => fetchMock.mock.calls[call]![1]!.headers as Record<string, string>;
  beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); setCsrf('t1'); });
  afterEach(() => { setApiHooks(null); vi.unstubAllGlobals(); });

  it('sends the CSRF token only when changing something', async () => {
    fetchMock.mockImplementation(async () => reply(200, {}));
    await api.get('/api/devices');
    await api.post('/api/x');
    expect(headersOf(0)['X-CSRF-Token']).toBeUndefined();
    expect(headersOf(1)['X-CSRF-Token']).toBe('t1');
  });

  it('confirms identity once for simultaneous requests and retries them with the new token', async () => {
    let fresh = false;
    fetchMock.mockImplementation(async () => (fresh ? reply(200, { ok: true }) : failure(403, 'reauth_required')));
    const reauth = vi.fn(async () => { await Promise.resolve(); fresh = true; setCsrf('t2'); return true; });
    setApiHooks({ reauth, unauthenticated: vi.fn() });
    await Promise.all([api.post('/api/a', { x: 1 }), api.del('/api/b')]);
    expect(reauth).toHaveBeenCalledTimes(1);
    expect(headersOf(3)['X-CSRF-Token']).toBe('t2');
    expect(fetchMock.mock.calls[2]![1]!.body).toBe('{"x":1}');
  });

  it('does not retry when the user cancels, nor loops when it is refused again', async () => {
    fetchMock.mockImplementation(async () => failure(403, 'reauth_required'));
    setApiHooks({ reauth: async () => false, unauthenticated: vi.fn() });
    await expect(api.post('/api/a')).rejects.toMatchObject({ code: 'reauth_cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setApiHooks({ reauth: async () => true, unauthenticated: vi.fn() });
    await expect(api.post('/api/a')).rejects.toMatchObject({ code: 'reauth_required' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reports an ended login, but not a wrong password', async () => {
    const unauthenticated = vi.fn();
    setApiHooks({ reauth: async () => false, unauthenticated });
    fetchMock.mockImplementation(async () => failure(401, 'unauthenticated'));
    await expect(api.post('/api/auth/password/login')).rejects.toBeInstanceOf(ApiError);
    expect(unauthenticated).not.toHaveBeenCalled();
    await expect(api.get('/api/devices')).rejects.toBeInstanceOf(ApiError);
    expect(unauthenticated).toHaveBeenCalledTimes(1);
  });

  it('explains proxy pages, limits and agent errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 502 }));
    await expect(api.get('/api/x')).rejects.toMatchObject({ status: 502, code: 'http_502' });
    fetchMock.mockResolvedValueOnce(reply(429, { error: { code: 'rate_limited', message: 'x' } }, { 'Retry-After': '90' }));
    expect(errorText(await api.get('/api/x').catch((e: unknown) => e))).toContain('en 2 min');
    expect(errorText(new ApiError(502, 'agent_error', 'terminal abierta'))).toContain('terminal abierta');
  });
});

describe('socket', () => {
  class FakeSocket {
    static OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 1;
    sent: { type: string; after_seq?: number }[] = [];
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;
    constructor() { FakeSocket.all.push(this); }
    send(text: string) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; }
    receive(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
  }
  const last = () => FakeSocket.all.at(-1)!;
  const setup = (loginEnded = async () => false) => {
    const status = vi.fn();
    const socket = new LiveSocket('ws://x', { message: vi.fn(), status, loginEnded });
    return { socket, status };
  };
  beforeEach(() => { vi.useFakeTimers(); FakeSocket.all = []; vi.stubGlobal('WebSocket', FakeSocket); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('resubscribes from the current position after a drop', async () => {
    const { socket } = setup();
    let seq = 4;
    socket.subscribe('s', () => seq);
    socket.start();
    expect(last().sent).toEqual([]);
    last().receive({ type: 'ready' });
    expect(last().sent).toEqual([{ type: 'subscribe', session_id: 's', after_seq: 4 }]);
    seq = 9;
    last().onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.all).toHaveLength(2);
    last().receive({ type: 'ready' });
    expect(last().sent[0]?.after_seq).toBe(9);
    socket.stop();
  });

  it('replaces a connection that stops answering', async () => {
    const { socket, status } = setup();
    socket.start();
    last().receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(25_000);
    last().receive({ type: 'pong' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(17_000);
    expect(status).toHaveBeenCalledWith('offline');
    expect(FakeSocket.all).toHaveLength(2);
    socket.stop();
  });

  it('stops on 4401 unless there is a new login', async () => {
    const gone = setup();
    gone.socket.start();
    last().onclose?.({ code: 4401 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    const renewed = setup(async () => true);
    renewed.socket.start();
    last().onclose?.({ code: 4401 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.all).toHaveLength(3);
    renewed.socket.stop();
  });

  it('spaces out the attempts, up to 30 s', () => {
    expect([backoffDelay(0, 0), backoffDelay(0, 1), backoffDelay(3, 0), backoffDelay(99, 1)]).toEqual([500, 1000, 4000, 30_000]);
  });
});
