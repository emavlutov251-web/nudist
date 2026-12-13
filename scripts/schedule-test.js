'use strict';
// Отложенные сообщения: проверка от отправки до доставки.
//
// Механика была, но жила без проверки до конца: тикер (server/index.js) забирает сообщение из очереди
// и кладёт в чат. Здесь проверяем именно это, а не только «в очередь попало»:
//   • отправка «на будущее» не появляется в чате сразу, но видна в «моих отложенных»;
//   • чужой человек отложенное не видит и отменить не может;
//   • время в прошлом и слишком далёкое будущее не принимаются;
//   • когда срок настал — сообщение приходит в чат ровно один раз и исчезает из очереди;
//   • отменённое не приходит вовсе.
//
// Запуск: node scripts/schedule-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const WS = require('../server/vendor/ws');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, total = 0, LOG = '';
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(extra).slice(0, 200)}`); };
process.on('exit', () => { const e = LOG.split('\n').filter(l => /\[rpc\]|\[sched\]/.test(l)); if (e.length) console.error('сервер сообщил:\n' + e.slice(-5).join('\n')); });

(async () => {
  const port = 3200 + Math.floor(Math.random() * 90), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-sched-'));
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
      const w = new Map(), c = { evs: [], tok };
      ws.on('error', rej);
      ws.on('message', d => {
        const q = JSON.parse(String(d));
        if (q.ev === 'init') { c.me = q.d.me; return res(c); }
        if (q.ev) return c.evs.push(q);
        const x = w.get(q.id); if (x) { w.delete(q.id); q.e !== undefined ? x.no(new Error(q.e)) : x.ok(q.r); }
      });
      c.rpc = (m, p) => new Promise((ok, no) => { const i = ++n; w.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, m, p: p || {} })); });
      c.close = () => ws.close();
    });
    const reg = async u => { const r = await post('/api/register', { username: u, password: 'Sched-test-' + u, name: u, agree: true, adult: true }); await sleep(150); return conn(r.token); };
    const msgs = async (c, chat) => { const r = await c.rpc('msg.history', { chat, limit: 50 }); return r.msgs || r.items || r.hist || []; };

    console.log('Отложенные сообщения:');
    const a = await reg('sch_anna'), b = await reg('sch_boris'), c3 = await reg('sch_carl');
    const dm = (await a.rpc('dm.open', { user: b.me.id })).chat.id;

    // 1. отправка в будущее — в чате пусто, в очереди есть
    const soon = Date.now() + 6000;
    const r = await a.rpc('msg.send', { chat: dm, text: 'придёт по расписанию', at: soon });
    ck('отложенная отправка принимается с номером', !!(r.scheduled && r.scheduled.id), r);
    const now1 = await msgs(b, dm);
    ck('в чате сразу ничего нет', !now1.some(m => m.text === 'придёт по расписанию'), now1.map(m => m.text));
    const mine = await a.rpc('msg.scheduled', { chat: dm });
    ck('в «моих отложенных» это сообщение есть', mine.some(x => x.id === r.scheduled.id), mine);
    const other = await b.rpc('msg.scheduled', {});
    ck('чужой человек отложенное не видит', !other.some(x => x.id === r.scheduled.id), other);

    // 2. отменять чужое нельзя
    await c3.rpc('msg.unschedule', { id: r.scheduled.id }).catch(() => null);
    ck('чужое отложенное не отменяется', (await a.rpc('msg.scheduled', {})).some(x => x.id === r.scheduled.id));

    // 3. границы времени
    const past = await a.rpc('msg.send', { chat: dm, text: 'вчера', at: Date.now() - 60000 }).then(() => null, e => e.message);
    ck('время в прошлом не принимается', !!past, past);
    const far = await a.rpc('msg.send', { chat: dm, text: 'через год', at: Date.now() + 400 * 864e5 }).then(() => null, e => e.message);
    ck('слишком далёкое будущее не принимается', !!far, far);

    // 4. отмена своим человеком
    const r2 = (await a.rpc('msg.send', { chat: dm, text: 'это отменят', at: Date.now() + 6000 })).scheduled;
    await a.rpc('msg.unschedule', { id: r2.id });
    ck('своё отложенное отменяется', !(await a.rpc('msg.scheduled', {})).some(x => x.id === r2.id));

    // 5. срок настал — тикер доставляет (до 12 с ожидания: тикер ходит раз в секунду)
    let got = null;
    for (let i = 0; i < 24 && !got; i++) { await sleep(500); got = (await msgs(b, dm)).find(m => m.text === 'придёт по расписанию'); }
    ck('в срок сообщение приходит в чат', !!got, (await msgs(b, dm)).map(m => m.text));
    ck('и приходит ровно один раз', (await msgs(b, dm)).filter(m => m.text === 'придёт по расписанию').length === 1);
    ck('из очереди оно ушло', !(await a.rpc('msg.scheduled', {})).some(x => x.id === r.scheduled.id));
    await sleep(2000);
    ck('повторно не приходит', (await msgs(b, dm)).filter(m => m.text === 'придёт по расписанию').length === 1);
    ck('отменённое так и не пришло', !(await msgs(b, dm)).some(m => m.text === 'это отменят'));
  } finally {
    srv.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Отложенные работают: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
