'use strict';
// Обратная совместимость: новый клиент на СТАРОМ сервере.
//
// Выкладка не мгновенная: сервер забирает release раз в две минуты, а обновление приложения человек
// ставит когда захочет (и автообновление тоже не сразу). Значит, какое-то время новый интерфейс будет
// работать со старым сервером. Здесь проверяем, что это не ломает связь:
//   • старый сервер не знает /api/ws-ticket → клиент подключается старым способом (?token=);
//   • новых методов (secret.backup и подобных) там нет → отказ «Неизвестный метод», а не обрыв связи;
//   • после отказа обычные методы продолжают работать;
//   • вход по старому токену работает.
//
// Нужен каталог со старой версией кода: OLD_SERVER_DIR=/tmp/oldrel (git worktree add /tmp/oldrel <коммит>).
// Если каталога нет, проверка честно пропускается — и это видно в выводе.
//
// Запуск: OLD_SERVER_DIR=/tmp/oldrel node scripts/backcompat-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const OLD = process.env.OLD_SERVER_DIR || '/tmp/oldrel';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, total = 0;
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 200)}`); };

(async () => {
  console.log('Новый клиент на старом сервере:');
  if (!fs.existsSync(path.join(OLD, 'server', 'boot.js'))) {
    console.log('  · старой версии нет (' + OLD + ') — проверка пропущена');
    console.log('    подготовить: git worktree add /tmp/oldrel <коммит-до-выкладки>');
    process.exit(0);
  }
  const WS = require(path.join(OLD, 'server', 'vendor', 'ws'));
  const port = 3820 + Math.floor(Math.random() * 60), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-compat-'));
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, KEEP_AWAKE: 'off' };
  for (const k of Object.keys(env)) if (/^(SUPABASE_|S3_|OWNERS|LEAF_ADMINS|TG_|YOOKASSA|NODE_ENV|SITE_URL|MOVED_TO)/.test(k)) delete env[k];
  const srv = spawn(process.execPath, [path.join(OLD, 'server', 'boot.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(250); try { up = (await fetch(base + '/api/health')).ok; } catch (e) { /* ждём */ } }
    if (!up) throw new Error('старый сервер не поднялся');
    const reg = await (await fetch(base + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'compat_' + Date.now().toString(36), password: 'Compat-test-1', name: 'К', agree: true, adult: true }) })).json();
    const tok = reg.token;

    const t = await fetch(base + '/api/ws-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + tok } });
    ck('старый сервер не знает /api/ws-ticket (404) — так и должно быть', t.status === 404, t.status);

    // Ровно логика connect(): тикет не получен → ?token=
    const ticket = null;
    const url = `ws://127.0.0.1:${port}/ws?` + (ticket ? 'ticket=' + ticket : 'token=' + tok);
    const entered = await new Promise(res => {
      const ws = new WS(url);
      ws.on('message', d => { const q = JSON.parse(String(d)); if (q.ev === 'init') { ws.close(); res(true); } });
      ws.on('error', () => res(false));
      setTimeout(() => res(false), 5000);
    });
    ck('новый клиент подключается к старому серверу (откат на ?token=)', entered);

    const flow = await new Promise(res => {
      const ws = new WS(`ws://127.0.0.1:${port}/ws?token=${tok}`);
      ws.on('message', d => {
        const q = JSON.parse(String(d));
        if (q.ev === 'init') return ws.send(JSON.stringify({ id: 1, m: 'secret.backup', p: { chat: 'x', blob: 'v2:a:b' } }));
        if (q.id === 1) { const first = q.e || ''; return ws.send(JSON.stringify({ id: 2, m: 'me.sessions', p: {} })), (flowAfter = first); }
      });
      let flowAfter = '';
      ws.on('message', d => { const q = JSON.parse(String(d)); if (q.id === 2) { ws.close(); res({ first: flowAfter, second: q.e || 'ok' }); } });
      setTimeout(() => res({ first: flowAfter, second: 'молчит' }), 5000);
    });
    ck('новый метод на старом сервере — понятный отказ', /Неизвестный метод/.test(flow.first), flow.first);
    ck('после отказа обычные методы работают', flow.second === 'ok', flow.second);
  } finally {
    srv.kill(); await sleep(300);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* каталог мог остаться — не важно */ }
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Совместимость в порядке: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
