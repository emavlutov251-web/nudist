'use strict';
// Ядро: хранилище, утилиты, права, доставка событий, отправка сообщений.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const Cloud = require('./cloud');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const DB_FILE = path.join(DATA, 'db.json');

const db = { users: {}, sessions: {}, chats: {}, msgs: {}, servers: {}, stories: {}, invites: {}, hooks: {}, reports: [], audit: [], scheduled: [], flags: {}, daily: {}, meta: {} };
// Загрузка: основной файл, а если он битый (питание пропало посреди записи) — последняя суточная копия.
const BAK_FILE = DB_FILE + '.bak';
if (fs.existsSync(DB_FILE) || fs.existsSync(BAK_FILE)) {
  let loaded = false;
  for (const f of [DB_FILE, BAK_FILE]) {
    if (!fs.existsSync(f)) continue;
    try { Object.assign(db, JSON.parse(fs.readFileSync(f, 'utf8'))); loaded = true; if (f === BAK_FILE) console.error('[db] база восстановлена из копии', f); break; }
    catch (e) { const bad = f + '.broken-' + Date.now(); fs.renameSync(f, bad); console.error('[db] файл повреждён, сохранён как', bad); }
  }
  if (!loaded) console.error('[db] ни база, ни копия не прочитались — старт с пустой базой');
}
const DEFAULT_FLAGS = { registration: true, stories: true, calls: true, bots: true, stars: true, linkPreview: true, discovery: true, uploads: true };
db.flags = { ...DEFAULT_FLAGS, ...db.flags };
for (const stale of ['phoneAuth']) delete db.flags[stale];      // телефонной авторизации больше нет: вычищаем из сохранённых флагов
// У каждой базы свой номер. По нему копия в S3 отличает «свою» базу от чужой: тестовый сервер с теми же ключами не затрёт боевую копию.
db.meta = db.meta || {}; if (!db.meta.dbId) { db.meta.dbId = require('crypto').randomBytes(9).toString('base64url'); setImmediate(() => save()); }
Cloud.setDbId(db.meta.dbId);

// Сохранение — это сериализация всей базы. Пока она маленькая, пишем раз в полсекунды; когда растёт — реже,
// чтобы запись занимала не больше ~5% времени процесса и не тормозила переписку.
//
// Почему не на каждый вызов save(): за одну переписку save() вызывается десятки раз (новое сообщение,
// отметка о прочтении, реакция, огонёк, черновик). Каждый вызов — это сериализация 2,8 МБ JSON.
// Сейчас save() не пишет сразу: он ставит «есть несохранённое» и один таймер. Таймер и так не срабатывает
// чаще, чем раз в полсекунды, но у него был изъян: он запускался на ПЕРВОМ изменении, и если человек писал
// долго, следующая запись начиналась сразу после предыдущей, хотя база менялась всё это время.
//
// Теперь так: не чаще раза в секунду и не раньше, чем через 2 секунды тишины — но не позже 5 секунд
// после первой несохранённой правки. Человек закрыл приложение — данные всё равно на диске через 2 секунды.
// Долгая переписка — запись раз в секунду, а не двести раз подряд.
let saveTimer = null, saving = false, dirty = false, saveCost = 0;
let lastSaveAt = 0, lastChangeAt = 0;      // когда писали в последний раз и когда менялась база
const SAVE_QUIET = 2000;                   // 2 секунды тишины после последней правки
const SAVE_MIN = 1000;                     // не чаще раза в секунду
const SAVE_MAX = 5000;                     // но не позже пяти секунд после первой правки
const saveDelay = () => Math.min(60000, Math.max(500, Math.round(saveCost * 20)));
let dirtySince = 0;      // с какого момента в памяти лежит несохранённое: видно в /api/health (db.unsavedMs)
function save() {
  const t = Date.now();
  if (!dirty) { dirtySince = t; lastChangeAt = t; }
  lastChangeAt = t;
  dirty = true;
  if (saveTimer) return;
  // Когда писать: не раньше секунды после прошлой записи, через 2 с тишины, но не позже 5 с от первой правки.
  const wait = Math.max(
    SAVE_MIN - (t - lastSaveAt),                       // не чаще раза в секунду
    Math.min(SAVE_QUIET, Math.max(0, SAVE_MAX - (t - dirtySince))),   // не раньше тишины и не позже потолка
    saveDelay()                                        // старая поправка на размер базы остаётся
  );
  saveTimer = setTimeout(flush, Math.max(0, wait));
}
const unsavedMs = () => (dirty ? Date.now() - dirtySince : 0);
function flush() {
  saveTimer = null;
  if (saving) { saveTimer = setTimeout(flush, 200); return; }
  if (!dirty) return;
  dirty = false; saving = true;
  const t0 = Date.now(); lastSaveAt = t0; if (db.meta) db.meta.savedAt = t0;      // по этой метке при запуске выбирается более свежая из двух копий базы
  const text = JSON.stringify(db);
  saveCost = Date.now() - t0; metrics.dbBytes = text.length; metrics.saveMs = saveCost;
  Cloud.queue(text);
  fs.writeFile(DB_FILE + '.tmp', text, err => {
    if (err) { console.error('[db] ошибка записи', err.message); saving = false; dirty = true; if (!saveTimer) saveTimer = setTimeout(flush, 5000); return; }
    fs.rename(DB_FILE + '.tmp', DB_FILE, () => { saving = false; });
  });
}
// Синхронная запись при остановке: через временный файл, чтобы обрыв не оставил полфайла.
function flushSync() { try { fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); dirty = false; } catch (e) { console.error('[db] ошибка записи', e.message); } }
// Копия базы рядом с основной: раз в сутки и при старте.
function backupDb() { try { if (fs.existsSync(DB_FILE)) { JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); fs.copyFileSync(DB_FILE, BAK_FILE + '.tmp'); fs.renameSync(BAK_FILE + '.tmp', BAK_FILE); } } catch (e) { console.error('[db] копия не сделана:', e.message); } }
backupDb(); setInterval(backupDb, 24 * 3600e3).unref();

