import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PromptBox, useAttachments } from '../components/PromptBox';
import { ModePicker } from '../components/SessionOptions';
import { Alert, Button, Empty, Field, Loading, PageHeader } from '../components/ui';
import { useAction, useTitle } from '../hooks/util';
import { api, errorText } from '../lib/api';
import { load, save } from '../lib/storage';
import { putSession, refresh, useStore } from '../lib/store';
import type { PermissionMode, Session } from '../types';

const DRAFT = 'draft.new';

export function NewSession() {
  useTitle('Nueva sesión');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const devices = useStore((state) => state.devices);
  const loadError = useStore((state) => state.loadError);
  const [deviceChoice, setDevice] = useState(params.get('device') ?? load('last.device') ?? '');
  const [projectChoice, setProject] = useState(params.get('project') ?? load('last.project') ?? '');
  const [modelChoice, setModel] = useState('');
  const [mode, setMode] = useState<PermissionMode>('default');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState(() => load(DRAFT) ?? '');
  const attachments = useAttachments();
  const { run, busy, error } = useAction();

  if (!devices) {
    return loadError === null ? <Loading /> : (
      <div className="page"><Alert action={<Button onClick={() => void refresh()}>Reintentar</Button>}>{errorText(loadError)}</Alert></div>
    );
  }
  const device = devices.find((item) => item.id === deviceChoice) ?? devices.find((item) => item.online) ?? devices[0];
  if (!device) {
    return (
      <Empty icon="laptop" title="Falta vincular una computadora">
        <p>Las sesiones corren en tus equipos.</p>
        <Link className="btn btn-primary" to="/pair">Vincular equipo</Link>
      </Empty>
    );
  }
  const project = device.projects.find((item) => item.path === projectChoice) ?? device.projects[0];
  const model = device.models.some((item) => item.id === modelChoice) ? modelChoice : '';
  const ready = device.online && project && prompt.trim() && !attachments.loading;

  const start = async () => {
    if (!ready) return;
    const images = attachments.items.map((item) => item.payload);
    let created: Session | undefined;
    await run(async () => {
      created = await api.post<Session>('/api/sessions', {
        device_id: device.id,
        project_path: project.path,
        prompt: prompt.trim(),
        permission_mode: mode,
        ...(images.length ? { images } : {}),
        ...(model ? { model } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
      });
    });
    if (!created) return;
    save(DRAFT, null);
    save('last.device', device.id);
    save('last.project', project.path);
    putSession(created);
    void navigate(`/sessions/${created.id}`, { replace: true });
  };

  return (
    <div className="page page-narrow">
      <PageHeader title="Nueva sesión" back="/" />
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void start(); }}>
        <div className="field-pair">
          <Field label="Equipo">
            {(ids) => (
              <select {...ids} value={device.id} onChange={(event) => setDevice(event.target.value)}>
                {devices.map((item) => <option key={item.id} value={item.id}>{item.name}{item.online ? '' : ' (desconectado)'}</option>)}
              </select>
            )}
          </Field>
          <Field label="Proyecto">
            {(ids) => (
              <select {...ids} value={project?.path ?? ''} disabled={device.projects.length === 0} onChange={(event) => setProject(event.target.value)}>
                {device.projects.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
              </select>
            )}
          </Field>
        </div>
        {project && <p className="path">{project.path}</p>}
        {!device.online && <Alert tone="warning">{device.name} está desconectado. Encendelo o elegí otro equipo.</Alert>}
        {device.projects.length === 0 && <Alert tone="warning">Este equipo no tiene carpetas autorizadas. Se autorizan desde la propia computadora, con el agente.</Alert>}
        <Field label="Qué querés que haga">
          {(ids) => (
            <PromptBox id={ids.id} label="Qué querés que haga" value={prompt} minRows={4} attachments={attachments} readOnly={busy !== null}
              placeholder="Contale la tarea con el contexto que necesite"
              onChange={(value) => { setPrompt(value); save(DRAFT, value); }} />
          )}
        </Field>
        <ModePicker value={mode} onChange={setMode} disabled={busy !== null} />
        <div className="field-pair">
          <Field label="Modelo">
            {(ids) => (
              <select {...ids} value={model} onChange={(event) => setModel(event.target.value)}>
                <option value="">Predeterminado del equipo</option>
                {device.models.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            )}
          </Field>
          <Field label="Título (opcional)">
            {(ids) => <input {...ids} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />}
          </Field>
        </div>
        {error && <Alert>No se pudo empezar. {error}</Alert>}
        <Button type="submit" variant="primary" icon="play" className="btn-block" busy={busy !== null} disabled={!ready}>Empezar sesión</Button>
      </form>
    </div>
  );
}
