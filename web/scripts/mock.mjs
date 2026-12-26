#!/usr/bin/env node
/**
 * Fake backend for working on the web app: npm run build && node scripts/mock.mjs
 * Serves dist/ with the production CSP plus /api and /ws/app with sample data. Never use it for real.
 *   PORT=8080 (default)  MOCK_LOGIN=1 starts logged out  MOCK_EMPTY=1 starts without devices
 * Any password works except "mal". The first sensitive action asks to confirm identity.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const PORT = Number(process.env.PORT ?? 8080);
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

let authenticated = !process.env.MOCK_LOGIN;
let fresh = false;
const user = { id: 'u1', username: 'dueño', has_totp: true, has_password: true, passkey_count: 2 };
const models = [{ id: 'model-a', label: 'Modelo principal' }, { id: 'model-b', label: 'Modelo rápido' }];
const root = '/home/demo/proyectos/turnero';
let devices = process.env.MOCK_EMPTY ? [] : [
  { id: 'd1', name: 'Estudio', platform: 'linux', online: true, last_seen_at: ago(0), created_at: ago(90000), agent_version: '0.1.0', claude_version: '2.1.0', fingerprint: '3F9A-71C2-B80E-45D6-9A1F-C37B-02E8-6D54', projects: [{ path: root, name: 'turnero' }, { path: '/home/demo/proyectos/web-estudio', name: 'web-estudio' }], models },
  { id: 'd2', name: 'Notebook', platform: 'darwin', online: false, last_seen_at: ago(190), created_at: ago(40000), agent_version: '0.1.0', claude_version: '2.1.0', fingerprint: '8812-AA0C-11F0-7B3D-E5C9-4410-9F2A-BB71', projects: [{ path: '/Users/demo/inventario', name: 'inventario' }], models },
];

const session = (id, title, state, extra = {}) => ({ id, device_id: 'd1', device_name: 'Estudio', project_path: root, project_name: 'turnero', title, source: 'managed', state, model: 'model-a', permission_mode: 'default', created_at: ago(300), last_activity_at: ago(3), last_seq: 0, preview: '', pending_count: 0, cost_usd: 0.42, ...extra });
const events = new Map();
function add(id, type, data, minutes = 0) {
  const list = events.get(id) ?? events.set(id, []).get(id);
  const event = { session_id: id, seq: list.length + 1, at: ago(minutes), type, data };
  list.push(event);
  return event;
}
let callId = 0;
function tool(id, name, input, text, { error = false, parent = null, minutes = 8, truncated = false } = {}) {
  const tool_use_id = `t${++callId}`;
  add(id, 'tool_use', { tool_use_id, name, input, parent_tool_use_id: parent }, minutes);
  if (text !== null) add(id, 'tool_result', { tool_use_id, text, is_error: error, truncated }, minutes);
  return tool_use_id;
}
const ask = (id, kind, tool_name, input, more = {}) => add(id, 'permission_request', { request_id: randomUUID(), kind, tool_name, input, title: null, description: null, can_always: false, ...more });

const long = Array.from({ length: 230 }, (_, i) => `Mensaje viejo número ${i + 1}`);
for (const text of long) add('chat', 'notice', { level: 'info', text }, 200);
add('chat', 'user_message', { text: 'Los turnos cancelados siguen ocupando el horario. ¿Lo podés arreglar y dejar un test?', image_count: 1, origin: 'app' }, 12);
add('chat', 'thinking', { message_id: 'm0', text: 'La consulta de horarios libres probablemente **no filtra por estado**. Reviso el repositorio antes de tocar nada.' }, 12);
add('chat', 'assistant_text', { message_id: 'm1', text: 'Busco dónde se calculan los horarios libres.' }, 12);
tool('chat', 'Grep', { pattern: 'horariosLibres', path: 'src', output_mode: 'files_with_matches' }, 'src/turnos/agenda.ts\nsrc/turnos/agenda.test.ts');
tool('chat', 'Read', { file_path: `${root}/src/turnos/agenda.ts`, limit: 80 }, '1\texport function horariosLibres(turnos: Turno[]) {\n2\t  const ocupados = turnos.map((t) => t.hora);');
const sub = tool('chat', 'Task', { description: 'Revisar otros usos del estado', subagent_type: 'Explore', prompt: 'Buscá todos los lugares que leen `turno.estado`.' }, null);
tool('chat', 'Glob', { pattern: 'src/**/*.ts' }, 'src/turnos/agenda.ts\nsrc/avisos/correo.ts', { parent: sub });
tool('chat', 'Grep', { pattern: 'estado ===' }, 'src/avisos/correo.ts:14', { parent: sub });
add('chat', 'tool_result', { tool_use_id: sub, text: 'Solo el módulo de avisos lo usa, y ya filtra bien.', is_error: false, truncated: false }, 9);
tool('chat', 'TodoWrite', { todos: [{ content: 'Filtrar turnos cancelados', status: 'completed', activeForm: '' }, { content: 'Agregar el test', status: 'in_progress', activeForm: '' }, { content: 'Correr la suite completa', status: 'pending', activeForm: '' }] }, 'ok');
tool('chat', 'Edit', { file_path: `${root}/src/turnos/agenda.ts`, old_string: '  const ocupados = turnos.map((t) => t.hora);\n  return HORARIOS.filter((h) => !ocupados.includes(h));', new_string: "  const ocupados = new Set(\n    turnos.filter((t) => t.estado !== 'cancelado').map((t) => t.hora),\n  );\n  return HORARIOS.filter((h) => !ocupados.has(h));" }, 'Archivo actualizado');
add('chat', 'permission_request', { request_id: 'old', kind: 'permission', tool_name: 'Bash', input: { command: 'npm test -- agenda' }, title: null, description: null, can_always: true }, 7);
add('chat', 'permission_resolved', { request_id: 'old', behavior: 'allow', always: false, by: 'app' }, 7);
tool('chat', 'Bash', { command: 'npm test -- agenda', description: 'Corre los tests de la agenda' }, '\u001b[31mFAIL\u001b[0m agenda.test.ts\n  esperaba "10:00" en la lista', { error: true, truncated: true });
tool('chat', 'mcp__calendario__listar', { desde: '2026-01-01' }, '[]');
add('chat', 'assistant_text', { message_id: 'm2', text: 'El cambio quedó hecho. El problema era que `horariosLibres` contaba **todos** los turnos:\n\n| Estado | Antes | Ahora |\n|---|---|---|\n| confirmado | ocupa | ocupa |\n| cancelado | ocupa | libera |\n\n```ts\nturnos.filter((t) => t.estado !== \'cancelado\')\n```\n\nVer la [guía de estados](https://example.com/estados). ![captura](https://example.com/x.png)' }, 6);
add('chat', 'turn_end', { subtype: 'success', is_error: false, duration_ms: 74000, cost_usd: 0.18, result: '' }, 6);

