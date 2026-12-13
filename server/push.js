// Уведомления при закрытом приложении (Web Push). Без сторонних библиотек: подпись VAPID (RFC 8292) и шифрование aes128gcm (RFC 8291) на встроенном crypto.
// Работает в браузерах и в установленном из браузера приложении (PWA). В APK на WebView механизма push нет: для него ниже отдельная лента (GET /api/notify), которую опрашивает фоновая служба приложения.
const crypto = require('crypto');
const C = require('./core');
const Release = require('./release');
const R = require('./rpc');
const fs = require('fs'), path = require('path');
const { db, save, now, need, str } = C;
const H = R.H;

const b64u = b => Buffer.from(b).toString('base64url'), unb = s => Buffer.from(String(s || ''), 'base64url');
// Адрес, по которому человек откроет «Нудист» в браузере: в уведомление кладём готовую ссылку,
// чтобы из шторки можно было скачать сборку или открыть чат, даже если приложение не отвечает.
const SITE = (process.env.SITE_URL || 'https://95-174-95-148.sslip.io').replace(/\/+$/, '');
const siteLink = p => SITE + (p && p.length ? p : '/');
// Пара ключей сервера. Создаётся один раз и хранится в базе: если ключ сменить, все подписки придётся оформлять заново.
function keys() {
  if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) return { pub: process.env.VAPID_PUBLIC, priv: process.env.VAPID_PRIVATE };
  if (!db.meta.vapid) { const e = crypto.createECDH('prime256v1'); e.generateKeys(); db.meta.vapid = { pub: b64u(e.getPublicKey()), priv: b64u(e.getPrivateKey()) }; save(); }
  return db.meta.vapid;
}
let signKey = null, signFor = '';
function signer() { const k = keys(); if (signFor !== k.pub) { const p = unb(k.pub); signKey = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: k.priv, x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33, 65)) } }); signFor = k.pub; } return signKey; }
// Отправлять можно только настоящим службам доставки: адрес приходит от клиента, и без этого списка сервер можно было бы заставить стучаться куда угодно.
const HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
function okEndpoint(e) { try { const u = new URL(e); if (process.env.PUSH_ALLOW_ANY) return true; return u.protocol === 'https:' && HOSTS.test(u.hostname); } catch (x) { return false; } }

