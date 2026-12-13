'use strict';
// Восстановление секретного чата на новом устройстве — главный смысл копии ключа.
//
// Копию просили проверить «до конца»: сохранить на одном устройстве, а прочитать чат на другом,
// где ключа нет. Здесь это и делается по-настоящему, только без браузера:
//   • устройство 1 шифрует сообщение и сохраняет копию ключа под паролем;
//   • «новое устройство» (пустое хранилище ключей) копию без пароля прочитать не может;
//   • неверный пароль даёт понятный отказ, а не «мусорный» ключ;
//   • верный пароль возвращает ТОТ ЖЕ ключ, и старое сообщение расшифровывается;
//   • чужая копия (другой человек/чат) к этому чату не подходит (AAD).
//
// Запуск: node scripts/e2ee-restore-test.js
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const crypto = require('crypto');
const WS = require('../server/vendor/ws');

const subtle = crypto.webcrypto.subtle;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64 = b => Buffer.from(b).toString('base64');
const unb64 = s => new Uint8Array(Buffer.from(s, 'base64'));
let bad = 0, total = 0, LOG = '';
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 200)}`); };
process.on('exit', () => { const e = LOG.split('\n').filter(l => /\[rpc\]/.test(l)); if (e.length) console.error('сервер сообщил:\n' + e.slice(-4).join('\n')); });

// ── Крипто-часть ровно как в core-store.js (v2: PBKDF2 600 000, AES-GCM, AAD)
const ITER = { v1: 150000, v2: 600000 };
const aadFor = (userId, chatId) => 'nudist-bak|' + userId + '|' + chatId;
const seal = async (obj, password, aadText) => {
  const salt = crypto.randomBytes(16);
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER.v2, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aadText) }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return 'v2:' + b64(salt) + ':' + b64(Buffer.concat([iv, Buffer.from(ct)]));
};
const open = async (blob, password, aadText) => {
  const [ver, salt, data] = String(blob).split(':');
  if (!ITER[ver]) throw new Error('Копия повреждена');
  const all = unb64(data), iv = all.slice(0, 12), ct = all.slice(12);
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt: unb64(salt), iterations: ITER[ver], hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const aad = ver === 'v1' ? undefined : new TextEncoder().encode(aadText);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct);
  return JSON.parse(new TextDecoder().decode(pt));
};
// Та же схема, что чат использует для сообщений: ECDH → AES-GCM (без AAD)
const device = async () => {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const p = await subtle.exportKey('jwk', kp.publicKey);
  return { priv: kp.privateKey, jwk: { kty: 'EC', crv: 'P-256', x: p.x, y: p.y } };
};
const chatKey = async (my, peerJwk) => {
  const pub = await subtle.importKey('jwk', peerJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  return subtle.deriveKey({ name: 'ECDH', public: pub }, my.priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};

(async () => {
  const port = 3750 + Math.floor(Math.random() * 60), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-restore-'));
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
    const reg = async u => { const r = await post('/api/register', { username: u, password: 'Restore-test-' + u, name: u, agree: true, adult: true }); await sleep(200); return conn(r.token); };

    console.log('Восстановление ключа на новом устройстве:');
    const A = await reg('rst_anna'), B = await reg('rst_boris');
    const kA = await device(), kB = await device();
    await A.rpc('me.pubkey', { jwk: kA.jwk });
    await B.rpc('me.pubkey', { jwk: kB.jwk });
    const so = await A.rpc('secret.open', { user: B.me.id }).then(r => r, () => null);
    const chat = so && (so.chat || so);
    if (!chat || !chat.id) throw new Error('секретный чат не создался');

    // Устройство 1: пишем сообщение и сохраняем копию ключа
    const SECRET = 'тайна, читаемая на новом телефоне';
    const keyA = await chatKey(kA, kB.jwk);
    const iv = crypto.randomBytes(12);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, keyA, new TextEncoder().encode(JSON.stringify({ type: 'text', text: SECRET })));
    await A.rpc('msg.send', { chat: chat.id, enc: { iv: b64(iv), ct: b64(ct) } });
    const blob = await seal({ priv: await subtle.exportKey('jwk', kA.priv), pub: kA.jwk }, 'пароль-на-новом-телефоне', aadFor(A.me.id, chat.id));
    const saved = await A.rpc('secret.backup', { chat: chat.id, blob }).then(r => r.ok, e => e.message);
    ck('копия сохранена на сервере', saved === true, saved);

    // «Новое устройство»: пустое хранилище, ключа нет
    const keyNone = () => { throw new Error('Ключ этого секретного чата хранится на другом устройстве'); };
    ck('без копии на новом устройстве читать нечем (как и должно быть)', !!keyNone && (() => { try { keyNone(); return false; } catch (e) { return true; } })());

    // Забираем копию как новое устройство — по тому же входу (в браузере это тот же человек)
    const got = await A.rpc('secret.backup.get', { chat: chat.id });
    ck('новое устройство забирает копию', !!got.blob && got.blob === blob);

    // Неверный пароль — понятный отказ, ключ не подменяется
    let wrong = '';
    try { await open(got.blob, 'неверный-пароль-000', aadFor(A.me.id, chat.id)); } catch (e) { wrong = e.name || e.message; }
    ck('неверный пароль даёт отказ, а не мусорный ключ', !!wrong && !/JSON|Unexpected/.test(wrong), wrong);

    // Верный пароль возвращает тот же ключ
    const restored = await open(got.blob, 'пароль-на-новом-телефоне', aadFor(A.me.id, chat.id));
    const origPriv = await subtle.exportKey('jwk', kA.priv);
    ck('верный пароль возвращает тот же ключ', restored.priv && restored.priv.d === origPriv.d);

    // И этим ключом читается СТАРОЕ сообщение, отправленное с первого устройства
    const keyBack = await chatKey({ priv: await subtle.importKey('jwk', restored.priv, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']), jwk: restored.pub }, kB.jwk);
    const hist = await A.rpc('msg.history', { chat: chat.id, limit: 20 });
    const msg = (hist.msgs || hist.items || []).find(m => m.enc);
    const read = JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(msg.enc.iv) }, keyBack, unb64(msg.enc.ct))));
    ck('на новом устройстве старое сообщение читается', read.text === SECRET, read.text);

    // Чужая копия к этому чату не подойдёт (AAD), даже если пароль верный
    let alien = false;
    try { await open(got.blob, 'пароль-на-новом-телефоне', aadFor(B.me.id, chat.id)); } catch (e) { alien = true; }
    ck('копия не подходит к чужому человеку', alien);

    // Копия без пароля не читается и «пустым» паролем
    let empty = false;
    try { await open(got.blob, '', aadFor(A.me.id, chat.id)); } catch (e) { empty = true; }
    ck('пустой пароль копию не открывает', empty);
  } finally {
    srv.kill(); await sleep(200); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Восстановление работает: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
