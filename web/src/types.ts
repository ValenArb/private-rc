/** Types of the contract in docs/PROTOCOL.md. */

export type SessionState = 'starting' | 'idle' | 'running' | 'waiting' | 'ended' | 'error' | 'offline';
export type PermissionMode = 'default' | 'acceptEdits' | 'plan';

export interface User {
  id: string;
  username: string;
  has_totp: boolean;
  has_password: boolean;
  passkey_count: number;
}

export interface AuthState {
  authenticated: boolean;
  csrf: string;
  user: User | null;
  reauth_fresh: boolean;
}

export interface Project {
  path: string;
  name: string;
}

export interface Device {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  last_seen_at: string | null;
  created_at: string;
  agent_version: string | null;
  claude_version: string | null;
  fingerprint: string;
  projects: Project[];
  models: { id: string; label: string }[];
}

export interface Session {
  id: string;
  device_id: string;
  device_name: string;
  project_path: string;
  project_name: string;
  title: string | null;
  source: 'managed' | 'terminal';
  state: SessionState;
  model: string | null;
  permission_mode: string | null;
  created_at: string;
  last_activity_at: string;
  last_seq: number;
  preview: string | null;
  pending_count: number;
  cost_usd: number | null;
}

export type ToolInput = Record<string, unknown>;

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface Question {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

export interface PermissionRequest {
  request_id: string;
  kind: 'permission' | 'question' | 'plan';
  tool_name: string;
  input: ToolInput;
  title: string | null;
  description: string | null;
  can_always: boolean;
}

export interface EventData {
  user_message: { text: string; image_count: number; origin: 'app' | 'terminal' | 'history' };
  assistant_text: { message_id: string; text: string };
  thinking: { message_id: string; text: string };
  tool_use: { tool_use_id: string; name: string; input: ToolInput; parent_tool_use_id: string | null };
  tool_result: { tool_use_id: string; text: string; is_error: boolean; truncated: boolean };
  permission_request: PermissionRequest;
  permission_resolved: {
    request_id: string;
    behavior: 'allow' | 'deny';
    always: boolean;
    by: 'app' | 'interrupt' | 'timeout' | 'agent';
  };
  turn_end: {
    subtype: string;
    is_error: boolean;
    duration_ms: number | null;
    cost_usd: number | null;
    result: string | null;
  };
  notice: { level: 'info' | 'warning' | 'error'; text: string };
}

export type EventType = keyof EventData;
export type EventOf<T extends EventType> = {
  [K in T]: { session_id: string; seq: number; at: string; type: K; data: EventData[K] };
}[T];
export type SessionEvent = EventOf<EventType>;

export interface Delta {
  type: 'delta';
  session_id: string;
  message_id: string;
  kind: 'text' | 'thinking';
  text: string;
}

export interface AppNotification {
  id: string;
  at: string;
  kind: 'needs_input' | 'finished' | 'failed' | 'device_offline' | 'security';
  title: string;
  body: string;
  session_id: string | null;
  device_id: string | null;
  read: boolean;
}

export type ServerMessage =
  | { type: 'ready' }
  | { type: 'pong' }
  | { type: 'event'; event: SessionEvent }
  | Delta
  | { type: 'session'; session: Session }
  | { type: 'session_deleted'; session_id: string }
  | { type: 'device'; device: Device }
  | { type: 'device_deleted'; device_id: string }
  | { type: 'notification'; notification: AppNotification };

export interface ImagePayload {
  media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
}

export interface HistoryItem {
  session_id: string;
  title: string | null;
  cwd: string;
  last_modified: string;
  live: boolean;
}

export interface Pairing {
  name: string;
  platform: string;
  fingerprint: string;
  expires_at: string;
}

export interface Passkey {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export interface Login {
  id: string;
  current: boolean;
  created_at: string;
  last_seen_at: string;
  ip: string | null;
  user_agent: string | null;
}

export interface AuditEntry {
  id: string | number;
  at: string;
  action: string;
  ip: string | null;
  device_id: string | null;
  session_id: string | null;
  detail: unknown;
}
