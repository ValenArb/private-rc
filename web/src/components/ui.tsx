import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { STATE_LABELS } from '../constants';
import { toast } from '../lib/store';
import type { SessionState } from '../types';
import { Icon, type IconName } from './Icon';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  icon?: IconName;
  busy?: boolean;
}

export function Button({ variant = 'secondary', icon, busy = false, disabled, children, className = '', type = 'button', ...rest }: ButtonProps) {
  return (
    <button {...rest} type={type} className={`btn btn-${variant} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy ? <span className="spinner" aria-hidden="true" /> : icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function IconButton({ icon, label, className = '', ...rest }: { icon: IconName; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={`icon-btn ${className}`} aria-label={label} title={label}>
      <Icon name={icon} />
    </button>
  );
}

export function Badge({ state }: { state: SessionState }) {
  return <span className={`badge badge-${state}`}><span className="badge-dot" aria-hidden="true" />{STATE_LABELS[state] ?? state}</span>;
}

export function Alert({ tone = 'error', children, action }: { tone?: 'error' | 'warning' | 'info' | 'success'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'error' ? 'alert' : undefined}>
      <Icon name={tone === 'success' ? 'check' : tone === 'info' ? 'question' : 'warning'} />
      <div className="alert-body">{children}</div>
      {action}
    </div>
  );
}

export function Loading({ label = 'Cargando…' }: { label?: string }) {
  return <div className="loading" role="status"><span className="spinner" aria-hidden="true" />{label}</div>;
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} /></span>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (ids: { id: string; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && <p className="hint" id={`${id}-hint`}>{hint}</p>}
    </div>
  );
}

/** A single choice shown as a row of options. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T | null;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="segmented" disabled={disabled}>
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label key={option.id}>
          <input type="radio" name={name} checked={value === option.id} onChange={() => onChange(option.id)} />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function PageHeader({ title, back, children }: { title: string; back?: string; children?: ReactNode }) {
  return (
    <header className="page-header">
      {back && <Link className="icon-btn" to={back} aria-label="Volver"><Icon name="back" /></Link>}
      <h1>{title}</h1>
      {children}
    </header>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'dialog dialog-wide' : 'dialog'}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="dialog-inner">
        <header>
          <h2 id={titleId}>{title}</h2>
          <IconButton icon="close" label="Cerrar" onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>
  );
}

interface ConfirmOptions {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
}

let openConfirm: ((options: ConfirmOptions, done: (ok: boolean) => void) => void) | null = null;

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => (openConfirm ? openConfirm(options, resolve) : resolve(false)));
}

export function ConfirmHost() {
  const [current, setCurrent] = useState<{ options: ConfirmOptions; done: (ok: boolean) => void } | null>(null);
  useEffect(() => {
    openConfirm = (options, done) => setCurrent({ options, done });
    return () => { openConfirm = null; };
  }, []);
  if (!current) return null;
  const finish = (ok: boolean) => {
    setCurrent(null);
    current.done(ok);
  };
  return (
    <Dialog title={current.options.title} onClose={() => finish(false)}>
      <p>{current.options.body}</p>
      <div className="actions">
        <Button variant="ghost" onClick={() => finish(false)}>Cancelar</Button>
        <Button variant={current.options.danger ? 'danger' : 'primary'} onClick={() => finish(true)}>{current.options.action}</Button>
      </div>
    </Dialog>
  );
}

export async function copyText(text: string, done = 'Copiado'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, 'success');
  } catch {
    toast('El navegador no permitió copiar. Seleccioná el texto a mano.', 'error');
  }
}

export function CommandLine({ command }: { command: string }) {
  return (
    <div className="command-line">
      <code>{command}</code>
      <IconButton icon="copy" label={`Copiar: ${command}`} onClick={() => void copyText(command)} />
    </div>
  );
}
