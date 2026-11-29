'use strict';
// Награды за контент — то, ради чего в «Нудисте» приятно что-то выкладывать.
//
// Правило простое: листики платят за труд, а не за клики по кнопке.
//   • первая запись дня    +10 🍃   (первая — чтобы не поощрять «накидал десять пустышек»)
//   • запись с фото/видео  +15 🍃   (труд и съёмка — дороже текста; один раз в день)
//   • получили 3 лайка      +5 🍃   (живой отклик; не чаще трёх раз за запись)
//   • получили 5 лайков    +10 🍃
//   • комментарий к чужому  +2 🍃   (до 5 в день — за разговор, а не за спам)
//   • первый клип дня      +30 🍃   (самое дорогое: снять и смонтировать)
//   • первый пост/клип      +10 🍃  (разово, чтобы новичку было чем «зацепиться»)
//   • привёл человека       — платит приглашения (auth.js), не трогаем
//
// Почему это не ломает экономику и не обесценивает подписку:
//  1) Есть дневной потолок EARN_DAY (~100 🍃). Он меньше подписки (1 500 🍃/мес), меньше
//     цены продвижения (500 🍃) и меньше сезонных призов. «Вкалывать» можно вечно, а листиков
//     всё равно будет меньше, чем даёт подписка за тот же месяц.
//  2) Награды — не новый печатный станок: они всего лишь чуть ускоряют то, что раньше
//     давалось тапами и ежедневным бонусом (там те же 6–20 🍃 в день).
//  3) Потолок и правила меняются через .env (REWARD_*), без выпуска новой версии.
const C = require('./core');
const { db, save, now, need } = C;

const envN = (k, d, min, max) => { const n = Number(process.env[k]); return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : d; };
const R = {
  post:     envN('REWARD_POST', 10, 0, 1000),          // первая запись дня
  media:    envN('REWARD_POST_MEDIA', 15, 0, 1000),    // запись с фото/видео
  like3:    envN('REWARD_LIKE3', 5, 0, 1000),          // 3 лайка на записи
  like5:    envN('REWARD_LIKE5', 10, 0, 1000),         // 5 лайков на записи
  comment:  envN('REWARD_COMMENT', 2, 0, 1000),        // комментарий к чужой записи
  commentMax: envN('REWARD_COMMENT_MAX', 5, 0, 100),   // сколько таких комментариев в день
  clip:     envN('REWARD_CLIP', 30, 0, 1000),          // первый клип дня
  first:    envN('REWARD_FIRST', 10, 0, 1000),         // первый пост/клип за всё время
  dayCap:   envN('REWARD_DAY_CAP', 100, 0, 100000),    // потолок в день — главный тормоз инфляции
  premPct:  envN('REWARD_PREMIUM_PCT', 50, 0, 500),    // подписчикам — прибавка к наградам, чтобы подписка была выгоднее
};

const today = () => C.today();
// rw — дневной счётчик наград человека: { d: '2026-11-30', n: сколько уже начислено, seen: { post: true, media: true, … } }
function rw(u) { if (!u.rw || u.rw.d !== today()) u.rw = { d: today(), n: 0, seen: {} }; return u.rw; }
const leftToday = u => Math.max(0, R.dayCap - rw(u).n);

// Сколько человеку дадут за действие — до всяких начислений. Нужно и серверу, и подсказкам в интерфейсе.
function quote(kind, opts = {}) {
  const out = { kind, n: 0 };
  if (kind === 'post') out.n = (opts.first ? R.first : 0) + R.post + (opts.media ? R.media : 0);
  else if (kind === 'clip') out.n = (opts.first ? R.first : 0) + R.clip;
  else if (kind === 'comment') out.n = R.comment;
  else if (kind === 'likes') out.n = likeAward(opts.likes || 0, opts.awarded || 0);
  return out;
}
// Сколько листиков положено за n-й лайк: на 3-м — like3, на 5-м — like5. Каждый рубеж платится один раз.
const likeAward = (likes, awarded) => (likes >= 5 && awarded < 2 ? R.like5 : likes >= 3 && awarded < 1 ? R.like3 : 0);

