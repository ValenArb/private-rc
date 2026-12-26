import { Link } from 'react-router-dom';
import { Icon, type IconName } from '../components/Icon';
import { Alert, Button, Empty, Loading, PageHeader } from '../components/ui';
import { useAction, useTick, useTitle } from '../hooks/util';
import { errorText } from '../lib/api';
import { timeAgo } from '../lib/format';
import { markRead, notificationPath, refresh, useStore } from '../lib/store';
import type { AppNotification } from '../types';

const ICONS: Record<AppNotification['kind'], IconName> = {
  needs_input: 'question', finished: 'check', failed: 'warning', device_offline: 'laptop', security: 'shield',
};

export function Notifications() {
  useTitle('Avisos');
  useTick();
  const items = useStore((state) => state.notifications);
  const unread = useStore((state) => state.unread);
  const loadError = useStore((state) => state.loadError);
  const { run, busy, error } = useAction();
  if (!items) {
    return loadError === null ? <Loading /> : (
      <div className="page"><Alert action={<Button onClick={() => void refresh()}>Reintentar</Button>}>{errorText(loadError)}</Alert></div>
    );
  }
  return (
    <div className="page">
      <PageHeader title="Avisos">
        {unread > 0 && <Button variant="ghost" icon="check" busy={busy !== null} onClick={() => void run(() => markRead('all'))}>Marcar todo como visto</Button>}
      </PageHeader>
      {error && <Alert>{error}</Alert>}
      {items.length === 0 ? (
        <Empty icon="bell" title="Sin avisos">
          <p>Acá aparece cuando una sesión te necesita, termina o falla.</p>
          <Link className="btn btn-secondary" to="/settings">Activar notificaciones</Link>
        </Empty>
      ) : (
        <ul className="notices">
          {items.map((item) => (
            <li key={item.id}>
              <Link to={notificationPath(item)} className={`notice notice-${item.kind} ${item.read ? '' : 'is-unread'}`}
                onClick={() => void markRead([item.id]).catch(() => {})}>
                <Icon name={ICONS[item.kind] ?? 'bell'} />
                <span className="notice-title">{item.title}{!item.read && <span className="sr-only"> (sin ver)</span>}</span>
                <time dateTime={item.at}>{timeAgo(item.at)}</time>
                <span className="notice-body">{item.body}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
