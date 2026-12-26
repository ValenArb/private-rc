import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Logo } from '../components/Icon';
import { PasswordForm } from '../components/PasswordForm';
import { Alert, Button } from '../components/ui';
import { useAction, useTitle } from '../hooks/util';
import { loginWithPasskey, loginWithPassword, passkeysSupported } from '../lib/auth';
import { safeRedirect } from '../lib/redirect';
import { loadAuth, useStore } from '../lib/store';

export function Login() {
  useTitle('Entrar');
  const [params] = useSearchParams();
  const authenticated = useStore((state) => state.auth?.authenticated);
  const { run, busy, error } = useAction();
  const supported = passkeysSupported();
  const [withPassword, setWithPassword] = useState(!supported);
  if (authenticated) return <Navigate to={safeRedirect(params.get('next'), location.origin)} replace />;

  const enter = (login: () => Promise<void>, name: string) => void run(async () => {
    await login();
    if (!(await loadAuth())?.authenticated) throw new Error('El servidor aceptó el ingreso pero no guardó la sesión. Revisá que el navegador acepte cookies.');
  }, name);

  return (
    <main className="gate">
      <div className="gate-card">
        <Logo />
        <h1>Private RC</h1>
        <p>Tus sesiones de Claude Code, desde donde estés.</p>
        {error && <Alert>{error}</Alert>}
        {supported ? (
          <Button variant="primary" icon="key" className="btn-block" busy={busy === 'passkey'} disabled={busy !== null} onClick={() => enter(loginWithPasskey, 'passkey')}>
            Entrar con passkey
          </Button>
        ) : <Alert tone="info">Este navegador no admite passkeys. Entrá con contraseña.</Alert>}
        {withPassword ? (
          <PasswordForm action="Entrar" busy={busy === 'password'} disabled={busy !== null}
            onSubmit={(username, password, code) => enter(() => loginWithPassword(username, password, code), 'password')} />
        ) : <Button variant="ghost" className="btn-block" onClick={() => setWithPassword(true)}>Usar contraseña y código</Button>}
      </div>
    </main>
  );
}
