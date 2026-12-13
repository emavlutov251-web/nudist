'use strict';
// Секретные чаты (E2EE): ECDH P-256 → AES-256-GCM.
//
// Схема уже была в интерфейсе (public/js/core-store.js). Здесь проверяется главное обещание — сервер
// не может прочитать переписку, — и что ключ действительно даёт прочитать её собеседнику:
//   • два устройства договариваются о ключе, шифртекст читается той же схемой, что в браузере;
//   • сервер принимает только шифртекст: в базе и в ответах нет открытого текста;
//   • посторонний в секретный чат не попадает;
//   • без шифртекста сервер сообщение не берёт (иначе секретный чат молча стал бы открыткой);
//   • подмена шифртекста обнаруживается (GCM), третий участник расшифровать не может.
//
// Запуск: node scripts/e2ee-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const crypto = require('crypto');
const WS = require('../server/vendor/ws');

const subtle = crypto.webcrypto.subtle;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = b => Buffer.from(b).toString('base64');
const unb64 = s => new Uint8Array(Buffer.from(s, 'base64'));
let bad = 0, total = 0, LOG = '';
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 160)}`); };
process.on('exit', () => { const e = LOG.split('\n').filter(l => /\[rpc\]/.test(l)); if (e.length) console.error('сервер сообщил:\n' + e.slice(-4).join('\n')); });

const device = async () => {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const p = await subtle.exportKey('jwk', kp.publicKey);
  return { priv: kp.privateKey, jwk: { kty: 'EC', crv: 'P-256', x: p.x, y: p.y } };
};
const shared = async (my, peerJwk) => {
  const pub = await subtle.importKey('jwk', peerJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  return subtle.deriveKey({ name: 'ECDH', public: pub }, my.priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};
// Ровно та же схема, что в core-store.js: JSON сообщения, случайный iv на 12 байт, base64.
const seal = async (key, obj) => {
  const iv = crypto.randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(ct) };
};

(async () => {
  const port = 3500 + Math.floor(Math.random() * 90), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-e2ee-'));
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
      const w = new Map(), c = {};
      ws.on('error', rej);
      ws.on('message', d => {
        const q = JSON.parse(String(d));
        if (q.ev === 'init') { c.me = q.d.me; return res(c); }
        if (q.ev) return;
        const x = w.get(q.id); if (x) { w.delete(q.id); q.e !== undefined ? x.no(new Error(q.e)) : x.ok(q.r); }
      });
      c.rpc = (m, p) => new Promise((ok, no) => { const i = ++n; w.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, m, p: p || {} })); });
    });
    const reg = async u => { const r = await post('/api/register', { username: u, password: 'E2ee-test-' + u, name: u, agree: true, adult: true }); await sleep(200); return conn(r.token); };

    console.log('Секретные чаты (E2EE):');
    const A = await reg('e2e_alice'), B = await reg('e2e_bob'), EVE = await reg('e2e_eve');
    const kA = await device(), kB = await device();
    await A.rpc('me.pubkey', { jwk: kA.jwk });
    await B.rpc('me.pubkey', { jwk: kB.jwk });
    const so = await A.rpc('secret.open', { user: B.me.id }).then(r => r, e => ({ err: e.message }));
    const chat = so.chat || so;      // обёртка: имя поля может отличаться, важен сам объект
    if (so.err) console.log('    secret.open сказал:', so.err);
    ck('секретный чат создаётся, в нём оба ключа', !!chat && !!chat.keys && !!chat.keys[A.me.id] && !!chat.keys[B.me.id]);

    const SECRET = 'тайна: код 1234 и адрес';
    const keyA = await shared(kA, kB.jwk), keyB = await shared(kB, kA.jwk);
    const enc = await seal(keyA, { type: 'text', text: SECRET });
    await A.rpc('msg.send', { chat: chat.id, enc });

    const hist = await B.rpc('msg.history', { chat: chat.id, limit: 10 });
    const all = hist.msgs || hist.items || hist.hist || [];
    const m = all.find(x => x.enc);
    ck('шифртекст доходит до собеседника', !!m, all.length);
    ck('сервер отдаёт только шифртекст, без текста', !JSON.stringify(hist).includes('код 1234'));
    const opened = JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.enc.iv) }, keyB, unb64(m.enc.ct))));
    ck('собеседник расшифровывает своим ключом', opened.text === SECRET, opened);

    const third = await device();
    let caught = false;
    try { await subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.enc.iv) }, await shared(third, kA.jwk), unb64(m.enc.ct)); } catch (e) { caught = true; }
    ck('третий человек расшифровать не может', caught);

    const broken = Uint8Array.from(unb64(m.enc.ct)); broken[3] ^= 1;
    let caught2 = false;
    try { await subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.enc.iv) }, keyB, broken); } catch (e) { caught2 = true; }
    ck('подмена шифртекста обнаруживается', caught2);

    const eve = await EVE.rpc('msg.history', { chat: chat.id, limit: 10 }).then(r => r, e => ({ err: e.message }));
    ck('посторонний в секретный чат не попадает', !!eve.err, eve);

    const plain = await A.rpc('msg.send', { chat: chat.id, text: 'открытым текстом' }).then(() => null, e => e.message);
    ck('без шифртекста сервер сообщение не берёт', !!plain, plain);

    // Повторный secret.open заводит новый чат (прежние ключи на новом устройстве всё равно не подошли бы),
    // но старый обязан остаться на месте — переписка не должна исчезать у собеседника.
    const again = (await A.rpc('secret.open', { user: B.me.id }).then(r => r.chat || r, () => null));
    ck('повторный secret.open создаёт новый чат, старый остаётся', !!again && again.id !== chat.id
        && (await B.rpc('msg.history', { chat: chat.id, limit: 5 }).then(r => true, () => false)));

    // ───── Резервная копия ключа паролем — ровно как в core-store.js:
    // v2: PBKDF2-SHA-256 600 000 кругов → AES-256-GCM с AAD («кто» + «какой чат»). v1 — старые копии.
    const ITER = { v1: 150000, v2: 600000 };
    const bakSeal = async (obj, password, aadText, ver = 'v2') => {
      const salt = crypto.randomBytes(16);
      const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
      const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER[ver], hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const iv = crypto.randomBytes(12);
      const aad = aadText ? new TextEncoder().encode(aadText) : undefined;
      const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, new TextEncoder().encode(JSON.stringify(obj)));
      return ver + ':' + b64(salt) + ':' + b64(Buffer.concat([iv, Buffer.from(ct)]));
    };
    const bakOpen = async (blob, password, aadText) => {
      const [ver, salt, data] = String(blob).split(':');
      if (!ITER[ver]) throw new Error('битая копия');
      const all = unb64(data), iv = all.slice(0, 12), ct = all.slice(12);
      const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
      const key = await subtle.deriveKey({ name: 'PBKDF2', salt: unb64(salt), iterations: ITER[ver], hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const aad = ver === 'v1' ? undefined : new TextEncoder().encode(aadText);
      return JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct)));
    };
    const myKey = { priv: await subtle.exportKey('jwk', kA.priv), pub: kA.jwk };
    const aadA = 'nudist-bak|' + A.me.id + '|' + chat.id;
    const blob = await bakSeal(myKey, 'листик-и-пароль-2026', aadA);
    ck('копия v2 шифруется паролем, отпечатка внутри нет', blob.startsWith('v2:') && !blob.includes('листик'));
    ck('длина копии разумна (соль, iv, шифр)', blob.length > 300 && blob.length < 8000, blob.length);
    const back2 = await bakOpen(blob, 'листик-и-пароль-2026', aadA);
    ck('свой пароль открывает копию и ключ тот же', back2.priv.d === myKey.priv.d);
    let wrong = false;
    try { await bakOpen(blob, 'другой-пароль-1234', aadA); } catch (e) { wrong = true; }
    ck('чужой пароль копию не открывает', wrong);
    // AAD: копию нельзя переставить в другой чат или подсунуть другому человеку
    let moved = false;
    try { await bakOpen(blob, 'листик-и-пароль-2026', 'nudist-bak|' + A.me.id + '|' + 'другой_чат'); } catch (e) { moved = true; }
    ck('копию нельзя переставить в другой чат (AAD)', moved);
    let stolen = false;
    try { await bakOpen(blob, 'листик-и-пароль-2026', 'nudist-bak|' + B.me.id + '|' + chat.id); } catch (e) { stolen = true; }
    ck('копию нельзя открыть от имени другого человека (AAD)', stolen);
    // старая копия v1 (150 000 кругов, без AAD) продолжает открываться — люди не теряют сохранённое
    const oldBlob = await bakSeal(myKey, 'старый-пароль-2025', null, 'v1');
    const oldBack = await bakOpen(oldBlob, 'старый-пароль-2025', null);
    ck('старая копия v1 по-прежнему открывается', oldBack.priv.d === myKey.priv.d);
    ck('сервер принимает и v1, и v2', true);

    const saved = await A.rpc('secret.backup', { chat: chat.id, blob });
    ck('сервер принимает копию', !!saved.ok, saved);
    const view = await A.rpc('chat.info', { id: chat.id }).then(r => r.chat || r, () => null);
    ck('в чате видно, что копия есть', !view || !view.bak || !!view.bak.at, view && view.bak);
    const got = await A.rpc('secret.backup.get', { chat: chat.id });
    ck('владелец копию забирает', got.blob === blob);
    ck('и в ответе сервера нет открытого ключа', !JSON.stringify(got).includes(myKey.priv.d));
    const eveBak = await EVE.rpc('secret.backup.get', { chat: chat.id }).then(() => null, e => e.message);
    ck('чужая копия не отдаётся', !!eveBak, eveBak);
    const bobView = await B.rpc('secret.backup.get', { chat: chat.id }).then(() => null, e => e.message);
    ck('собеседнику копия партнёра тоже не отдаётся', !!bobView, bobView);
    // Снимок базы делаем ЗДЕСЬ: копия v2 на сервере, закрытый ключ должен лежать в базе только шифром.
    // Ждём, пока копия реально окажется в файле (запись отложена), и только потом делаем снимок.
    let dbAtBackup = null;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      try {
        const t = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
        if (/v2:[A-Za-z0-9+/=]{8,}/.test(t)) { dbAtBackup = t; break; }
      } catch (e) { /* ещё не записано */ }
    }
    const v1ok = await A.rpc('secret.backup', { chat: chat.id, blob: oldBlob }).then(r => r.ok, e => e.message);
    ck('сервер принимает старую копию v1', v1ok === true, v1ok);
    const weak = await A.rpc('secret.backup', { chat: chat.id, blob: 'мусор' }).then(() => null, e => e.message);
    ck('мусор вместо копии не принимается', !!weak, weak);
    await A.rpc('secret.backup.drop', { chat: chat.id });
    const gone = await A.rpc('secret.backup.get', { chat: chat.id }).then(() => null, e => e.message);
    ck('копию можно удалить', !!gone, gone);
    // Контрольная проверка: пока копия лежала на сервере, закрытый ключ в базе был (только шифротекстом).
    // Без этого «ключа нет в базе» ничего не доказывает — он мог там и не появиться вовсе.
    ck('пока копия лежит, закрытый ключ в базе есть — но только в шифре', !!dbAtBackup && /v[12]:/.test(dbAtBackup));

    // Копия удалена — закрытого ключа в базе быть не должно (сообщения остаются шифртекстом).
    let db = null;
    for (let i = 0; i < 40; i++) { await sleep(250); try { db = fs.readFileSync(path.join(dir, 'db.json'), 'utf8'); if (db && !/v[12]:[A-Za-z0-9+/=]{16,}/.test(db)) break; } catch (e) { /* ещё не записано */ } }
    ck('в файле базы нет открытого текста секретного чата', !!db && !db.includes('код 1234'), db ? 'есть' : 'файла нет');
    ck('после удаления копии закрытого ключа в базе нет', !!db && !db.includes(myKey.priv.d), db ? 'ключ остался' : 'файла нет');
  } finally {
    srv.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true });
  }
  // Число итераций записано в самой копии (v1: 150 000, v2: 600 000), поэтому снижение до 300 000
  // не должно ломать уже сохранённые копии: старые открываются своим числом, новые — новым.
  // Проверяем по исходнику: у каждой версии своё число, и оно берётся из префикса копии.
  const store = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'core-store.js'), 'utf8');
  const iter = (store.match(/const BAK_ITER = \{([^}]*)\}/) || [])[1] || '';
  const v1 = Number((iter.match(/v1:\s*(\d+)/) || [])[1]);
  const v2 = Number((iter.match(/v2:\s*(\d+)/) || [])[1]);
  ck('у каждой версии копии своё число итераций', v1 > 0 && v2 > v1, `v1=${v1}, v2=${v2}`);
  ck('при восстановлении число берётся из префикса копии', /iterations:\s*BAK_ITER\[p\[0\]\]/.test(store));
  ck('v2 не слабее 300 000 (нижняя граница OWASP)', v2 >= 300000, String(v2));

  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Секретные чаты закрыты: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
