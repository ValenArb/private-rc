import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, errorText, isAbort } from '../lib/api';
import { emptyLog, hasGap, pendingRequests, reduceLog, type EventLog, type LogAction } from '../lib/events';
import { onLive, putSession, subscribeSession } from '../lib/store';
import type { Delta, Session, SessionEvent } from '../types';

const PAGE = 200;
const FLUSH_MS = 80;

interface Page {
  events: SessionEvent[];
  has_more: boolean;
}

/** History plus live events of one session. The caller must remount it when `id` changes. */
export function useSessionLog(id: string) {
  const [log, setLog] = useState<EventLog>(emptyLog);
  const [listed, setListed] = useState<SessionEvent[]>([]);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'missing'>('loading');
  const [error, setError] = useState('');
  const [older, setOlder] = useState<'idle' | 'loading' | 'error'>('idle');
  const [round, setRound] = useState(0);
  const current = useRef(emptyLog);
  const lifetime = useRef<AbortController | null>(null);

  const apply = useCallback((action: LogAction) => {
    const next = reduceLog(current.current, action);
    if (next === current.current) return;
    current.current = next;
    setLog(next);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = controller;
    let backfilling = false;
    let deltas: Delta[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};

    const flush = () => {
      flushTimer = undefined;
      const batch = deltas;
      deltas = [];
      if (batch.length) apply({ type: 'deltas', deltas: batch });
    };

    const loadSession = async () => {
      const { pending, ...session } = await api.get<Session & { pending: SessionEvent[] }>(`/api/sessions/${id}`, signal);
      putSession(session);
      setListed(pending);
    };

    const backfill = async () => {
      if (backfilling) return;
      backfilling = true;
      try {
        for (let more = true; more;) {
          const after = current.current.cursor;
          const page = await api.get<Page>(`/api/sessions/${id}/events?after=${after}&limit=${PAGE}`, signal);
          more = page.has_more && page.events.length > 0;
          apply({ type: 'backfill', events: page.events, complete: !more });
        }
      } catch {
        // The cursor did not move, so the next reconnection asks for the same events.
      } finally {
        backfilling = false;
      }
    };

    const stopListening = onLive((message) => {
      switch (message.type) {
        case 'event':
          if (message.event.session_id !== id) return;
          clearTimeout(flushTimer);
          flush();
          apply({ type: 'live', event: message.event });
          if (hasGap(current.current)) void backfill();
          break;
        case 'delta':
          if (message.session_id !== id) return;
          deltas.push(message);
          flushTimer ??= setTimeout(flush, FLUSH_MS);
          break;
        case 'dropped':
          deltas = [];
          apply({ type: 'disconnected' });
          break;
        case 'wake':
          loadSession().catch(() => {});
          void backfill();
          break;
        case 'ready':
          loadSession().catch(() => {});
          break;
        case 'session_deleted':
          if (message.session_id === id) setStatus('missing');
          break;
      }
    });

    setStatus('loading');
    Promise.all([api.get<Page>(`/api/sessions/${id}/events?limit=${PAGE}`, signal), loadSession()]).then(
      ([page]) => {
        if (signal.aborted) return;
        apply({ type: 'latest', events: page.events, hasOlder: page.has_more });
        setStatus('ready');
        unsubscribe = subscribeSession(id, () => current.current.cursor);
      },
      (reason: unknown) => {
        if (signal.aborted || isAbort(reason)) return;
        setError(errorText(reason));
        setStatus(reason instanceof ApiError && reason.status === 404 ? 'missing' : 'error');
      },
    );

    return () => {
      controller.abort();
      clearTimeout(flushTimer);
      stopListening();
      unsubscribe();
    };
  }, [id, round, apply]);

  const loadOlder = useCallback(async () => {
    const { events, hasOlder } = current.current;
    const first = events[0];
    if (!hasOlder || !first) return;
    setOlder('loading');
    try {
      const page = await api.get<Page>(`/api/sessions/${id}/events?before=${first.seq}&limit=${PAGE}`, lifetime.current?.signal);
      apply({ type: 'older', events: page.events, hasOlder: page.has_more && page.events.length > 0 });
      setOlder('idle');
    } catch (reason) {
      if (!isAbort(reason)) setOlder('error');
    }
  }, [id, apply]);

  const markAnswered = useCallback((requestId: string) => setAnswered((all) => new Set(all).add(requestId)), []);
  const pending = useMemo(() => pendingRequests(listed, log.events, answered), [listed, log.events, answered]);
  const reload = useCallback(() => setRound((n) => n + 1), []);

  return { log, pending, status, error, older, loadOlder, markAnswered, reload };
}
