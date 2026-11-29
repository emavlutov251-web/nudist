// «Лента»: записи людей как в соцсети. Текст и до четырёх картинок, лайки, комментарии, подписки на авторов.
// При переносе из своего канала (C.canImport) запись может нести до десяти вложений, включая видео и голосовые, и исходную дату.
// Дата может быть и в будущем: такая запись лежит скрытой и сама появляется в ленте, когда приходит её время.
// Чтобы у новичка лента не была пустой, в общую вкладку подмешиваются свежие записи каналов, на которые он подписан.
const C = require('./core');
const R = require('./rpc');
const { db, save, now, id, need, str, int, isUpload, pubUser } = C;
const H = R.H;
// Модуль наград требует только core, поэтому берём его лениво — как events.js,
// чтобы порядок загрузки сервера не зависел от нас.
const reward = () => require('./rewards');

db.posts = db.posts || {};        // записи: id → запись
const IMG_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp']);
const AV_EXT = new Set(['mp4', 'webm', 'mov', 'm4a', 'mp3', 'ogg', 'oga', 'opus', 'aac', 'wav']);
const extOf = url => String(url).split('.').pop().toLowerCase();
const isMod = u => !!u && ['moderator', 'admin', 'superadmin'].includes(u.admin);
const me = c => db.users[c.uid];
const count = o => { let n = 0; for (const k in o) n++; return n; };
const usersOf = (ids, vid) => { const o = {}; for (const i of ids) if (i && !o[i] && db.users[i]) o[i] = pubUser(db.users[i], vid); return o; };
function perDay(u, key, max, msg) {
  const d = C.today(); u.lim = u.lim || {}; const k = u.lim[key];
  if (!k || k.d !== d) u.lim[key] = { d, n: 0 };
  need(u.lim[key].n < max, msg); u.lim[key].n++;
}
C.hooks.userGone.push(u => { let n = 0; for (const k of Object.keys(db.posts)) if (db.posts[k].by === u.id) { C.releaseFiles(db.posts[k]); delete db.posts[k]; n++; } if (n) order = null; });      // аккаунт удалён — его записи тоже
let order = null;      // id записей от новых к старым; сбрасывается при добавлении и удалении
const sorted = () => order || (order = Object.values(db.posts).sort((a, b) => b.ts - a.ts).map(p => p.id));
// длинные посты каналов (новости целиком) в общей ленте показываем началом — целиком они читаются в самом канале
const clip = t => { if (t.length <= 900) return t; const cut = t.lastIndexOf('\n', 800); return t.slice(0, cut > 300 ? cut : 800).replace(/[\s.…,;:]+$/, '') + '…'; };
const PROMO = { price: Number(process.env.PROMO_PRICE) || 500, ms: 24 * 3600e3 };      // «Продвинуть»: сутки запись стоит выше в «Ленте» у тех, кто её ещё не видел
const promoOn = p => (p.promo || 0) > now();
const view = (p, u) => ({ id: p.id, by: p.by, ts: p.ts, text: p.text, media: p.media || [], likes: count(p.likes), liked: !!p.likes[u.id], comments: (p.cm || []).length, views: p.views || 0, own: p.by === u.id || isMod(u), mine: p.by === u.id || undefined, promo: promoOn(p) ? p.promo : undefined, share: !(db.users[p.by] || {}).private || undefined });
const post = p => { const x = db.posts[str(p.id, 32)]; need(x, 'Запись не найдена. Возможно, автор передумал.'); return x; };
// Автор виден, если он существует, не удалён и никто из двоих не заблокировал другого
function visible(by, u) { const a = db.users[by]; return !!a && !a.deleted && !(a.blocked || []).includes(u.id) && !(u.blocked || []).includes(by); }
// Свежие записи каналов, где человек состоит: по пять последних из каждого
function channelItems(u) {
  const out = [];
  // свои каналы — по пять последних записей; открытые каналы с автопостингом (новости, видео) показываем в ленте всем — по восемь
  const auto = Object.values(db.chats).filter(c => c.type === 'channel' && c.pub && !c.server && c.rss && c.rss.length && !c.price).map(c => c.id);
  for (const cid of new Set([...(u.chats || []), ...auto])) {
    const ch = db.chats[cid]; if (!ch || ch.type !== 'channel' || !ch.members) continue;
    const open = auto.includes(cid); if (!ch.members[u.id] && !open) continue;
    if ((ch.banned || {})[u.id]) continue;
    const arr = db.msgs[cid] || []; let n = 0;
    for (let i = arr.length - 1; i >= 0 && n < (open ? 8 : 5); i--) {
      const m = arr[i]; if (m.type === 'service' || m.enc || m.once || m.thread || !(m.text || m.media)) continue;
      const url = m.media && m.media.url, img = url && isUpload(url) && IMG_EXT.has(extOf(url)) ? [url] : [];
      if (!m.text && !img.length) continue;
      out.push({ id: 'ch.' + cid + '.' + m.id, kind: 'channel', chat: cid, username: ch.username, share: !!(ch.pub && !ch.server && !ch.price) || undefined, title: ch.title, avatar: ch.avatar, color: ch.color || 0, ts: m.ts, text: clip((m.text || '').replace(/\*\*|__|~~|\|\||`/g, '')), media: img });      // разметку чата лента не понимает: убираем звёздочки
      n++;
    }
  }
  return out;
}

// ───── «Для вас»: рекомендации. Без нейросетей: каждая запись получает оценку, лента сортируется по ней.
// Что учитывается: свежесть (старое не тонет насовсем), отклик (лайки и комментарии), ваш интерес к автору
// (подписка, ваши лайки и комментарии под его записями), наличие картинки или видео. Уже просмотренное уходит в хвост.
// Чтобы один плодовитый автор не занял всю ленту, каждая его следующая запись получает штраф.
// Небольшой случайный разброс меняется раз в день: лента не одинаковая изо дня в день, но не прыгает при листании.
const recCache = new Map();      // id человека → { at, list }: порядок считается при открытии ленты и держится, пока её листают
const noise = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };
function diversify(scored) {      // scored: [{ ref, by, s }] → ссылки по убыванию оценки с учётом штрафа за повтор автора
  const byAuthor = new Map();
  for (const x of scored) { let a = byAuthor.get(x.by); if (!a) byAuthor.set(x.by, a = []); a.push(x); }
  for (const a of byAuthor.values()) { a.sort((p, q) => q.s - p.s); a.forEach((x, k) => { x.s /= 1 + 0.6 * k; }); }
  return scored.sort((p, q) => q.s - p.s).map(x => x.ref);
}
// Насколько человек близок: контакт или собеседник в личке — «свои» идут выше незнакомых.
function closeTo(u) { const set = new Set(u.contacts || []); for (const cid of u.chats || []) { const ch = db.chats[cid]; if (ch && ch.type === 'dm' && ch.members) for (const k of Object.keys(ch.members)) if (k !== u.id) set.add(k); } return set; }
const chSeen = (u, it) => ((u.feedSeen || {})[it.chat] || 0) >= it.ts;
function recommend(u) {
  const t = now(), fol = new Set(u.follows || []), day = C.today(), near = {}, cand = [], pals = closeTo(u), hide = new Set(u.feedHide || []);
  for (const x of Object.values(db.posts)) {
    if (x.ts > t || !visible(x.by, u) || hide.has(x.by)) continue;
    if (x.by === u.id) { if (t - x.ts < 10 * 60e3) cand.push(x); continue; }      // своя запись — только что написанная, остальные живут во вкладке «Мои»
    let mine = x.likes[u.id] ? 1 : 0; for (const k of x.cm || []) if (k.by === u.id) { mine++; break; }
    if (mine) near[x.by] = (near[x.by] || 0) + mine * (0.4 + 0.6 / (1 + (t - x.ts) / 864e5 / 14));      // давний интерес постепенно остывает
    cand.push(x);
  }
  const scored = cand.map(x => {
    const ageH = (t - x.ts) / 36e5, likes = count(x.likes), cm = (x.cm || []).length, views = x.views || 0, hasMedia = x.media && x.media.length > 0, seen = x.seen && x.seen[u.id];
    let s = 0.12 + 0.88 / (1 + ageH / 30);                                   // свежесть: новое выше, старое не тонет насовсем
    s *= 1 + 0.5 * Math.log2(1 + 2 * likes + 3 * cm);                        // отклик
    if (views >= 8) s *= 0.75 + Math.min(0.6, 3 * (likes + 2 * cm) / views); // доля откликнувшихся: запись, которую все пролистали, опускается
    s *= (fol.has(x.by) ? 2.2 : pals.has(x.by) ? 1.5 : 1) * (1 + 0.3 * Math.min(3, near[x.by] || 0)); // интерес к автору
    s *= hasMedia ? 1.15 : (x.text || '').length < 20 ? 0.7 : 1;
    s *= 0.85 + 0.3 * noise(u.id + day + x.id);
    if (!seen && ageH < 12 && (fol.has(x.by) || pals.has(x.by))) s *= 2.5;   // свежая запись «своего» человека, которую ещё не видели, — в самый верх
    if (promoOn(x) && !seen && x.by !== u.id) s = s * 6 + 1.5;              // оплаченное продвижение: наверх у тех, кто ещё не видел. Скрытых авторов и чёрные списки оно не пробивает
    if (x.by === u.id) s *= 100; else if (seen) s *= 0.03;                   // уже видели — в хвост
    return { ref: x.id, by: x.by, s };
  });
  for (const it of channelItems(u)) {
    if (hide.has('ch.' + it.chat)) continue;
    const own = !!(db.chats[it.chat].members || {})[u.id];
    // Записи своих каналов в «Для вас» не прячем никогда: человек сам на них подписался,
    // а скрытие канала из ленты — про рекомендации чужих, не про свои подписки.
    if (hide.has('ch.' + it.chat) || (!own && hide.has('ch.' + it.chat))) continue;
    let s = (0.12 + 0.88 / (1 + (t - it.ts) / 36e5 / 30)) * (0.85 + 0.3 * noise(u.id + day + it.id)) * (own ? 1.4 : 0.9) * (it.media.length ? 1.1 : 1);
    if (chSeen(u, it)) s *= 0.03;
    scored.push({ ref: it, by: 'ch.' + it.chat, s });
  }
  // «Для вас» не должно обрываться: если после отсева осталось меньше полутора десятков записей,
  // добираем свежие записи остальных людей. Иначе человек видит одну-две записи, решает, что лента
  // сломана, и уходит — хотя в «Все» лежит сотня постов.
  if (scored.length < 15) {
    const have = new Set(scored.map(x => (typeof x.ref === 'string' ? x.ref : x.ref.id)));
    const extra = Object.values(db.posts).filter(x => x.ts <= t && visible(x.by, u) && !hide.has(x.by) && !have.has(x.id))
      .sort((a, b) => b.ts - a.ts).slice(0, 15 - scored.length);
    for (const x of extra) scored.push({ ref: x.id, by: x.by, s: 0.02 + 0.06 * noise(u.id + day + x.id) });      // в самый хвост: это подстраховка, а не рекомендация
  }
  // не больше двух записей каналов подряд: между ними — люди, если они есть
  const list = diversify(scored), out = [], wait = []; let run = 0;
  for (const r of list) { const ch = typeof r !== 'string'; if (ch && run >= 2) { wait.push(r); continue; } out.push(r); run = ch ? run + 1 : 0; if (!ch && wait.length) { out.push(wait.shift()); run = 1; } }
  return out.concat(wait);
}

H['feed.list'] = (c, p) => {
  const u = me(c), tab = p.tab === 'feed' ? 'rec' : ['rec', 'all', 'subs', 'user'].includes(p.tab) ? p.tab : 'all', off = int(p.off, 0, 1e6), who = str(p.user, 32), fol = new Set(u.follows || []);
  const t = now();
  if (tab === 'rec') {
    let rc = recCache.get(u.id);
    if (!off || !rc || t - rc.at > 30 * 60e3) { if (recCache.size > 3000) recCache.clear(); rc = { at: t, list: recommend(u) }; recCache.set(u.id, rc); }
    const page = rc.list.slice(off, off + 15).map(r => (typeof r === 'string' ? db.posts[r] && view(db.posts[r], u) : r)).filter(Boolean);
    return { items: page, more: off + 15 < rc.list.length, next: off + 15, now: t, users: usersOf(page.map(x => x.by), u.id), follows: [...fol] };
  }
  let items = sorted().map(i => db.posts[i]).filter(x => x.ts <= t && visible(x.by, u));
  if (tab === 'subs') items = items.filter(x => x.by === u.id || fol.has(x.by));
  else if (tab === 'user') items = items.filter(x => x.by === (who || u.id));
  items = items.map(x => view(x, u));
  if (tab === 'all') items = items.concat(channelItems(u)).sort((a, b) => b.ts - a.ts);
  const page = items.slice(off, off + 15);
  return { items: page, more: off + page.length < items.length, next: off + page.length, now: t, users: usersOf(page.map(x => x.by), u.id), follows: [...fol] };
};
// Обновление открытой ленты без перезагрузки: что появилось после момента after и что изменилось у уже загруженных записей.
H['feed.fresh'] = (c, p) => {
  const u = me(c), t = now(), after = int(p.after, 0, t, t), tab = ['subs', 'user'].includes(p.tab) ? p.tab : 'all', fol = new Set(u.follows || []);
  let items = [];
  if (tab !== 'user') {
    for (const i of sorted()) {
      const x = db.posts[i]; if (x.ts <= after) break;
      if (x.ts > t || x.by === u.id || !visible(x.by, u) || (tab === 'subs' && !fol.has(x.by))) continue;
      items.push(view(x, u)); if (items.length >= 30) break;
    }
    if (tab === 'all') items = items.concat(channelItems(u).filter(x => x.ts > after && x.ts <= t)).sort((a, b) => b.ts - a.ts);
  }
  const stats = {}, gone = [];
  for (const i of (Array.isArray(p.ids) ? p.ids : []).slice(0, 100)) {
    const k = str(i, 32), x = db.posts[k]; if (!k) continue;
    if (!x) gone.push(k); else stats[k] = { likes: count(x.likes), liked: !!x.likes[u.id], comments: (x.cm || []).length, views: x.views || 0 };
  }
  return { items, stats, gone, now: t, users: usersOf(items.map(x => x.by), u.id) };
};
// Просмотры: приложение сообщает пачкой, какие записи человек действительно увидел на экране.
H['feed.seen'] = (c, p) => {
  const u = me(c), t = now(); let n = 0;
  for (const i of (Array.isArray(p.ids) ? p.ids : []).slice(0, 40)) {
    const cm = /^ch\.([\w-]{1,40})\.([\w-]{1,40})$/.exec(String(i));      // запись канала: помним, до какого места человек дочитал канал в ленте
    if (cm) { const m = C.findMsg(cm[1], cm[2]); if (m && db.chats[cm[1]] && db.chats[cm[1]].type === 'channel') { u.feedSeen = u.feedSeen || {}; if ((u.feedSeen[cm[1]] || 0) < m.ts) { u.feedSeen[cm[1]] = m.ts; n++; } } continue; }
    const x = db.posts[str(i, 32)]; if (!x || x.by === u.id || x.ts > t) continue;
    if (C.markSeen(x, u.id)) { x.views = (x.views || 0) + 1; n++; }
  }
  if (n) save();
};
// «Не интересно»: автор или канал больше не попадает в «Ленту» этого человека. Вернуть можно там же, в меню записи, или сбросить всё разом.
H['feed.hide'] = (c, p) => {
  const u = me(c), k = str(p.who, 60); need(/^(ch\.)?[\w-]{1,40}$/.test(k) && k !== u.id, 'Некого скрывать');
  u.feedHide = (u.feedHide || []).filter(x => x !== k); if (p.on !== false) { u.feedHide.push(k); if (u.feedHide.length > 300) u.feedHide.shift(); }
  if (p.reset) delete u.feedHide; recCache.delete(u.id); save(); return { hidden: (u.feedHide || []).length };
};
H['feed.viewers'] = (c, p) => { const x = post(p); need(x.by === c.uid, 'Кто смотрел запись, видит только её автор'); return { ...C.viewersOf(x, c.uid), total: x.views || 0 }; };
H['feed.post'] = (c, p) => {
  C.needVoice(me(c)); const u = me(c), imp = C.canImport(u), text = str(p.text, imp ? 4096 : 2000).trim();
  const media = (Array.isArray(p.media) ? p.media : []).slice(0, imp ? 10 : 4).map(x => str(x, 200)).filter(x => isUpload(x) && (IMG_EXT.has(extOf(x)) || (imp && AV_EXT.has(extOf(x)))));
  need(text || media.length, 'Пустую запись публиковать незачем. Даже у нудистов есть что показать.');
  if (!imp) perDay(u, 'post', 30, 'Слишком много записей за день. Оставьте что-нибудь на завтра.');
  const ts = imp && Number(p.ts) > 0 ? Math.min(now() + 31 * 864e5, Math.round(Number(p.ts))) : now();
  const x = { id: id(), by: u.id, ts, text, media, likes: {} }; db.posts[x.id] = x; order = null; save();
  const rw = Number(p.ts) > 0 && imp ? 0 : reward().onPost(u, x);      // запись, опубликованную задним числом (импорт канала), не оплачиваем
  const v = view(x, u); if (rw) v.reward = rw;
  return v;
};
H['feed.promo'] = () => ({ price: PROMO.price, hours: PROMO.ms / 3600e3 });
H['feed.promote'] = (c, p) => {
  const u = me(c), x = post(p); need(x.by === u.id, 'Продвигать можно только свои записи'); need(x.ts <= now(), 'Запись ещё не вышла'); need(!promoOn(x), 'Эта запись уже продвигается');
  R.spend(u, PROMO.price, 'Листики можно накопить или докупить в магазине.');
  x.promo = now() + PROMO.ms; x.promoN = (x.promoN || 0) + 1; recCache.clear(); save(); R.selfUpdate(u);
  return { ok: true, post: view(x, u), stars: u.stars };
};
H['feed.del'] = (c, p) => {
  const x = post(p), u = me(c); need(x.by === u.id || isMod(u), 'Удалять можно только свои записи');
  delete db.posts[x.id]; order = null; for (const url of x.media || []) C.dropUpload(url); save();
};
H['feed.like'] = (c, p) => {
  const x = post(p); if (p.on === false) delete x.likes[c.uid]; else x.likes[c.uid] = 1; save();
  // Автору — небольшая награда за живой отклик: 3-й и 5-й лайк, один раз на рубеж (см. server/rewards.js).
  if (p.on !== false && x.by !== c.uid) reward().onLikes(x.by, x, count(x.likes));
  return { likes: count(x.likes), liked: !!x.likes[c.uid] };
};
H['feed.comments'] = (c, p) => { const x = post(p), u = me(c), list = (x.cm || []).filter(k => visible(k.by, u)).slice(-200); return { list, users: usersOf(list.map(k => k.by), c.uid) }; };
H['feed.comment'] = (c, p) => {
  const x = post(p), u = me(c), text = str(p.text, 500).trim(); need(text, 'Пустой комментарий'); C.needVoice(u);
  need(visible(x.by, u), 'Автор закрыл для вас комментарии');
  perDay(u, 'postcm', 300, 'Слишком много комментариев за день');
  const k = { id: id(), by: u.id, text, ts: now() }; x.cm = x.cm || []; x.cm.push(k); if (x.cm.length > 500) x.cm.splice(0, x.cm.length - 500); save();
  const rw = x.by !== u.id ? reward().onComment(u) : 0;      // за разговор под чужими записями, не за «+1» под своими
  return { item: k, comments: x.cm.length, users: usersOf([u.id], c.uid), reward: rw || undefined };
};
H['feed.uncomment'] = (c, p) => {
  const x = post(p), u = me(c), k = (x.cm || []).find(q => q.id === str(p.cid, 32)); need(k, 'Комментарий не найден');
  need(k.by === u.id || x.by === u.id || isMod(u), 'Удалять можно свои комментарии и комментарии под своими записями');
  x.cm = x.cm.filter(q => q !== k); save(); return { comments: x.cm.length };
};
H['feed.follow'] = (c, p) => {
  const u = me(c), o = db.users[str(p.user, 32)]; need(o && !o.deleted && o.id !== u.id, 'Подписаться можно только на другого человека');
  const set = new Set(u.follows || []); if (p.on === false) set.delete(o.id); else { need(set.size < 2000, 'Слишком много подписок'); set.add(o.id); }
  u.follows = [...set]; save(); return { follows: u.follows };
};
