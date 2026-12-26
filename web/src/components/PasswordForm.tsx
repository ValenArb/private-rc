import { useState } from 'react';
import { Button, Field } from './ui';

export function PasswordForm({ username, action, busy, disabled, onSubmit }: {
  /** When given, the user is known and is not asked for. */
  username?: string;
  action: string;
  busy: boolean;
  disabled: boolean;
  onSubmit: (username: string, password: string, code: string) => void;
}) {
  const [name, setName] = useState(username ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onSubmit(name.trim(), password, code); }}>
      {username ? (
        <input className="sr-only" tabIndex={-1} aria-hidden="true" readOnly autoComplete="username" value={username} />
      ) : (
        <Field label="Usuario">
          {(ids) => <input {...ids} required autoComplete="username" autoCapitalize="none" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
      )}
      <Field label="Contraseña">
        {(ids) => <input {...ids} required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <Field label="Código" hint="El de tu app de autenticación, o un código de recuperación.">
        {(ids) => <input {...ids} required autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />}
      </Field>
      <Button type="submit" className="btn-block" busy={busy} disabled={disabled}>{action}</Button>
    </form>
  );
}
