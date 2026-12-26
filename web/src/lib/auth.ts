import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';
import { api, setCsrf } from './api';

export interface Challenge<T> {
  challenge_id: string;
  options: T;
}

export type CreationChallenge = Challenge<PublicKeyCredentialCreationOptionsJSON>;

export interface NewPasskey {
  challenge_id: string;
  credential: RegistrationResponseJSON;
  name: string;
}

export const passkeysSupported = () => typeof window.PublicKeyCredential === 'function';

function explain(error: unknown): Error {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return new Error('Se canceló o venció el pedido de la passkey. Probá de nuevo.');
  if (name === 'InvalidStateError') return new Error('Este dispositivo ya tiene una passkey para esta cuenta.');
  if (name === 'SecurityError') return new Error('Las passkeys no funcionan en esta dirección. Revisá el dominio y que use HTTPS.');
  return error instanceof Error ? error : new Error('No se pudo usar la passkey.');
}

export async function loginWithPasskey(): Promise<void> {
  const { challenge_id, options } = await api.post<Challenge<PublicKeyCredentialRequestOptionsJSON>>('/api/auth/passkey/login/options');
  const credential = await startAuthentication({ optionsJSON: options }).catch((error: unknown) => {
    throw explain(error);
  });
  const { csrf } = await api.post<{ csrf: string }>('/api/auth/passkey/login/verify', { challenge_id, credential });
  setCsrf(csrf);
}

export async function loginWithPassword(username: string, password: string, code: string): Promise<void> {
  const { csrf } = await api.post<{ csrf: string }>('/api/auth/password/login', { username, password, code: code.trim() });
  setCsrf(csrf);
}

export async function createPasskey({ challenge_id, options }: CreationChallenge, name: string): Promise<NewPasskey> {
  const credential = await startRegistration({ optionsJSON: options }).catch((error: unknown) => {
    throw explain(error);
  });
  return { challenge_id, credential, name };
}