// ───── утилиты
const now = () => Date.now();
const id = () => crypto.randomBytes(8).toString('base64url');
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
class PubError extends Error {}
const fail = msg => { throw new PubError(msg); };
const need = (cond, msg) => { if (!cond) fail(msg || 'Некорректный запрос'); };
const str = (v, max = 256) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '');
const int = (v, min, max, def = 0) => { v = Math.floor(Number(v)); return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def; };
const today = (t = now()) => new Date(t).toISOString().slice(0, 10);
const isUpload = u => typeof u === 'string' && /^\/u\/[\w-]+\.[a-z0-9]{1,8}$/.test(u);
const USERNAME_RE = /^[a-z][a-z0-9_]{2,31}$/i;

// ───── соединения
const metrics = { rpc: 0, errors: 0, started: Date.now(), perMin: [] };
const conns = new Map();     // userId -> Set(conn)
const connById = new Map();  // connId -> conn
function emit(uid, ev, d) {
  const set = conns.get(uid); if (!set) return;
  const s = JSON.stringify({ ev, d });
  for (const c of set) c.raw(s);
}
function emitAll(ev, d) { const s = JSON.stringify({ ev, d }); for (const set of conns.values()) for (const c of set) c.raw(s); }
const isOnline = uid => conns.has(uid);
let offlineHook = null; const setOfflineHook = f => { offlineHook = f; };
let msgHook = null; const setMsgHook = f => { msgHook = f; };      // о каждом новом сообщении каждому получателю, в сети он или нет (уведомления в приложении для Android)      // куда сообщать о письме человеку без открытых соединений (уведомления)
// Число ключей в большом объекте (участники сообщества). Object.keys(…).length на 100 тысячах участников — это миллисекунды,
// а считается оно на каждое сообщение каждому получателю. Большие объекты пересчитываем не чаще раза в 3 секунды.
const sizeCache = new WeakMap();
function size(o) {
  if (!o) return 0;
  const c = sizeCache.get(o), t = Date.now();
  if (c && t - c.at < 3000) return c.n;
  const n = Object.keys(o).length;
  if (n > 500) sizeCache.set(o, { n, at: t }); else if (c) sizeCache.delete(o);
  return n;
}

// ───── статистика по дням
function day() { const k = today(); return (db.daily[k] = db.daily[k] || { msgs: 0, regs: 0, dau: [] }); }
let dauKey = '', dauSet = null;
function touchDau(uid) { const d = day(), k = today(); if (dauKey !== k) { dauKey = k; dauSet = new Set(d.dau); } if (!dauSet.has(uid)) { dauSet.add(uid); d.dau.push(uid); } }

