import { useMemo, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useTick } from '../hooks/util';
import { errorText } from '../lib/api';
import { timeAgo } from '../lib/format';
import { refresh, useStore } from '../lib/store';
import { plural } from '../lib/text';
import type { Session } from '../types';
import { Alert, Badge, Button, Loading, Segmented } from './ui';

export const sessionTitle = (session: Session) => session.title || session.preview || 'Sesión sin título';
export const isActive = (session: Session) => session.state !== 'ended' && session.state !== 'error';

export function SessionRow({ session }: { session: Session }) {
  return (
    <NavLink to={`/sessions/${session.id}`} className={`session-row state-${session.state}`}>
      <span className="session-title">{sessionTitle(session)}</span>
      <span className="session-time">{timeAgo(session.last_activity_at)}</span>
      {session.preview && session.title && <span className="session-preview">{session.preview}</span>}
      <span className="session-meta">
        <Badge state={session.state} />
        {session.pending_count > 0 && <span className="count">{plural(session.pending_count, 'pedido', 'pedidos')}</span>}
        <span className="session-where">{session.project_name} · {session.device_name}{session.source === 'terminal' && ' · terminal'}</span>
      </span>
    </NavLink>
  );
}

type Scope = 'active' | 'all';

export function SessionList() {
  useTick();
  const sessions = useStore((state) => state.sessions);
  const devices = useStore((state) => state.devices);
  const loadError = useStore((state) => state.loadError);
  const [scope, setScope] = useState<Scope>('active');
  const [device, setDevice] = useState('');
  const visible = useMemo(
    () => (sessions ?? []).filter((session) => (scope === 'all' || isActive(session)) && (!device || session.device_id === device)),
    [sessions, scope, device],
  );

  return (
    <div className="session-list">
      <div className="filters">
        <Segmented label="Qué sesiones mostrar" value={scope} onChange={setScope} options={[{ id: 'active', label: 'Activas' }, { id: 'all', label: 'Todas' }]} />
        {devices && devices.length > 1 && (
          <select aria-label="Filtrar por equipo" value={device} onChange={(event) => setDevice(event.target.value)}>
            <option value="">Todos los equipos</option>
            {devices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        )}
      </div>
      {!sessions && !loadError && <Loading />}
      {!sessions && loadError !== null && <Alert action={<Button onClick={() => void refresh()}>Reintentar</Button>}>{errorText(loadError)}</Alert>}
      {sessions && visible.length === 0 && (
        <p className="list-empty">{sessions.length === 0 ? 'Todavía no hay sesiones.' : 'Ninguna sesión coincide con el filtro.'}</p>
      )}
      <ul>{visible.map((session) => <li key={session.id}><SessionRow session={session} /></li>)}</ul>
    </div>
  );
}
