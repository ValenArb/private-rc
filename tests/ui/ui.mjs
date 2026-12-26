// Drives the real app in a real browser. Started by run.sh, which provides ORIGIN, TOKEN, AGENT_PY, WORK and OUT.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { launch, sleep } from './cdp.mjs';

const { ORIGIN: B, TOKEN, AGENT_PY, WORK } = process.env;
let failed = 0;
const b = await launch(9341);
const p = await b.page();
const has = (t) => `document.body.innerText.includes(${JSON.stringify(t)})`;
const step = async (name, f) => {
  try { await f(); console.log('ok  ', name); } catch (e) {
    failed++; console.log('FAIL', name, '::', e.message.split('\n')[0]);
    console.log((await p.ev('document.body.innerText')).slice(0, 900)); await p.shot('fail-' + failed);
    throw e;
  }
};
const child = (...a) => spawn(AGENT_PY, ['-m', 'prc_agent', ...a], { stdio: ['ignore', 'pipe', 'inherit'] });
let agent;
await p.size(1280, 800, false, false);
await p.send('WebAuthn.enable');
await p.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
try {
  await step('enrol with a passkey', async () => {
    await p.go(`${B}/enroll#token=${TOKEN}`); await p.until(has('Elegí una forma'));
    if ((await p.ev('location.href')) !== `${B}/enroll`) throw Error('token left in the address bar');
    await p.click('Crear passkey'); await p.until(has('Passkey creada')); await p.click('Terminar');
    await sleep(800);
    if (await p.ev(has('Ya los guardé'))) { await p.click('Ya los guardé'); await sleep(100); await p.click('Listo'); }
    await p.until(`location.pathname==='/'`);
  });
  await step('log out and in with the passkey', async () => {
    await p.go(`${B}/settings`); await p.click('Salir'); await p.until(`location.pathname==='/login'`);
    await p.click('Entrar con passkey'); await p.until(has('Apariencia'));
  });
  await step('pair a computer', async () => {
    const c = child('pair', '--server', B, '--name', 'Estudio', '--root', WORK);
    let out = ''; c.stdout.on('data', (d) => (out += d));
    const done = new Promise((r) => c.on('exit', r));
    for (let i = 0; i < 80 && !out.includes('Huella'); i++) await sleep(100);
    await p.go(out.match(/http\S+pair\?code=\w+/)[0]); await p.until(has('Coincide'));
    const print = out.match(/Huella:\s+(.+)/)[1].trim();
    if (!(await p.ev('document.body.innerText')).replace(/\s+/g, '').includes(print.replace(/\s+/g, ''))) throw Error('fingerprint differs');
    await p.shot('pair'); await p.click('Coincide'); if ((await done) !== 0) throw Error(out);
    agent = child('run'); await p.go(`${B}/`); await p.until(has('Conectado'), 25000);
  });
  await step('start a session, read the command, approve it', async () => {
    await p.go(`${B}/sessions/new`); await p.until(`!!document.querySelector('.prompt textarea')`);
    const pick = await p.ev(`[...document.querySelectorAll('select')].map(s=>[...s.options].map(o=>o.text))`);
    console.log('     selects:', JSON.stringify(pick).slice(0, 300));
    await p.ev(`(()=>{for(const s of document.querySelectorAll('select')){const o=[...s.options].find(o=>/haiku/i.test(o.text));if(o){Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,o.value);s.dispatchEvent(new Event('change',{bubbles:true}))}}})()`);
    await p.type('.prompt textarea', 'Ejecutá con bash `touch desde-el-celular.txt` y después decime que quedó listo.');
    await p.click('Empezar'); await p.until(`/sessions\\/[0-9a-f-]{36}/.test(location.pathname)`, 25000);
    await p.until(has('Permitir'), 30000); await p.until(has('touch desde-el-celular.txt')); await p.shot('permission');
    if (existsSync(`${WORK}/desde-el-celular.txt`)) throw Error('ran before approval');
    await sleep(600); await p.click('Permitir'); await p.until(has('Turno terminado'), 30000);
    if (!existsSync(`${WORK}/desde-el-celular.txt`)) throw Error('did not run');
  });
  await step('continue on a phone, dark, after a reload', async () => {
    await p.size(390, 844, true, true); await p.go(await p.ev('location.href'), 1500);
    await p.type('.composer textarea', 'Usá Write para crear nota.md con tres ideas cortas.'); await p.click('Enviar');
    await p.until(has('nota.md') + '&&' + has('Permitir'), 30000); await sleep(600); await p.shot('phone-diff');
    await p.click('Permitir'); await p.until(`document.querySelector('.timeline').innerText.split('Turno terminado').length>2`, 30000); await p.shot('phone-done');
  });
  await step('notifications were recorded', async () => { await p.go(`${B}/notifications`); await p.until(has('Claude terminó la tarea')); await p.shot('phone-notifications'); });
  await step('computer goes offline and it shows', async () => { agent.kill(); await p.go(`${B}/`); await p.until(has('Visto'), 15000); });
} catch { /* already reported */ }
agent?.kill();
const logs = [...new Set(p.logs)];
if (logs.length) console.log('browser log:\n' + logs.join('\n'));
await b.close();
process.exit(failed ? 1 : 0);