// ───── пользователи
const byName = new Map(); // username(lower) -> userId
for (const u of Object.values(db.users)) if (u.username) byName.set(u.username.toLowerCase(), u.id);
const DEFAULT_PRIVACY = { phone: 'none', lastSeen: 'all', avatar: 'all', bio: 'all', calls: 'all', msgs: 'all', invites: 'all', stories: 'all' };
// Подписка: тарифы plus < pro < max. Старый «Премиум» без тарифа считается тарифом Plus.
// Пробный период — только Plus; старые записи без trialTier тоже трактуем как Plus.
const TIERS = { plus: 1, pro: 2, max: 3 };
const isPremium = u => !!u && ((u.premiumUntil || 0) > now() || (u.trialUntil || 0) > now());
function tierOf(u) {
  if (!u) return null;
  let t = (u.premiumUntil || 0) > now() ? (TIERS[u.premiumTier] ? u.premiumTier : 'plus') : null;
  const trial = (u.trialUntil || 0) > now() ? (TIERS[u.trialTier] ? u.trialTier : 'plus') : null;
  if (trial && (!t || TIERS[t] < TIERS[trial])) t = trial;
  return t;
}
let cosHook = null, selfHook = null; const setCosHook = f => { cosHook = f; }, setSelfHook = f => { selfHook = f; };      // украшения из магазина (server/shop.js)
// Кто «побыл рядом» за последние сутки (server/quiet.js).
// ВНИМАНИЕ: у одного человека поле near занято координатами «Я рядом» (server/nearby.js) — это объект {lat,lon,ts},
// а отметки «побыть рядом» — массив. Спутать их легко, и одна ошибка роняет весь вход в аккаунт.
// Поэтому массив берём только если это действительно массив; старое поле-объект при этом не трогаем.
const nearList = u => (Array.isArray(u && u.near) ? u.near : []);
const nearOf = u => { const l = nearList(u).filter(x => x && now() - x.ts < 864e5); return l.length ? l : undefined; };
// Что о прочтении видно другим. У человека в режиме инкогнито своя отметка (read) двигается, а видимая остальным (pr) — нет.
const pubRead = o => (o.pr === undefined ? o.read : o.pr) || 0;
function canSee(u, viewerId, key) {
  if (u.id === viewerId) return true;
  if (u.incog && key === 'lastSeen') return false;      /* инкогнито: «в сети» и время захода не видит никто */
  const p = (u.privacy || {})[key] || DEFAULT_PRIVACY[key];
  return p === 'all' || (p === 'contacts' && (u.contacts || []).includes(viewerId));
}
// ───── расширенные лимиты (Премиум): звонки и личные сообщения + исключения
const inList = (u, vid) => !!(u.contacts || []).includes(vid);
const inEx = (u, key, vid) => (((u.privacy || {})[key + 'Ex']) || []).includes(vid);
function canCallUser(u, vid) {
  if (!u || !vid || u.id === vid) return true;
  if (inEx(u, 'calls', vid)) return true;
  const p = (u.privacy || {}).calls || DEFAULT_PRIVACY.calls;
  if (p === 'all') return true;
  if (p === 'contacts') return inList(u, vid);
  return false;      // 'none'
}
// Итог для первого сообщения в личку: 'ok' — писать можно, 'paid' — за листики, 'deny' — нельзя.
function canMsgUser(u, vid, hasThread) {
  if (!u || !vid || u.id === vid) return 'ok';
  if (inEx(u, 'msgs', vid)) return 'ok';
  if (hasThread) return 'ok';              // она(он) уже писал(а) в этот чат — отвечать можно всегда
  const p = (u.privacy || {}).msgs || DEFAULT_PRIVACY.msgs;
  if (p === 'none') return 'deny';          // совсем никто, кроме исключений и уже открытой переписки
  if (inList(u, vid)) return 'ok';          // контакты пишут всегда (кроме «Никто»)
  if (p === 'all') return 'ok';
  if (p === 'contacts_premium') return isPremium(db.users[vid]) ? 'ok' : 'deny';
  if (p === 'paid') return 'paid';
  return 'deny';                           // 'contacts'
}
function badges(u) {
  const b = [...(u.badges || [])];
  const tier = tierOf(u); if (tier) b.push(tier === 'plus' ? 'premium' : tier);
  if (u.bot || ROBOTS.has(u.id)) b.push('bot');
  if (u.snowWin) b.push('snow');
  { const sb = u.cos && shopHooks.badge(u); if (sb) b.push('shop_' + sb); }      // значок из магазина: украшение, а не подтверждение      // золотой значок десятки лучших в «Снежном коме»
  if (u.label && (u.label.t || u.label.e)) b.push({ t: u.label.t, e: u.label.e, c: u.label.c || 0 });      // особый статус от администрации — плашка рядом с именем
  return b;
}
let shopHooks = { badge: () => null, col: () => [] }; const setShopHooks = h => { shopHooks = h; }; const collection = u => shopHooks.col(u);
let noHook = () => undefined; const setNoHook = f => { noHook = f; };      // номер «первого» в профиле считает server/calm.js
function pubUser(u, vid) {
  if (!u) return null;
  if (u.deleted) return { id: u.id, name: 'Удалённый аккаунт', deleted: true, color: 0 };
  const o = { id: u.id, username: u.username, name: u.name, last: u.last, color: u.color || 0, badges: badges(u), status: u.status, bot: u.bot || undefined, cmds: u.cmds, app: u.app, no: noHook(u), since: u.bot ? undefined : u.created };
  if (canSee(u, vid, 'avatar')) { o.avatar = u.avatar; o.avatars = u.avatars; }
  if (canSee(u, vid, 'bio')) { o.bio = u.bio; o.links = u.links; o.city = u.city; o.birthday = u.id === vid || !u.birthday ? u.birthday : '2000' + u.birthday.slice(4); o.tz = u.tz; }      // чужим — только день и месяц, год рождения не отдаём
  if (canSee(u, vid, 'phone')) o.phone = u.phone;
  if (canSee(u, vid, 'lastSeen')) { o.online = u.bot ? true : isOnline(u.id); o.seen = u.seen; } else o.hidden = true;
  if (u.profile) o.profile = u.profile;
  if (u.pubKey) o.pubKey = u.pubKey;
  if (u.playing) o.playing = u.playing;
  if (u.biz && (u.biz.addr || u.biz.hours || u.biz.site)) o.biz = { addr: u.biz.addr || '', hours: u.biz.hours || '', site: u.biz.site || '' };
  if (cosHook && u.cos) { const cos = cosHook(u); if (cos) o.cos = cos; }
  if (u.private && u.id !== vid && !(u.contacts || []).includes(vid)) { delete o.bio; delete o.links; delete o.city; delete o.birthday; o.private = true; }
  return o;
}
// Владельцы сервиса: id аккаунтов через запятую в переменной OWNERS. Они всегда главные админы,
// их роль никто не может снять, и только они могут менять роль других главных админов.
const OWNERS = new Set(String(process.env.OWNERS || '').split(',').map(s => s.trim()).filter(Boolean));
const isOwner = u => !!u && OWNERS.has(u.id);
// Кто может выдавать листики и подписку из админки: id аккаунтов через запятую в LEAF_ADMINS. Не задано — владельцы сервиса (OWNERS).
// Остальной администрации это закрыто: иначе листики печатаются себе и друзьям, и покупать их незачем.
const LEAF_ADMINS = new Set(String(process.env.LEAF_ADMINS || '').split(',').map(s => s.trim()).filter(Boolean));
const canGrant = u => !!u && (LEAF_ADMINS.size ? LEAF_ADMINS.has(u.id) : OWNERS.size ? isOwner(u) : u.admin === 'superadmin');      // на своём сервере без настроек — главные админы
// Перенос записей из своего канала в другой сети (scripts/tg-import.js). Людям из IMPORTERS (id через запятую) и владельцам
// можно ставить записи и клипы с исходной датой, прикладывать видео и голосовые и не упираться в дневной лимит.
const IMPORTERS = new Set(String(process.env.IMPORTERS || '').split(',').map(s => s.trim()).filter(Boolean));
const canImport = u => !!u && (IMPORTERS.has(u.id) || isOwner(u));
// Аккаунты редакции с автоматическими подборками: рядом с именем честно стоит значок «Бот».
const ROBOTS = new Set(String(process.env.ROBOTS || '').split(',').map(s => s.trim()).filter(Boolean));
const POLICY = '2026-11-16';      // редакция политики конфиденциальности (public/privacy.html); сменили текст — смените дату, и приложение спросит согласие заново
function selfUser(u) {
  return { ...pubUser(u, u.id), incog: u.incog || undefined, near: nearOf(u), policy: (u.policy || {}).v, policyNeed: POLICY, phone: u.phone, email: u.email, tg: u.tg ? u.tg.username || true : undefined, stars: u.stars || 0, premiumUntil: Math.max(u.premiumUntil || 0, u.trialUntil || 0) || undefined, tier: tierOf(u) || undefined, ...(selfHook ? selfHook(u) : null), privacy: { ...DEFAULT_PRIVACY, ...u.privacy }, contacts: u.contacts || [], blocked: u.blocked || [], totp: !!u.totpOn, hasPassword: !!u.pass, admin: u.admin, owner: isOwner(u) || undefined, grant: canGrant(u) || undefined, autodelete: u.autodelete || 6, recoveryLeft: (u.recovery || []).length, biz: u.biz || undefined, tgBridge: u.tg ? u.tgBridge !== false : undefined, private: !!u.private, hideMeta: !!u.hideMeta, lastDaily: u.lastDaily, dailyRun: u.dailyRun || 0, muted: u.muted > now() ? u.muted : undefined, taps: u.tapDay === today() ? u.taps : 0 };
}
// Кому рассылать «в сети / изменил профиль»: только тем, кто этого человека действительно видит — собеседникам, контактам
// и участникам небольших общих чатов и серверов. Рассылка «всем подключённым» на каждое подключение — это N² и смерть при первом же наплыве.
const AUDIENCE_GROUP = 300, AUDIENCE_MAX = 3000;
function audience(u) {
  const out = new Set();
  const add = ids => { for (const x of ids) { if (out.size >= AUDIENCE_MAX) return; if (x !== u.id && conns.has(x)) out.add(x); } };
  if (conns.size <= AUDIENCE_GROUP) { add(conns.keys()); return out; }          // маленькая тусовка — видят все, как раньше
  const small = o => { let n = 0; for (const k in o) if (++n > AUDIENCE_GROUP) return null; return Object.keys(o); };      // большие сообщества не перебираем вовсе
  for (const cid of u.chats || []) { const c = db.chats[cid], ids = c && c.members && small(c.members); if (ids) add(ids); }
  for (const sid of u.servers || []) { const s = db.servers[sid], ids = s && small(s.members); if (ids) add(ids); }
  add(u.contacts || []);
  return out;
}
function broadcastUser(u) { for (const uid of audience(u)) emit(uid, 'user', pubUser(u, uid)); }

