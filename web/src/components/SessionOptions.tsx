import { useNavigate } from 'react-router-dom';
import { MODES } from '../constants';
import { useAction } from '../hooks/util';
import { api } from '../lib/api';
import { dateTime, money } from '../lib/format';
import { dropSession, putSession, useStore, getState } from '../lib/store';
import type { PermissionMode, Session } from '../types';
import { Alert, Button, confirmAction, Dialog, Field } from './ui';

export function SessionOptions({ session, onClose }: { session: Session; onClose: () => void }) {
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  const models = useStore((state) => state.devices?.find(({ id }) => id === session.device_id)?.models) ?? [];
  const closed = session.state === 'ended' || session.state === 'error';
  const controllable = session.source === 'managed' && !closed && session.state !== 'offline';
  const base = `/api/sessions/${session.id}`;

  /** The change also arrives by socket; showing it now avoids a jump back if the socket is down. */
  const patch = (change: Partial<Session>) => {
    const latest = getState().sessions?.find(({ id }) => id === session.id) ?? session;
    putSession({ ...latest, ...change });
  };
  const setModel = (model: string) => run(async () => { await api.post(`${base}/model`, { model }); patch({ model }); }, 'model');
  const setMode = (mode: PermissionMode) => run(async () => { await api.post(`${base}/mode`, { permission_mode: mode }); patch({ permission_mode: mode }); }, 'mode');

  const stop = async () => {
    const ok = await confirmAction({ title: 'Terminar la sesión', body: 'Se cierra el proceso en el equipo. La conversación queda guardada y la podés reanudar.', action: 'Terminar' });
    if (ok && await run(() => api.post(`${base}/stop`), 'stop')) onClose();
  };
  const remove = async () => {
    const ok = await confirmAction({ title: 'Quitar de la app', body: 'Se borra de este servidor. La conversación sigue en el equipo y la podés volver a abrir desde su historial.', action: 'Quitar', danger: true });
    if (ok && await run(() => api.del(base), 'remove')) {
      dropSession(session.id);
      void navigate('/sessions', { replace: true });
    }
  };

  return (
    <Dialog title="Opciones de la sesión" onClose={onClose}>
      {error && <Alert>{error}</Alert>}
      {session.source === 'managed' && (
        <>
          <Field label="Modelo">
            {(ids) => (
              <select {...ids} value={session.model ?? ''} disabled={!controllable || busy !== null} onChange={(event) => void setModel(event.target.value)}>
                {!models.some(({ id }) => id === session.model) && <option value={session.model ?? ''} disabled>{session.model ?? 'Predeterminado del equipo'}</option>}
                {models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
              </select>
            )}
          </Field>
          <ModePicker value={session.permission_mode} disabled={!controllable || busy !== null} onChange={(mode) => void setMode(mode)} />
        </>
      )}
      <dl className="facts">
        <div><dt>Equipo</dt><dd>{session.device_name}</dd></div>
        <div><dt>Carpeta</dt><dd className="path">{session.project_path}</dd></div>
        <div><dt>Creada</dt><dd>{dateTime(session.created_at)}</dd></div>
        {money(session.cost_usd) && <div><dt>Costo</dt><dd>{money(session.cost_usd)}</dd></div>}
      </dl>
      <div className="actions">
        {controllable && <Button icon="stop" busy={busy === 'stop'} disabled={busy !== null} onClick={() => void stop()}>Terminar sesión</Button>}
        <Button variant="danger" icon="trash" busy={busy === 'remove'} disabled={busy !== null} onClick={() => void remove()}>Quitar de la app</Button>
      </div>
    </Dialog>
  );
}

export function ModePicker({ value, onChange, disabled }: { value: string | null; onChange: (mode: PermissionMode) => void; disabled?: boolean }) {
  return (
    <fieldset className="choice-list" disabled={disabled}>
      <legend>Permisos</legend>
      {MODES.map((mode) => (
        <label key={mode.id} className="option">
          <input type="radio" name="permission-mode" checked={value === mode.id} onChange={() => onChange(mode.id)} />
          <span><strong>{mode.label}</strong><small>{mode.hint}</small></span>
        </label>
      ))}
    </fieldset>
  );
}