// Начислить. Единственная точка, где пишутся листики за контент: потолок и сохранение — здесь.
// Возвращает, сколько реально начислено (после потолка может быть меньше ожидаемого или 0).
function pay(u, n, why, meta = {}) {
  if (!u || !n || n < 1) return 0;
  if (R.premPct && C.isPremium(u)) n = Math.round(n * (1 + R.premPct / 100));      // подписка не отменяет потолок: он общий
  const day = rw(u);
  const give = Math.min(n, R.dayCap - day.n);
  if (give <= 0) return 0;
  day.n += give; u.stars = (u.stars || 0) + give;
  u.rewardLog = u.rewardLog || [];
  u.rewardLog.push({ ts: now(), n: give, why, ...meta });          // история нужна человеку в кошельке и админам в разборе
  if (u.rewardLog.length > 120) u.rewardLog.splice(0, u.rewardLog.length - 120);
  save();
  try { if (C.isOnline(u.id)) C.emit(u.id, 'reward.paid', { n: give, why, stars: u.stars, left: R.dayCap - day.n }); } catch (e) { /* человек не в сети — увидит в кошельке */ }
  return give;
}

// Запись опубликована. Проверки идут после появления поста, поэтому «первый пост» считается по факту.
function onPost(u, post) {
  if (!u || u.bot) return 0;
  const day = rw(u), many = Object.values(db.posts).filter(p => p.by === u.id).length;
  let n = R.post;
  if ((post.media || []).length && !day.seen.media) { day.seen.media = 1; n += R.media; }
  if (many <= 1 && !u.firstRw) { u.firstRw = 1; n += R.first; }
  return pay(u, n, 'post', { post: post.id });
}
function onClip(u, clip) {
  if (!u || u.bot) return 0;
  let n = R.clip;
  if (!u.firstRw) { u.firstRw = 1; n += R.first; }
  return pay(u, n, 'clip', { clip: clip.id });
}
// Лайк пришёл автору записи. authorId — кому платим, likes — сколько теперь всего лайков, awarded — сколько рубежей уже оплачено.
function onLikes(authorId, post, likes) {
  const a = db.users[authorId]; if (!a || a.bot || !post) return 0;
  post.rwAwarded = post.rwAwarded || 0;
  const n = likeAward(likes, post.rwAwarded);
  if (!n) return 0;
  post.rwAwarded = likes >= 5 ? 2 : 1;
  return pay(a, n, 'likes', { post: post.id, likes });
}
function onComment(u) {
  if (!u || u.bot) return 0;
  const day = rw(u);
  if ((day.seen.cm || 0) >= R.commentMax) return 0;              // за разговор, а не за спам в триста комментариев
  day.seen.cm = (day.seen.cm || 0) + 1;
  return pay(u, R.comment, 'comment');
}

// Информация для кошелька и подсказок в интерфейсе.
function info(u) {
  const day = rw(u);
  return {
    n: day.n, cap: R.dayCap, left: R.dayCap - day.n,
    rates: { post: R.post, media: R.media, like3: R.like3, like5: R.like5, comment: R.comment, commentMax: R.commentMax, clip: R.clip, first: R.first, premPct: R.premPct },
    log: (u.rewardLog || []).slice(-10).reverse(),
    zeroDay: R.post === 0 && R.clip === 0 && R.comment === 0,
  };
}

// ───── для приложения: кошелёк и его правила
const Rpc = require('./rpc');
Rpc.H['rewards.info'] = c => {
  const u = db.users[c.uid]; if (!u) return null;
  return { ...info(u), stars: u.stars || 0 };
};
// Забрать разовую награду «первая публикация» — на случай, если человек всё выложил до обновления:
// его первый пост уже есть, но firstRw не выставлен. Отдаём один раз, дальше флаг держит.
Rpc.H['rewards.claim'] = c => {
  const u = db.users[c.uid]; need(u && !u.bot, 'Вход не выполнен');
  need(!u.firstRw, 'Первая награда уже получена. Дальше платят за новые записи, клипы и отклик.');
  const posts = Object.values(db.posts).filter(p => p.by === u.id).length, clips = Object.values(db.clips).filter(k => k.by === u.id).length;
  need(posts || clips, 'Сначала опубликуйте запись или клип — награда за первую публикацию.');
  u.firstRw = 1; pay(u, R.first, 'first');
  save(); Rpc.selfUpdate(u);
  return { n: R.first, stars: u.stars || 0 };
};
module.exports = { R, quote, pay, onPost, onClip, onLikes, onComment, info, leftToday, likeAward };
