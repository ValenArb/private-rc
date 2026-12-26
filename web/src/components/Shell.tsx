import { useEffect } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { safeRedirect } from '../lib/redirect';
import { renewPush } from '../lib/push';
import { connect, useStore } from '../lib/store';
import { Icon, Logo, type IconName } from './Icon';
import { SessionList } from './SessionList';

function NavItem({ to, icon, label, count = 0, end }: { to: string; icon: IconName; label: string; count?: number; end?: boolean }) {
  return (
    <NavLink to={to} end={end} className="nav-item">
      <span className="nav-icon"><Icon name={icon} />{count > 0 && <span className="nav-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}</span>
      <span>{label}</span>
      {count > 0 && <span className="sr-only">({count} sin ver)</span>}
    </NavLink>
  );
}

function ConnectionBar() {
  const connection = useStore((state) => state.connection);
  return (
    <div className="connection" role="status">
      {connection === 'offline' && <p>Sin conexión en vivo. Reintentando…</p>}
    </div>
  );
}

export function Shell() {
  const unread = useStore((state) => state.unread);
  const waiting = useStore((state) => state.sessions?.filter((session) => session.state === 'waiting').length ?? 0);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(connect, []);
  useEffect(() => { renewPush().catch(() => {}); }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = ({ data }: MessageEvent<{ type?: string; url?: string } | null>) => {
      if (data?.type === 'open') void navigate(safeRedirect(data.url, location.origin));
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);

  useEffect(() => {
    if (waiting > 0) void navigator.setAppBadge?.(waiting).catch(() => {});
    else void navigator.clearAppBadge?.().catch(() => {});
  }, [waiting]);

  const immersive = /^\/sessions\/.+/.test(pathname);
  return (
    <div className={immersive ? 'shell is-immersive' : 'shell'}>
      <a className="skip-link" href="#main" onClick={(event) => { event.preventDefault(); document.getElementById('main')?.focus(); }}>Ir al contenido</a>
      <aside className="sidebar">
        <Link to="/" className="brand"><Logo />Private RC</Link>
        <Link to="/sessions/new" className="btn btn-primary btn-block"><Icon name="plus" />Nueva sesión</Link>
        <nav aria-label="Principal">
          <NavItem to="/" end icon="home" label="Inicio" />
          <NavItem to="/notifications" icon="bell" label="Avisos" count={unread} />
          <NavItem to="/settings" icon="sliders" label="Ajustes" />
        </nav>
        <h2 className="sidebar-title">Sesiones</h2>
        <SessionList />
      </aside>
      <main id="main" tabIndex={-1}>
        <ConnectionBar />
        <Outlet />
      </main>
      <nav className="tabbar" aria-label="Principal">
        <NavItem to="/" end icon="home" label="Inicio" />
        <NavItem to="/sessions" end icon="chats" label="Sesiones" count={waiting} />
        <NavLink to="/sessions/new" className="nav-item nav-new"><span className="nav-icon"><Icon name="plus" /></span><span>Nueva</span></NavLink>
        <NavItem to="/notifications" icon="bell" label="Avisos" count={unread} />
        <NavItem to="/settings" icon="sliders" label="Ajustes" />
      </nav>
    </div>
  );
}