function vapid(endpoint) {
  const aud = new URL(endpoint).origin, head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: process.env.VAPID_SUBJECT || 'https://95-174-95-148.sslip.io' }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: signer(), dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + keys().pub;
}
function encrypt(sub, text) {
  const ua = unb(sub.p256dh), auth = unb(sub.auth), salt = crypto.randomBytes(16), e = crypto.createECDH('prime256v1'); e.generateKeys();
  const as = e.getPublicKey(), secret = e.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce), enc = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, enc]);
}
async function sendOne(sub, payload) {
  const body = encrypt(sub, JSON.stringify(payload));
  const r = await fetch(sub.endpoint, { method: 'POST', headers: { authorization: vapid(sub.endpoint), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high' }, body, signal: AbortSignal.timeout(10000) });
  return r.status;
}
// Рассылка на все устройства человека. Подписки, которые служба доставки больше не знает (404, 410), удаляются.
async function push(u, payload) {
  if (payload && !payload.url) payload = { ...payload, url: siteLink('/start') };      // браузер откроет страницу скачивания
  const subs = (u.push || []).slice(); let sent = 0, failed = 0;
  for (const s of subs) {
    try { const st = await sendOne(s, payload); if (st >= 200 && st < 300) sent++; else { failed++; if (st === 404 || st === 410) { u.push = (u.push || []).filter(x => x.endpoint !== s.endpoint); save(); } else console.warn('[push] ответ', st, new URL(s.endpoint).hostname); } }
    catch (e) { failed++; console.warn('[push]', e.message); }
  }
  return { sent, failed };
}
const rate = new Map();      // не больше 20 уведомлений в минуту на человека
function allowed(uid) { const t = now(), r = rate.get(uid); if (!r || t - r.t > 60000) { rate.set(uid, { t, n: 1 }); return true; } return ++r.n <= 20; }
// online = true: человек сейчас с открытым приложением или вкладкой, браузерный push не нужен, но в ленту телефона событие кладём:
// приложение для Android само решает, показывать ли его (на экране оно или свёрнуто).
function notify(uid, payload, online) { const u = db.users[uid]; if (!u || u.deleted) return; feedAdd(uid, payload); if (online || !u.push || !u.push.length || !allowed(uid)) return; push(u, payload).catch(e => console.warn('[push]', e.message)); }

// ───── Лента уведомлений для приложения на Android (без сервисов Google).
// Фоновая служба приложения держит долгий запрос GET /api/notify?since=N: сервер отвечает сразу, как только для человека
// появилось событие, или пустым ответом через 40 секунд. Лента живёт в памяти и только у тех, чей телефон недавно спрашивал.
const feeds = new Map();      // пользователь → { q: [{ id, title, body, tag, ts }], waiters: Set, at, tz }
let feedSeq = 0; const nextId = () => (feedSeq = Math.max(feedSeq + 1, Date.now()));      // растёт и после перезапуска сервера
const FEED_KEEP = 50, FEED_IDLE = 12 * 3600e3, FEED_WAIT = 40000;      // лента ждёт телефон полсуток: в режиме экономии батареи Android пускает службу в сеть редко
function feedAdd(uid, p) {
  const f = feeds.get(uid); if (!f) return;
  const it = { id: nextId(), title: String(p.title || 'Нудист').slice(0, 80), body: String(p.body || '').slice(0, 200), tag: String(p.tag || ''), ts: now() };
  it.url = String(p.url && /^https:\/\//.test(p.url) ? p.url : siteLink(p.url)).slice(0, 200);      // куда вести, если открыть не в приложении
  if (p.click) it.click = String(p.click).slice(0, 20);
  f.q.push(it); if (f.q.length > FEED_KEEP) f.q.splice(0, f.q.length - FEED_KEEP);
  for (const w of [...f.waiters]) w.done([it]);
}
// ───── Обновление приложения для Android. Какая сборка последняя, написано в public/apk.json.
// Страница при запуске сообщает, какая сборка стоит на телефоне (app.hello); если она старее — раз в сутки напоминаем в шторке,
// пока человек не обновится. В самом приложении просьба обновиться выскакивает при каждом запуске (public/js/growth.js).
// Сведения о выпуске берём из каталога выпусков (server/release.js), а не из public/apk.json:
// APK больше не лежит в git, и «что сейчас выложено» должно читаться из того же места, откуда его скачивают.
// Если выпусков ещё нет (локальный запуск без них) — откатываемся на public/apk.json, как раньше.
let apkCache = null;
function apkInfo() {
  if (apkCache) return apkCache;
  const rel = Release.info(C.ROOT);
  if (rel && rel.code) {
    apkCache = { code: rel.code, name: rel.name, size: rel.size, news: rel.news, url: '/releases/current/nudist.apk', sig: Release.signature(C.ROOT) || undefined };
    return apkCache;
  }
  try { const j = JSON.parse(fs.readFileSync(path.join(C.ROOT, 'public', 'apk.json'), 'utf8')); apkCache = { code: Number(j.code) || 0, name: String(j.name || ''), size: String(j.size || ''), news: Array.isArray(j.news) ? j.news.slice(0, 8).map(String) : [] }; } catch (e) { apkCache = { code: 0, name: '', size: '', news: [] }; }
  return apkCache;
}
const UPD_EVERY = 20 * 3600e3;
H['app.hello'] = (c, p) => {
  const u = db.users[c.uid], v = Math.min(999, Math.max(1, Math.floor(Number(p.v)) || 1));      // 1 — сборка без моста (до 1.3)
  if (u.appVer !== v) { u.appVer = v; save(); }
  return { apk: apkInfo() };
};
// Разослать «вышло обновление» по всем каналам: Telegram от привязанного бота + запись в ленту телефона (как у updateItem).
// Зовётся админом из «Настройки → Админка → Объявления» (admin.news) и полностью из тестов — httptest-зеркало TG_API.
async function newsPush(extra) {
  const apk = apkInfo(), Tg = require('./tg'), out = { apk: { code: apk.code, name: apk.name }, tg: null, feed: 0 };
  try { out.tg = await Tg.newsAnnounce(apk, extra || {}); } catch (e) { out.tg = { ok: false, sent: 0, error: e.message }; }
  const item = { id: nextId(), title: 'Вышло обновление «Нудиста» ' + apk.name, body: (apk.news[0] ? apk.news[0] + '. ' : '') + 'Нажмите, чтобы скачать: ' + siteLink('/start').replace(/^https?:\/\//, ''), tag: 'update', click: 'update', url: siteLink('/start'), ts: now() };
  for (const [uid, f] of feeds) { const u = db.users[uid]; if (!u || u.deleted || u.bot || (u.appVer && u.appVer >= apk.code)) continue; f.q.unshift(item); for (const w of f.waiters) w.done([item]); f.at = now(); out.feed++; u.updTold = { c: apk.code, at: now() }; }
  save();
  return out;
}
function updateItem(u) {      // напоминание об обновлении для ленты телефона или null
  const apk = apkInfo(); if (!apk.code || !u.appVer || u.appVer >= apk.code) return null;
  const t = u.updTold; if (t && t.c === apk.code && now() - t.at < UPD_EVERY) return null;
  u.updTold = { c: apk.code, at: now() }; save();
  // click: 'update' — страница по нажатию откроет окно обновления (иначе тег приняли бы за идентификатор чата)
  return { id: nextId(), title: 'Вышло обновление «Нудиста» ' + apk.name, body: (apk.news[0] ? apk.news[0] + '. ' : '') + 'Нажмите, чтобы скачать: ' + siteLink('/start').replace(/^https?:\/\//, ''), tag: 'update', click: 'update', url: siteLink('/start'), ts: now() };
}
function poll(req, res, url, a, json) {
  if (!a) return json(res, 401, { error: 'Нужна авторизация' });
  const uid = a.u.id; let f = feeds.get(uid), fresh = false; if (!f) { if (feeds.size > 20000) return json(res, 503, { error: 'Слишком много устройств' }); feeds.set(uid, f = { q: [], waiters: new Set(), at: 0 }); fresh = true; }
  f.at = now(); const tz = Number(url.searchParams.get('tz')); if (Number.isFinite(tz) && Math.abs(tz) <= 900) f.tz = Math.round(tz);
  const raw = url.searchParams.get('since'), since = Number(raw);
  if (raw === null || !Number.isFinite(since) || since <= 0) return json(res, 200, { last: nextId(), items: [] });      // первое обращение: старое не пересказываем
  if (fresh) { try { for (const it of missed(a.u, since, f.tz)) f.q.push(it); } catch (e) { console.warn('[notify]', e.message); } }
  const upd = updateItem(a.u); if (upd) f.q.unshift(upd);      // первым: обновление важнее накопившихся сообщений
  const ready = f.q.filter(x => x.id > since); if (ready.length) return json(res, 200, { last: ready[ready.length - 1].id, items: ready });
  if (f.waiters.size >= 5) return json(res, 429, { error: 'Слишком много ожидающих запросов' });
  const w = { done(items) { if (w.over) return; w.over = true; clearTimeout(w.t); f.waiters.delete(w); f.at = now(); try { json(res, 200, { last: items.length ? items[items.length - 1].id : since, items }); } catch (e) { /* телефон уже отключился */ } } };
  w.t = setTimeout(() => w.done([]), FEED_WAIT); f.waiters.add(w);
  req.on('close', () => { if (!w.over) { w.over = true; clearTimeout(w.t); f.waiters.delete(w); } });
}
setInterval(() => { const t = now(); for (const [uid, f] of feeds) if (!f.waiters.size && t - f.at > FEED_IDLE) feeds.delete(uid); }, 60000).unref();


const KIND = { photo: 'Фото', video: 'Видео', voice: 'Голосовое сообщение', round: 'Кружочек', file: 'Файл', sticker: 'Стикер', gif: 'GIF', poll: 'Опрос', geo: 'Геопозиция', contact: 'Контакт', music: 'Музыка' };
const plain = t => String(t).replace(/\*\*|__|~~|\|\||`/g, '').replace(/\s+/g, ' ').trim();
// Личный фильтр слов (настройка triggers): текст с такими словами в уведомление не попадает
const muted = (u, t) => { const l = u.settings && u.settings.triggers; if (!t || !Array.isArray(l) || !l.length) return false; const low = String(t).toLowerCase(); return l.slice(0, 50).some(w => typeof w === 'string' && w.length >= 2 && low.includes(w.toLowerCase())); };
// Что написать в уведомлении о сообщении; null — уведомлять не о чем
function describe(uid, chat, m, mention, s) {
  const u = db.users[uid]; if (!u || m.from === uid || (u.blocked || []).includes(m.from)) return null;
  if (m.silent) return null; // тихие сообщения редакции не будят телефон push-ом
  if (s && s.mute > now() && !mention) return null;
  if ((chat.type === 'channel' || chat.server) && !mention) return null;      // каналы и серверы шумные: только упоминания
  if (m.type === 'call' && !(m.call && m.call.missed)) return null;      // запись о состоявшемся звонке не повод будить телефон
  const from = db.users[m.from], who = from ? from.name : 'Нудист', group = chat.type !== 'dm' && chat.type !== 'secret';
  let body = m.enc || chat.type === 'secret' ? 'Новое сообщение' : m.once ? 'Одноразовое фото или видео' : m.type === 'call' ? 'Пропущенный звонок' : m.text && muted(u, m.text) ? 'Сообщение скрыто вашим фильтром слов' : m.text ? plain(m.text) : KIND[m.type] || 'Новое сообщение';
  if (group && !m.enc) body = who + ': ' + body;
  return { title: group ? chat.title || 'Группа' : who, body: body.slice(0, 140), tag: m.type === 'call' ? 'call' : chat.id, url: '/' };
}
// Сообщение человеку, у которого сейчас нет ни одного открытого соединения: браузерный push
C.setOfflineHook((uid, chat, m, mention, s) => {
  const u = db.users[uid]; if (!u) return;
  const p = describe(uid, chat, m, mention, s); if (!p) return;
  if (u.push && u.push.length && allowed(uid)) push(u, p).catch(e => console.warn('[push]', e.message));
  if (u.fcm && u.fcm.length) require('./fcm').send(u, p).catch(e => console.warn('[fcm]', e.message));
});
// Любое новое сообщение: в ленту телефона, если его приложение на связи
C.setMsgHook((uid, chat, m, mention, s) => {
  const f = feeds.get(uid); if (!f || m.silent || m.thread) return;
  const set = (db.users[uid] || {}).settings || {};      // те же переключатели, что в «Настройки → Уведомления»
  if (!mention && (chat.type === 'group' ? set.notifGroup === false : (chat.type === 'dm' || chat.type === 'secret') && set.notifDm === false)) return;
  if (quiet(set.dnd, f.tz)) return;
  const p = describe(uid, chat, m, mention, s); if (!p) return;
  if (set.preview === false) p.body = 'Новое сообщение';
  feedAdd(uid, p);
});
// Телефон вернулся, а ленты нет: сервер перезапускался или телефон долго не выходил на связь. Тогда рассказываем о непрочитанном,
// что пришло после последнего показанного уведомления (номер события в ленте — это время в миллисекундах): по одному на чат, не больше шести.
function missed(u, since, tz) {
  if (!(since > 1.5e12)) return []; const set = u.settings || {}, out = []; if (quiet(set.dnd, tz)) return out;
  for (const chat of C.userChats(u)) {
    const arr = db.msgs[chat.id] || [], s = C.st(chat, u.id); let last = null, n = 0;
    for (let i = arr.length - 1; i >= 0 && n < 99; i--) { const m = arr[i]; if (m.ts <= since || m.seq <= (s.read || 0)) break; if (m.from === u.id || m.type === 'service' || m.silent || m.thread) continue; if (!last) last = m; n++; }
    if (!last) continue;
    if (chat.type === 'group' ? set.notifGroup === false : (chat.type === 'dm' || chat.type === 'secret') && set.notifDm === false) continue;
    const p = describe(u.id, chat, last, false, s); if (!p) continue;
    if (set.preview === false) p.body = 'Новое сообщение'; else if (n > 1) p.body = (p.body + ` (и ещё ${n - 1})`).slice(0, 200);
    out.push({ ts: last.ts, title: String(p.title || 'Нудист').slice(0, 80), body: p.body, tag: String(p.tag || '') });
  }
  return out.sort((a, b) => a.ts - b.ts).slice(-6).map(it => ({ id: nextId(), ...it }));
}
// Тихие часы человека. Сервер не знает его часового пояса, поэтому телефон присылает смещение от UTC в минутах.
function quiet(d, tz) {
  if (!d || !d.on || !/^\d\d:\d\d$/.test(d.from || '') || !/^\d\d:\d\d$/.test(d.to || '')) return false;
  const t = new Date(now() + (tz || 0) * 60000), cur = t.getUTCHours() * 60 + t.getUTCMinutes(), [fh, fm] = d.from.split(':').map(Number), [th, tm] = d.to.split(':').map(Number), a = fh * 60 + fm, b = th * 60 + tm;
  return a <= b ? cur >= a && cur < b : cur >= a || cur < b;
}

H['push.key'] = () => ({ key: keys().pub });
H['push.sub'] = (c, p) => {
  const u = db.users[c.uid], s = p.sub || {}, k = s.keys || {}, endpoint = str(s.endpoint, 600), p256dh = str(k.p256dh, 200), auth = str(k.auth, 100);
  need(endpoint && okEndpoint(endpoint), 'Этот браузер использует неизвестную службу уведомлений');
  need(unb(p256dh).length === 65 && unb(auth).length >= 16, 'Браузер прислал неполную подписку');
  u.push = (u.push || []).filter(x => x.endpoint !== endpoint); u.push.push({ endpoint, p256dh, auth, ts: now() }); if (u.push.length > 10) u.push.splice(0, u.push.length - 10);
  save(); return { devices: u.push.length };
};
H['push.unsub'] = (c, p) => { const u = db.users[c.uid], e = str(p.endpoint, 600); u.push = (u.push || []).filter(x => x.endpoint !== e); save(); return { devices: u.push.length }; };
H['push.test'] = async (c, p) => { const u = db.users[c.uid];
  if (p && p.app) {      // приложение для Android: уведомление уйдёт через 10 секунд, чтобы человек успел свернуть приложение
    need(feeds.has(c.uid), 'Приложение ещё не связалось с сервером. Подождите минуту и попробуйте снова.'); require('./auth').limit('pushtest:' + c.uid, 5, 60000);
    setTimeout(() => feedAdd(c.uid, { title: 'Нудист', body: 'Уведомления работают. Теперь вы ничего не пропустите.', tag: 'test' }), 10000).unref(); return { sent: 1, app: true };
  }
  need(u.push && u.push.length, 'На этом аккаунте уведомления ещё не включены'); return push(u, { title: 'Нудист', body: 'Уведомления работают. Теперь вы ничего не пропустите.', tag: 'test', url: '/' }); };

// Стереть из очереди уведомлений всё, что относится к чату (переписку удалили без следа)
function forget(uids, tag) { for (const u of uids) { const f = feeds.get(u); if (f && f.q) f.q = f.q.filter(x => x.tag !== tag); } }
module.exports = { forget, notify, poll, encrypt, vapid, keys, apkInfo, newsPush };
