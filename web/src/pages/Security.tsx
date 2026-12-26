import { useState, type ReactNode } from 'react';
import { RecoveryCodes } from '../components/RecoveryCodes';
import { Alert, Button, confirmAction, Dialog, Field, Loading, PageHeader } from '../components/ui';
import { useAction, useLoad, useTitle } from '../hooks/util';
import { api } from '../lib/api';
import { createPasskey, passkeysSupported, type CreationChallenge } from '../lib/auth';
import { dateTime, describeAgent, timeAgo } from '../lib/format';
import { loadAuth, toast, useStore } from '../lib/store';
import type { AuditEntry, Login, Passkey } from '../types';

export function Security() {
  useTitle('Seguridad');
  return (
    <div className="page">
      <PageHeader title="Seguridad" back="/settings" />
      <Passkeys />
      <Logins />
      <Recovery />
      <Audit />
    </div>
  );
}

function Resource<T>({ resource, children }: { resource: { data?: T; error?: string; reload: () => void }; children: (data: T) => ReactNode }) {
  return (
    <>
      {resource.error && <Alert action={<Button onClick={resource.reload}>Reintentar</Button>}>{resource.error}</Alert>}
      {resource.data === undefined ? !resource.error && <Loading /> : children(resource.data)}
    </>
  );
}

function Passkeys() {
  const list = useLoad('passkeys', (signal) => api.get<Passkey[]>('/api/security/passkeys', signal));
  const { run, busy, error } = useAction();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(() => describeAgent(navigator.userAgent));

  const add = async () => {
    const ok = await run(async () => {
      const challenge = await api.post<CreationChallenge>('/api/security/passkeys/options');
      await api.post('/api/security/passkeys', await createPasskey(challenge, name.trim()));
    }, 'add');
    if (!ok) return;
    setAdding(false);
    toast('Passkey agregada.', 'success');
    list.reload();
    void loadAuth();
  };
  const remove = async (passkey: Passkey) => {
    const ok = await confirmAction({ title: 'Quitar passkey', body: `"${passkey.name}" no va a servir más para entrar.`, action: 'Quitar', danger: true });
    if (ok && await run(() => api.del(`/api/security/passkeys/${passkey.id}`), passkey.id)) {
      list.reload();
      void loadAuth();
    }
  };

  return (
    <section>
      <h2>Passkeys</h2>
      {error && <Alert>{error}</Alert>}
      <Resource resource={list}>
        {(items) => (items.length === 0 ? <p className="list-empty">No tenés passkeys.</p> : (
          <ul className="records">
            {items.map((item) => (
              <li key={item.id}>
                <div><strong>{item.name}</strong><p className="hint">Creada {timeAgo(item.created_at)} · {item.last_used_at ? `usada ${timeAgo(item.last_used_at)}` : 'sin usar'}</p></div>
                <Button variant="ghost" busy={busy === item.id} disabled={busy !== null} aria-label={`Quitar ${item.name}`} onClick={() => void remove(item)}>Quitar</Button>
              </li>
            ))}
          </ul>
        ))}
      </Resource>
      {adding ? (
        <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <Field label="Nombre">{(ids) => <input {...ids} autoFocus required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />}</Field>
          <Button type="submit" variant="primary" busy={busy === 'add'} disabled={!name.trim()}>Crear</Button>
          <Button variant="ghost" disabled={busy !== null} onClick={() => setAdding(false)}>Cancelar</Button>
        </form>
      ) : passkeysSupported() && <Button icon="plus" onClick={() => setAdding(true)}>Agregar passkey</Button>}
    </section>
  );
}

