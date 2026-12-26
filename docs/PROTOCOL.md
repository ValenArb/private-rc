# Protocol and API contract (v1)

Source of truth shared by `server/`, `agent/` and `web/`. All JSON. Timestamps are ISO-8601 UTC strings. IDs are UUID strings.

## 1. Concepts

- **Device**: a paired computer running the agent. Identity = Ed25519 key pair; the private key never leaves the computer.
- **Project**: a directory under a root authorised *locally* on the device. No message of this protocol can add or change roots or trusted projects. This is not a defence against a compromised server: it can start sessions inside the roots and answer its own permission requests, and Bash is not limited by roots.
- **Session**: `id` is also the Claude Code session UUID.
  - `source: "managed"`: driven by the agent through the Agent SDK. Full control.
  - `source: "terminal"`: linked from an interactive terminal with `/private-rc`. Read-only mirror until taken over.
  - `state`: `starting | idle | running | waiting | ended | error | offline`. `waiting` = needs a human decision. `offline` is computed by the server when the device is disconnected.
- **Event**: immutable item of a session, ordered by integer `seq` (assigned by the agent, starts at 1, unique per session).

## 2. Browser authentication

Cookie `__Host-prc` (HttpOnly, Secure, SameSite=Strict); in dev over http it is `prc`. Every non-GET `/api` request except agent pairing needs header `X-CSRF-Token` (value from `/api/auth/state`), and an `Origin` equal to the public origin. Before login the `csrf` value in `/api/auth/state` is `""` and login/enrol endpoints only check Origin.

Errors: HTTP status + `{"error": {"code": string, "message": string}}`. Notable codes: `unauthenticated` (401), `csrf_invalid` (403: wrong or missing `X-CSRF-Token`; reload `/api/auth/state`), `reauth_required` (403: sensitive action needs a login in the last 10 minutes; redo passkey or password+TOTP through the same login endpoints, then retry), `rate_limited` (429, `Retry-After`), `device_offline` (409), `agent_error` (409), `agent_timeout` (409). Never 502 or 504: Cloudflare replaces their body.

| Method | Path | Body -> Response |
|---|---|---|
| GET | `/api/auth/state` | -> `{authenticated, csrf, user: {id, username, has_totp, has_password, passkey_count} \| null, reauth_fresh: bool}` |
| POST | `/api/auth/passkey/login/options` | `{}` -> `{challenge_id, options}` (`options` = PublicKeyCredentialRequestOptionsJSON, discoverable) |
| POST | `/api/auth/passkey/login/verify` | `{challenge_id, credential}` -> `{ok, csrf}` |
| POST | `/api/auth/password/login` | `{username, password, code}` (`code`: TOTP or recovery code) -> `{ok, csrf}` |
| POST | `/api/auth/logout` | -> `{ok}` |
| POST | `/api/auth/enroll/start` | `{token}` (one-time token created in the server CLI) -> `{username, passkey: {challenge_id, options}, totp: {secret, otpauth_uri}}` |
| POST | `/api/auth/enroll/finish` | `{token, passkey?: {challenge_id, credential, name}, password?: {password, totp_code}}` (at least one) -> `{ok, csrf, recovery_codes: string[]}` |
| GET | `/api/security/passkeys` | -> `[{id, name, created_at, last_used_at}]` |
| POST | `/api/security/passkeys/options` | reauth. -> `{challenge_id, options}` |
| POST | `/api/security/passkeys` | reauth. `{challenge_id, credential, name}` -> `{id}` |
| DELETE | `/api/security/passkeys/{id}` | reauth. -> `{ok}` (refuses to remove the last login method) |
| GET | `/api/security/logins` | -> `[{id, current, created_at, last_seen_at, ip, user_agent}]` |
| DELETE | `/api/security/logins/{id}` | -> `{ok}` |
| POST | `/api/security/recovery-codes` | reauth. -> `{recovery_codes}` |
| GET | `/api/audit?before=<id>&limit=50` | -> `[{id, at, action, ip, device_id, session_id, detail}]` |

## 3. Devices and pairing

