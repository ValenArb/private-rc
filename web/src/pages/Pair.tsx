import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Button, CommandLine, Field, Loading, PageHeader } from '../components/ui';
import { INSTALL } from '../constants';
import { useAction, useLoad, useTick, useTitle } from '../hooks/util';
import { api } from '../lib/api';
import { fingerprintGroups, formatCode, normalizeCode, platformLabel } from '../lib/format';
import { putDevice, toast } from '../lib/store';
import type { Device, Pairing } from '../types';

export function Pair() {
  useTitle('Vincular equipo');
  const [params, setParams] = useSearchParams();
  const code = normalizeCode(params.get('code') ?? '');
  const [typed, setTyped] = useState('');
  return (
    <div className="page page-narrow">
      <PageHeader title="Vincular equipo" back="/" />
      {code.length === 8 ? <Review key={code} code={code} onCancel={() => setParams({}, { replace: true })} /> : (
        <>
          <ol className="steps">
            <li><h2>Instalá el agente</h2><p>En la computadora donde usás Claude Code:</p><CommandLine command={INSTALL.install} /></li>
            <li><h2>Pedí un código</h2><p>Te muestra un código y un QR que duran 10 minutos:</p><CommandLine command={INSTALL.pair} /></li>
            <li>
              <h2>Escribilo acá</h2>
              <form className="stack" onSubmit={(event) => { event.preventDefault(); setParams({ code: normalizeCode(typed) }); }}>
                <Field label="Código" hint="O escaneá el QR con la cámara del celular.">
                  {(ids) => (
                    <input {...ids} className="code-input" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD-2345" maxLength={9}
                      value={typed} onChange={(event) => setTyped(formatCode(event.target.value))} />
                  )}
                </Field>
                <Button type="submit" variant="primary" className="btn-block" disabled={normalizeCode(typed).length !== 8}>Continuar</Button>
              </form>
            </li>
          </ol>
        </>
      )}
    </div>
  );
}

function Review({ code, onCancel }: { code: string; onCancel: () => void }) {
  const navigate = useNavigate();
  const { run, busy, error } = useAction();
  const pairing = useLoad(code, (signal) => api.get<Pairing>(`/api/pairing/${code}`, signal));
  useTick(1000);

  if (pairing.error) {
    return (
      <div className="stack">
        <Alert>{pairing.error}</Alert>
        <p>El código <strong>{formatCode(code)}</strong> puede haber vencido o estar mal escrito. Pedí otro con <code>{INSTALL.pair}</code>.</p>
        <div className="actions"><Button onClick={pairing.reload}>Reintentar</Button><Button variant="primary" onClick={onCancel}>Escribir otro código</Button></div>
      </div>
    );
  }
  if (!pairing.data) return <Loading label="Buscando el equipo…" />;
  const { name, platform, fingerprint, expires_at } = pairing.data;
  const left = Math.max(0, Math.round((Date.parse(expires_at) - Date.now()) / 1000));

  const approve = () => run(async () => {
    const device = await api.post<Device>(`/api/pairing/${code}/approve`);
    putDevice(device);
    toast(`${device.name} quedó vinculado.`, 'success');
    await navigate(`/devices/${device.id}`, { replace: true });
  }, 'approve');
  const reject = () => run(async () => {
    await api.post(`/api/pairing/${code}/reject`);
    toast('Pedido rechazado. Ese equipo no quedó vinculado.');
    await navigate('/', { replace: true });
  }, 'reject');

  return (
    <div className="stack">
      <p className="pair-device"><strong>{name}</strong><span>{platformLabel(platform)} · código {formatCode(code)}</span></p>
      <section className="fingerprint" aria-label="Huella del equipo">
        <h2>¿Es la misma huella que muestra la terminal?</h2>
        <p className="fingerprint-value">{fingerprintGroups(fingerprint).map((group, index) => <span key={index}>{group}</span>)}</p>
        <p className="hint">Comparala completa. Si algo no coincide, rechazá: podría ser otra computadora.</p>
      </section>
      {error && <Alert>{error}</Alert>}
      {left === 0 ? (
        <Alert tone="warning" action={<Button onClick={onCancel}>Escribir otro</Button>}>El código venció. Pedí uno nuevo en la computadora.</Alert>
      ) : (
        <>
          <div className="actions actions-big">
            <Button variant="danger" busy={busy === 'reject'} disabled={busy !== null} onClick={() => void reject()}>No coincide, rechazar</Button>
            <Button variant="primary" icon="check" busy={busy === 'approve'} disabled={busy !== null} onClick={() => void approve()}>Coincide, vincular</Button>
          </div>
          <p className="hint center">Vence en {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</p>
        </>
      )}
      <Alert tone="info">Al vincularlo, desde esta app vas a poder ejecutar Claude Code en las carpetas autorizadas de ese equipo.</Alert>
    </div>
  );
}
