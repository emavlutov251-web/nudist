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

    // В базе на диске тоже нет открытого текста: дебаунс записи — ждём файл
    let db = null;
    for (let i = 0; i < 40 && !db; i++) { await sleep(250); try { db = fs.readFileSync(path.join(dir, 'db.json'), 'utf8'); } catch (e) { /* ещё не записано */ } }
    ck('в файле базы нет открытого текста секретного чата', !!db && !db.includes('код 1234'), db ? 'есть' : 'файла нет');
  } finally {
    srv.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Секретные чаты закрыты: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
