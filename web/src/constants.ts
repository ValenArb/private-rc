import type { PermissionMode, SessionState } from './types';

export const APP_NAME = 'Private RC';

/** Commands shown when linking a computer. The version must match agent/pyproject.toml: the server hosts that package. */
export const INSTALL = {
  install: `pipx install ${globalThis.location?.origin ?? ''}/agent/prc_agent-0.1.1-py3-none-any.whl`,
  pair: `prc-agent pair --server ${globalThis.location?.origin ?? ''}`,
};

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MIN_PASSWORD_LENGTH = 12;

export const STATE_LABELS: Record<SessionState, string> = {
  starting: 'Iniciando',
  idle: 'Lista',
  running: 'Trabajando',
  waiting: 'Te necesita',
  ended: 'Terminada',
  error: 'Con error',
  offline: 'Sin conexión',
};

export const MODES: { id: PermissionMode; label: string; hint: string }[] = [
  { id: 'default', label: 'Preguntar', hint: 'Te pide permiso antes de editar o ejecutar.' },
  { id: 'acceptEdits', label: 'Aceptar ediciones', hint: 'Edita archivos sin preguntar; el resto lo consulta.' },
  { id: 'plan', label: 'Planificar', hint: 'Investiga y propone un plan, sin tocar nada.' },
];
