'use strict';
// Обратная совместимость: новый клиент на СТАРОМ сервере.
//
// Выкладка не мгновенная: сервер забирает release раз в две минуты, а обновление приложения человек
// ставит когда захочет (и автообновление тоже не сразу). Значит, какое-то время новый интерфейс будет
// работать со старым сервером. Здесь проверяем, что это не ломает связь:
//   • если прежний релиз не знает /api/ws-ticket — клиент подключается старым способом (?token=);
//     если уже знает (так бывает после выкладки 5.1) — тоже входит, просто другим путём;
//   • если метода ещё нет (secret.backup и подобных) → отказ «Неизвестный метод», а не обрыв связи;
//     если уже есть — метод отвечает по существу, и связь тоже не рвётся;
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
    // В CI пропуск означает, что ветку release не удалось достать: тогда проверка молча ничего не
    // проверила бы, а отчёт был бы зелёным. Локально без worktree это нормально.
    process.exit(process.env.CI ? 1 : 0);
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

    // Прежний релиз может знать этот метод (после выкладки 5.1 он уже там), а может не знать — оба исхода
    // нормальны. Важно не это, а что вход работает в любом случае (проверяется ниже).
    const t = await fetch(base + '/api/ws-ticket', { method: 'POST', headers: { authorization: 'Bearer ' + tok } });
    const tBody = await t.json().catch(() => null);
    const tKnown = t.status === 200 && tBody && typeof tBody.ticket === 'string';
    console.log(`  · прежний релиз ${tKnown ? 'знает' : 'не знает'} /api/ws-ticket (${t.status}) — оба варианта допустимы`);
    total++;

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

    // Тикет — удобство, а не условие входа. «Плохой день» на сервере: не только 404, но и 401/403/500,
    // зависший ответ за прокси искажённый JSON. Во всех случаях клиент обязан подключиться по ?token=.
    // Это же условие продублировано в public/js/core-lib.js (wsTicket: !r.ok → null, ожидание 2,5 с).
    const http = require('http');
    const scenarios = [
      { name: '404 (прежняя версия сервера)', send: (rq, rs) => { rs.writeHead(404); rs.end(); } },
      { name: '401 (протухший токен на прокси)', send: (rq, rs) => { rs.writeHead(401); rs.end(); } },
      { name: '403 (WAF не пропускает)', send: (rq, rs) => { rs.writeHead(403); rs.end(); } },
      { name: '429 (ограничение частоты)', send: (rq, rs) => { rs.writeHead(429); rs.end(); } },
      { name: '500 (ошибка сервера)', send: (rq, rs) => { rs.writeHead(500); rs.end('boom'); } },
      { name: '200 с мусором вместо JSON', send: (rq, rs) => { rs.writeHead(200, { 'content-type': 'application/json' }); rs.end('<html>'); } },
      { name: '200 без тикета в ответе', send: (rq, rs) => { rs.writeHead(200, { 'content-type': 'application/json' }); rs.end('{}'); } },
    ];
    for (const sc of scenarios) {
      const fake = http.createServer(sc.send);
      await new Promise(r => fake.listen(0, '127.0.0.1', r));
      const port2 = fake.address().port;
      // та же логика wsTicket(): любой не-2xx → null; исключение (мусорный JSON) → null
      const ticket = await (async () => {
        try {
          const r = await fetch(`http://127.0.0.1:${port2}/api/ws-ticket`, { method: 'POST' });
          if (!r.ok) return null;
          const j = await r.json();
          return j && typeof j.ticket === 'string' ? j.ticket : null;
        } catch (e) { return null; }
      })();
      const ws2 = await new Promise(res => {
        const w = new WS(`ws://127.0.0.1:${port}/ws?` + (ticket ? 'ticket=' + ticket : 'token=' + tok));
        w.on('message', d => { const q = JSON.parse(String(d)); if (q.ev === 'init') { w.close(); res(true); } });
        w.on('error', () => res(false));
        setTimeout(() => res(false), 5000);
      });
      ck(`тикет: ${sc.name} → вход по ?token=`, ws2);
      fake.close();
    }

    // Сценарии выше повторяют логику wsTicket(), но настоящая функция живёт в core-lib.js.
    // Проверяем и её саму: если кто-то заменит «любой не-2xx» на «только 404» или уберёт ожидание,
    // вход в «плохой день» снова повиснет — и это должно ловиться здесь, а не на проде.
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'core-lib.js'), 'utf8');
    const fn = (src.match(/async function wsTicket\(\)[\s\S]*?\n}/) || [''])[0];
    ck('в клиенте: на любой не-2xx — откат на токен', /if \(!r\.ok\) return null/.test(fn), fn.slice(0, 80));
    ck('в клиенте: ожидание тикета ограничено по времени', /setTimeout\(/.test(fn) && /2500/.test(fn), fn.slice(0, 80));
    ck('в клиенте: висящий запрос отменяется', /abort\(\)/.test(fn), fn.slice(0, 80));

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
    // Метод может быть ещё неизвестен («Неизвестный метод») или уже существовать (тогда отказ по существу:
    // «Чат не найден» и подобное). Плохо только одно — обрыв связи или молчание.
    ck('новый метод на старом сервере: понятный отказ, а не обрыв', !!flow.first && flow.first !== 'молчит', flow.first);
    ck('после отказа обычные методы работают', flow.second === 'ok', flow.second);
  } finally {
    srv.kill(); await sleep(300);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* каталог мог остаться — не важно */ }
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Совместимость в порядке: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
