import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Alert, Button, confirmAction, Empty, Field, IconButton, Loading, PageHeader } from '../components/ui';
import { useAction, useLoad, useTick, useTitle } from '../hooks/util';
import { api } from '../lib/api';
import { dateTime, platformLabel, timeAgo } from '../lib/format';
import { dropDevice, putDevice, putSession, toast, useStore } from '../lib/store';
import type { Device, HistoryItem, Session } from '../types';
import { OnlineMark } from './Home';

export function DevicePage() {
  const { id } = useParams();
  const devices = useStore((state) => state.devices);
  const device = devices?.find((item) => item.id === id);
  useTitle(device?.name ?? 'Equipo');
  useTick();
  if (!devices) return <Loading />;
  if (!device) return <Empty icon="laptop" title="Este equipo no está vinculado"><Link className="btn btn-secondary" to="/">Ir al inicio</Link></Empty>;
  return <DeviceView key={device.id} device={device} />;
}

function DeviceView({ device }: { device: Device }) {
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(device.name);
  const { run, busy, error } = useAction();

  const rename = async () => {
    if (await run(async () => putDevice(await api.patch<Device>(`/api/devices/${device.id}`, { name: name.trim() })), 'rename')) setRenaming(false);
  };
  const revoke = async () => {
    const ok = await confirmAction({
      title: `Desvincular ${device.name}`,
      body: 'Se corta la conexión en el momento y el equipo deja de recibir órdenes. Para volver a usarlo hay que vincularlo de nuevo.',
      action: 'Desvincular', danger: true,
    });
    if (ok && await run(() => api.del(`/api/devices/${device.id}`), 'revoke')) {
      await navigate('/', { replace: true });
      dropDevice(device.id);
      toast(`${device.name} quedó desvinculado.`, 'success');
    }
  };

  return (
    <div className="page">
      <PageHeader title={device.name} back="/">
        <OnlineMark device={device} />
        <IconButton icon="edit" label="Cambiar nombre" onClick={() => { setName(device.name); setRenaming(true); }} />
      </PageHeader>
      {error && <Alert>{error}</Alert>}
      {renaming && (
        <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void rename(); }}>
          <Field label="Nombre">{(ids) => <input {...ids} autoFocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />}</Field>
          <Button type="submit" variant="primary" busy={busy === 'rename'} disabled={!name.trim()}>Guardar</Button>
          <Button variant="ghost" onClick={() => setRenaming(false)}>Cancelar</Button>
        </form>
      )}
      <History device={device} />
      <section>
        <h2>Datos del equipo</h2>
        <dl className="facts">
          <div><dt>Sistema</dt><dd>{platformLabel(device.platform)}</dd></div>
          <div><dt>Claude Code</dt><dd>{device.claude_version ?? '—'}</dd></div>
          <div><dt>Agente</dt><dd>{device.agent_version ?? '—'}</dd></div>
          <div><dt>Vinculado</dt><dd>{dateTime(device.created_at)}</dd></div>
          <div><dt>Huella</dt><dd className="path">{device.fingerprint}</dd></div>
        </dl>
        <p className="hint">Las carpetas autorizadas se cambian solo desde la propia computadora.</p>
        <Button variant="danger" icon="trash" busy={busy === 'revoke'} onClick={() => void revoke()}>Desvincular equipo</Button>
      </section>
    </div>
  );
}

function History({ device }: { device: Device }) {
  const [params, setParams] = useSearchParams();
  const project = device.projects.find((item) => item.path === params.get('project')) ?? device.projects[0];
  return (
    <section>
      <h2>Conversaciones en este equipo</h2>
      {!project ? <p className="list-empty">No tiene carpetas autorizadas.</p> : (
        <>
          <div className="history-bar">
            <Field label="Proyecto">
              {(ids) => (
                <select {...ids} value={project.path} onChange={(event) => setParams({ project: event.target.value }, { replace: true })}>
                  {device.projects.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                </select>
              )}
            </Field>
            <Link className="btn btn-secondary" to={`/sessions/new?${new URLSearchParams({ device: device.id, project: project.path })}`}><Icon name="plus" />Nueva sesión</Link>
          </div>
          {device.online
            ? <HistoryList key={project.path} device={device} projectPath={project.path} />
            : <Alert tone="info">El historial está en la computadora. Se ve cuando está conectada.</Alert>}
        </>
      )}
    </section>
  );
}

function HistoryList({ device, projectPath }: { device: Device; projectPath: string }) {
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  const list = useLoad(`${device.id}:${projectPath}`, (signal) =>
    api.get<HistoryItem[]>(`/api/devices/${device.id}/history?${new URLSearchParams({ project_path: projectPath, limit: '50' })}`, signal));

  const open = (item: HistoryItem, fork: boolean) => run(async () => {
    const session = await api.post<Session>(`/api/devices/${device.id}/history/open`, { session_id: item.session_id, project_path: projectPath, fork });
    putSession(session);
    await navigate(`/sessions/${session.id}`);
  }, `${item.session_id}:${fork}`);

  if (list.error) return <Alert action={<Button onClick={list.reload}>Reintentar</Button>}>{list.error}</Alert>;
  if (!list.data) return <Loading label="Leyendo el historial del equipo…" />;
  if (list.data.length === 0) return <p className="list-empty">No hay conversaciones en este proyecto.</p>;
  return (
    <>
      {error && <Alert>{error}</Alert>}
      <ul className="history">
        {list.data.map((item) => (
          <li key={item.session_id}>
            <div>
              <p className="history-title">{item.title || 'Conversación sin título'}</p>
              <p className="hint">
                {timeAgo(item.last_modified)}
                {item.cwd !== projectPath && <> · <span className="path">{item.cwd}</span></>}
                {item.live && <span className="tag tag-live">Abierta en el equipo</span>}
              </p>
            </div>
            <div className="actions">
              <Button busy={busy === `${item.session_id}:false`} disabled={busy !== null} onClick={() => void open(item, false)}
                aria-label={`Abrir ${item.title ?? 'conversación'}`}>Abrir</Button>
              <Button variant="ghost" icon="fork" busy={busy === `${item.session_id}:true`} disabled={busy !== null} onClick={() => void open(item, true)}
                aria-label={`Continuar en una copia de ${item.title ?? 'la conversación'}`}>Copia</Button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
