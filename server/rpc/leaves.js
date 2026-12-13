// ───── листики (внутренняя валюта), премиум, питомец серии: часть обработчиков RPC, вынесенная из server/rpc.js: там 985 строк лежали одним файлом.
// Контекст общий — server/rpc/ctx.js собирает его один раз, поэтому у всех частей одни и те же
// db, save, H, проверки прав и помощники. Подключение — внизу server/rpc.js, отдельно ничего не вызывается.
'use strict';
const ctx = require('./ctx');
module.exports = () => {
const out = {};
const { hook, db, save, now, id, fail, need, str, int, emit, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today, user, uname, getChat, getUser, selfUpdate, sys, usersFor, A, C } = ctx;
// ══════════ ЛИСТИКИ (внутренняя валюта) И ПРЕМИУМ ══════════
const PREMIUM_PRICE = 1500, BOOST_PRICE = 200;
// Сколько листиков и как быстро можно добыть. Числа меняются переменными окружения (см. README), применяются после перезапуска.
const envInt = (k, d, min, max) => { const n = Number(process.env[k]); return process.env[k] !== undefined && Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : d; };
const LEAF = {
  per: envInt('LEAF_TAPS', 40, 1, 1000),                 // тапов в «Листопаде» на один листик
  limit: envInt('LEAF_DAY_LIMIT', 6, 0, 100000),         // листиков в день за тапы
  dailyMin: envInt('LEAF_DAILY_MIN', 5, 0, 100000),      // ежедневный бонус, от
  dailyMax: envInt('LEAF_DAILY_MAX', 20, 0, 100000),     // потолок бонуса при ежедневных заходах
  dailyStep: envInt('LEAF_DAILY_STEP', 3, 0, 100000),    // прибавка за каждый следующий день подряд

};
if (LEAF.dailyMax < LEAF.dailyMin) LEAF.dailyMax = LEAF.dailyMin;
// Тапы принимаем не быстрее, чем их может настучать человек: скрипт, который шлёт «300 тапов» раз за разом, получит столько же, сколько живой палец.
const TAP_RATE = 15, TAP_BURST = 150, tapBucket = new Map();      // тапов в секунду, запас, пользователь → { t, left }
const tapsToday = u => (u.tapDay === today() ? u.taps || 0 : 0);
const leafInfo = u => { const t = tapsToday(u); return { stars: u.stars || 0, per: LEAF.per, prog: t % LEAF.per, left: Math.max(0, LEAF.limit - Math.floor(t / LEAF.per)), limit: LEAF.limit, daily: u.lastDaily !== today(), dailyMin: LEAF.dailyMin, dailyMax: LEAF.dailyMax, dailyStep: LEAF.dailyStep, dailyRun: dailyRun(u), dailyNext: dailyFor(dailyRun(u) + 1) }; };
out['stars.info'] = c => leafInfo(user(c));
// Огонёк: вернуть сгоревшую серию (три раза в месяц) и дать имя питомцу серии
out['streak.restore'] = (c, p) => { const ch = getChat(c, p.chat); C.streakRestore(ch, c.uid); return chatView(ch, c.uid); };
out['pet.name'] = (c, p) => { const ch = getChat(c, p.chat); need(C.petable(ch), 'Питомец есть только в личных чатах'); const name = str(p.name, 24).replace(/\s+/g, ' ').trim(); (ch.pet = ch.pet || { xp: 0 }).name = name || undefined; save(); C.emitChat(ch); return chatView(ch, c.uid); };
function spend(u, n, why) { need(db.flags.stars, 'Листики временно отключены'); need((u.stars || 0) >= n, `Не хватает листиков: нужно ${n} 🍃, у вас ${u.stars || 0}. ${why || ''}`); u.stars -= n; }
// Ежедневный бонус растёт, если заходить каждый день: 10, 15, 20 … 50 листиков. Пропущенный день начинает счёт заново.
const dailyRun = u => (u.lastDaily === today() || u.lastDaily === today(now() - 864e5) ? u.dailyRun || 1 : 0);      // сколько дней подряд уже собрано
const dailyFor = run => Math.min(LEAF.dailyMax, LEAF.dailyMin + LEAF.dailyStep * Math.max(0, run - 1));
out['stars.daily'] = c => { const u = user(c); need(db.flags.stars, 'Листики отключены'); need(u.lastDaily !== today(), 'Сегодняшний бонус уже собран. Листья растут до завтра.'); const run = dailyRun(u) + 1, extra = hook.dailyExtra(u) || 0, n = dailyFor(run) + extra; u.lastDaily = today(); u.dailyRun = run; u.stars = (u.stars || 0) + n; save(); selfUpdate(u); return { n, extra, stars: u.stars, run, next: dailyFor(run + 1) + extra }; };
out['stars.tap'] = (c, p) => {
  const u = user(c); need(db.flags.stars, 'Листики отключены');
  if (u.tapDay !== today()) { u.tapDay = today(); u.taps = 0; u.tapBonus = 0; }      // u.taps — тапы за сегодня, листик капает за каждые LEAF.per
  const t = now(); let b = tapBucket.get(u.id); if (!b) { if (tapBucket.size > 100000) tapBucket.clear(); tapBucket.set(u.id, b = { t, left: TAP_BURST }); }
  b.left = Math.min(TAP_BURST, b.left + (t - b.t) / 1000 * TAP_RATE); b.t = t;
  const taps = Math.max(0, Math.min(int(p.n, 0, 300), Math.floor(b.left), LEAF.limit * LEAF.per - u.taps)); b.left -= taps;
  const before = Math.floor(u.taps / LEAF.per); u.taps += taps; let n = Math.floor(u.taps / LEAF.per) - before;
  const pct = hook.tapPct(u) || 0; if (pct) { const want = Math.floor(Math.floor(u.taps / LEAF.per) * pct / 100), add = Math.max(0, want - (u.tapBonus || 0)); u.tapBonus = (u.tapBonus || 0) + add; n += add; }      // прибавка подписчикам: +25, +50 или +100 % к листикам за тапы
  if (n) { u.stars = (u.stars || 0) + n; selfUpdate(u); } if (taps) save();
  return { n, taps, ...leafInfo(u) };

};
// Поделиться листиками: перевод другому человеку с подписью. У обоих остаётся запись в истории, получателю приходит карточка в личке и уведомление.
const SHARE = { max: envInt('LEAF_SHARE_MAX', 100000, 1, 1e9), ageH: envInt('LEAF_SHARE_AGE_H', 24, 0, 8760), keep: 40 };
const leafLog = (u, rec) => { (u.leafLog = u.leafLog || []).unshift(rec); if (u.leafLog.length > SHARE.keep) u.leafLog.length = SHARE.keep; };
// Общие условия для любого дарения (листики, подарки): кому можно и кто уже может.
function giveCheck(u, o) {
  need(db.flags.stars, 'Листики временно отключены');
  need(o.id !== u.id, 'Себе дарить — это просто перекладывание');
  need(!o.bot, 'Ботам дарить бесполезно: они не оценят');
  need(!o.banned, 'Этот аккаунт заблокирован, до него ничего не долетит');
  need(!(o.blocked || []).includes(u.id), 'Пользователь ограничил круг общения');
  need(!(u.blocked || []).includes(o.id), 'Вы заблокировали этого пользователя');
  // Свежий аккаунт сначала должен пожить: иначе листики печатаются регистрацией пустышек по приглашению и сливаются на основной.
  const wait = SHARE.ageH * 3600e3 - (now() - (u.created || 0));
  if (wait > 0 && !u.admin && !C.isOwner(u)) fail(`Дарить и делиться листиками можно через ${SHARE.ageH} ч после регистрации. Осталось примерно ${Math.max(1, Math.ceil(wait / 3600e3))} ч.`);
}
out['stars.send'] = (c, p) => {
  const u = user(c), o = getUser(p.to), n = Number(p.n), note = str(p.note, 120).replace(/\s+/g, ' ');
  need(db.flags.stars, 'Листики временно отключены');
  need(Number.isInteger(n) && n >= 1, 'Сколько листиков? Нужно целое число от 1.');
  need(n <= SHARE.max, `За один раз можно поделиться не больше чем ${SHARE.max} 🍃`);
  giveCheck(u, o);
  A.limit('leafsend:' + u.id, 12, 60000);
  spend(u, n); o.stars = (o.stars || 0) + n;
  const ts = now(); leafLog(u, { ts, to: o.id, n, note: note || undefined }); leafLog(o, { ts, from: u.id, n, note: note || undefined });
  save(); selfUpdate(u); selfUpdate(o);
  const ch = C.openDm(u.id, o.id);
  const m = postMessage(ch, u.id, { type: 'service', text: `подарил(а) ${n} 🍃`, gift: n, note }, { quiet: true });
  try { require('./push').notify(o.id, { title: uname(u), body: `Делится с вами: ${n} 🍃${note ? ' — ' + note : ''}`.slice(0, 140), tag: ch.id, url: '/' }, C.isOnline(o.id)); } catch (e) { console.error('[push]', e.message); }
  return { stars: u.stars, chat: ch.id, msg: m.id };

};
out['stars.history'] = c => { const u = user(c), list = (u.leafLog || []).slice(0, SHARE.keep); return { list, users: usersFor(c, list.map(r => r.to || r.from)), max: SHARE.max }; };
// premium.buy живёт в server/shop.js (покупка тарифа Plus): здесь была старая копия с другими правилами.
// Наружу: цены, лимиты и списания — ими пользуются server/shop.js, server/rpc.js и боты.
out.LEAF = LEAF; out.PREMIUM_PRICE = PREMIUM_PRICE; out.BOOST_PRICE = BOOST_PRICE;
out.spend = spend; out.giveCheck = giveCheck; out.leafLog = leafLog;
return out;
};