const intro = (id, text) => add(id, 'user_message', { text, image_count: 0, origin: 'app' }, 5);
intro('perm', 'Limpiá la compilación y volvé a generar todo.');
ask('perm', 'permission', 'Bash', { command: 'rm -rf dist node_modules/.cache \\\n  && npm ci \\\n  && npm run build -- --mode production', description: 'Limpia y vuelve a compilar', timeout: 600000 }, { can_always: true });
ask('perm', 'permission', 'Edit', { file_path: `${root}/package.json`, old_string: '  "version": "1.3.0",\n  "private": true,', new_string: '  "version": "1.4.0",\n  "private": true,\n  "sideEffects": false,' }, { can_always: true });
intro('question', 'Agregá recordatorios de turnos.');
ask('question', 'question', 'AskUserQuestion', { questions: [{ question: '¿Con cuánta anticipación aviso?', header: 'Anticipación', multiSelect: false, options: [{ label: '24 horas', description: 'Un solo aviso el día anterior' }, { label: '2 horas', description: 'Un solo aviso el mismo día' }] }, { question: '¿Por qué medios?', header: 'Medios', multiSelect: true, options: [{ label: 'Correo', description: 'Ya está configurado' }, { label: 'SMS', description: 'Necesita un proveedor' }] }] });
intro('plan', 'Pensá cómo separar pacientes y profesionales.');
ask('plan', 'plan', 'ExitPlanMode', { plan: '## Separar pacientes y profesionales\n\n1. Crear la tabla `profesionales` y migrar los datos.\n2. Cambiar `turnos.persona_id` por dos claves.\n3. Actualizar los formularios.\n\n**Riesgo:** la migración bloquea `turnos` unos segundos.' });
add('terminal', 'user_message', { text: 'Actualizá las dependencias menores', image_count: 0, origin: 'terminal' }, 20);
add('terminal', 'assistant_text', { message_id: 'x1', text: 'Hay 6 actualizaciones menores. Arranco por las de desarrollo.' }, 19);
add('ended', 'user_message', { text: '¿Qué hace el módulo de avisos?', image_count: 0, origin: 'history' }, 900);
add('ended', 'assistant_text', { message_id: 'y1', text: 'Manda los correos de confirmación y cancelación.' }, 900);
add('failed', 'user_message', { text: 'Generá el informe mensual', image_count: 0, origin: 'app' }, 1500);
add('failed', 'notice', { level: 'warning', text: 'El contexto está casi lleno.' }, 1500);
add('failed', 'turn_end', { subtype: 'error_during_execution', is_error: true, duration_ms: 9000, cost_usd: 0.02, result: 'Se cortó la conexión con el modelo.' }, 1500);