| Method | Path | Body -> Response |
|---|---|---|
| GET | `/api/devices` | -> `[Device]` |
| PATCH | `/api/devices/{id}` | `{name}` -> `Device` |
| DELETE | `/api/devices/{id}` | reauth. Revokes at once, closes its socket -> `{ok}` |
| GET | `/api/pairing/{code}` | -> `{name, platform, fingerprint, expires_at}` |
| POST | `/api/pairing/{code}/approve` | reauth. -> `Device` |
| POST | `/api/pairing/{code}/reject` | -> `{ok}` |

`Device = {id, name, platform, online, last_seen_at, created_at, agent_version, claude_version, fingerprint, projects: [{path, name}], models: [{id, label}]}`

Pairing: `prc-agent pair` shows an 8 character code `ABCD-2345` and a QR for `{origin}/pair?code=ABCD2345`. The user compares the `fingerprint` in the terminal with the one in the app, then approves. Codes last 10 minutes and work once.

Agent side, no cookie:
- `POST /api/agent/pair/start` `{name, platform, public_key}` (base64 raw Ed25519) -> `{pairing_id, code, url, expires_at}`
- `POST /api/agent/pair/poll` `{pairing_id, signature}` (base64 signature of `prc-pair-v1|<pairing_id>`) -> `{status: "pending"|"approved"|"rejected"|"expired", device_id?}`

## 4. Sessions

| Method | Path | Body -> Response |
|---|---|---|
| GET | `/api/sessions?device_id=&active=1` | -> `[Session]` newest activity first |
| GET | `/api/sessions/{id}` | -> `Session & {pending: [Event]}` (unresolved `permission_request` events) |
| GET | `/api/sessions/{id}/events?after=<seq>&before=<seq>&limit=200` | -> `{events: [Event], has_more}` ascending. No `after`/`before` = latest page |
| POST | `/api/sessions` | `{device_id, project_path, prompt, images?: [Image], model?, permission_mode?, title?}` -> `Session` |
| POST | `/api/sessions/{id}/message` | `{text, images?: [Image]}` -> `{ok}`. If a turn is running it is queued as the next turn |
| POST | `/api/sessions/{id}/respond` | `{request_id, behavior: "allow"\|"deny", always?: bool, message?: string, answers?: {[question]: string \| string[]}}` -> `{ok}` |
| POST | `/api/sessions/{id}/interrupt` | -> `{ok}` stops the current turn, session stays |
| POST | `/api/sessions/{id}/stop` | -> `{ok}` ends the process, conversation is kept |
| POST | `/api/sessions/{id}/model` | `{model}` -> `{ok}` |
| POST | `/api/sessions/{id}/mode` | `{permission_mode}` -> `{ok}` |
| POST | `/api/sessions/{id}/resume` | `{fork?: bool}` -> `Session`. For ended sessions and terminal takeover. `agent_error` with message when the terminal still holds the session and `fork` is false |
| DELETE | `/api/sessions/{id}` | Removes it from the platform only -> `{ok}` |
| GET | `/api/devices/{id}/history?project_path=&limit=50` | conversations on that computer -> `[{session_id, title, cwd, last_modified, live: bool}]` |
| POST | `/api/devices/{id}/history/open` | `{session_id, project_path, fork?: bool}` -> `Session` (past messages imported as events). If a terminal holds the conversation and `fork` is false, it is followed read-only (`source: "terminal"`) |

- `Image = {media_type: "image/png"|"image/jpeg"|"image/webp"|"image/gif", data: base64}`; max 4 per message, 5 MB each before base64.
- `permission_mode`: `default | acceptEdits | plan`. `bypassPermissions` is refused by server and agent.
- `Session = {id, device_id, device_name, project_path, project_name, title, source, state, model, permission_mode, created_at, last_activity_at, last_seq, preview, pending_count, cost_usd}`

`Event = {session_id, seq, at, type, data}`

