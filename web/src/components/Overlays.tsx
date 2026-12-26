import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { dismissToast, useStore } from '../lib/store';
import { Button, IconButton } from './ui';

export function Toasts() {
  const toasts = useStore((state) => state.toasts);
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map((item) => (
        <div key={item.id} className={`toast toast-${item.tone}`}>
          <p>{item.text}</p>
          {item.to && <Link to={item.to} onClick={() => dismissToast(item.id)}>Ver</Link>}
          <IconButton icon="close" label="Descartar aviso" onClick={() => dismissToast(item.id)} />
        </div>
      ))}
    </div>
  );
}

/** Registers the service worker and offers to reload when a new version is waiting. */
export function UpdatePrompt() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const reloading = useRef(false);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let registration: ServiceWorkerRegistration | undefined;
    const check = () => {
      const next = registration?.waiting;
      if (next && navigator.serviceWorker.controller) setWaiting(next);
    };
    const watch = () => {
      const worker = registration?.installing;
      worker?.addEventListener('statechange', check);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') registration?.update().catch(() => {});
    };
    const onChange = () => {
      if (reloading.current) location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((result) => {
      registration = result;
      check();
      watch();
      result.addEventListener('updatefound', watch);
    }, () => {});
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      document.removeEventListener('visibilitychange', onVisible);
      registration?.removeEventListener('updatefound', watch);
    };
  }, []);

  return (
    <div role="status" className="update-slot">
      {waiting && (
        <div className="update">
          <p>Hay una versión nueva de la app.</p>
          <Button variant="primary" onClick={() => { reloading.current = true; waiting.postMessage({ type: 'skip-waiting' }); }}>Actualizar</Button>
          <IconButton icon="close" label="Más tarde" onClick={() => setWaiting(null)} />
        </div>
      )}
    </div>
  );
}
