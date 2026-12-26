import type { CreationChallenge } from './auth';
import { api } from './api';

export interface Enrolment {
  token: string;
  username: string;
  passkey: CreationChallenge;
  totp: { secret: string; otpauth_uri: string };
}

let token: string | null = null;
let started: { token: string; result: Promise<Enrolment> } | null = null;

export function parseEnrollToken(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, '')).get('token') || null;
}

/** Takes the token out of the address bar and history. It only lives in memory after this. */
export function captureEnrollToken(): void {
  if (location.pathname !== '/enroll') return;
  const found = parseEnrollToken(location.hash);
  if (found) token = found;
  if (location.hash) history.replaceState(history.state, '', '/enroll');
}

export const hasEnrollToken = () => token !== null;

/** The token works once, so screens that mount twice share the same request. */
export function startEnrolment(): Promise<Enrolment> {
  if (!token) return Promise.reject(new Error('Falta el enlace de alta.'));
  if (started?.token !== token) {
    const current = token;
    const result = api.post<Omit<Enrolment, 'token'>>('/api/auth/enroll/start', { token: current }).then((data) => ({ ...data, token: current }));
    started = { token: current, result };
    result.catch(() => { started = null; });
  }
  return started.result;
}

export function forgetEnrollToken(): void {
  token = null;
  started = null;
}