// ───── чаты и права
const dmId = (a, b) => 'dm_' + [a, b].sort().join('_');
// chat.st может отсутствовать у служебных комнат (игры «Рейв») — без этой подстраховки одно такое
// поле роняло userChats(), и человек при входе видел вечную загрузку вместо чатов.
const st = (chat, uid) => { const m = (chat.st = chat.st && typeof chat.st === 'object' ? chat.st : {}); return (m[uid] = m[uid] || { read: 0 }); };
const DEFAULT_RIGHTS = { admin: { send: 1, pin: 1, info: 1, invite: 1, ban: 1, del: 1, promote: 0, audit: 1, mention: 1, voice: 1 }, mod: { send: 1, pin: 1, info: 0, invite: 1, ban: 1, del: 1, promote: 0, audit: 1, mention: 0, voice: 1 } };

function sPerms(s, uid) {
  const m = s.members[uid]; if (!m) return null;
  if (s.owner === uid) return { admin: true };
  const p = {};
  for (const r of s.roles) if (r.id === 'everyone' || m.roles.includes(r.id)) for (const k in r.perms) if (r.perms[k]) p[k] = true;
  return p;
}
function sCan(s, uid, act, chat) {
  const p = sPerms(s, uid); if (!p) return false;
  if (p.admin) return true;
  switch (act) {
    case 'view': return !chat || !chat.allow || !chat.allow.length || chat.allow.some(r => s.members[uid].roles.includes(r));
    case 'send': return !!p.send && !s.members[uid].muted && !(chat && (chat.kind === 'announce' || chat.kind === 'rules') && !p.msgs);
    case 'pin': case 'del': return !!p.msgs;
    case 'info': return !!p.channels;
    case 'promote': return !!p.roles;
    default: return !!p[act];
  }
}
function membersOf(chat) {
  if (chat.server) { const s = db.servers[chat.server]; return s ? Object.keys(s.members).filter(u => sCan(s, u, 'view', chat)) : []; }
  return Object.keys(chat.members);
}
function isMember(chat, uid) {
  if (chat.server) { const s = db.servers[chat.server]; return !!s && !!s.members[uid] && sCan(s, uid, 'view', chat); }
  return !!chat.members[uid];
}
// Мут участника в группе или канале: хранится в самом чате, поэтому выйти и зайти заново, чтобы его сбросить, не получится.
const chatMuted = (chat, uid) => { const t = (chat.mutes || {})[uid]; return t > now() ? t : 0; };
// Мут от администрации сервиса: человек читает, но нигде ничего не публикует.
function needVoice(u) { if (u && u.muted > now()) fail('Администрация выдала вам мут до ' + new Date(u.muted).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }) + ' (МСК). Помолчите, это полезно.'); }
function can(chat, uid, act) {
  if (chat.server) return sCan(db.servers[chat.server], uid, act, chat);
  const m = chat.members[uid]; if (!m) return false;
  if (chat.type === 'dm' || chat.type === 'secret' || chat.type === 'saved') return act === 'send' || act === 'pin';
  if (m.role === 'owner') return true;
  if (act === 'send' && chatMuted(chat, uid)) return false;
  if (m.role === 'admin' || m.role === 'mod') { const r = { ...DEFAULT_RIGHTS[m.role], ...(m.rights || {}) }; return !!r[act]; }
  if (chat.type !== 'group') return false;
  if (act === 'send') return !m.pending && (chat.perms || {}).send !== false;
  if (act === 'pin' || act === 'info' || act === 'invite') return !!(chat.perms || {})[act];
  return false;
}
function myRole(chat, uid) {
  if (chat.server) { const s = db.servers[chat.server]; return s.owner === uid ? 'owner' : (sCan(s, uid, 'del') ? 'admin' : 'member'); }
  return (chat.members[uid] || {}).role;
}
function audit(target, by, act, d) {
  target.audit = target.audit || [];
  target.audit.push({ ts: now(), by, act, d });
  if (target.audit.length > 500) target.audit.splice(0, target.audit.length - 500);
}

