import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { SessionList, SessionRow } from '../components/SessionList';
import { Alert, Button, Empty, Loading, PageHeader } from '../components/ui';
import { useTick, useTitle } from '../hooks/util';
import { errorText } from '../lib/api';
import { platformLabel, timeAgo } from '../lib/format';
import { refresh, useStore } from '../lib/store';
import { plural } from '../lib/text';
import type { Device } from '../types';

export function OnlineMark({ device }: { device: Device }) {
  return <span className={device.online ? 'online is-on' : 'online'}>{device.online ? 'Conectado' : `Visto ${timeAgo(device.last_seen_at)}`}</span>;
}

export function Home() {
  useTitle('');
  useTick();
  const devices = useStore((state) => state.devices);
  const sessions = useStore((state) => state.sessions);
  const loadError = useStore((state) => state.loadError);

  if (!devices || !sessions) {
    return loadError === null ? <Loading /> : (
      <div className="page"><Alert action={<Button onClick={() => void refresh()}>Reintentar</Button>}>{errorText(loadError)}</Alert></div>
    );
  }
  if (devices.length === 0) {
    return (
      <Empty icon="laptop" title="Vinculá tu primera computadora">
        <p>Instalá el agente en la computadora donde usás Claude Code y aprobala desde acá.</p>
        <Link className="btn btn-primary" to="/pair"><Icon name="plus" />Vincular equipo</Link>
      </Empty>
    );
  }
  const waiting = sessions.filter((session) => session.state === 'waiting');
  const recent = sessions.filter((session) => session.state !== 'waiting').slice(0, 5);
  const active = (device: Device) => sessions.filter((item) => item.device_id === device.id && (item.state === 'running' || item.state === 'waiting')).length;

  return (
    <div className="page">
      <PageHeader title="Inicio" />
      {waiting.length > 0 && (
        <section>
          <h2>Te necesitan</h2>
          <ul className="rows">{waiting.map((session) => <li key={session.id}><SessionRow session={session} /></li>)}</ul>
        </section>
      )}
      <section>
        <div className="section-head"><h2>Equipos</h2><Link to="/pair"><Icon name="plus" />Vincular</Link></div>
        <ul className="devices">
          {devices.map((device) => (
            <li key={device.id}>
              <Link to={`/devices/${device.id}`} className="device-card">
                <Icon name="laptop" />
                <span className="device-name">{device.name}</span>
                <OnlineMark device={device} />
                <span className="device-meta">
                  {platformLabel(device.platform)} · {plural(device.projects.length, 'proyecto', 'proyectos')}
                  {active(device) > 0 && ` · ${active(device)} en marcha`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="only-mobile">
        <div className="section-head"><h2>Recientes</h2><Link to="/sessions">Ver todas</Link></div>
        {recent.length === 0 && <p className="list-empty">Todavía no hay sesiones.</p>}
        <ul className="rows">{recent.map((session) => <li key={session.id}><SessionRow session={session} /></li>)}</ul>
      </section>
      {waiting.length === 0 && (
        <section className="only-desktop">
          <p className="hint">Ninguna sesión espera una decisión tuya. Elegí una de la lista para abrirla.</p>
        </section>
      )}
    </div>
  );
}

export function SessionsPage() {
  useTitle('Sesiones');
  return (
    <>
      <div className="page only-mobile">
        <PageHeader title="Sesiones" />
        <SessionList />
      </div>
      <div className="only-desktop">
        <Empty icon="chats" title="Elegí una sesión">
          <p>Están en la lista de la izquierda. También podés empezar una nueva.</p>
          <Link className="btn btn-primary" to="/sessions/new"><Icon name="plus" />Nueva sesión</Link>
        </Empty>
      </div>
    </>
  );
}
