// ───── сообщения: отправка, правка, реакции, опросы, жалобы
// Часть обработчиков RPC, вынесенная из server/rpc.js (там 985 строк лежали одним файлом).
// Контекст общий — server/rpc/ctx.js: одни и те же db, save, проверки прав.
// Здесь же живут mediaOf, buildPayload и checkSend: это внутренняя кухня отправки, снаружи
// (server/index.js, боты) они берутся как require('./rpc/messages.js').buildPayload и .checkSend.
'use strict';
const ctx = require('./ctx');
function handlers() {
const out = {};
const { db, save, now, id, fail, need, str, int, emit, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today, user, uname, getChat, getUser, selfUpdate, sys, usersFor, A, C, st, hook, Funnel } = ctx;

const flood = new Map();


const BALL = ['Бесспорно', 'Даже не думай', 'Спроси у мамы', 'Звёзды говорят «да», но звёзды врут', 'Определённо да', 'Пока не ясно, попробуй после обеда', 'Мой ответ — нет', 'Перспективы так себе', 'Да, но оденься', 'Знаки говорят — да', 'Лучше не рассказывать', 'Сосредоточься и спроси опять', 'Весьма сомнительно', 'Без сомнений', 'Шансы хорошие, как погода в июле'];


function mediaOf(p) {
  const m = p.media; need(m && isUpload(m.url), 'Файл не загружен');
  const o = { url: m.url, name: str(m.name, 200), size: int(m.size, 0, 1e11), mime: str(m.mime, 100) };
  if (m.w) { o.w = int(m.w, 1, 20000); o.h = int(m.h, 1, 20000); }
  if (m.dur) o.dur = Math.round(Math.min(86400, Math.max(0, Number(m.dur) || 0)) * 10) / 10;
  if (Array.isArray(m.wave)) o.wave = m.wave.slice(0, 64).map(x => int(x, 0, 31));
  if (m.spoiler) o.spoiler = true;
  return o;
}

function buildPayload(c, chat, p) {
  const u = user(c); const out = { type: 'text' };
  const type = str(p.type, 12) || 'text';
  if (chat.type === 'secret') {
    need(p.enc && typeof p.enc.iv === 'string' && typeof p.enc.ct === 'string' && p.enc.ct.length < 400000, 'В секретном чате сообщения должны быть зашифрованы');
    out.enc = { iv: p.enc.iv.slice(0, 64), ct: p.enc.ct };
    // Что внутри, сервер не видит. Адреса зашифрованных файлов приложение называет отдельно — только чтобы стереть их вместе с сообщением.
    const fl = Array.isArray(p.files) ? p.files.filter(isUpload).slice(0, 12) : []; if (fl.length) out.files = fl;
  } else if (['photo', 'video', 'file', 'audio', 'voice', 'round', 'gif'].includes(type)) {
    out.type = type; out.media = mediaOf(p); out.text = str(p.text, 1024);
    if (p.once) { need(type === 'photo' || type === 'video', 'Одноразовыми бывают только фото и видео'); need(chat.type === 'dm', 'Одноразовые фото и видео — только в личных чатах'); out.once = true; out.text = ''; }
  } else if (type === 'sticker') {
    const s = p.sticker || {}; out.type = 'sticker';
    out.sticker = { pack: str(s.pack, 32), id: str(s.id, 32), e: str(s.e, 16), t: str(s.t, 64), bg: str(s.bg, 32), anim: str(s.anim, 16), snd: str(s.snd, 16), url: isUpload(s.url) ? s.url : undefined, thumb: isUpload(s.thumb) ? s.thumb : undefined, kind: s.kind === 'v' || s.kind === 'l' ? s.kind : undefined };
    need(out.sticker.e || out.sticker.url, 'Пустой стикер');
    need(!/^tg_/.test(out.sticker.pack) || !c || !db.users[c.uid] || hook.packOk(db.users[c.uid], out.sticker.pack), 'Этого набора у вас нет. Нажмите на стикер и добавьте набор себе.');
  } else if (type === 'loc') {
    const l = p.loc || {}; need(Math.abs(l.lat) <= 90 && Math.abs(l.lon) <= 180, 'Некорректные координаты');
    out.type = 'loc'; out.loc = { lat: +(+l.lat).toFixed(6), lon: +(+l.lon).toFixed(6), title: str(l.title, 100) || undefined, addr: str(l.addr, 200) || undefined };
  } else if (type === 'contact') {
    out.type = 'contact';
    if (p.contact && p.contact.id) { const o = getUser(p.contact.id); out.contact = { id: o.id, name: uname(o), username: o.username, phone: C.canSee(o, c.uid, 'phone') ? o.phone : undefined }; }
    else { out.contact = { name: str((p.contact || {}).name, 100), phone: str((p.contact || {}).phone, 32) }; need(out.contact.name, 'Нужно имя контакта'); }
  } else if (type === 'poll') {
    const q = p.poll || {}; const opts = (Array.isArray(q.opts) ? q.opts : []).map(x => str(x, 100)).filter(Boolean).slice(0, 10);
    need(str(q.q, 300) && opts.length >= 2, 'Опросу нужен вопрос и минимум два варианта');
    out.type = 'poll'; out.poll = { q: str(q.q, 300), opts, multi: !!q.multi && !q.quiz, anon: q.anon !== false, quiz: !!q.quiz, votes: {} };
    if (q.quiz) { out.poll.correct = int(q.correct, 0, opts.length - 1); out.poll.explain = str(q.explain, 200) || undefined; }
    if (q.timer) out.poll.closeAt = now() + int(q.timer, 5, 604800) * 1000;
  } else {
    let text = str(p.text, 4096); need(text, 'Пустое сообщение');
    const cmd = text.match(/^\/(roll|coin|8ball|ball)(?:@\w+)?(?:\s+(.*))?$/i);
    if (cmd) {
      const k = cmd[1].toLowerCase(), arg = cmd[2] || '';
      if (k === 'roll') { const max = int(arg, 2, 1000000, 6); const v = crypto.randomInt(1, max + 1); out.dice = { k: 'roll', v, max }; text = `🎲 бросает кубик d${max}: выпало ${v}`; }
      else if (k === 'coin') { const v = crypto.randomInt(0, 2); out.dice = { k: 'coin', v }; text = `🪙 подбрасывает монетку: ${v ? 'орёл' : 'решка'}`; }
      else { out.dice = { k: 'ball' }; text = `🎱 ${arg ? '«' + arg.slice(0, 200) + '» — ' : ''}${BALL[crypto.randomInt(0, BALL.length)]}`; }
    }
    out.text = text;
  }
  if (p.reply) {
    const r = C.findMsg(chat.id, str(p.reply, 24));
    if (r) { out.reply = r.id; const ru = db.users[r.from]; out.rq = { from: r.from, name: r.hook ? r.hook : uname(ru), text: r.enc ? '🔒' : (r.text || '').slice(0, 140), type: r.type }; if (p.quote) out.quote = str(p.quote, 500); }
  }
  if (p.thread) { const r = C.findMsg(chat.id, str(p.thread, 24)); need(r && !r.thread, 'Тред не найден'); out.thread = r.id; }
  if (chat.kind === 'forum' && !out.thread) { out.title = str(p.title, 120); need(out.title, 'У поста на форуме должен быть заголовок'); if (Array.isArray(p.tags)) out.tags = p.tags.slice(0, 5).map(t => str(t, 24)).filter(Boolean); }
  if (p.silent) out.silent = true;
  if (p.fx) out.fx = str(p.fx, 16);
  if (p.ttl) out.ttl = int(p.ttl, 1, 604800);
  if (chat.type === 'channel' && !out.thread) { if (!p.personal) out.as = 'chan'; if (chat.sign || p.signed) out.sig = uname(u); }
  return out;
}

function checkSend(c, chat, p) {
  const u = user(c);
  if (chat.type !== 'saved') C.needVoice(u);
  if (chat.type === 'dm') {
    const o = db.users[Object.keys(chat.members).find(x => x !== c.uid)];
    if (o) {
      need(!o.deleted, 'Аккаунт удалён. Писать некому.');
      need(!(o.blocked || []).includes(c.uid), 'Пользователь ограничил круг общения');
      need(!(u.blocked || []).includes(o.id), 'Вы заблокировали этого пользователя');
      if (!o.bot) {
        const hasThread = (db.msgs[chat.id] || []).some(m => m.from === o.id);
        const can = C.canMsgUser(o, c.uid, hasThread);
        if (can === 'deny') fail('Пользователь принимает сообщения не от всех. Попросите его добавить вас в контакты или в исключения приватности.');
        if (can === 'paid') {
          const price = envInt('MSG_LEAF_PRICE', 25, 1, 1000);
          need((u.stars || 0) >= price, 'Это сообщение стоит ' + price + ' 🍃: получатель ограничил круг общения. У вас не хватает листиков.');
          u.stars -= price; const or = db.users[o.id]; or.stars = (or.stars || 0) + price; save();
          selfUpdate(u); selfUpdate(or);
        }
      }
    }
  } else if (chat.type === 'channel' && p.thread) { need(!C.chatMuted(chat, c.uid), 'Администраторы канала запретили вам комментировать'); }      // комментарии доступны подписчикам
  else need(can(chat, c.uid, 'send'), chat.type === 'channel' ? 'Писать в канал могут только администраторы' : (chat.members && chat.members[c.uid] && chat.members[c.uid].pending ? 'Сначала пройдите проверку: нажмите на листок' : 'У вас нет права писать в этот чат'));
  const admin = chat.type !== 'dm' && chat.type !== 'secret' && chat.type !== 'saved' && can(chat, c.uid, 'del');
  const s = st(chat, c.uid);
  if (chat.slow && !admin) {
    const wait = Math.ceil(((s.sent || 0) + chat.slow * 1000 - now()) / 1000);
    if (wait > 0) fail(`Медленный режим: подождите ещё ${wait} сек. Тише едешь — дальше будешь.`);
  }
  const am = chat.automod || (chat.server && (db.servers[chat.server].automod));
  if (am && !admin) {
    const text = (p.text || '').toLowerCase();
    const bad = (am.words || []).find(w => text.includes(w));
    if (bad) { audit(chat.server ? db.servers[chat.server] : chat, c.uid, 'automod', 'стоп-слово в сообщении'); save(); fail('Автомодерация: сообщение содержит запрещённое слово и не отправлено'); }
    if (am.links && /https?:\/\/|www\./i.test(text)) fail('Автомодерация: ссылки в этом чате запрещены');
    if (am.flood) {
      const k = chat.id + ':' + c.uid, t = now(), arr = (flood.get(k) || []).filter(x => x > t - 5000);
      if (arr.length >= 5) { audit(chat.server ? db.servers[chat.server] : chat, c.uid, 'automod', 'антифлуд'); fail('Антифлуд: не так быстро, ковбой'); }
      arr.push(t); flood.set(k, arr);
    }
  }
  s.sent = now();
}

// ══════════ СООБЩЕНИЯ ══════════



out['msg.send'] = (c, p) => {
  const chat = getChat(c, p.chat);
  checkSend(c, chat, p);
  const payload = buildPayload(c, chat, p);
  const fx = hook.fx(user(c)); if (fx && payload.type !== 'service') payload.fx = fx;      // эффект сообщения из магазина
  if (p.at) {
    const at = int(p.at, 0, now() + 366 * 864e5);
    need(at > now() + 3000, 'Время отправки должно быть в будущем');
    // int() молча подрезает значение до верхней границы, поэтому «через год» проходило бы как «через 366 дней».
    // Человек должен узнать, что сообщение не отправится, а не искать его в очереди через полгода.
    need(Number(p.at) <= now() + 366 * 864e5, 'Отложить можно не дальше чем на год вперёд');
    need(db.scheduled.filter(x => x.from === c.uid).length < 100, 'Слишком много отложенных сообщений');
    const item = { id: id(), chat: chat.id, from: c.uid, p: payload, at }; db.scheduled.push(item); save();
    return { scheduled: item };
  }
  const m = postMessage(chat, c.uid, payload);
  try { Funnel.activate(c.uid); } catch (e) { /* воронка не должна ломать отправку */ }
  if (hook.sent) { try { hook.sent(c.uid, chat, m); } catch (e) { console.warn('[shop]', e.message); } }
  return { msg: msgView(m, c.uid), tmp: p.tmp };
};
// Одноразовое фото или видео: получатель открывает один раз, после этого файл стирается с сервера.
out['msg.once.open'] = (c, p) => {
  const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id);
  need(m && m.once, 'Сообщение не найдено'); need(m.from !== c.uid, 'Своё одноразовое сообщение пересмотреть нельзя. Таковы правила стриптиза.');
  need(!m.onceAt && m.media, 'Уже просмотрено. Второго раза не будет.');
  const media = m.media; m.onceAt = now(); delete m.media;
  C.updateMsg(chat, m);
  setTimeout(() => C.dropUpload(media.url), 180e3);      // три минуты на то, чтобы файл успел загрузиться у смотрящего
  return { media, type: m.type };
};
// Приглашения: личная ссылка, счётчик и доска почёта.
let refTop = { at: 0, list: [] };
out['ref.info'] = c => {
  const u = user(c);
  if (now() - refTop.at > 60e3) {
    const all = []; for (const k in db.users) { const x = db.users[k]; if (x.invited && !x.deleted && !x.banned) all.push(x); }
    refTop = { at: now(), list: all.sort((a, b) => b.invited - a.invited).slice(0, 10).map(x => ({ id: x.id, n: x.invited })) };
  }
  return { username: u.username, invited: u.invited || 0, earned: (u.invited || 0) * A.REF_BONUS, bonus: A.REF_BONUS, by: u.ref && db.users[u.ref] ? pubUser(db.users[u.ref], c.uid) : undefined,
    top: refTop.list.map(t => ({ user: pubUser(db.users[t.id], c.uid), n: t.n })) };
};
out['msg.scheduled'] = (c, p) => db.scheduled.filter(x => x.from === c.uid && (!p.chat || x.chat === p.chat)).sort((a, b) => a.at - b.at);
out['msg.unschedule'] = (c, p) => { const i = db.scheduled.findIndex(x => x.id === p.id && x.from === c.uid); if (i >= 0) { db.scheduled.splice(i, 1); save(); } };
out['msg.history'] = (c, p) => {
  const chat = getChat(c, p.chat), s = st(chat, c.uid), limit = int(p.limit, 1, 100, 50);
  const thread = p.thread ? str(p.thread, 24) : null;
  const all = (db.msgs[chat.id] || []).filter(m => m.seq > (s.cleared || 0) && !(m.hid && m.hid.includes(c.uid)) && (thread ? m.thread === thread : !m.thread));
  let from, to;
  if (p.around || p.aroundId) { const i = Math.max(0, p.aroundId ? all.findIndex(m => m.id === p.aroundId) : all.findIndex(m => m.seq >= p.around)); from = Math.max(0, i - (limit >> 1)); to = Math.min(all.length, from + limit); }
  else if (p.after !== undefined) { from = all.findIndex(m => m.seq > p.after); if (from < 0) from = all.length; to = Math.min(all.length, from + limit); }
  else { to = p.before ? all.findIndex(m => m.seq >= p.before) : all.length; if (to < 0) to = all.length; from = Math.max(0, to - limit); }
  const msgs = all.slice(from, to);
  const ids = []; for (const m of msgs) { ids.push(m.from); if (m.fwd && m.fwd.from) ids.push(m.fwd.from); if (m.rq) ids.push(m.rq.from); }
  const root = thread ? msgView(C.findMsg(chat.id, thread), c.uid) : undefined; if (root) ids.push(root.from);
  return { msgs: msgs.map(m => msgView(m, c.uid)), users: usersFor(c, ids), more: from > 0, moreAfter: to < all.length, root };
};
out['msg.edit'] = (c, p) => {
  const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m, 'Сообщение не найдено');
  need(m.from === c.uid && !m.fwd && m.type !== 'service' && m.type !== 'poll' && m.type !== 'sticker', 'Это сообщение нельзя редактировать');
  need(!(m.cap && !m.cap.open), 'Капсула запечатана. Её можно только отменить');
  if (chat.type === 'secret') { need(p.enc && typeof p.enc.ct === 'string', 'Нужен шифртекст'); m.enc = { iv: String(p.enc.iv).slice(0, 64), ct: p.enc.ct.slice(0, 400000) }; }
  else {
    const text = str(p.text, 4096); need(text || m.media, 'Пустое сообщение'); if (text === m.text) return;
    m.hist = m.hist || []; m.hist.push({ ts: m.edited || m.ts, text: m.text || '' }); if (m.hist.length > 20) m.hist.shift();
    m.text = text; delete m.link;
  }
  m.edited = now(); C.updateMsg(chat, m);
  if (!chat.server && C.lastVisible(chat, c.uid) === m) C.emitChat(chat);
  hooksEdit.forEach(h => h(chat, m));
};
const hooksEdit = [];
out['msg.hist'] = (c, p) => { const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m, 'Сообщение не найдено'); need(m.from === c.uid || can(chat, c.uid, 'del'), 'История правок видна автору и админам'); return m.hist || []; };
out['msg.del'] = (c, p) => {
  const chat = getChat(c, p.chat); const ids = (Array.isArray(p.ids) ? p.ids : []).slice(0, 200);
  const priv = chat.type === 'dm' || chat.type === 'secret' || chat.type === 'saved', mod = !priv && can(chat, c.uid, 'del');
  if (p.all) {
    const ok = ids.filter(i => { const m = C.findMsg(chat.id, i); return m && (m.from === c.uid || priv || mod); });
    need(ok.length, 'Нет прав на удаление');
    if (mod && ok.some(i => C.findMsg(chat.id, i).from !== c.uid)) audit(chat.server ? db.servers[chat.server] : chat, c.uid, 'msg.del', ok.length + ' сообщ.');
    C.deleteMessages(chat, ok);
  } else {
    for (const i of ids) { const m = C.findMsg(chat.id, i); if (m) { m.hid = m.hid || []; if (!m.hid.includes(c.uid)) m.hid.push(c.uid); } }
    save(); emit(c.uid, 'msg.del', { chat: chatView(chat, c.uid), ids });
  }
};
out['msg.react'] = (c, p) => {
  const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m && m.type !== 'service', 'Сообщение не найдено');
  const e = str(p.e, 40); need(e, 'Пустая реакция');
  m.rx = m.rx || {};
  const had = (m.rx[e] || []).includes(c.uid);
  const max = C.isPremium(user(c)) ? 3 : 1;
  const mine = Object.keys(m.rx).filter(k => m.rx[k].includes(c.uid));
  if (had) m.rx[e] = m.rx[e].filter(u => u !== c.uid);
  else {
    need(Object.keys(m.rx).length < 20 || m.rx[e], 'Слишком много разных реакций');
    while (mine.length >= max) { const k = mine.shift(); m.rx[k] = m.rx[k].filter(u => u !== c.uid); }
    (m.rx[e] = m.rx[e] || []).push(c.uid);
    if (hook.reacted) { try { hook.reacted(c.uid, m); } catch (er) { console.warn('[shop]', er.message); } }
  }
  for (const k of Object.keys(m.rx)) if (!m.rx[k].length) delete m.rx[k];
  if (!Object.keys(m.rx).length) delete m.rx;
  C.updateMsg(chat, m);
  if (!had && m.from !== c.uid && chat.type !== 'channel') emit(m.from, 'rx', { chat: chat.id, msg: m.id, user: c.uid, e });
};
// Кто прочитал сообщение и кто какую реакцию поставил.
// Реакции видят все участники (они и так подписаны под сообщением). Список прочитавших — автор сообщения и администраторы чата;
// в личке — оба собеседника. В больших чатах (больше 500 человек) поимённого списка нет, только число.
out['msg.who'] = (c, p) => {
  const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m && m.type !== 'service', 'Сообщение не найдено');
  const ids = new Set(), rx = Object.entries(m.rx || {}).map(([e, us]) => ({ e, users: us.filter(u => db.users[u] && !db.users[u].deleted).slice(0, 200), n: us.length })).filter(x => x.n).sort((a, b) => b.n - a.n);
  for (const x of rx) for (const u of x.users) ids.add(u);
  const priv = chat.type === 'dm' || chat.type === 'secret', mayRead = priv || m.from === c.uid || can(chat, c.uid, 'del') || can(chat, c.uid, 'ban');
  let read = null, readN = null, total = null;
  if (mayRead && chat.type !== 'saved' && chat.members) {
    const all = Object.keys(chat.members).filter(u => u !== m.from && db.users[u] && !db.users[u].deleted && !db.users[u].bot); total = all.length;
    const got = all.filter(u => C.pubRead(st(chat, u)) >= m.seq); readN = got.length;
    if (all.length <= 500) { read = got.slice(0, 300); for (const u of read) ids.add(u); }
  }
  return { rx, read, readN, total, users: usersFor(c, [...ids]) };
};
out['msg.pin'] = (c, p) => {
  const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m, 'Сообщение не найдено');
  need(can(chat, c.uid, 'pin'), 'Недостаточно прав, чтобы закреплять');
  if (chat.type === 'group' || chat.type === 'channel') { C.senior(chat, C.chatRank(chat), c.uid, 'pin.' + m.id, 'Закреп'); if (p.on === false) delete chat.locks['pin.' + m.id]; }
  chat.pinned = (chat.pinned || []).filter(x => x !== m.id);
  if (p.on !== false) { chat.pinned.push(m.id); if (chat.pinned.length > 50) chat.pinned.shift(); if (!p.quiet && chat.type !== 'channel') service(chat, c.uid, 'закрепил(а) сообщение', { reply: m.id }); }
  if (!chat.pinned.length) delete chat.pinned;
  if (chat.type !== 'dm' && chat.type !== 'secret' && chat.type !== 'saved') audit(chat.server ? db.servers[chat.server] : chat, c.uid, p.on !== false ? 'pin' : 'unpin');
  save(); C.emitChat(chat);
};
out['msg.pinned'] = (c, p) => { const chat = getChat(c, p.chat); const ms = (chat.pinned || []).map(i => C.findMsg(chat.id, i)).filter(Boolean); return { msgs: ms.map(m => msgView(m, c.uid)), users: usersFor(c, ms.map(m => m.from)) }; };
out['msg.vote'] = (c, p) => {
  const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m && m.poll, 'Опрос не найден');
  const q = m.poll; need(!q.closed && !(q.closeAt && q.closeAt < now()), 'Опрос завершён');
  const opts = [...new Set((Array.isArray(p.opts) ? p.opts : []).map(x => int(x, 0, q.opts.length - 1)))];
  if (q.quiz) need(!q.votes[c.uid] && opts.length === 1, 'В викторине можно ответить только один раз');
  if (!opts.length) delete q.votes[c.uid]; else q.votes[c.uid] = q.multi ? opts : [opts[0]];
  C.updateMsg(chat, m);
  return msgView(m, c.uid);
};
out['msg.pollclose'] = (c, p) => { const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); need(m && m.poll && (m.from === c.uid || can(chat, c.uid, 'del')), 'Недостаточно прав'); m.poll.closed = true; C.updateMsg(chat, m); };
out['msg.forward'] = (c, p) => {
  const src = getChat(c, p.from); need(src.type !== 'secret', 'Из секретного чата пересылать нельзя. На то он и секретный.');
  const ids = new Set((Array.isArray(p.ids) ? p.ids : []).slice(0, 100));
  const msgs = (db.msgs[src.id] || []).filter(m => ids.has(m.id) && m.type !== 'service' && m.type !== 'call' && !m.once && !(m.cap && !m.cap.open));
  need(msgs.length, 'Нечего пересылать');
  const out = [];
  for (const tid of (Array.isArray(p.to) ? p.to : []).slice(0, 20)) {
    const dst = getChat(c, tid); need(dst.type !== 'secret', 'В секретный чат пересылать нельзя');
    checkSend(c, dst, {});
    for (const m of msgs) {
      const pl = { type: m.type, text: m.text, media: m.media, sticker: m.sticker, loc: m.loc, contact: m.contact };
      if (m.poll) pl.poll = { ...m.poll, votes: {} };
      if (!p.hide) { const fu = m.fwd ? m.fwd : { from: m.as === 'chan' ? undefined : m.from, chat: src.type === 'channel' && src.pub ? src.id : undefined, name: m.as === 'chan' ? src.title : uname(db.users[m.from]), username: src.type === 'channel' ? src.username : undefined }; pl.fwd = fu; }
      if (dst.type === 'channel') pl.as = 'chan';
      if (dst.kind === 'forum') pl.title = (m.title || m.text || 'Пересланное').slice(0, 120);
      out.push(postMessage(dst, c.uid, pl).id);
    }
  }
  return { n: out.length };
};
out['msg.view'] = (c, p) => {
  const chat = getChat(c, p.chat); const res = {};
  for (const i of (Array.isArray(p.ids) ? p.ids : []).slice(0, 100)) { const m = C.findMsg(chat.id, i); if (!m || m.thread) continue; m.views = m.views || []; if (!m.views.includes(c.uid) && m.views.length < 1e6) m.views.push(c.uid); res[i] = m.views.length; }
  save();
  return res;
};
out['msg.click'] = (c, p) => { const chat = getChat(c, p.chat), m = C.findMsg(chat.id, p.id); if (m) { m.clicks = (m.clicks || 0) + 1; save(); } };
out['report'] = (c, p) => {
  A.limit('report:' + c.uid, 20, 3600e3);
  const r = { id: id(), by: c.uid, ts: now(), status: 'open', type: ['user', 'msg', 'chat', 'server'].includes(p.type) ? p.type : 'user', target: str(p.target, 40), chat: str(p.chat, 60) || undefined, reason: str(p.reason, 40) || 'other', text: str(p.text, 500) };
  if (r.type === 'msg') { const chat = getChat(c, r.chat); const m = C.findMsg(chat.id, r.target); need(m, 'Сообщение не найдено'); r.snap = { from: m.from, text: m.enc ? '[зашифровано]' : (m.text || '').slice(0, 500), type: m.type, media: m.media && m.media.url }; }
  db.reports.push(r); save();
  return { ok: true };
};

// Сборщик отправки нужен снаружи (server/index.js, боты): отдаём его свойствами функции-сборщика,
// потому что объявлен он внутри — рядом с теми, кто им пользуется.
handlers.buildPayload = buildPayload;
handlers.checkSend = checkSend;
return out;
}
module.exports = handlers;