// ───── представления
function pollView(p, uid) {
  const counts = p.opts.map(() => 0); let total = 0;
  const voters = p.anon ? undefined : p.opts.map(() => []);
  for (const u in p.votes) { total++; for (const i of p.votes[u]) { counts[i]++; if (voters) voters[i].push(u); } }
  const mine = p.votes[uid];
  const closed = p.closed || (p.closeAt && p.closeAt < now());
  return { q: p.q, opts: p.opts, multi: p.multi, anon: p.anon, quiz: p.quiz, closeAt: p.closeAt, closed, counts, total, mine, voters, correct: p.quiz && (mine || closed) ? p.correct : undefined, explain: p.quiz && (mine || closed) ? p.explain : undefined };
}
function msgView(m, uid) {
  if (!m) return null;
  const v = { ...m };
  delete v.hid; delete v.hist; delete v.clicks; delete v.src; delete v.ytv; delete v.akey; delete v.capText;
  if (m.views) v.views = m.views.length;
  if (m.poll) v.poll = pollView(m.poll, uid);
  if (m.once) { delete v.media; v.kind = m.type; v.type = 'once'; v.once = m.onceAt ? 'seen' : 'new'; }      // одноразовое: адрес файла не уходит никому, пока получатель не откроет
  return v;
}
function lastVisible(chat, uid) {
  const arr = db.msgs[chat.id] || [], s = st(chat, uid), isForum = chat.kind === 'forum';
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (m.seq <= (s.cleared || 0)) return null;
    if ((m.thread && !isForum) || (m.hid && m.hid.includes(uid))) continue;
    return m;
  }
  return null;
}
function unreadCount(chat, uid) {
  const arr = db.msgs[chat.id] || [], s = st(chat, uid); let n = 0;
  for (let i = arr.length - 1; i >= 0 && n < 999; i--) {
    const m = arr[i];
    if (m.seq <= s.read || m.seq <= (s.cleared || 0)) break;
    if (m.thread || m.from === uid || (m.hid && m.hid.includes(uid))) continue;
    n++;
  }
  return n;
}
// «Огонёк» (серия переписки), как в TikTok. Считается в личных и секретных чатах и в группах, день — по Москве.
//   Личный чат: день засчитан, когда написали оба. Группа: когда написали хотя бы двое разных людей.
//   Огонёк виден с первого же засчитанного дня. Пропустили день — серия сгорает в полночь и начинается заново.
//   chat.sk = { n — дней подряд, last — последний засчитанный день, by — кто писал сегодня, best — рекорд }
const dayMsk = (shift = 0) => today(now() + 3 * 3600e3 + shift * 864e5);
const streakable = chat => !chat.server && (chat.type === 'dm' || chat.type === 'secret' || chat.type === 'group');
const streakDone = (chat, by) => {      // выполнено ли на сегодня условие; by — { человек: день }
  const d = dayMsk(), wrote = Object.keys(by).filter(u => by[u] === d && chat.members[u]);
  if (chat.type === 'group') return wrote.length >= 2;
  const ids = Object.keys(chat.members); return ids.length === 2 && ids.every(u => by[u] === d);
};
function touchStreak(chat, from) {
  const d = dayMsk(), k = chat.sk || (chat.sk = { n: 0, last: '', by: {} });
  if (k.by[from] === d) return false;
  for (const u of Object.keys(k.by)) if (k.by[u] !== d) delete k.by[u];      // вчерашние отметки больше не нужны
  k.by[from] = d;
  if (k.last === d || !streakDone(chat, k.by)) return false;
  if (k.last !== dayMsk(-1) && k.n >= 2) k.old = { n: k.n, last: k.last };      // серия сгорела и начинается заново — прежнюю ещё можно восстановить
  k.n = k.last === dayMsk(-1) ? (k.n || 0) + 1 : 1; k.last = d; k.best = Math.max(k.best || 0, k.n);
  return true;
}
// ───── Восстановление огонька: сгоревшую серию можно вернуть в течение FIX_DAYS дней, каждому человеку — FIX_MAX раз в календарный месяц.
const FIX_MAX = 3, FIX_DAYS = 3;
const streakAlive = k => !!k && k.n > 0 && (k.last === dayMsk() || k.last === dayMsk(-1));
function streakLost(chat) {      // { n, last } сгоревшей серии, которую ещё можно вернуть
  const k = chat.sk; if (!k || !streakable(chat)) return null;
  const src = streakAlive(k) ? k.old : (k.n >= 2 ? { n: k.n, last: k.last } : k.old);
  return src && src.n >= 2 && src.last >= dayMsk(-1 - FIX_DAYS) ? src : null;
}
const fixLeft = u => { const f = u && u.skFix; return Math.max(0, FIX_MAX - (f && f.m === dayMsk().slice(0, 7) ? f.n : 0)); };
function streakRestore(chat, uid) {
  const u = db.users[uid], lost = streakLost(chat);
  if (!lost) fail('Восстанавливать нечего: огонёк можно вернуть в течение трёх дней после того, как он погас');
  if (!fixLeft(u)) fail('В этом месяце вы уже восстановили огонёк три раза. Новые попытки появятся первого числа');
  const k = chat.sk;
  if (streakAlive(k)) k.n += lost.n; else { k.n = lost.n; k.last = dayMsk(-1); }      // серия снова «вчерашняя»: сегодня её осталось продлить
  delete k.old; k.best = Math.max(k.best || 0, k.n);
  const m = dayMsk().slice(0, 7); u.skFix = { m, n: (u.skFix && u.skFix.m === m ? u.skFix.n : 0) + 1 };
  service(chat, uid, `восстановил(а) огонёк: снова ${k.n} 🔥`); emitChat(chat); save();
  return k.n;
}
// ───── Питомец серии: растёт от общения двоих. Каждый день три задания, за выполненные обоими — очки роста; каждые 100 очков — новый облик.
//   chat.pet = { name, xp, day, m: { человек: сообщений сегодня }, p: { человек: публикаций сегодня }, done: { задание: 1 } }
const PET_TASKS = [{ k: 'm1', xp: 1, need: 1, f: 'm' }, { k: 'p2', xp: 2, need: 2, f: 'p' }, { k: 'm10', xp: 4, need: 10, f: 'm' }];
const PET_STEP = 100;
const petable = chat => !chat.server && (chat.type === 'dm' || chat.type === 'secret') && Object.keys(chat.members).length === 2 && Object.keys(chat.members).every(u => db.users[u] && !db.users[u].bot);
function petTouch(chat, from, m) {      // сообщение засчитано; возвращает true, если питомец сменил облик
  const d = dayMsk(), p = chat.pet || (chat.pet = { xp: 0 }); if (p.day !== d) { p.day = d; p.m = {}; p.p = {}; p.done = {}; }
  p.m[from] = (p.m[from] || 0) + 1;
  if (m.fwd || m.media || m.album || m.files || /https?:\/\//.test(m.text || '')) p.p[from] = (p.p[from] || 0) + 1;      // публикация: пересланный пост, фото, видео или ссылка
  const ids = Object.keys(chat.members), before = Math.floor((p.xp || 0) / PET_STEP);
  for (const t of PET_TASKS) if (!p.done[t.k] && ids.every(u => (p[t.f][u] || 0) >= t.need)) { p.done[t.k] = 1; p.xp = (p.xp || 0) + t.xp; }
  return Math.floor(p.xp / PET_STEP) > before;
}
function petView(chat, uid) {
  const p = chat.pet || {}, cur = p.day === dayMsk(), peer = Object.keys(chat.members).find(u => u !== uid);
  const cnt = (f, u) => (cur && p[f] && p[f][u]) || 0;
  return { name: p.name || '', xp: p.xp || 0, step: PET_STEP, tasks: PET_TASKS.map(t => ({ k: t.k, xp: t.xp, need: t.need, done: cur && !!(p.done || {})[t.k], me: Math.min(t.need, cnt(t.f, uid)), peer: Math.min(t.need, cnt(t.f, peer)) })) };
}
// { n, day, hot, me }: hot — сегодня серия уже продлена, иначе она сгорит в полночь; me — этот человек сегодня уже писал.
// day нужен приложению, чтобы после полуночи самому понять, что огонёк остыл или сгорел, не дожидаясь сервера.
function streakOf(chat, uid) {
  const k = chat.sk; if (!k || !k.n || !streakable(chat)) return null;
  const d = dayMsk(), hot = k.last === d; if (!hot && k.last !== dayMsk(-1)) return null;
  return { n: k.n, day: k.last, hot, me: !!uid && (k.by || {})[uid] === d };
}
const STREAK_MARKS = new Set([3, 7, 10, 30, 50, 100, 150, 200, 300, 365, 500, 1000]);
function streakNote(chat) {      // подпись в чате: огонёк зажёгся или дошёл до круглого числа
  const k = chat.sk; if (!k || !db.chats[chat.id]) return;
  const days = n => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'день' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'дня' : 'дней'}`;
  if (k.n === 1 && chat.type !== 'group') service(chat, null, '🔥 Огонёк зажжён! Пишите друг другу каждый день, чтобы он не погас');
  else if (STREAK_MARKS.has(k.n)) service(chat, null, `🔥 Огонёк горит ${days(k.n)} подряд!`);
  emitChat(chat);
}
// ───── Файлы, на которые больше никто не ссылается
// Удалили сообщение, запись, клип, чат или аккаунт — их файлы нужно стереть, иначе хранилище забьётся мёртвым грузом.
// Но один файл может стоять в нескольких местах (пересланное сообщение, запись ленты и клип разом), поэтому файлы
// сначала попадают в список кандидатов, а через минуту сверяются со всей базой: стирается только то, на что не осталось ни одной ссылки.
const FILE_DELAY = Number(process.env.FILE_DELAY_MS) || 60000;
const FILE_RE = /\/u\/([\w-]+\.[a-z0-9]{1,8})(?![\w.-])/g;
const FREE_TEXT = new Set(['text', 'enc', 'about', 'bio', 'title', 'name', 'caption', 'html']);      // здесь адрес файла мог напечатать человек — это не вложение
function filesIn(x) {
  const out = new Set(); if (x == null) return out;
  const s = typeof x === 'string' ? x : JSON.stringify(x, (k, v) => (FREE_TEXT.has(k) ? undefined : v)) || '';
  for (const m of s.matchAll(FILE_RE)) out.add(m[1]);
  return out;
}
const fileTrash = new Set(); let fileTimer = null;
function releaseFiles(...things) {
  for (const x of things) for (const n of filesIn(x)) fileTrash.add(n);
  if (fileTrash.size && !fileTimer) { fileTimer = setTimeout(sweepFiles, FILE_DELAY); fileTimer.unref(); }
}
function sweepFiles() {
  fileTimer = null; if (!fileTrash.size) return 0;
  const names = [...fileTrash]; fileTrash.clear();
  const blob = JSON.stringify(db); let n = 0;
  for (const name of names) {
    if (blob.includes('/u/' + name)) continue;          // файл ещё где-то нужен
    fs.unlink(path.join(UPLOADS, name), () => {}); Cloud.dropUpload(name); n++;
  }
  if (n) console.log(`[files] стёрто файлов, на которые не осталось ссылок: ${n}`);
  return n;
}
const dropUpload = url => releaseFiles(String(url || ''));
function chatView(chat, uid) {
  const s = st(chat, uid);
  const v = { id: chat.id, type: chat.type, title: chat.title, about: chat.about, avatar: chat.avatar, username: chat.username, pub: chat.pub, created: chat.created, seq: chat.seq,
    last: msgView(lastVisible(chat, uid), uid), unread: unreadCount(chat, uid), mentions: s.mentions || 0, read: s.read, mute: s.mute, archived: s.archived, pin: s.pin, draft: s.draft, notif: s.notif,
    pinned: chat.pinned, ttl: chat.ttl, slow: chat.slow, verified: chat.verified };
  if (chat.server) {
    Object.assign(v, { server: chat.server, kind: chat.kind, cat: chat.cat, pos: chat.pos, topic: chat.topic, allow: chat.allow });
    const srv = db.servers[chat.server];
    v.can = { send: sCan(srv, uid, 'send', chat), del: sCan(srv, uid, 'del'), pin: sCan(srv, uid, 'pin'), info: sCan(srv, uid, 'info'), voice: sCan(srv, uid, 'voice'), mention: sCan(srv, uid, 'mention') };
  } else {
    v.count = size(chat.members);
    v.role = (chat.members[uid] || {}).role;
    v.pending = (chat.members[uid] || {}).pending;
    if (chatMuted(chat, uid)) v.muted = chatMuted(chat, uid);
    if (chat.type === 'dm' || chat.type === 'secret') v.peer = Object.keys(chat.members).find(u => u !== uid) || uid;
    if (chat.sk) { const k = streakOf(chat, uid); if (k) { v.streak = k; k.best = chat.sk.best || k.n; } const lost = streakLost(chat); if (lost) v.lost = { n: lost.n, plus: streakAlive(chat.sk) ? chat.sk.n : 0 }; if (k || lost) v.fix = fixLeft(db.users[uid]); }
    if (petable(chat)) v.pet = petView(chat, uid);
    if (chat.type === 'secret') {
      v.keys = chat.keys; v.by = chat.by;
      // Своя резервная копия ключа: нужна, чтобы новой вкладке или обновлённой странице было что восстановить
      // (сама копия — шифротекст, сервер её не читает). Чужая копия не отдаётся никогда.
      const b = chat.bak && chat.bak[uid]; if (b) v.bak = { at: b.at };
    }
    if (chat.type === 'group' || chat.type === 'channel') {
      Object.assign(v, { perms: chat.perms, sign: chat.sign, approval: chat.approval, captcha: chat.captcha, price: chat.price, rules: chat.rules, color: chat.color });
      v.can = { send: can(chat, uid, 'send'), del: can(chat, uid, 'del'), pin: can(chat, uid, 'pin'), info: can(chat, uid, 'info'), invite: can(chat, uid, 'invite'), ban: can(chat, uid, 'ban'), promote: can(chat, uid, 'promote'), audit: can(chat, uid, 'audit'), mention: can(chat, uid, 'mention') };
      if (v.can.info) { v.automod = chat.automod; v.reqs = (chat.reqs || []).length; v.rss = chat.rss; }
    }
    if (chat.type !== 'channel' && chat.type !== 'saved') {
      let pr = 0, pd = 0, n = 0;
      for (const u in chat.members) { if (u === uid || ++n > 300) continue; const o = chat.st[u]; if (o) { const r = pubRead(o), hid = (db.users[u] || {}).incog; if (r > pr) pr = r; if (!hid && (o.deliv || 0) > pd) pd = o.deliv; } }
      v.peerRead = pr; v.peerDeliv = Math.max(pd, pr);
    }
  }
  return v;
}
function emitChat(chat, uids) { for (const u of uids || membersOf(chat)) if (isOnline(u)) emit(u, 'chat', chatView(chat, u)); }

// ───── сообщения
const MSG_FIELDS = ['near', 'text', 'media', 'reply', 'quote', 'fwd', 'poll', 'thread', 'btn', 'silent', 'sticker', 'loc', 'contact', 'enc', 'title', 'as', 'via', 'hook', 'call', 'act', 'dice', 'album', 'fx', 'gift', 'tags', 'rq', 'sig', 'link', 'once', 'files', 'note', 'present', 'duel', 'cap', 'lobby', 'rave'];
const expiring = [];
for (const cid in db.msgs) for (const m of db.msgs[cid]) if (m.exp) expiring.push({ c: cid, i: m.id, at: m.exp });
const hooks = { afterPost: [], userGone: [] };

function findMsg(chatId, mid) { return (db.msgs[chatId] || []).find(m => m.id === mid); }
function mentionedUsers(chat, from, text) {
  const out = new Set(); let all = false;
  if (!text) return { out, all };
  for (const m of text.matchAll(/@([a-zA-Z0-9_]{3,32})/g)) {
    const n = m[1].toLowerCase();
    if (n === 'all' || n === 'everyone' || n === 'here') { if (from && (can(chat, from, 'mention') || (chat.type === 'group' && size(chat.members) <= 50))) all = n; continue; }
    const uid = byName.get(n); if (uid) out.add(uid);
  }
  return { out, all };
}
function postMessage(chat, from, p, o = {}) {
  const arr = (db.msgs[chat.id] = db.msgs[chat.id] || []);
  const m = { id: id(), seq: (chat.seq = (chat.seq || 0) + 1), chat: chat.id, from, ts: o.ts > 0 && o.ts < now() ? o.ts : now(), type: p.type || 'text' };      // o.ts — дата исходной записи (автопостинг старых материалов)
  for (const k of MSG_FIELDS) if (p[k] !== undefined && p[k] !== null && p[k] !== '' && p[k] !== false) m[k] = p[k];
  const ttl = p.ttl || chat.ttl;
  if (ttl && m.type !== 'service') { m.exp = m.ts + ttl * 1000; expiring.push({ c: chat.id, i: m.id, at: m.exp }); }
  arr.push(m);
  if (m.type !== 'service' && from && !o.quiet && petable(chat) && !isRobot(from) && petTouch(chat, from, m)) setImmediate(() => { try { service(chat, null, `🌱 ${(chat.pet || {}).name || 'Искорка'} подрос(ла): новый облик!`); emitChat(chat); } catch (e) { console.error('[pet]', e.message); } });
  if (streakable(chat) && m.type !== 'service' && from && !o.quiet) { const fu = db.users[from]; if (fu && !fu.bot && !isRobot(from) && touchStreak(chat, from)) setImmediate(() => { try { streakNote(chat); } catch (e) { console.error('[streak]', e.message); } }); }
  let root = null;
  if (m.thread) { root = findMsg(chat.id, m.thread); if (root) { root.tcount = (root.tcount || 0) + 1; root.tlast = m.ts; } }
  const { out: ment, all } = m.enc ? { out: new Set() } : mentionedUsers(chat, from, m.text);
  if (m.reply) { const r = findMsg(chat.id, m.reply); if (r && r.from !== from) ment.add(r.from); }
  day().msgs++;
  const members = membersOf(chat);
  for (const uid of members) {
    const s = st(chat, uid);
    if (uid === from) { if (!m.thread) { s.read = m.seq; if (s.pr !== undefined) s.pr = m.seq; /* ответил — значит прочитал, и в инкогнито тоже */ } s.hide = false; continue; }
    const mention = m.type !== 'service' && (ment.has(uid) || (all && (all !== 'here' || isOnline(uid))));
    if (mention) s.mentions = (s.mentions || 0) + 1;
    if (!m.thread) {
      s.hide = false;
      if (s.archived && (mention || !(s.mute > now()))) s.archived = false;
    }
    if (isOnline(uid)) { s.deliv = m.seq; emit(uid, 'msg', { chat: chatView(chat, uid), msg: msgView(m, uid), root: root ? msgView(root, uid) : undefined, mention }); }
    else if (offlineHook && m.type !== 'service') { try { offlineHook(uid, chat, m, mention, s); } catch (e) { console.error('[push]', e.message); } }
    if (msgHook && m.type !== 'service') { try { msgHook(uid, chat, m, mention, s); } catch (e) { console.error('[notify]', e.message); } }
  }
  if (isOnline(from)) emit(from, 'msg', { chat: chatView(chat, from), msg: msgView(m, from), root: root ? msgView(root, from) : undefined });
  save();
  if (!o.quiet) for (const h of hooks.afterPost) { try { h(chat, m); } catch (e) { console.error('[hook]', e); } }
  return m;
}
function service(chat, from, text, extra) { return postMessage(chat, from, { type: 'service', text, ...extra }, { quiet: true }); }
function updateMsg(chat, m) { for (const u of membersOf(chat)) if (isOnline(u)) emit(u, 'msg.upd', { chat: chat.id, msg: msgView(m, u) }); save(); }
function deleteMessages(chat, ids) {
  const arr = db.msgs[chat.id] || []; const set = new Set(ids); const gone = [], dead = [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (set.has(m.id) || (m.thread && set.has(m.thread))) {
      gone.push(m.id); dead.push(m); arr.splice(i, 1);
      if (m.thread && !set.has(m.thread)) { const r = findMsg(chat.id, m.thread); if (r && r.tcount) { r.tcount--; updateMsg(chat, r); } }
    }
  }
  if (!gone.length) return gone;
  releaseFiles(dead);
  if (chat.pinned) chat.pinned = chat.pinned.filter(x => !set.has(x));
  for (const u of membersOf(chat)) if (isOnline(u)) emit(u, 'msg.del', { chat: chatView(chat, u), ids: gone });
  save();
  return gone;
}

// ───── общий список чатов пользователя
function userChats(u) {
  const out = [];
  for (const cid of u.chats || []) { const c = db.chats[cid]; if (c && c.members[u.id] && !st(c, u.id).hide) out.push(c); }
  for (const sid of u.servers || []) { const s = db.servers[sid]; if (!s) continue; for (const cid of s.channels) { const c = db.chats[cid]; if (c && sCan(s, u.id, 'view', c)) out.push(c); } }
  return out;
}
function addToChat(chat, uid, role = 'member', extra) {
  chat.members[uid] = { role, at: now(), ...extra };
  const u = db.users[uid]; u.chats = u.chats || [];
  if (!u.chats.includes(chat.id)) u.chats.push(chat.id);
  st(chat, uid).read = chat.seq || 0; if (st(chat, uid).pr !== undefined) st(chat, uid).pr = chat.seq || 0;      /* ответил — значит прочитал, тут скрывать нечего */
  chat.joins = chat.joins || {}; chat.joins[today()] = (chat.joins[today()] || 0) + 1;
}
function removeFromChat(chat, uid) {
  delete chat.members[uid]; if (chat.st) delete chat.st[uid];
  const u = db.users[uid]; if (u && u.chats) u.chats = u.chats.filter(x => x !== chat.id);
  emit(uid, 'chat.gone', { id: chat.id });
}
function newChat(type, fields) {
  const c = { id: type === 'dm' ? fields.id : id(), type, members: {}, st: {}, seq: 0, created: now(), ...fields };
  db.chats[c.id] = c; db.msgs[c.id] = db.msgs[c.id] || [];
  return c;
}
function openDm(a, b) {
  const cid = dmId(a, b);
  let c = db.chats[cid];
  if (!c) { c = newChat('dm', { id: cid }); addToChat(c, a); if (b !== a) addToChat(c, b); save(); }
  return c;
}
function destroyChat(chat) {
  for (const u of Object.keys(chat.members)) removeFromChat(chat, u);
  if (chat.username) chatNames.delete(chat.username.toLowerCase());
  releaseFiles(db.msgs[chat.id], chat.avatar);
  delete db.chats[chat.id]; delete db.msgs[chat.id];
  save();
}
const chatNames = new Map();
for (const c of Object.values(db.chats)) if (c.username) chatNames.set(c.username.toLowerCase(), c.id);
function usernameTaken(n, exceptId) {
  n = n.toLowerCase();
  const RES = ['all', 'everyone', 'here', 'admin', 'support', 'me', 'api', 'bot'];
  if (RES.includes(n)) return true;
  const u = byName.get(n); if (u && u !== exceptId) return true;
  const c = chatNames.get(n); if (c && c !== exceptId) return true;
  return false;
}

const isRobot = uid => ROBOTS.has(uid);
// «Кто посмотрел»: у записи, клипа или трека лежит «кто → когда», не больше VIEWERS_MAX последних человек,
// чтобы база не пухла годами. Общий счётчик просмотров идёт отдельно и не обрезается.
const VIEWERS_MAX = 300;
function markSeen(o, uid, key = 'seen') {
  const m = o[key] || (o[key] = {}); if (m[uid]) return false;
  m[uid] = now(); const ks = Object.keys(m); if (ks.length > VIEWERS_MAX) delete m[ks[0]];
  return true;
}
function viewersOf(o, viewerId, key = 'seen') {
  const m = o[key] || {}, users = {};
  const list = Object.keys(m).filter(u => db.users[u] && !db.users[u].deleted).map(u => ({ u, ts: m[u] })).sort((a, b) => b.ts - a.ts);
  for (const v of list) users[v.u] = pubUser(db.users[v.u], viewerId);
  return { list, users };
}
// ───── Старшинство. То, что настроил старший по роли, младший изменить не может.
// scope.locks[key] помнит, кто менял настройку последним; rankOf(uid) — его нынешний вес (разжалованный теряет замок сам собой).
function senior(scope, rankOf, actor, key, what, peek) {
  const L = scope.locks || {}, by = L[key];
  if (by && by !== actor && rankOf(by) > rankOf(actor)) { const o = db.users[by]; need(false, `${what}: так решил(а) ${o ? [o.name, o.last].filter(Boolean).join(' ') : 'администратор'}, а он(а) старше вас по роли. Изменить это может только равный или старший.`); }
  if (peek) return;
  if (!scope.locks) scope.locks = L; delete L[key]; L[key] = actor; const ks = Object.keys(L); if (ks.length > 400) delete L[ks[0]];
}
const CHAT_RANK = { owner: 3, admin: 2, mod: 1, member: 0 };
const chatRank = ch => uid => CHAT_RANK[((ch.members || {})[uid] || {}).role] || 0;
module.exports = { unsavedMs, pubRead, setNoHook, setShopHooks, collection, senior, chatRank, CHAT_RANK, canGrant, TIERS, tierOf, setCosHook, setSelfHook, unreadCount, streakRestore, streakLost, petable, POLICY, chatMuted, needVoice, isRobot, markSeen, viewersOf, canImport, setOfflineHook, setMsgHook, audience, size, dropUpload, releaseFiles, sweepFiles, streakOf, streakable, streakDone, dayMsk, OWNERS, isOwner, metrics, ROOT, DATA, UPLOADS, db, save, flushSync, now, id, token, PubError, fail, need, str, int, today, isUpload, USERNAME_RE, conns, connById, emit, emitAll, isOnline, day, touchDau, byName, chatNames, usernameTaken, DEFAULT_PRIVACY, isPremium, canSee, canCallUser, canMsgUser, pubUser, selfUser, broadcastUser, dmId, st, sPerms, sCan, membersOf, isMember, can, myRole, audit, pollView, msgView, chatView, emitChat, findMsg, postMessage, service, updateMsg, deleteMessages, expiring, hooks, userChats, addToChat, removeFromChat, newChat, openDm, destroyChat, lastVisible };
