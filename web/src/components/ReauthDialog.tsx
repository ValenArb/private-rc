import { useEffect, useState } from 'react';
import { useAction } from '../hooks/util';
import { setApiHooks } from '../lib/api';
import { loginWithPasskey, loginWithPassword, passkeysSupported } from '../lib/auth';
import { loadAuth, signOutLocally, useStore } from '../lib/store';
import { PasswordForm } from './PasswordForm';
import { Alert, Button, Dialog } from './ui';

/** Handles 403 reauth_required for every request: api.ts waits here and then retries. */
export function ReauthHost() {
  const [done, setDone] = useState<((ok: boolean) => void) | null>(null);
  useEffect(() => {
    setApiHooks({
      reauth: () => new Promise((resolve) => setDone(() => resolve)),
      unauthenticated: signOutLocally,
    });
    return () => setApiHooks(null);
  }, []);
  if (!done) return null;
  return <ReauthDialog onDone={(ok) => { setDone(null); done(ok); }} />;
}

function ReauthDialog({ onDone }: { onDone: (ok: boolean) => void }) {
  const user = useStore((state) => state.auth?.user);
  const { run, busy, error } = useAction();
  const confirm = async (login: () => Promise<void>, name: string) => {
    if (await run(login, name)) {
      onDone(true);
      void loadAuth();
    }
  };
  const canPasskey = passkeysSupported() && (user?.passkey_count ?? 1) > 0;
  return (
    <Dialog title="Confirmá que sos vos" onClose={() => onDone(false)}>
      <p>Esta acción es sensible y pasaron más de 10 minutos desde tu último ingreso. Al confirmar, sigue sola.</p>
      {error && <Alert>{error}</Alert>}
      {canPasskey && (
        <Button variant="primary" icon="key" className="btn-block" busy={busy === 'passkey'} disabled={busy !== null}
          onClick={() => void confirm(loginWithPasskey, 'passkey')}>
          Confirmar con passkey
        </Button>
      )}
      {user?.has_password && (
        <>
          {canPasskey && <p className="divider">o con contraseña</p>}
          <PasswordForm username={user.username} action="Confirmar" busy={busy === 'password'} disabled={busy !== null}
            onSubmit={(username, password, code) => void confirm(() => loginWithPassword(username, password, code), 'password')} />
        </>
      )}
    </Dialog>
  );
}
