'use strict';
// Ответы на сообщения (с цитатой) и треды.
//
// В интерфейсе ответ уже есть, но проверки «а что реально доходит до собеседника» не было. Здесь:
//   • ответ хранит, на какое сообщение он отвечает, — и это видно обоим;
//   • цитата (выделенный кусок текста) доходит как её написал отвечающий;
//   • отвечать можно на сообщение давнего собеседника, а на сообщение из чужого чата — нет;
//   • ответ на несуществующее сообщение не притворяется ответом;
//   • тред: один уровень (тред на тред не открывается), пост с заголовком на форуме.
//
// Запуск: node scripts/reply-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const WS = require('../server/vendor/ws');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, total = 0, LOG = '';
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(extra).slice(0, 200)}`); };
process.on('exit', () => { const e = LOG.split('\n').filter(l => /\[rpc\]/.test(l)); if (e.length) console.error('сервер сообщил:\n' + e.slice(-4).join('\n')); });

(async () => {
  const port = 3400 + Math.floor(Math.random() * 90), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-reply-'));
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, KEEP_AWAKE: 'off' };
  for (const k of Object.keys(env)) if (/^(SUPABASE_|S3_|OWNERS|LEAF_ADMINS|TG_|YOOKASSA|NODE_ENV|SITE_URL|MOVED_TO)/.test(k)) delete env[k];
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'boot.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', d => LOG += d); srv.stderr.on('data', d => LOG += d);
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(250); try { up = (await fetch(base + '/api/health')).ok; } catch (e) { /* ждём */ } }
    if (!up) throw new Error('сервер не поднялся:\n' + LOG.slice(-800));

    const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
    const conn = tok => new Promise((res, rej) => {
      const ws = new WS(`ws://127.0.0.1:${port}/ws?token=${tok}`); let n = 0;
      const w = new Map(), c = { evs: [] };
      ws.on('error', rej);
      ws.on('message', d => {
        const q = JSON.parse(String(d));
        if (q.ev === 'init') { c.me = q.d.me; return res(c); }
        if (q.ev) return c.evs.push(q);
        const x = w.get(q.id); if (x) { w.delete(q.id); q.e !== undefined ? x.no(new Error(q.e)) : x.ok(q.r); }
      });
      c.rpc = (m, p) => new Promise((ok, no) => { const i = ++n; w.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, m, p: p || {} })); });
    });
    const reg = async u => { const r = await post('/api/register', { username: u, password: 'Reply-test-' + u, name: u, agree: true, adult: true }); await sleep(150); return conn(r.token); };
    const hist = async (c, chat) => { const r = await c.rpc('msg.history', { chat, limit: 50 }); return r.msgs || r.items || r.hist || []; };

    console.log('Ответы и треды:');
    const a = await reg('rep_anna'), b = await reg('rep_boris'), c3 = await reg('rep_carl');
    const dm = (await a.rpc('dm.open', { user: b.me.id })).chat.id;
    const dm3 = (await a.rpc('dm.open', { user: c3.me.id })).chat.id;

    const orig = (await a.rpc('msg.send', { chat: dm, text: 'Начало разговора про листья' })).msg;
    let rep;
    try { rep = (await b.rpc('msg.send', { chat: dm, reply: orig.id, quote: 'про листья', text: 'отвечаю' })).msg; }
    catch (e) { rep = await b.rpc('msg.send', { chat: dm, reply: orig.id, text: 'отвечаю' }).then(r => r.msg, () => null); }
    if (!rep) { console.log('  ✗ ответ с цитатой не проходит: сервер требует текст'); process.exit(1); }
    ck('ответ помнит исходное сообщение', rep.reply === orig.id, rep);
    ck('цитата доходит как написана', rep.quote === 'про листья', rep.quote);
    const rq = rep.rq || {};
    ck('в ответе есть имя и кусок исходного текста', !!rq.from && /листь/.test(rq.name + rq.text), rq);

    const atA = (await hist(a, dm)).find(m => m.id === rep.id);
    ck('отвечающий видит свой ответ как ответ', !!atA && atA.reply === orig.id, atA);
    // в чате уже: исходное, ответ, «на пустоту» (проверка ниже) — считаем только наши два
    ck('оба сообщения лежат в истории', (await hist(a, dm)).some(m => m.id === orig.id) && (await hist(a, dm)).some(m => m.id === rep.id));

    const junk = (await a.rpc('msg.send', { chat: dm, text: 'на пустоту', reply: 'msg_нетакого' })).msg;
    ck('ответ на несуществующее не притворяется ответом', !junk.reply, junk);

    // сообщение из чужого чата
    const secret = (await a.rpc('msg.send', { chat: dm3, text: 'это чат с третьим' })).msg;
    const cross = (await b.rpc('msg.send', { chat: dm, text: 'подцеплюсь', reply: secret.id }).then(m => m.msg, e => null));
    if (!cross) console.log('    (ответ на чужое сообщение — отказ или ответ без цитаты)');
    ck('на сообщение из чужого чата ответить нельзя', !cross || !cross.reply, cross && cross.reply);

    // треды
    const root = (await a.rpc('msg.send', { chat: dm, text: 'корень треда' })).msg;
    const child = (await b.rpc('msg.send', { chat: dm, thread: root.id, text: 'в треде' })).msg;
    ck('сообщение в треде привязано к корню', child.thread === root.id, child);
    const bad2 = await b.rpc('msg.send', { chat: dm, thread: child.id, text: 'тред на тред' }).then(() => null, e => e.message);
    ck('тред на тред не открывается', !!bad2, bad2);
    const bad3 = await b.rpc('msg.send', { chat: dm, thread: 'msg_нет', text: 'без корня' }).then(() => null, e => e.message);
    ck('тред на несуществующее не открывается', !!bad3, bad3);
  } finally {
    srv.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Ответы и треды работают: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
