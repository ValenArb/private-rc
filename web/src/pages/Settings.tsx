import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Alert, Button, Loading, PageHeader, Segmented } from '../components/ui';
import { useAction, useLoad, useTitle } from '../hooks/util';
import { api } from '../lib/api';
import { disablePush, enablePush, pushStatus } from '../lib/push';
import { clearDrafts } from '../lib/storage';
import { signOutLocally, toast, useStore } from '../lib/store';
import { getTheme, setTheme, type ThemeChoice } from '../lib/theme';

export function Settings() {
  useTitle('Ajustes');
  const user = useStore((state) => state.auth?.user);
  const [theme, setChoice] = useState<ThemeChoice>(getTheme);
  const { run, busy, error } = useAction();

  const logout = () => run(async () => {
    // This browser should not keep receiving notices after leaving.
    await disablePush().catch(() => {});
    await api.post('/api/auth/logout');
    clearDrafts();
    signOutLocally();
  });

  return (
    <div className="page page-narrow">
      <PageHeader title="Ajustes" />
      <section>
        <h2>Apariencia</h2>
        <Segmented label="Tema" value={theme} onChange={(value) => { setTheme(value); setChoice(value); }}
          options={[{ id: 'system', label: 'Sistema' }, { id: 'light', label: 'Claro' }, { id: 'dark', label: 'Oscuro' }]} />
      </section>
      <PushSettings />
      <section>
        <h2>Cuenta</h2>
        {error && <Alert>{error}</Alert>}
        <ul className="links">
          <li><Link to="/settings/security"><Icon name="shield" />Seguridad y accesos<Icon name="next" className="chevron" /></Link></li>
          <li><Link to="/pair"><Icon name="laptop" />Vincular otro equipo<Icon name="next" className="chevron" /></Link></li>
        </ul>
        <Button icon="logout" busy={busy !== null} onClick={() => void logout()}>Salir{user ? ` (${user.username})` : ''}</Button>
      </section>
    </div>
  );
}

function PushSettings() {
  const status = useLoad('push', pushStatus);
  const { run, busy, error } = useAction();
  const change = async (action: () => Promise<void>, name: string, done: string) => {
    if (await run(action, name)) toast(done, 'success');
    status.reload();
  };
  return (
    <section>
      <h2>Notificaciones</h2>
      <p>Te avisan cuando una sesión te necesita o termina. No incluyen código, comandos ni mensajes.</p>
      {error && <Alert>{error}</Alert>}
      {status.error && <Alert action={<Button onClick={status.reload}>Reintentar</Button>}>{status.error}</Alert>}
      {status.loading && <Loading />}
      {status.data === 'needs-install' && (
        <Alert tone="info">En iPhone y iPad hay que agregar la app a la pantalla de inicio: en Safari tocá Compartir, después "Agregar a inicio", y activá las notificaciones desde ahí.</Alert>
      )}
      {status.data === 'unsupported' && <Alert tone="info">Este navegador no admite notificaciones push.</Alert>}
      {status.data === 'server-off' && <Alert tone="info">El servidor no tiene configuradas las notificaciones push.</Alert>}
      {status.data === 'denied' && <Alert tone="warning">Las notificaciones están bloqueadas para este sitio. Permitilas en la configuración del navegador y volvé a entrar.</Alert>}
      {status.data === 'off' && <Button variant="primary" icon="bell" busy={busy === 'on'} onClick={() => void change(enablePush, 'on', 'Notificaciones activadas.')}>Activar en este dispositivo</Button>}
      {status.data === 'on' && (
        <div className="actions">
          <Button icon="bell" busy={busy === 'test'} disabled={busy !== null} onClick={() => void change(async () => { await api.post('/api/push/test'); }, 'test', 'Prueba enviada. Debería llegar en unos segundos.')}>Enviar prueba</Button>
          <Button variant="ghost" busy={busy === 'off'} disabled={busy !== null} onClick={() => void change(disablePush, 'off', 'Notificaciones desactivadas.')}>Desactivar</Button>
        </div>
      )}
    </section>
  );
}
