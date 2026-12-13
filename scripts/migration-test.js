'use strict';
// Миграция базы: возьмём базу, записанную прежней версией, поднимем на ней новый код и проверим,
// что ничего не потерялось. Сломанная миграция на живой базе — это потерянные сообщения, поэтому
// проверяем не «запускается», а именно «старое читается, вход работает, новые поля не мешают».
//
// Что проверяем:
//   • старые пользователи входят своим токеном (сеансы прежнего формата продолжают работать);
//   • старая переписка на месте, счётчики не поехали;
//   • секретный чат БЕЗ резервной копии (как на проде) не ломается и по-прежнему принимает шифртекст;
//   • отложенное сообщение из прежней очереди доставляется;
//   • новые поля (bak, токены, сокеты) добавляются, а старые данные не пропадают при пересохранении.
//
// Запуск: node scripts/migration-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const crypto = require('crypto');
const WS = require('../server/vendor/ws');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, total = 0, LOG = '';
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 200)}`); };
process.on('exit', () => { const e = LOG.split('\n').filter(l => /\[rpc\]|\[db\]/.test(l)); if (e.length) console.error('сервер сообщил:\n' + e.slice(-4).join('\n')); });

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

(async () => {
  const port = 3600 + Math.floor(Math.random() * 90), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-migr-'));
  const base = `http://127.0.0.1:${port}`;

  // ───── 1. База «прежней версии»: то, что реально лежит на проде — люди, чаты, сообщения, вход по токену.
  // Формат сеанса — хэш токена (так было и раньше: auth.js хранит db.sessions[sha256(токен)]).
  const tokA = 'tok_mig_' + crypto.randomBytes(12).toString('hex'), tokB = 'tok_mig_' + crypto.randomBytes(12).toString('hex');
  const nowS = Math.floor(Date.now() / 1000);
  const old = {
    users: {
      u_mig_a: { id: 'u_mig_a', username: 'mig_anna', name: 'Анна', pass: sha('Migr-pass-1'), color: 1, created: nowS - 86400 * 30, seen: nowS - 60, stars: 500, chats: ['dm_mig', 'sec_mig'], servers: [], contacts: ['u_mig_b'], blocked: [], privacy: {}, bio: 'старый профиль' },
      u_mig_b: { id: 'u_mig_b', username: 'mig_boris', name: 'Борис', pass: sha('Migr-pass-2'), color: 2, created: nowS - 86400 * 29, seen: nowS - 120, stars: 700, chats: ['dm_mig', 'sec_mig'], servers: [], contacts: ['u_mig_a'], blocked: [], privacy: {}, bio: 'второй' },
    },
    // ПРЕЖНИЙ формат: ключ сеанса — сам токен (до перевода на хэш). На проде может быть именно так,
    // если база не сохранялась после обновления: однократный перевод в auth.js сработает при старте.
    sessions: { [tokA]: { user: 'u_mig_a', at: nowS - 3600, seen: nowS - 60 }, [tokB]: { user: 'u_mig_b', at: nowS - 3600, seen: nowS - 120 } },
    chats: {
      dm_mig: { id: 'dm_mig', type: 'dm', title: '', members: { u_mig_a: { role: 'owner' }, u_mig_b: { role: 'owner' } }, created: nowS - 86400 * 10, count: 0, pinned: [], muted: {}, unread: {} },
      // Секретный чат БЕЗ резервной копии — ровно то состояние, что сейчас на проде.
      sec_mig: { id: 'sec_mig', type: 'secret', title: '', peer: 'u_mig_b', by: 'u_mig_a', members: { u_mig_a: { role: 'owner' }, u_mig_b: { role: 'owner' } }, keys: { u_mig_a: { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' }, u_mig_b: { kty: 'EC', crv: 'P-256', x: 'CCCC', y: 'DDDD' } }, created: nowS - 86400 * 5, count: 0, pinned: [], muted: {}, unread: {} },
    },
    msgs: {
      dm_mig: [
        { id: 'm_old_1', seq: 1, chat: 'dm_mig', from: 'u_mig_a', ts: nowS - 7200, type: 'text', text: 'старое сообщение №1' },
        { id: 'm_old_2', seq: 2, chat: 'dm_mig', from: 'u_mig_b', ts: nowS - 7000, type: 'text', text: 'старое сообщение №2', reply: 'm_old_1' },
      ],
      sec_mig: [{ id: 'm_old_3', seq: 1, chat: 'sec_mig', from: 'u_mig_a', ts: nowS - 6000, type: 'text', enc: { iv: 'AAAA', ct: 'BBBB' } }],
    },
    servers: {}, stories: {}, invites: {}, hooks: {}, reports: [], audit: [], daily: {}, flags: {}, meta: {},
    // Отложенное сообщение из прежней очереди: должно дойти после обновления.
    scheduled: [{ id: 'sch_old_1', chat: 'dm_mig', from: 'u_mig_a', at: nowS - 1, p: { type: 'text', text: 'отложенное из старой версии' } }],
  };
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(old));

  // ───── 2. Поднимаем НОВЫЙ код на этой базе
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, KEEP_AWAKE: 'off' };
  for (const k of Object.keys(env)) if (/^(SUPABASE_|S3_|OWNERS|LEAF_ADMINS|TG_|YOOKASSA|NODE_ENV|SITE_URL|MOVED_TO)/.test(k)) delete env[k];
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'boot.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', d => LOG += d); srv.stderr.on('data', d => LOG += d);
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(250); try { up = (await fetch(base + '/api/health')).ok; } catch (e) { /* ждём */ } }
    if (!up) throw new Error('сервер не поднялся на старой базе:\n' + LOG.slice(-900));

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
      c.rpc = (m, p) => new Promise((ok, no) => {
        const i = ++n;
        const t = setTimeout(() => { if (w.has(i)) { w.delete(i); no(new Error(m + ': сервер не ответил за 10 с')); } }, 10000);
        w.set(i, { ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
        ws.send(JSON.stringify({ id: i, m, p: p || {} }));
      });
      c.close = () => ws.close();
    });
    const hist = async (c, chat) => { const r = await c.rpc('msg.history', { chat, limit: 50 }); return r.msgs || r.items || r.hist || []; };

    console.log('Миграция базы со старой версии:');

    // вход по старому токену
    const A = await Promise.race([conn(tokA), sleep(15000).then(() => { throw new Error('сокет не пустил по старому токену'); })]),
          B = await Promise.race([conn(tokB), sleep(15000).then(() => { throw new Error('сокет не пустил второго'); })]);
    ck('старый сеанс пускает без перелогина', A.me.id === 'u_mig_a' && B.me.id === 'u_mig_b', A.me);
    // Одноразовый перевод старой базы: ключи сеансов теперь под хэшем, сам токен в базе не лежит.
    // Запись отложена (до 5 с) — ждём, пока она произойдёт, а не читаем файл сразу.
    let db1 = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      try { db1 = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8')); } catch (e) { continue; }
      if (Object.keys(db1.sessions || {}).some(k => k.length === 64)) break;
    }
    ck('старые сеансы переведены на хранение под хэшем', !Object.keys(db1.sessions).includes(tokA) && !!db1.sessions[sha(tokA)], Object.keys(db1.sessions).map(k => k.slice(0, 8)));
    ck('сам токен в базе не встречается', !JSON.stringify(db1).includes(tokA));
    const sess = await A.rpc('me.sessions', {}).then(r => r, () => []);
    ck('сеансы в списке есть и текущий отмечен', Array.isArray(sess) && sess.some(x => x.current), sess);
    ck('старый профиль на месте', A.me.name === 'Анна', A.me.name);
    ck('баланс листиков не сброшен', A.me.stars === 500, A.me.stars);

    const dm = await hist(A, 'dm_mig');
    ck('старая переписка на месте', dm.length >= 2 && dm.some(m => m.text === 'старое сообщение №1'), dm.map(m => m.text));
    ck('ответ-цитата прежнего формата читается', dm.some(m => m.reply === 'm_old_1'), dm.map(m => m.reply));

    const sec = await hist(A, 'sec_mig');
    const secMsg = sec.find(m => m.id === 'm_old_3');
    ck('секретный чат без копии не сломался', !!secMsg && !!secMsg.enc && secMsg.enc.ct === 'BBBB', secMsg);
    ck('у секретного чата нет ложной отметки о копии', !(await A.rpc('chat.info', { id: 'sec_mig' }).then(r => (r.chat || r).bak, () => null)));

    // шифртекст по-прежнему принимается
    const sent = await A.rpc('msg.send', { chat: 'sec_mig', enc: { iv: 'EEEE', ct: 'FFFF' } }).then(r => r.msg, e => null);
    ck('в старый секретный чат по-прежнему можно писать шифром', !!sent && !!sent.enc, sent);

    // обычная отправка в старый чат
    const fresh = await A.rpc('msg.send', { chat: 'dm_mig', text: 'сообщение после обновления' }).then(r => r.msg, e => null);
    ck('в старый чат можно писать', !!fresh && fresh.text === 'сообщение после обновления', fresh);

    // отложенное из прежней очереди
    let sched = null;
    for (let i = 0; i < 20 && !sched; i++) { await sleep(500); sched = (await hist(B, 'dm_mig')).find(m => m.text === 'отложенное из старой версии'); }
    ck('отложенное из прежней очереди доставлено', !!sched, (await hist(B, 'dm_mig')).map(m => m.text));

    // копия ключа на старом чате заводится, когда человек сам её сохранит (до этого — нет)
    const bak = await A.rpc('secret.backup', { chat: 'sec_mig', blob: 'v1:' + Buffer.alloc(16).toString('base64') + ':' + Buffer.alloc(40).toString('base64') }).then(r => r.ok, e => e.message);
    ck('на старом чате можно сохранить копию ключа', bak === true, bak);

    // пересохранение не теряет старые данные
    await sleep(2600);
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
    ck('после пересохранения пользователи на месте', Object.keys(after.users).length >= 2 && !!after.users.u_mig_a);
    ck('после пересохранения старая переписка на месте', (after.msgs.dm_mig || []).some(m => m.text === 'старое сообщение №1'));
    ck('после пересохранения секретный чат на месте', !!(after.chats.sec_mig && after.chats.sec_mig.keys));
    ck('новая отметка копии записалась', !!(after.chats.sec_mig.bak && after.chats.sec_mig.bak.u_mig_a));
    ck('старые поля профиля не потеряны', after.users.u_mig_a.bio === 'старый профиль');
  } finally {
    srv.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Миграция проходит: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