let sessions = process.env.MOCK_EMPTY ? [] : [
  session('perm', 'Recompilar el proyecto', 'waiting', { pending_count: 2, preview: 'Quiere ejecutar un comando' }),
  session('question', 'Recordatorios de turnos', 'waiting', { pending_count: 1, last_activity_at: ago(4), preview: 'Tiene dos preguntas' }),
  session('plan', 'Separar pacientes y profesionales', 'waiting', { pending_count: 1, permission_mode: 'plan', last_activity_at: ago(5), preview: 'Propuso un plan' }),
  session('chat', 'Turnos cancelados que ocupan horario', 'idle', { last_activity_at: ago(6), preview: 'El cambio quedó hecho.' }),
  session('terminal', 'Dependencias menores', 'running', { source: 'terminal', project_name: 'web-estudio', last_activity_at: ago(19), preview: 'Hay 6 actualizaciones menores.' }),
  session('offline', 'Ajustes del inventario', 'offline', { device_id: 'd2', device_name: 'Notebook', project_name: 'inventario', last_activity_at: ago(190), preview: 'Quedó a mitad de camino' }),
  session('ended', 'Consulta sobre avisos', 'ended', { last_activity_at: ago(900), preview: 'Manda los correos de confirmación.' }),
  session('failed', 'Informe mensual', 'error', { last_activity_at: ago(1500), preview: 'Se cortó la conexión.' }),
];
events.set('offline', []);
let notifications = process.env.MOCK_EMPTY ? [] : [
  { id: 'n1', at: ago(3), kind: 'needs_input', title: 'Una sesión te necesita', body: 'Recompilar el proyecto espera tu permiso.', session_id: 'perm', device_id: 'd1', read: false },
  { id: 'n2', at: ago(6), kind: 'finished', title: 'Sesión lista', body: 'Turnos cancelados que ocupan horario.', session_id: 'chat', device_id: 'd1', read: false },
  { id: 'n3', at: ago(190), kind: 'device_offline', title: 'Equipo desconectado', body: 'Notebook dejó de responder.', session_id: null, device_id: 'd2', read: true },
  { id: 'n4', at: ago(1500), kind: 'failed', title: 'Una sesión falló', body: 'Informe mensual terminó con error.', session_id: 'failed', device_id: 'd1', read: true },
  { id: 'n5', at: ago(3000), kind: 'security', title: 'Ingreso nuevo', body: 'Entraron con una passkey desde Firefox en Linux.', session_id: null, device_id: null, read: true },
];
let passkeys = [{ id: 'p1', name: 'iPhone', created_at: ago(90000), last_used_at: ago(60) }, { id: 'p2', name: 'Chrome en Linux', created_at: ago(50000), last_used_at: null }];
let logins = [{ id: 'l1', current: true, created_at: ago(3000), last_seen_at: ago(0), ip: '192.0.2.10', user_agent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Safari/537.36' }, { id: 'l2', current: false, created_at: ago(9000), last_seen_at: ago(60), ip: '198.51.100.7', user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1' }];
const codes = () => Array.from({ length: 10 }, () => randomUUID().slice(0, 13).replace(/^(.{4})(.{4}).(.{4})$/, '$1-$2-$3'));

