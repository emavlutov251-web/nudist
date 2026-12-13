'use strict';
// Проверка защиты WebSocket-рукопожатия (server/ws-ticket.js):
//   • одноразовый тикет пускает один раз и только на 30 секунд;
//   • чужой сайт (чужой Origin) не может открыть сокет по чужому токену — это CSWSH;
//   • старый способ ?token= живёт для телефонов (они Origin не присылают);
//   • тикет не выдаётся без входа.
// Запуск: node scripts/ws-security-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const WS = require('../server/vendor/ws');

const PORT = 3700 + Math.floor(Math.random() * 90), DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-wssec-'));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0;
const ck = (name, ok, extra) => { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + (extra === undefined ? '' : String(extra).slice(0, 200))}`); };

/** Открыть сокет и сказать, пустили ли (по первому сообщению init). */
const open = (q, origin) => new Promise(resolve => {
  const ws = new WS(`ws://127.0.0.1:${PORT}/ws${q}`, origin ? { headers: { origin } } : undefined);
  let done = false;
  const finish = v => { if (!done) { done = true; resolve(v); try { ws.close(); } catch (e) { /* уже */ } } };
  ws.on('message', d => { try { const m = JSON.parse(String(d)); if (m.ev === 'init') finish({ ok: true }); if (m.ev === 'session.killed') finish({ ok: false, why: m.d && m.d.reason }); } catch (e) { /* не наш кадр */ } });
  ws.on('unexpected-response', (req, res) => finish({ ok: false, why: 'HTTP ' + res.statusCode }));
  ws.on('error', e => finish({ ok: false, why: e.message }));
  ws.on('close', () => finish({ ok: false, why: 'закрыт' }));
  setTimeout(() => finish({ ok: false, why: 'молчит' }), 4000);
});

(async () => {
  const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: DIR, KEEP_AWAKE: 'off' };
  for (const k of Object.keys(env)) if (/^(SUPABASE_|S3_|OWNERS|TG_BOT|YOOKASSA)/.test(k)) delete env[k];
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'boot.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(250); try { up = (await fetch(BASE + '/api/health')).ok; } catch (e) { /* ждём */ } }
    if (!up) throw new Error('сервер не поднялся:\n' + log.slice(-800));

    console.log('Защита рукопожатия WebSocket:');
    const reg = await (await fetch(BASE + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ws_' + Date.now().toString(36), password: 'Leaf-wssec-12345', name: 'ws', agree: true, adult: true }) })).json();
    const token = reg.token;

    const r1 = await (await fetch(BASE + '/api/ws-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + token } })).json();
    ck('тикет выдаётся по заголовку Authorization', typeof r1.ticket === 'string' && r1.ticket.length >= 20, r1);
    ck('у тикета есть срок жизни', r1.ttl > 0 && r1.ttl <= 60000, r1.ttl);
    ck('по тикету пускают', (await open('?ticket=' + r1.ticket)).ok);
    ck('тот же тикет второй раз не работает', !(await open('?ticket=' + r1.ticket)).ok);
    ck('мусорный тикет не пускает', !(await open('?ticket=' + 'x'.repeat(43))).ok);

    ck('без входа тикет не выдаётся', (await fetch(BASE + '/api/ws-ticket', { method: 'POST' })).status === 401);
    ck('с чужим токеном тикет не выдаётся', (await fetch(BASE + '/api/ws-ticket', { method: 'POST', headers: { authorization: 'Bearer foreign-token-123' } })).status === 401);

    ck('телефон (без Origin) по токену подключается — старые сборки живут', (await open('?token=' + token)).ok);
    ck('свой Origin по токену — можно', (await open('?token=' + token, BASE)).ok);
    const evil = await open('?token=' + token, 'https://evil.example');
    ck('ЧУЖОЙ сайт по токену не подключается (защита от перехвата сеанса)', !evil.ok, evil.why);
    ck('чужой сайт и по тикету не пройдёт', !(await (async () => {
      const t = (await (await fetch(BASE + '/api/ws-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + token } })).json()).ticket;
      return open('?ticket=' + t, 'https://evil.example');
    })()).ok);
  } finally { srv.kill(); await sleep(200); fs.rmSync(DIR, { recursive: true, force: true }); }
  console.log(bad ? `ПРОВАЛОВ: ${bad}` : 'Рукопожатие закрыто: всё как задумано.');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