| type | data |
|---|---|
| `user_message` | `{text, image_count, origin: "app"\|"terminal"\|"history"}` |
| `assistant_text` | `{message_id, text}` markdown |
| `thinking` | `{message_id, text}` |
| `tool_use` | `{tool_use_id, name, input, parent_tool_use_id \| null}` |
| `tool_result` | `{tool_use_id, text, is_error, truncated}` |
| `permission_request` | `{request_id, kind: "permission"\|"question"\|"plan", tool_name, input, title, description, can_always}`. For `question`, `input.questions = [{question, header, options: [{label, description}], multiSelect}]`. For `plan`, `input.plan` may hold markdown |
| `permission_resolved` | `{request_id, behavior, always, by: "app"\|"interrupt"\|"timeout"\|"agent"}` |
| `turn_end` | `{subtype, is_error, duration_ms, cost_usd, result}` |
| `notice` | `{level: "info"\|"warning"\|"error", text}` |

## 5. Browser WebSocket `/ws/app`

Cookie authenticated, `Origin` checked. Server closes with 4401 when the login ends, and with 1012 when the login was re-authenticated (the cookie was rotated: reconnect with the new one).

Client -> server: `{type: "subscribe", session_id, after_seq}` (server replays missed events, then live), `{type: "unsubscribe", session_id}`, `{type: "ping"}`.

Server -> client:
- `{type: "ready"}`, `{type: "pong"}`
- `{type: "event", event: Event}` subscribed sessions only
- `{type: "delta", session_id, message_id, kind: "text"|"thinking", text}` ephemeral streaming; superseded by the `assistant_text`/`thinking` event having the same `message_id`
- `{type: "session", session: Session}` any change of any session
- `{type: "session_deleted", session_id}`
- `{type: "device", device: Device}`, `{type: "device_deleted", device_id}`
- `{type: "notification", notification: Notification}`

## 6. Notifications

`Notification = {id, at, kind: "needs_input"|"finished"|"failed"|"device_offline"|"security", title, body, session_id, device_id, read}`

| GET | `/api/notifications?limit=50` | -> `{items: [Notification], unread}` |
|---|---|---|
| POST | `/api/notifications/read` | `{ids: string[] \| "all"}` -> `{ok}` |
| GET | `/api/push/key` | -> `{public_key}` (VAPID, base64url) or `{public_key: null}` when disabled |
| POST | `/api/push/subscriptions` | `{subscription: PushSubscriptionJSON}` -> `{id}` |
| DELETE | `/api/push/subscriptions` | `{endpoint}` -> `{ok}` |
| POST | `/api/push/test` | -> `{ok}` |

Push payload: `{title, body, url, tag}`. It never contains code, commands or prompts, since it goes through the browser vendor.

## 7. Agent WebSocket `/ws/agent`

1. Server: `{type: "challenge", nonce}`
2. Agent: `{type: "auth", device_id, signature, protocol: 1}`; signature = base64 Ed25519 over `prc-agent-v1|<server host>|<device_id>|<nonce>`. The host comes from the agent's own config, so a signature obtained by another server is useless here.
3. Server: `{type: "welcome", acked: {<session_id>: <last seq>}}` or close 4403 (revoked or unknown: the agent stops retrying). A malformed or late handshake is closed with 4400.
4. Agent: `{type: "hello", agent_version, claude_version, platform, projects, models, sessions: [AgentSession]}`

`AgentSession = {id, project_path, title, source, state, model, permission_mode, cost_usd}`

Agent -> server: `{type: "session", session: AgentSession}`, `{type: "event", event: Event}`, `{type: "delta", session_id, message_id, kind, text}`, `{type: "result", id, ok, result? , error?: {code, message}}`, `{type: "projects", projects}`.
Server -> agent: `{type: "ack", session_id, seq}`, `{type: "call", id, method, params}`.

Events are kept in a local SQLite outbox until acked and re-sent in order after reconnecting; the server ignores duplicates by `(session_id, seq)`.

Methods: `session.start {session_id, project_path, prompt, images, model, permission_mode, title}`, `session.message {session_id, text, images}`, `session.respond {session_id, request_id, behavior, always, message, answers}`, `session.interrupt {session_id}`, `session.stop {session_id}`, `session.model {session_id, model}`, `session.mode {session_id, permission_mode}`, `session.resume {session_id, project_path, fork, new_session_id}`, `history.list {project_path, limit}`, `history.open {session_id, project_path, fork, new_session_id}`. Methods returning a session answer `AgentSession`.

Keepalive uses WebSocket ping frames every 20 s in both directions.