function Logins() {
  const list = useLoad('logins', (signal) => api.get<Login[]>('/api/security/logins', signal));
  const { run, busy, error } = useAction();
  const close = async (login: Login) => {
    if (await run(() => api.del(`/api/security/logins/${login.id}`), login.id)) list.reload();
  };
  return (
    <section>
      <h2>Ingresos abiertos</h2>
      {error && <Alert>{error}</Alert>}
      <Resource resource={list}>
        {(items) => (
          <ul className="records">
            {items.map((item) => (
              <li key={item.id}>
                <div>
                  <strong title={item.user_agent ?? undefined}>{describeAgent(item.user_agent)}</strong>{item.current && <span className="tag tag-live">Este</span>}
                  <p className="hint">{item.ip ?? 'IP desconocida'} · activo {timeAgo(item.last_seen_at)} · desde {dateTime(item.created_at)}</p>
                </div>
                {!item.current && <Button variant="ghost" busy={busy === item.id} disabled={busy !== null} aria-label={`Cerrar ingreso de ${describeAgent(item.user_agent)}`} onClick={() => void close(item)}>Cerrar</Button>}
              </li>
            ))}
          </ul>
        )}
      </Resource>
    </section>
  );
}

function Recovery() {
  const user = useStore((state) => state.auth?.user);
  const { run, busy, error } = useAction();
  const [codes, setCodes] = useState<string[] | null>(null);
  const generate = async () => {
    const ok = await confirmAction({ title: 'Generar códigos nuevos', body: 'Los códigos de recuperación anteriores dejan de servir.', action: 'Generar' });
    if (ok) await run(async () => setCodes((await api.post<{ recovery_codes: string[] }>('/api/security/recovery-codes')).recovery_codes));
  };
  return (
    <section>
      <h2>Códigos de recuperación</h2>
      <p>Sirven en lugar del código de la app de autenticación{user && !user.has_password ? ', junto con una contraseña. Hoy tu cuenta entra solo con passkey' : ''}.</p>
      {error && <Alert>{error}</Alert>}
      <Button icon="refresh" busy={busy !== null} onClick={() => void generate()}>Generar códigos nuevos</Button>
      {codes && <Dialog title="Códigos de recuperación" onClose={() => { if (window.confirm('¿Ya guardaste los códigos? No se vuelven a mostrar.')) setCodes(null); }}><RecoveryCodes codes={codes} onDone={() => setCodes(null)} /></Dialog>}
    </section>
  );
}

const AUDIT_PAGE = 50;

function Audit() {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <h2>Registro de actividad</h2>
      {open ? <AuditList /> : <><p>Ingresos, equipos y acciones hechas desde la app.</p><Button icon="history" onClick={() => setOpen(true)}>Ver registro</Button></>}
    </section>
  );
}

function AuditList() {
  const devices = useStore((state) => state.devices);
  const [more, setMore] = useState<AuditEntry[]>([]);
  const first = useLoad('audit', (signal) => api.get<AuditEntry[]>(`/api/audit?limit=${AUDIT_PAGE}`, signal));
  const [ended, setEnded] = useState(false);
  const { run, busy, error } = useAction();
  const loadMore = (last: AuditEntry) => run(async () => {
    const page = await api.get<AuditEntry[]>(`/api/audit?before=${encodeURIComponent(last.id)}&limit=${AUDIT_PAGE}`);
    setMore((all) => [...all, ...page]);
    if (page.length < AUDIT_PAGE) setEnded(true);
  });
  return (
    <Resource resource={first}>
      {(start) => {
        const items = [...start, ...more];
        const last = items.at(-1);
        return (
          <>
            {items.length === 0 && <p className="list-empty">Sin actividad registrada.</p>}
            <ul className="audit">
              {items.map((item) => {
                const detail = item.detail == null || item.detail === '' ? '' : typeof item.detail === 'string' ? item.detail : JSON.stringify(item.detail);
                const device = item.device_id && (devices?.find(({ id }) => id === item.device_id)?.name ?? 'equipo desvinculado');
                return (
                  <li key={item.id}>
                    <time dateTime={item.at}>{dateTime(item.at)}</time>
                    <span className="audit-action">{item.action}</span>
                    <span className="hint">{[device, item.ip, detail !== '{}' && detail].filter(Boolean).join(' · ')}</span>
                  </li>
                );
              })}
            </ul>
            {error && <Alert>{error}</Alert>}
            {last && !ended && start.length >= AUDIT_PAGE && <Button busy={busy !== null} onClick={() => void loadMore(last)}>Ver más</Button>}
          </>
        );
      }}
    </Resource>
  );
}