/* WebSocket: just enough for small text frames. */
const sockets = new Map();
function frame(text) {
  const data = Buffer.from(text);
  const head = data.length < 126 ? Buffer.from([0x81, data.length]) : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(data.length), 2); return b; })();
  return Buffer.concat([head, data]);
}
const sendTo = (socket, message) => socket.writable && socket.write(frame(JSON.stringify(message)));
const broadcast = (message, id) => { for (const [socket, subs] of sockets) if (!id || subs.has(id)) sendTo(socket, message); };
function emit(id, type, data) { broadcast({ type: 'event', event: add(id, type, data) }, id); }
function update(id, patch) {
  const index = sessions.findIndex((item) => item.id === id);
  if (index < 0) return;
  sessions[index] = { ...sessions[index], last_activity_at: ago(0), ...patch };
  broadcast({ type: 'session', session: sessions[index] });
}
const pendingOf = (id) => {
  const list = events.get(id) ?? [];
  const done = new Set(list.filter((e) => e.type === 'permission_resolved').map((e) => e.data.request_id));
  return list.filter((e) => e.type === 'permission_request' && !done.has(e.data.request_id));
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function turn(id, text, images) {
  emit(id, 'user_message', { text, image_count: images?.length ?? 0, origin: 'app' });
  update(id, { state: 'running', preview: text });
  const message_id = randomUUID();
  const answer = 'Dale, lo reviso. Esto es una **respuesta de prueba** que llega de a poco para probar el streaming.';
  for (const word of answer.split(/(?<= )/)) { await wait(60); broadcast({ type: 'delta', session_id: id, message_id, kind: 'text', text: word }, id); }
  emit(id, 'assistant_text', { message_id, text: answer });
  emit(id, 'turn_end', { subtype: 'success', is_error: false, duration_ms: 2100, cost_usd: 0.01, result: answer });
  update(id, { state: 'idle', preview: answer });
}

class Failure extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const reauth = () => { if (!fresh) throw new Failure(403, 'reauth_required', 'Confirmá tu identidad'); };
const one = (list, id) => list.find((item) => item.id === id) ?? (() => { throw new Failure(404, 'not_found', 'No existe'); })();
const challenge = () => Buffer.from(randomUUID()).toString('base64url');
const creation = () => ({ challenge_id: randomUUID(), options: { challenge: challenge(), rp: { id: 'localhost', name: 'Private RC' }, user: { id: 'dTE', name: user.username, displayName: user.username }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' } } });
const login = () => { authenticated = true; fresh = true; return { ok: true, csrf: 'mock' }; };

async function handle(method, path, query, body) {
  const route = `${method} ${path}`;
  const [, , area, id, action, extra] = path.split('/');
  if (route === 'GET /api/auth/state') return { authenticated, csrf: authenticated ? 'mock' : '', user: authenticated ? user : null, reauth_fresh: fresh };
  if (route === 'POST /api/auth/passkey/login/options') return { challenge_id: randomUUID(), options: { challenge: challenge(), rpId: 'localhost', userVerification: 'required' } };
  if (route === 'POST /api/auth/passkey/login/verify') return login();
  if (route === 'POST /api/auth/password/login') { if (body.password === 'mal') throw new Failure(401, 'invalid_credentials', 'Usuario, contraseña o código incorrectos.'); return login(); }
  if (route === 'POST /api/auth/enroll/start') { if (body.token === 'vencido') throw new Failure(400, 'invalid_token', 'El enlace de alta venció o ya se usó.'); return { username: user.username, passkey: creation(), totp: { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/PrivateRC:demo?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=PrivateRC' } }; }
  if (route === 'POST /api/auth/enroll/finish') return { ...login(), recovery_codes: codes() };
  if (!authenticated) throw new Failure(401, 'unauthenticated', 'Hay que entrar');
  if (route === 'POST /api/auth/logout') { authenticated = false; fresh = false; return { ok: true }; }
  if (area === 'devices') {
    if (!id) return devices;
    const device = one(devices, id);
    if (method === 'PATCH') { device.name = body.name; broadcast({ type: 'device', device }); return device; }
    if (method === 'DELETE') { reauth(); devices = devices.filter((item) => item !== device); broadcast({ type: 'device_deleted', device_id: id }); return { ok: true }; }
    if (action === 'history' && !extra) { await wait(300); return [{ session_id: 'h1', title: 'Migrar la base a la versión nueva', cwd: query.get('project_path'), last_modified: ago(1400), live: false }, { session_id: 'h2', title: 'Pantalla de profesionales', cwd: `${query.get('project_path')}/panel`, last_modified: ago(30), live: true }]; }
    if (action === 'history') { const next = session(randomUUID(), body.fork ? 'Copia de la conversación' : 'Migrar la base a la versión nueva', 'idle'); events.set(next.id, []); add(next.id, 'user_message', { text: 'Migrá la base', image_count: 0, origin: 'history' }, 1400); sessions.unshift(next); return next; }
  }
  if (area === 'pairing') {
    if (id !== 'ABCD2345') throw new Failure(404, 'not_found', 'Ese código no existe o venció.');
    if (!action) return { name: 'Servidor de casa', platform: 'linux', fingerprint: 'C04E-19AB-77F2-3D60-E8B5-2A9C-F1D3-608E', expires_at: ago(-9) };
    if (action === 'reject') return { ok: true };
    reauth();
    const device = { ...devices[0], id: randomUUID(), name: 'Servidor de casa', online: true };
    devices.push(device);
    return device;
  }
  if (area === 'sessions') {
    if (!id && method === 'GET') return sessions;
    if (!id) { const next = session(randomUUID(), body.title ?? body.prompt.slice(0, 60), 'starting', { device_id: body.device_id, project_path: body.project_path, permission_mode: body.permission_mode, model: body.model ?? null, created_at: ago(0), last_activity_at: ago(0) }); events.set(next.id, []); sessions.unshift(next); setTimeout(() => void turn(next.id, body.prompt, body.images), 800); return next; }
    const item = one(sessions, id);
    const list = events.get(id);
    if (!action && method === 'GET') return { ...item, last_seq: list.length, pending: pendingOf(id) };
    if (!action) { sessions = sessions.filter((other) => other !== item); broadcast({ type: 'session_deleted', session_id: id }); return { ok: true }; }
    if (action === 'events') {
      const limit = Number(query.get('limit') ?? 200);
      if (query.has('after')) { const all = list.filter((e) => e.seq > Number(query.get('after'))); return { events: all.slice(0, limit), has_more: all.length > limit }; }
      const all = query.has('before') ? list.filter((e) => e.seq < Number(query.get('before'))) : list;
      return { events: all.slice(-limit), has_more: all.length > limit };
    }
    if (item.state === 'offline') throw new Failure(409, 'device_offline', 'device offline');
    if (action === 'message') { if (body.text === 'fallar') throw new Failure(502, 'agent_error', 'La sesión no aceptó el mensaje.'); void turn(id, body.text, body.images); }
    if (action === 'respond') { if (!pendingOf(id).some((e) => e.data.request_id === body.request_id)) throw new Failure(409, 'already_resolved', 'Ese pedido ya se respondió.'); emit(id, 'permission_resolved', { request_id: body.request_id, behavior: body.behavior, always: Boolean(body.always), by: 'app' }); const left = pendingOf(id).length; update(id, { pending_count: left, state: left ? 'waiting' : 'running' }); }
    if (action === 'interrupt') update(id, { state: 'idle' });
    if (action === 'stop') update(id, { state: 'ended' });
    if (action === 'model') update(id, { model: body.model });
    if (action === 'mode') update(id, { permission_mode: body.permission_mode });
    if (action === 'resume') {
      if (item.source === 'terminal' && !body.fork) throw new Failure(502, 'agent_error', 'La terminal todavía tiene abierta esta sesión. Cerrala con /exit y probá de nuevo.');
      if (!body.fork) { update(id, { state: 'idle' }); return one(sessions, id); }
      const next = { ...item, id: randomUUID(), source: 'managed', state: 'idle', title: `${item.title} (copia)` };
      events.set(next.id, list.map((e) => ({ ...e, session_id: next.id })));
      sessions.unshift(next);
      return next;
    }
    return { ok: true };
  }
  if (route === 'GET /api/notifications') return { items: notifications, unread: notifications.filter((n) => !n.read).length };
  if (route === 'POST /api/notifications/read') { notifications = notifications.map((n) => (body.ids === 'all' || body.ids.includes(n.id) ? { ...n, read: true } : n)); return { ok: true }; }
  if (route === 'GET /api/push/key') return { public_key: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM' };
  if (area === 'push') return { ok: true, id: 'push1' };
  if (route === 'GET /api/security/passkeys') return passkeys;
  if (route === 'POST /api/security/passkeys/options') { reauth(); return creation(); }
  if (route === 'POST /api/security/passkeys') { reauth(); const item = { id: randomUUID(), name: body.name, created_at: ago(0), last_used_at: null }; passkeys.push(item); return { id: item.id }; }
  if (area === 'security' && id === 'passkeys') { reauth(); passkeys = passkeys.filter((item) => item.id !== action); return { ok: true }; }
  if (route === 'GET /api/security/logins') return logins;
  if (area === 'security' && id === 'logins') { logins = logins.filter((item) => item.id !== action); return { ok: true }; }
  if (route === 'POST /api/security/recovery-codes') { reauth(); return { recovery_codes: codes() }; }
  if (route === 'GET /api/audit') { const before = Number(query.get('before') ?? 121); return Array.from({ length: 120 }, (_, i) => ({ id: 120 - i, at: ago(i * 47), action: ['login.passkey', 'session.message', 'permission.allow'][i % 3], ip: '192.0.2.10', device_id: i % 3 ? 'd1' : null, session_id: i % 3 ? 'chat' : null, detail: i % 3 === 2 ? { tool: 'Bash' } : null })).filter((entry) => entry.id < before).slice(0, Number(query.get('limit') ?? 50)); }
  throw new Failure(404, 'not_found', `${route} no existe`);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const json = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (url.pathname.startsWith('/api/')) {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      if (request.method !== 'GET' && authenticated && request.headers['x-csrf-token'] !== 'mock') throw new Failure(403, 'csrf_failed', 'CSRF');
      json(200, await handle(request.method, url.pathname, url.searchParams, body));
    } catch (error) {
      json(error.status ?? 500, { error: { code: error.code ?? 'internal', message: error.message } });
    }
    return;
  }
  const file = join(DIST, normalize(url.pathname));
  const headers = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' };
  try {
    if (!extname(file)) throw new Error('route');
    response.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(await readFile(file));
  } catch {
    if (extname(file)) return void response.writeHead(404).end();
    response.writeHead(200, { ...headers, 'Content-Type': TYPES['.html'] }).end(await readFile(join(DIST, 'index.html')).catch(() => 'Falta: npm run build'));
  }
});

server.on('upgrade', (request, socket) => {
  if (request.url !== '/ws/app') return socket.destroy();
  const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  if (!authenticated) return socket.end(Buffer.from([0x88, 2, 4401 >> 8, 4401 & 255]));
  const subs = new Set();
  sockets.set(socket, subs);
  const forget = () => sockets.delete(socket);
  socket.on('close', forget).on('error', forget);
  let buffer = Buffer.alloc(0);
  socket.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= 6) {
      const extended = (buffer[1] & 127) === 126;
      const size = extended ? buffer.readUInt16BE(2) : buffer[1] & 127;
      const start = extended ? 8 : 6;
      if (buffer.length < start + size) return;
      const mask = buffer.subarray(start - 4, start);
      const text = Buffer.from(buffer.subarray(start, start + size)).map((byte, i) => byte ^ mask[i % 4]).toString();
      const opcode = buffer[0] & 15;
      buffer = buffer.subarray(start + size);
      if (opcode === 8) return void socket.end(Buffer.from([0x88, 0]));
      if (opcode !== 1) continue;
      const message = JSON.parse(text);
      if (message.type === 'ping') sendTo(socket, { type: 'pong' });
      if (message.type === 'unsubscribe') subs.delete(message.session_id);
      if (message.type === 'subscribe') {
        subs.add(message.session_id);
        for (const event of events.get(message.session_id) ?? []) if (event.seq > message.after_seq) sendTo(socket, { type: 'event', event });
      }
    }
  });
  sendTo(socket, { type: 'ready' });
});

server.listen(PORT, '127.0.0.1', () => console.log(`Mock: http://localhost:${PORT}`));
