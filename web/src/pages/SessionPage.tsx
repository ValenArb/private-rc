import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Composer } from '../components/Composer';
import { Icon } from '../components/Icon';
import { RequestCard, type Decision } from '../components/RequestCard';
import { sessionTitle } from '../components/SessionList';
import { SessionOptions } from '../components/SessionOptions';
import { Timeline } from '../components/Timeline';
import { Alert, Badge, Button, Empty, IconButton, Loading } from '../components/ui';
import { MODES, STATE_LABELS } from '../constants';
import { useAction, useTitle } from '../hooks/util';
import { useSessionLog } from '../hooks/useSessionLog';
import { api } from '../lib/api';
import { getState, markRead, putSession, useStore } from '../lib/store';
import type { PermissionRequest, Session } from '../types';

export function SessionPage() {
  const { id = '' } = useParams();
  return <SessionView key={id} id={id} />;
}

function SessionView({ id }: { id: string }) {
  const session = useStore((state) => state.sessions?.find((item) => item.id === id));
  const { log, pending, status, error, older, loadOlder, markAnswered, reload } = useSessionLog(id);
  const [options, setOptions] = useState(false);
  useTitle(session ? sessionTitle(session) : 'Sesión');

  const unread = useStore((state) => state.notifications?.some((item) => item.session_id === id && !item.read) ?? false);
  useEffect(() => {
    if (!unread || document.visibilityState !== 'visible') return;
    const ids = (getState().notifications ?? []).filter((item) => item.session_id === id && !item.read).map((item) => item.id);
    markRead(ids).catch(() => {});
  }, [unread, id]);

  if (status === 'missing') {
    return (
      <Empty icon="chats" title="Esta sesión ya no está">
        <p>Se quitó de la app o el enlace es viejo. La conversación puede seguir en el historial del equipo.</p>
        <Link className="btn btn-secondary" to="/sessions">Ver sesiones</Link>
      </Empty>
    );
  }
  if (status === 'error') return <div className="page"><Alert action={<Button onClick={reload}>Reintentar</Button>}>{error}</Alert></div>;
  if (status === 'loading' || !session) return <Loading label="Abriendo la sesión…" />;

  const closed = session.state === 'ended' || session.state === 'error';
  const mirror = session.source === 'terminal';
  const live = session.state === 'running' || session.state === 'waiting' || session.state === 'starting';
  const requests = closed ? [] : pending;
  const activity = session.state === 'starting' ? 'Iniciando la sesión…' : session.state === 'running' && log.streams.length === 0 ? 'Claude está trabajando…' : null;

  return (
    <div className="session">
      <header className="session-header">
        <Link className="icon-btn only-mobile" to="/sessions" aria-label="Volver a las sesiones"><Icon name="back" /></Link>
        <div className="session-heading">
          <h1>{sessionTitle(session)}</h1>
          <p>{session.project_name} · {session.device_name}</p>
        </div>
        <Badge state={session.state} />
        <IconButton icon="dots" label="Opciones de la sesión" onClick={() => setOptions(true)} />
      </header>
      <p className="sr-only" role="status">Estado: {STATE_LABELS[session.state]}{requests.length > 0 && '. Hay un pedido para responder.'}</p>
      {mirror && <MirrorBanner session={session} closed={closed} />}
      <Timeline log={log} root={session.project_path} live={live} activity={activity} older={older} onLoadOlder={() => void loadOlder()} />
      <div className="dock">
        {requests.length > 0 && <Requests session={session} requests={requests} onAnswered={markAnswered} />}
        {!mirror && (closed ? <ClosedBar session={session} /> : (
          <Composer session={session} onOptions={() => setOptions(true)}
            modeLabel={MODES.find((mode) => mode.id === session.permission_mode)?.label ?? session.permission_mode ?? 'Permisos'} />
        ))}
      </div>
      {options && <SessionOptions session={session} onClose={() => setOptions(false)} />}
    </div>
  );
}

function Requests({ session, requests, onAnswered }: { session: Session; requests: PermissionRequest[]; onAnswered: (id: string) => void }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const index = Math.max(0, requests.findIndex((request) => request.request_id === chosen));
  const request = requests[index]!;
  const decide = async (decision: Decision) => {
    await api.post(`/api/sessions/${session.id}/respond`, { request_id: request.request_id, ...decision });
    onAnswered(request.request_id);
  };
  const blocked = session.source === 'terminal' ? 'Esta sesión corre en la terminal: respondé desde ahí.'
    : session.state === 'offline' ? 'El equipo está desconectado. Vas a poder responder cuando vuelva.' : null;
  return (
    <RequestCard key={request.request_id} request={request} position={index} total={requests.length} blocked={blocked}
      onMove={(step) => setChosen(requests[index + step]?.request_id ?? null)} onDecide={decide} />
  );
}

function useResume(session: Session) {
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  const resume = (fork: boolean) => run(async () => {
    const next = await api.post<Session>(`/api/sessions/${session.id}/resume`, { fork });
    putSession(next);
    if (next.id !== session.id) await navigate(`/sessions/${next.id}`);
  }, fork ? 'fork' : 'resume');
  return { resume, busy, error };
}

function MirrorBanner({ session, closed }: { session: Session; closed: boolean }) {
  const { resume, busy, error } = useResume(session);
  const offline = session.state === 'offline';
  return (
    <section className="mirror" aria-label="Sesión de terminal">
      <Icon name="terminal" />
      <div>
        <p><strong>Estás viendo una sesión de la terminal.</strong> {closed
          ? 'Ya terminó allá: la podés seguir desde acá.'
          : 'Es solo lectura. Para manejarla desde acá, cerrala en la terminal y tomá el control, o seguí en una copia.'}</p>
        {error && <Alert>{error}</Alert>}
        <div className="actions">
          <Button variant="primary" busy={busy === 'resume'} disabled={busy !== null || offline} onClick={() => void resume(false)}>Tomar el control</Button>
          <Button icon="fork" busy={busy === 'fork'} disabled={busy !== null || offline} onClick={() => void resume(true)}>Continuar en una copia</Button>
        </div>
      </div>
    </section>
  );
}

function ClosedBar({ session }: { session: Session }) {
  const { resume, busy, error } = useResume(session);
  return (
    <div className="closed-bar">
      {error && <Alert>{error}</Alert>}
      <p>{session.state === 'error' ? 'La sesión se cortó por un error.' : 'La sesión terminó.'} La conversación está guardada.</p>
      <div className="actions">
        <Button variant="primary" icon="play" busy={busy === 'resume'} disabled={busy !== null} onClick={() => void resume(false)}>Reanudar</Button>
        <Button icon="fork" busy={busy === 'fork'} disabled={busy !== null} onClick={() => void resume(true)}>Continuar en una copia</Button>
      </div>
    </div>
  );
}
