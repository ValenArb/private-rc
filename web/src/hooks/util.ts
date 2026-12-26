import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, isAbort } from '../lib/api';

/** Loads data for a screen; aborts on unmount or when `key` changes. */
export function useLoad<T>(key: string, loader: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key });
  const [round, setRound] = useState(0);
  const latest = useRef(loader);
  latest.current = loader;
  useEffect(() => {
    const controller = new AbortController();
    latest.current(controller.signal).then(
      (data) => !controller.signal.aborted && setState({ key, data }),
      (error: unknown) => {
        if (!controller.signal.aborted && !isAbort(error)) setState((old) => ({ key, data: old.key === key ? old.data : undefined, error: errorText(error) }));
      },
    );
    return () => controller.abort();
  }, [key, round]);
  const current = state.key === key ? state : { key };
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const setData = useCallback((data: T) => setState({ key, data }), [key]);
  return { data: current.data, error: current.error, loading: current.data === undefined && !current.error, reload, setData };
}

/** Wraps a user action: prevents double submits and keeps its error to show next to the button. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const run = useCallback(async (action: () => Promise<unknown>, name = 'action'): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      await action();
      return true;
    } catch (reason) {
      if (mounted.current && !isAbort(reason)) setError(errorText(reason));
      return false;
    } finally {
      running.current = false;
      if (mounted.current) setBusy(null);
    }
  }, []);
  return { run, busy, error, setError };
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · Private RC` : 'Private RC';
  }, [title]);
}

/** Re-renders every `ms` so relative times stay right. */
export function useTick(ms = 30_000) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
}
