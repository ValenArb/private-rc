import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon, Logo } from '../components/Icon';
import { RecoveryCodes } from '../components/RecoveryCodes';
import { Alert, Button, copyText, Field, IconButton, Loading } from '../components/ui';
import { MIN_PASSWORD_LENGTH } from '../constants';
import { useAction, useTitle } from '../hooks/util';
import { api, errorText, setCsrf } from '../lib/api';
import { createPasskey, passkeysSupported, type NewPasskey } from '../lib/auth';
import { captureEnrollToken, forgetEnrollToken, hasEnrollToken, startEnrolment, type Enrolment } from '../lib/enroll';
import { describeAgent } from '../lib/format';
import { loadAuth } from '../lib/store';

export function Enroll() {
  useTitle('Crear acceso');
  const navigate = useNavigate();
  const [data, setData] = useState<Enrolment | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    // Another enrolment link opened in this same tab only changes the fragment.
    const onHash = () => {
      captureEnrollToken();
      setRound((n) => n + 1);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!hasEnrollToken()) return;
    let active = true;
    setFailure(null);
    startEnrolment().then((result) => active && setData(result), (error: unknown) => active && setFailure(errorText(error)));
    return () => { active = false; };
  }, [round]);

  const finish = () => {
    void loadAuth().then(() => navigate('/', { replace: true }));
  };

  return (
    <main className="gate">
      <div className="gate-card gate-wide">
        <Logo />
        <h1>{codes ? 'Códigos de recuperación' : 'Creá tu acceso'}</h1>
        {codes ? <RecoveryCodes codes={codes} onDone={finish} />
          : !hasEnrollToken() ? (
            <Alert tone="info">Abrí el enlace de alta que genera el servidor desde su línea de comandos. Si recargaste esta página, volvé a abrirlo: el token no queda guardado.</Alert>
          ) : failure ? (
            <Alert action={<Button onClick={() => setRound((n) => n + 1)}>Reintentar</Button>}>{failure}</Alert>
          ) : data ? <EnrollForm data={data} onDone={(result) => { forgetEnrollToken(); setCodes(result); }} /> : <Loading />}
      </div>
    </main>
  );
}

function EnrollForm({ data, onDone }: { data: Enrolment; onDone: (codes: string[]) => void }) {
  const { run, busy, error } = useAction();
  const supported = passkeysSupported();
  const [name, setName] = useState(() => describeAgent(navigator.userAgent));
  const [passkey, setPasskey] = useState<NewPasskey | null>(null);
  const [usePassword, setUsePassword] = useState(!supported);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const mismatch = repeat !== '' && repeat !== password;
  const passwordReady = password.length >= MIN_PASSWORD_LENGTH && repeat === password && /^\d{6}$/.test(code);
  const ready = usePassword ? passwordReady : passkey !== null;

  const submit = () => run(async () => {
    const result = await api.post<{ csrf: string; recovery_codes: string[] }>('/api/auth/enroll/finish', {
      token: data.token,
      ...(passkey ? { passkey } : {}),
      ...(usePassword ? { password: { password, totp_code: code } } : {}),
    });
    setCsrf(result.csrf);
    onDone(result.recovery_codes);
  }, 'finish');

  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); if (ready) void submit(); }}>
      <p>Usuario: <strong>{data.username}</strong>. Elegí una forma de entrar, o las dos.</p>
      {supported && (
        <section className="panel">
          <h2><Icon name="key" />Passkey <span className="tag">recomendada</span></h2>
          <p>Entrás con la huella, la cara o el PIN del dispositivo.</p>
          {passkey ? <Alert tone="success">Passkey creada: {passkey.name}. Falta terminar el alta.</Alert> : (
            <>
              <Field label="Nombre de la passkey">{(ids) => <input {...ids} value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />}</Field>
              <Button variant={usePassword ? 'secondary' : 'primary'} busy={busy === 'passkey'} disabled={busy !== null || !name.trim()}
                onClick={() => void run(async () => setPasskey(await createPasskey(data.passkey, name.trim())), 'passkey')}>Crear passkey</Button>
            </>
          )}
        </section>
      )}
      <section className="panel">
        <h2><Icon name="lock" />Contraseña y código</h2>
        <label className="check"><input type="checkbox" checked={usePassword} disabled={!supported} onChange={(event) => setUsePassword(event.target.checked)} />Usar contraseña con app de autenticación</label>
        {usePassword && (
          <>
            <input className="sr-only" tabIndex={-1} aria-hidden="true" readOnly autoComplete="username" value={data.username} />
            <Field label="Contraseña" hint={`Al menos ${MIN_PASSWORD_LENGTH} caracteres.`}>
              {(ids) => <input {...ids} type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required value={password} onChange={(event) => setPassword(event.target.value)} />}
            </Field>
            <Field label="Repetila" hint={mismatch ? <span className="field-error">No coincide.</span> : undefined}>
              {(ids) => <input {...ids} type="password" autoComplete="new-password" required aria-invalid={mismatch} value={repeat} onChange={(event) => setRepeat(event.target.value)} />}
            </Field>
            <TotpSetup totp={data.totp} />
            <Field label="Código de 6 dígitos de la app">
              {(ids) => <input {...ids} className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} />}
            </Field>
          </>
        )}
      </section>
      {error && <Alert>{error}</Alert>}
      <Button type="submit" variant="primary" className="btn-block" busy={busy === 'finish'} disabled={!ready || busy !== null}>Terminar</Button>
    </form>
  );
}

function TotpSetup({ totp }: { totp: Enrolment['totp'] }) {
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void import('qrcode').then(({ default: qr }) => qr.toDataURL(totp.otpauth_uri, { margin: 2, width: 440 })).then((url) => active && setImage(url), () => {});
    return () => { active = false; };
  }, [totp.otpauth_uri]);
  return (
    <div className="totp">
      {image && <img src={image} width={200} height={200} alt="Código QR para la app de autenticación" />}
      <div>
        <p>Escaneá el QR con tu app de autenticación, o cargá esta clave a mano:</p>
        <p className="totp-secret"><code>{totp.secret.match(/.{1,4}/g)?.join(' ')}</code><IconButton icon="copy" label="Copiar clave" onClick={() => void copyText(totp.secret)} /></p>
        <a href={totp.otpauth_uri}>Abrir en la app de este dispositivo</a>
      </div>
    </div>
  );
}
