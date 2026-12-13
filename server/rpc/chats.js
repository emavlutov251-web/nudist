// ───── чаты: участники, роли, приглашения: часть обработчиков RPC, вынесенная из server/rpc.js: там 985 строк лежали одним файлом.
// Контекст общий — server/rpc/ctx.js собирает его один раз, поэтому у всех частей одни и те же
// db, save, H, проверки прав и помощники. Подключение — внизу server/rpc.js, отдельно ничего не вызывается.
'use strict';
const ctx = require('./ctx');
const { boostLevel, chatPreview, serverPreview } = require('./preview.js');
module.exports = () => {
const out = {};
const { db, save, now, id, fail, need, str, int, emit, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today, user, uname, getChat, getUser, selfUpdate, sys, usersFor, A, C, st, token } = ctx;
// ══════════ ЧАТЫ ══════════
function ensureSaved(u) {
  let ch = (u.chats || []).map(x => db.chats[x]).find(x => x && x.type === 'saved');
  if (!ch) { ch = C.newChat('saved', { title: 'Избранное' }); C.addToChat(ch, u.id, 'owner'); save(); }
  return ch;
}
out['dm.open'] = (c, p) => {
  const o = getUser(p.user);
  if (o.id === c.uid) return chatView(ensureSaved(user(c)), c.uid);
  const existed = !!db.chats[C.dmId(c.uid, o.id)];
  const ch = C.openDm(c.uid, o.id);
  st(ch, c.uid).hide = false;
  if (!existed) { st(ch, o.id).hide = true; save(); } // у собеседника чат появится с первым сообщением
  return { chat: chatView(ch, c.uid), user: pubUser(o, c.uid) };

};
out['secret.open'] = (c, p) => {
  const me = user(c), o = getUser(p.user);
  need(o.id !== me.id && !o.bot, 'Секретный чат с ботом или с собой невозможен');
  need(me.pubKey, 'На этом устройстве ещё не создан ключ шифрования');
  need(o.pubKey, 'Собеседник ещё не заходил с устройства, поддерживающего секретные чаты');
  need(!(o.blocked || []).includes(me.id), 'Пользователь ограничил круг общения');
  const ch = C.newChat('secret', { keys: { [me.id]: me.pubKey, [o.id]: o.pubKey }, by: me.id });
  C.addToChat(ch, me.id); C.addToChat(ch, o.id);
  service(ch, me.id, 'создан секретный чат. Сообщения шифруются на устройствах — серверу достаётся только абракадабра.');
  return chatView(ch, c.uid);

};
// ───── Резервная копия ключа секретного чата (по желанию, с паролем).
// Ключ шифруется на устройстве паролем (PBKDF2), сервер получает уже шифротекст и пароля не знает:
// прочитать копию без пароля нельзя даже администратору. Нужна для нового устройства или после
// переустановки приложения — иначе прежняя переписка остаётся недоступной навсегда.
out['secret.backup'] = (c, p) => {
  const ch = getChat(c, p.chat);
  need(ch.type === 'secret', 'Копия ключа бывает только у секретного чата');
  need(ch.members && ch.members[c.uid], 'Чат не ваш');
  need(p.blob && typeof p.blob === 'string' && p.blob.length <= 8000, 'Некорректная копия ключа');
  need(/^v[12]:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(p.blob), 'Некорректная копия ключа');      // v1 — старые копии, v2 — с PBKDF2 600 000 и AAD
  ch.bak = ch.bak || {};
  ch.bak[c.uid] = { blob: p.blob, at: now() };
  save();
  return { ok: true, at: ch.bak[c.uid].at };
};
out['secret.backup.get'] = (c, p) => {
  const ch = getChat(c, p.chat);
  need(ch.type === 'secret', 'Копия ключа бывает только у секретного чата');
  const b = ch.bak && ch.bak[c.uid];
  need(b, 'Для этого чата копия ключа не сохранена');
  return { blob: b.blob, at: b.at };
};
out['secret.backup.drop'] = (c, p) => {
  const ch = getChat(c, p.chat);
  need(ch.type === 'secret', 'Копия ключа бывает только у секретного чата');
  if (ch.bak && ch.bak[c.uid]) { delete ch.bak[c.uid]; if (!Object.keys(ch.bak).length) delete ch.bak; save(); }
  return { ok: true };
};
function setChatUsername(ch, n) {
  n = str(n, 32).replace(/^@/, '');
  if (n === (ch.username || '')) return;
  if (n) { need(C.USERNAME_RE.test(n), 'Ссылка: латиница, цифры и _, 3–32 символа'); need(!C.usernameTaken(n, ch.id), 'Эта ссылка уже занята'); }
  if (ch.username) C.chatNames.delete(ch.username.toLowerCase());
  ch.username = n || undefined; if (n) C.chatNames.set(n.toLowerCase(), ch.id);
}
out['chat.create'] = (c, p) => {
  const type = p.type === 'channel' ? 'channel' : 'group';
  const title = str(p.title, 100); need(title, 'Нужно название');
  const ch = C.newChat(type, { title, about: str(p.about, 500), avatar: isUpload(p.avatar) ? p.avatar : undefined, pub: !!p.pub, perms: type === 'group' ? { send: true, invite: true, pin: false, info: false } : undefined, color: Math.floor(Math.random() * 8) });
  if (p.username) setChatUsername(ch, p.username);
  C.addToChat(ch, c.uid, 'owner');
  for (const uid of (Array.isArray(p.members) ? p.members : []).slice(0, 200)) {
    const o = db.users[uid]; if (!o || o.deleted || ch.members[uid]) continue;
    if (!C.canSee(o, c.uid, 'invites') || (o.blocked || []).includes(c.uid)) continue;
    C.addToChat(ch, uid);
  }
  service(ch, c.uid, type === 'channel' ? 'канал создан' : 'создал(а) группу «' + title + '»');
  C.emitChat(ch);
  return chatView(ch, c.uid);

};
out['chat.update'] = (c, p) => {
  const ch = getChat(c, p.id);
  if (p.ttl !== undefined && (ch.type === 'dm' || ch.type === 'secret' || can(ch, c.uid, 'info'))) {
    ch.ttl = int(p.ttl, 0, 604800) || undefined;
    service(ch, c.uid, ch.ttl ? 'включил(а) автоудаление сообщений: ' + ttlText(ch.ttl) : 'отключил(а) автоудаление сообщений');
  }
  if (ch.type === 'group' || ch.type === 'channel') {
    need(can(ch, c.uid, 'info') || p.ttl !== undefined, 'Недостаточно прав');
    if (can(ch, c.uid, 'info')) {
      const before = { title: ch.title, pub: ch.pub, slow: ch.slow };
      // старшинство: настройку, которую выставил старший по роли, младший не трогает
      const J = JSON.stringify, pm = x => (x ? { send: x.send !== false, invite: !!x.invite, pin: !!x.pin, info: !!x.info } : { send: true, invite: false, pin: false, info: false }), am = x => (x ? [(Array.isArray(x.words) ? x.words : []).map(w => String(w).toLowerCase()).filter(Boolean), !!x.flood, !!x.links] : [[], false, false]);
      const diff = { title: () => str(p.title, 100) !== ch.title, about: () => str(p.about, 500) !== (ch.about || ''), rules: () => str(p.rules, 2000) !== (ch.rules || ''), avatar: () => (p.avatar || undefined) !== ch.avatar, pub: () => !!p.pub !== !!ch.pub, username: () => String(p.username || '').replace(/^@/, '').toLowerCase() !== String(ch.username || '').toLowerCase(), slow: () => int(p.slow, 0, 86400) !== (ch.slow || 0), perms: () => ch.type === 'group' && J(pm(p.perms)) !== J(pm(ch.perms)), sign: () => !!p.sign !== !!ch.sign, approval: () => !!p.approval !== !!ch.approval, captcha: () => !!p.captcha !== !!ch.captcha, price: () => ch.type === 'channel' && int(p.price, 0, 100000) !== (ch.price || 0), automod: () => J(am(p.automod)) !== J(am(ch.automod)), rss: () => ch.type === 'channel' && J((Array.isArray(p.rss) ? p.rss : []).map(r => String(r.url || r))) !== J((ch.rss || []).map(r => r.url)) };
      const NAMES = { title: 'Название', about: 'Описание', rules: 'Правила', avatar: 'Аватар', pub: 'Открытость', username: 'Адрес', slow: 'Медленный режим', perms: 'Права участников', sign: 'Подписи', approval: 'Вступление по заявке', captcha: 'Проверка новичков', price: 'Цена подписки', automod: 'Автомодерация', rss: 'Автопостинг' };
      const touched = Object.keys(diff).filter(k => p[k] !== undefined && diff[k]());
      for (const k of touched) C.senior(ch, C.chatRank(ch), c.uid, 'set.' + k, NAMES[k], true);
      for (const k of touched) C.senior(ch, C.chatRank(ch), c.uid, 'set.' + k, NAMES[k]);
      if (p.title !== undefined) { const t = str(p.title, 100); need(t, 'Нужно название'); if (t !== ch.title) { ch.title = t; service(ch, c.uid, 'изменил(а) название на «' + t + '»'); } }
      if (p.about !== undefined) ch.about = str(p.about, 500);
      if (p.rules !== undefined) ch.rules = str(p.rules, 2000);
      if (p.avatar !== undefined) { need(!p.avatar || isUpload(p.avatar), 'Некорректный аватар'); C.releaseFiles(ch.avatar); ch.avatar = p.avatar || undefined; }
      if (p.pub !== undefined) ch.pub = !!p.pub;
      if (p.username !== undefined) setChatUsername(ch, p.username);
      if (p.slow !== undefined) ch.slow = int(p.slow, 0, 86400) || undefined;
      if (p.perms !== undefined && ch.type === 'group') ch.perms = { send: p.perms.send !== false, invite: !!p.perms.invite, pin: !!p.perms.pin, info: !!p.perms.info };
      if (p.sign !== undefined) ch.sign = !!p.sign;
      if (p.approval !== undefined) ch.approval = !!p.approval;
      if (p.captcha !== undefined) ch.captcha = !!p.captcha;
      if (p.price !== undefined && ch.type === 'channel') ch.price = int(p.price, 0, 100000) || undefined;
      if (p.automod !== undefined) ch.automod = { words: (Array.isArray(p.automod.words) ? p.automod.words : []).map(w => str(w, 40).toLowerCase()).filter(Boolean).slice(0, 200), flood: !!p.automod.flood, links: !!p.automod.links };
      if (p.rss !== undefined && ch.type === 'channel') ch.rss = (Array.isArray(p.rss) ? p.rss : []).slice(0, 8).map(r => { const url = str(r.url || r, 300), was = (ch.rss || []).find(x => x.url === url); return was || { url }; }).filter(r => /^https?:\/\//.test(r.url));
      audit(ch, c.uid, 'update', Object.keys(p).filter(k => k !== 'id').join(', ') + (before.title !== ch.title ? ` («${before.title}» → «${ch.title}»)` : ''));
    }
  }
  save(); C.emitChat(ch);
  return chatView(ch, c.uid);

};
const ttlText = s => s < 60 ? s + ' сек' : s < 3600 ? Math.round(s / 60) + ' мин' : s < 86400 ? Math.round(s / 3600) + ' ч' : Math.round(s / 86400) + ' дн';

function resolveTarget(q) {
  q = str(q, 300);
  const inv = q.match(/(?:join=|\+)([\w-]{6,})$/); if (inv && db.invites[inv[1]]) q = inv[1];
  if (db.invites[q]) { const i = db.invites[q]; if ((i.exp && i.exp < now()) || (i.max && i.uses >= i.max)) fail('Приглашение истекло. Вечеринка закончилась.'); return { invite: i, chat: db.chats[i.chat], server: db.servers[i.server] }; }
  const n = q.replace(/^.*[@/]/, '').toLowerCase();
  if (C.chatNames.has(n)) return { chat: db.chats[C.chatNames.get(n)] };
  if (C.byName.has(n)) return { user: db.users[C.byName.get(n)] };
  return {};
}



out['resolve'] = (c, p) => {
  const t = resolveTarget(p.q);
  if (t.user) return { user: pubUser(t.user, c.uid) };
  if (t.chat) return { chat: chatPreview(t.chat), member: !!t.chat.members[c.uid], invite: t.invite && t.invite.code };
  if (t.server) return { server: serverPreview(t.server), member: !!t.server.members[c.uid], invite: t.invite && t.invite.code };
  fail('Ничего не нашлось. Возможно, оно стесняется.');

};
function startCaptcha(ch, uid) {
  const icons = ['🌵', '🍃', '🧦', '🩳', '🧤'].sort(() => Math.random() - 0.5).slice(0, 4);
  if (!icons.includes('🍃')) icons[Math.floor(Math.random() * 4)] = '🍃';
  const u = db.users[uid];
  const m = postMessage(ch, sys(), { text: `${u.username ? '@' + u.username : uname(u)}, докажите, что вы не бот: нажмите на фиговый листок. На раздумья 3 минуты.`, btn: [icons.map(e => ({ t: e, d: 'cap:' + uid + ':' + e }))] }, { quiet: true });
  ch.caps = ch.caps || {}; ch.caps[uid] = { m: m.id, exp: now() + 180e3 };
}
function joinChat(ch, uid, via) {
  need(!(ch.banned || []).includes(uid), 'Вы забанены в этом чате. Листок вам в помощь.');
  need(!ch.members[uid], 'Вы уже участник');
  const u = db.users[uid];
  if (ch.price && via !== 'admin') {
    need((u.stars || 0) >= ch.price, `Подписка стоит ${ch.price} 🍃 в месяц. У вас ${u.stars || 0}.`);
    u.stars -= ch.price; const owner = db.users[Object.keys(ch.members).find(x => ch.members[x].role === 'owner')];
    if (owner) { owner.stars = (owner.stars || 0) + ch.price; selfUpdate(owner); }
    selfUpdate(u);
  }
  C.addToChat(ch, uid, 'member', ch.price ? { paidUntil: now() + 30 * 864e5 } : undefined);
  if (ch.type === 'group') {
    service(ch, uid, via === 'admin' ? 'добавлен(а) в группу' : 'вступил(а) в группу');
    if (ch.captcha && via !== 'admin' && !u.bot) { ch.members[uid].pending = true; startCaptcha(ch, uid); }
  }
  audit(ch, uid, 'join', via || '');
  C.emitChat(ch, [uid]);
  save();
}
out['chat.join'] = (c, p) => {
  let ch, inv;
  if (p.invite) { const t = resolveTarget(p.invite); need(t.invite && t.chat, 'Приглашение недействительно'); ch = t.chat; inv = t.invite; }
  else { ch = getChat(c, p.id, { member: false }); need(ch.pub && (ch.type === 'group' || ch.type === 'channel'), 'Это приватный чат. Нужна ссылка-приглашение.'); }
  if (ch.members[c.uid]) return chatView(ch, c.uid);
  if (ch.approval && !(inv && inv.noApproval)) {
    need(!(ch.banned || []).includes(c.uid), 'Вы забанены в этом чате');
    ch.reqs = ch.reqs || []; if (!ch.reqs.includes(c.uid)) ch.reqs.push(c.uid);
    save(); C.emitChat(ch, Object.keys(ch.members).filter(u => can(ch, u, 'info')));
    return { requested: true };
  }
  joinChat(ch, c.uid, inv ? 'invite' : 'link');
  if (inv) { inv.uses = (inv.uses || 0) + 1; save(); }
  return chatView(ch, c.uid);

};
out['chat.requests'] = (c, p) => { const ch = getChat(c, p.id); need(can(ch, c.uid, 'invite') || can(ch, c.uid, 'info'), 'Недостаточно прав'); return (ch.reqs || []).map(u => pubUser(db.users[u], c.uid)).filter(Boolean); };
out['chat.request'] = (c, p) => {
  const ch = getChat(c, p.id); need(can(ch, c.uid, 'invite') || can(ch, c.uid, 'info'), 'Недостаточно прав');
  need((ch.reqs || []).includes(p.user), 'Заявка не найдена');
  ch.reqs = ch.reqs.filter(u => u !== p.user);
  if (p.ok && db.users[p.user] && !db.users[p.user].deleted) joinChat(ch, p.user, 'admin');
  audit(ch, c.uid, p.ok ? 'approve' : 'decline', p.user);
  save(); C.emitChat(ch, [c.uid]);

};
out['chat.leave'] = (c, p) => {
  const ch = getChat(c, p.id); need(ch.type === 'group' || ch.type === 'channel', 'Этот чат нельзя покинуть');
  const role = ch.members[c.uid].role;
  if (ch.type === 'group') service(ch, c.uid, 'покинул(а) группу');
  C.removeFromChat(ch, c.uid);
  if (!C.size(ch.members)) return C.destroyChat(ch);
  if (role === 'owner') { const next = Object.keys(ch.members).find(u => ch.members[u].role === 'admin') || Object.keys(ch.members)[0]; ch.members[next].role = 'owner'; C.emitChat(ch, [next]); }
  audit(ch, c.uid, 'leave'); save();

};
out['chat.members'] = (c, p) => {
  const ch = getChat(c, p.id); need(!ch.server, 'Используйте список участников сервера');
  need(ch.type !== 'channel' || can(ch, c.uid, 'info'), 'Список подписчиков виден только администраторам');
  const q = str(p.q, 64).toLowerCase(); const order = { owner: 0, admin: 1, mod: 2, member: 3 };
  let list = Object.entries(ch.members).map(([uid, m]) => ({ u: db.users[uid], m })).filter(x => x.u && !x.u.deleted);
  if (q) list = list.filter(x => (uname(x.u) + ' ' + (x.u.username || '')).toLowerCase().includes(q));
  if (p.filter === 'admins') list = list.filter(x => x.m.role !== 'member');
  if (p.filter === 'bots') list = list.filter(x => x.u.bot);
  if (p.filter === 'online') list = list.filter(x => C.isOnline(x.u.id));
  list.sort((a, b) => order[a.m.role] - order[b.m.role] || (C.isOnline(b.u.id) - C.isOnline(a.u.id)) || uname(a.u).localeCompare(uname(b.u)));
  const off = int(p.offset, 0, 1e6);
  return { total: list.length, members: list.slice(off, off + 200).map(x => ({ user: pubUser(x.u, c.uid), role: x.m.role, rights: x.m.rights, title: x.m.title, at: x.m.at, pending: x.m.pending, muted: C.chatMuted(ch, x.u.id) || undefined })), banned: can(ch, c.uid, 'ban') ? (ch.banned || []).map(u => pubUser(db.users[u], c.uid)).filter(Boolean) : undefined };

};
out['chat.add'] = (c, p) => {
  const ch = getChat(c, p.id); need(ch.type === 'group' || ch.type === 'channel', 'Сюда нельзя добавлять участников');
  need(can(ch, c.uid, 'invite'), 'Недостаточно прав, чтобы приглашать');
  const skipped = [];
  for (const uid of (Array.isArray(p.users) ? p.users : []).slice(0, 100)) {
    const o = db.users[uid]; if (!o || o.deleted || ch.members[uid]) continue;
    if ((!o.bot && !C.canSee(o, c.uid, 'invites')) || (o.blocked || []).includes(c.uid) || (ch.banned || []).includes(uid)) { skipped.push(uname(o)); continue; }
    joinChat(ch, uid, 'admin');
  }
  C.emitChat(ch);
  return { skipped };

};
out['chat.role'] = (c, p) => {
  const ch = getChat(c, p.id); need(ch.type === 'group' || ch.type === 'channel', 'Недоступно');
  need(can(ch, c.uid, 'promote'), 'Назначать роли может только владелец или админ с этим правом');
  const m = ch.members[p.user]; need(m, 'Участник не найден'); need(m.role !== 'owner', 'Владельца нельзя разжаловать');
  const rk = C.chatRank(ch), mine = rk(c.uid);
  if (mine < 3) {      // не владелец: только те, кто младше, и только роли ниже своей
    need(p.user !== c.uid, 'Свою роль менять нельзя');
    need(rk(p.user) < mine, 'Нельзя менять роль того, кто равен вам или старше');
    need((C.CHAT_RANK[p.role] || 0) < mine, 'Нельзя выдать роль, равную своей или выше');
  }
  C.senior(ch, rk, c.uid, 'role.' + p.user, 'Роль участника');
  if (p.role === 'owner') {
    need(ch.members[c.uid].role === 'owner', 'Передать владение может только владелец');
    ch.members[c.uid].role = 'admin'; m.role = 'owner'; delete m.rights;
  } else {
    need(['admin', 'mod', 'member'].includes(p.role), 'Неизвестная роль');
    m.role = p.role;
    if (p.rights && p.role !== 'member') { m.rights = {}; for (const k of ['send', 'pin', 'info', 'invite', 'ban', 'del', 'promote', 'audit', 'mention', 'voice']) if (p.rights[k] !== undefined) m.rights[k] = p.rights[k] ? 1 : 0; } else delete m.rights;
    if (p.title !== undefined) m.title = str(p.title, 24) || undefined;
  }
  audit(ch, c.uid, 'role', `${uname(db.users[p.user])} → ${p.role}`);
  save(); C.emitChat(ch, [c.uid, p.user]);

};
out['chat.kick'] = (c, p) => {
  const ch = getChat(c, p.id); need(ch.type === 'group' || ch.type === 'channel', 'Недоступно');
  need(can(ch, c.uid, 'ban'), 'Недостаточно прав');
  const rank = { owner: 3, admin: 2, mod: 1, member: 0 }; let n = 0;
  for (const uid of (Array.isArray(p.users) ? p.users : [p.user]).slice(0, 500)) {
    const m = ch.members[uid];
    if (m) { if (uid === c.uid || rank[m.role] >= rank[ch.members[c.uid].role]) continue; }
    if (p.ban) { ch.banned = ch.banned || []; if (!ch.banned.includes(uid)) ch.banned.push(uid); (ch.locks = ch.locks || {})['ban.' + uid] = c.uid; }
    if (p.purge) C.deleteMessages(ch, (db.msgs[ch.id] || []).filter(x => x.from === uid).map(x => x.id));
    if (m) { if (ch.type === 'group') service(ch, uid, p.ban ? 'забанен(а). Листок изъят.' : 'исключён(а) из группы'); C.removeFromChat(ch, uid); }
    audit(ch, c.uid, p.ban ? 'ban' : 'kick', uname(db.users[uid]));
    n++;
  }
  save(); C.emitChat(ch);
  return { n };

};
// Запретить участнику писать: hours — на сколько часов, -1 — пока не вернут, 0 — снять запрет.
out['chat.mute'] = (c, p) => {
  const ch = getChat(c, p.id); need(ch.type === 'group' || ch.type === 'channel', 'Недоступно');
  need(can(ch, c.uid, 'ban'), 'Недостаточно прав');
  const o = getUser(p.user), m = ch.members[o.id], rank = { owner: 3, admin: 2, mod: 1, member: 0 }; need(o.id !== c.uid, 'Себе рот не заклеивают');
  need(!m || rank[m.role] < rank[ch.members[c.uid].role], 'Нельзя запретить писать тому, кто равен вам по роли или выше');
  C.senior(ch, C.chatRank(ch), c.uid, 'mute.' + o.id, 'Запрет писать');
  const h = Number(p.hours) || 0, was = C.chatMuted(ch, o.id); ch.mutes = ch.mutes || {};
  if (h) ch.mutes[o.id] = now() + (h < 0 ? 100 * 365 * 864e5 : Math.min(h, 8760) * 3600e3); else delete ch.mutes[o.id];
  for (const k in ch.mutes) if (!(ch.mutes[k] > now())) delete ch.mutes[k];
  const how = h < 0 ? 'бессрочно' : h >= 24 ? `на ${Math.round(h / 24)} дн.` : `на ${h} ч`;
  audit(ch, c.uid, h ? 'mute' : 'unmute', uname(o) + (h ? ' ' + how : ''));
  if (m && ch.type === 'group' && (h || was)) service(ch, o.id, h ? `получил(а) мут ${how}` : 'получил(а) право голоса обратно');
  save(); C.emitChat(ch, [c.uid, o.id]);
  return { muted: C.chatMuted(ch, o.id) };

};
out['chat.unban'] = (c, p) => { const ch = getChat(c, p.id); need(can(ch, c.uid, 'ban'), 'Недостаточно прав'); C.senior(ch, C.chatRank(ch), c.uid, 'ban.' + str(p.user, 32), 'Бан'); delete ch.locks['ban.' + str(p.user, 32)]; ch.banned = (ch.banned || []).filter(u => u !== p.user); audit(ch, c.uid, 'unban', uname(db.users[p.user])); save(); };
out['invite.new'] = (c, p) => {
  let target;
  if (p.server) { const s = db.servers[p.server]; need(s && C.sCan(s, c.uid, 'invite'), 'Недостаточно прав'); target = { server: s.id }; if (p.role && s.roles.some(r => r.id === p.role && !r.perms.admin) && C.sCan(s, c.uid, 'promote')) target.role = p.role; audit(s, c.uid, 'invite.new'); }
  else { const ch = getChat(c, p.chat); need((ch.type === 'group' || ch.type === 'channel') && can(ch, c.uid, 'invite'), 'Недостаточно прав'); target = { chat: ch.id }; audit(ch, c.uid, 'invite.new'); }
  const code = token(8);
  db.invites[code] = { code, ...target, by: c.uid, at: now(), exp: p.ttl ? now() + int(p.ttl, 60, 31536000) * 1000 : undefined, max: int(p.max, 0, 100000) || undefined, uses: 0, name: str(p.name, 40) || undefined };
  save();
  return db.invites[code];

};
out['invite.list'] = (c, p) => {
  if (p.server) { const s = db.servers[p.server]; need(s && C.sCan(s, c.uid, 'invite'), 'Недостаточно прав'); return Object.values(db.invites).filter(i => i.server === s.id); }
  const ch = getChat(c, p.chat); need(can(ch, c.uid, 'invite'), 'Недостаточно прав');
  return Object.values(db.invites).filter(i => i.chat === ch.id);

};
out['invite.del'] = (c, p) => {
  const i = db.invites[p.code]; need(i, 'Приглашение не найдено');
  if (i.server) need(C.sCan(db.servers[i.server], c.uid, 'invite'), 'Недостаточно прав'); else need(can(db.chats[i.chat], c.uid, 'invite'), 'Недостаточно прав');
  delete db.invites[p.code]; save();

};
out['chat.state'] = (c, p) => {
  const ch = getChat(c, p.id), s = st(ch, c.uid);
  if (p.mute !== undefined) s.mute = int(p.mute, 0, 1e16) || undefined;
  if (p.archived !== undefined) s.archived = !!p.archived || undefined;
  if (p.pin !== undefined) s.pin = p.pin ? now() : undefined;
  if (p.draft !== undefined) s.draft = str(p.draft, 4096) || undefined;
  if (p.notif !== undefined) s.notif = p.notif ? { sound: str(p.notif.sound, 16), preview: p.notif.preview !== false } : undefined;
  save();
  for (const o of C.conns.get(c.uid) || []) if (o !== c || p.draft === undefined) o.send('chat', chatView(ch, c.uid));

};
out['chat.read'] = (c, p) => {
  const ch = getChat(c, p.id), s = st(ch, c.uid);
  const seq = int(p.seq, 0, ch.seq || 0);
  if (seq <= s.read && !s.mentions) return;
  const hid = !!user(c).incog; if (hid && s.pr === undefined) s.pr = s.read || 0;      /* инкогнито: замораживаем то, что видно другим */
  s.read = Math.max(s.read, seq); s.mentions = 0; if (!hid && s.pr !== undefined) delete s.pr; save();
  emit(c.uid, 'chat', chatView(ch, c.uid));
  if (hid) return;
  if (ch.type === 'dm' || ch.type === 'secret' || (ch.type === 'group' && C.size(ch.members) <= 200))
    for (const u in ch.members) if (u !== c.uid) emit(u, 'read', { chat: ch.id, user: c.uid, seq: s.read });

};
out['chat.typing'] = (c, p) => {
  const ch = getChat(c, p.id); if (ch.type === 'channel' || user(c).incog) return;      /* инкогнито «печатает…» не показывает */
  const d = { chat: ch.id, user: c.uid, kind: str(p.kind, 12) || 'text', text: p.text ? str(p.text, 300) : undefined, thread: p.thread ? str(p.thread, 24) : undefined };
  for (const u of membersOf(ch)) if (u !== c.uid) emit(u, 'typing', d);

};
out['chat.clear'] = (c, p) => {
  const ch = getChat(c, p.id);
  if (p.all) {
    need(ch.type === 'dm' || ch.type === 'secret' || ch.type === 'saved' || can(ch, c.uid, 'del') && myRoleIs(ch, c.uid, 'owner'), 'Очистить историю для всех может только владелец');
    C.deleteMessages(ch, (db.msgs[ch.id] || []).map(m => m.id));
    if (ch.type !== 'dm' && ch.type !== 'saved' && ch.type !== 'secret') audit(ch, c.uid, 'clear');
  } else { const s = st(ch, c.uid); s.cleared = ch.seq; s.read = ch.seq; emit(c.uid, 'chat.cleared', { chat: chatView(ch, c.uid) }); }
  save();

};
const myRoleIs = (ch, uid, r) => C.myRole(ch, uid) === r;
out['chat.delete'] = (c, p) => {
  const ch = getChat(c, p.id);
  if (ch.type === 'dm') {
    if (p.all) C.deleteMessages(ch, (db.msgs[ch.id] || []).map(m => m.id));
    const s = st(ch, c.uid); s.cleared = ch.seq; s.read = ch.seq; s.hide = true; s.draft = undefined;
    emit(c.uid, 'chat.gone', { id: ch.id });
    if (p.all) { const o = Object.keys(ch.members).find(u => u !== c.uid); if (o) { st(ch, o).hide = true; emit(o, 'chat.gone', { id: ch.id }); } }
  } else if (ch.type === 'secret') C.destroyChat(ch);
  else if (ch.type === 'group' || ch.type === 'channel') { need(myRoleIs(ch, c.uid, 'owner'), 'Удалить может только владелец'); C.destroyChat(ch); }
  else fail('Этот чат нельзя удалить');
  save();

};
out['chat.audit'] = (c, p) => { const ch = getChat(c, p.id); need(can(ch, c.uid, 'audit'), 'Журнал доступен админам'); return { log: (ch.audit || []).slice(-200).reverse(), users: usersFor(c, (ch.audit || []).map(a => a.by)) }; };
out['chat.stats'] = (c, p) => {
  const ch = getChat(c, p.id); need(can(ch, c.uid, 'info'), 'Статистика доступна админам');
  const arr = (db.msgs[ch.id] || []).filter(m => !m.thread && m.type !== 'service'); const last = arr.slice(-30);
  const views = last.reduce((a, m) => a + (m.views || []).length, 0), rx = last.reduce((a, m) => a + Object.values(m.rx || {}).reduce((x, y) => x + y.length, 0) + (m.tcount || 0), 0);
  const days = []; for (let i = 13; i >= 0; i--) { const d = today(now() - i * 864e5); days.push({ d, joins: (ch.joins || {})[d] || 0, posts: arr.filter(m => today(m.ts) === d).length }); }
  return { members: C.size(ch.members), posts: arr.length, avgViews: last.length ? Math.round(views / last.length) : 0, er: views ? Math.round(rx / views * 1000) / 10 : 0, clicks: arr.reduce((a, m) => a + (m.clicks || 0), 0), days, top: [...last].sort((a, b) => (b.views || []).length - (a.views || []).length).slice(0, 5).map(m => ({ id: m.id, text: (m.text || m.type).slice(0, 80), views: (m.views || []).length, rx: Object.values(m.rx || {}).reduce((x, y) => x + y.length, 0), comments: m.tcount || 0 })) };

};
// Сколько сообщений в чате. Считается то, что человек видит сам: без очищенного и удалённого у себя, без служебных строк и записей о звонках.
// since — начало сегодняшнего дня по часам человека, чтобы «сегодня» совпадало с его календарём.
out['chat.count'] = (c, p) => {
  const ch = getChat(c, p.id), s = st(ch, c.uid), since = int(p.since, 0, 1e15);
  need(!ch.server && ch.type !== 'channel', 'Счётчик сообщений есть в личных чатах и группах');
  let total = 0, mine = 0, today = 0, first = 0;
  for (const m of db.msgs[ch.id] || []) {
    if (m.seq <= (s.cleared || 0) || m.type === 'service' || m.type === 'call' || m.thread || (m.hid && m.hid.includes(c.uid))) continue;
    total++; if (m.from === c.uid) mine++; if (since && m.ts >= since) today++; if (!first) first = m.ts;
  }
  return { total, mine, theirs: total - mine, today, first };

};
out['chat.export'] = (c, p) => {
  const ch = getChat(c, p.id), s = st(ch, c.uid);
  const msgs = (db.msgs[ch.id] || []).filter(m => m.seq > (s.cleared || 0) && !(m.hid || []).includes(c.uid)).slice(-10000);
  return { chat: { id: ch.id, type: ch.type, title: ch.title, exportedAt: new Date().toISOString() }, users: usersFor(c, msgs.map(m => m.from)), msgs: msgs.map(m => msgView(m, c.uid)) };

};
out['chat.purge'] = (c, p) => {
  const ch = getChat(c, p.id); need(ch.type !== 'dm' && ch.type !== 'secret' && can(ch, c.uid, 'del'), 'Недостаточно прав');
  const q = str(p.q, 100).toLowerCase(), since = p.hours ? now() - int(p.hours, 1, 8760) * 3600e3 : 0;
  need(p.user || q || since, 'Задайте хотя бы один фильтр');
  const ids = (db.msgs[ch.id] || []).filter(m => m.type !== 'service' && (!p.user || m.from === p.user) && (!q || (m.text || '').toLowerCase().includes(q)) && m.ts >= since).map(m => m.id);
  C.deleteMessages(ch, ids); audit(ch.server ? db.servers[ch.server] : ch, c.uid, 'purge', ids.length + ' сообщ.');
  return { n: ids.length };

};
return out;
};
