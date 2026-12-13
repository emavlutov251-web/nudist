// ───── аккаунт и пользователи: часть обработчиков RPC, вынесенная из server/rpc.js: там 985 строк лежали одним файлом.
// Контекст общий — server/rpc/ctx.js собирает его один раз, поэтому у всех частей одни и те же
// db, save, H, проверки прав и помощники. Подключение — внизу server/rpc.js, отдельно ничего не вызывается.
'use strict';
const ctx = require('./ctx');
module.exports = () => {
const out = {};
const { db, save, now, id, fail, need, str, int, emit, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today, user, uname, getChat, getUser, selfUpdate, sys, usersFor, A, C } = ctx;
// ══════════ АККАУНТ ══════════
out['me.update'] = (c, p) => {
  const u = user(c);
  if (p.name !== undefined) { const n = str(p.name, 64); need(n, 'Имя не может быть пустым. Даже у нудистов есть имена.'); u.name = n; }
  if (p.last !== undefined) u.last = str(p.last, 64);
  if (p.bio !== undefined) u.bio = str(p.bio, 300);
  if (p.username !== undefined) {
    const n = str(p.username, 32).replace(/^@/, '');
    if (n !== (u.username || '')) {
      if (n) { need(C.USERNAME_RE.test(n), 'Username: латиница, цифры и _, 3–32 символа'); need(!C.usernameTaken(n, u.id), 'Этот username уже занят'); }
      else need(u.phone, 'Без username можно только с привязанным номером');
      if (u.username) C.byName.delete(u.username.toLowerCase());
      u.username = n || undefined; if (n) C.byName.set(n.toLowerCase(), u.id);
    }
  }
  const oldAvatars = [u.avatar, ...(u.avatars || [])];
  if (p.avatar !== undefined) {
    need(!p.avatar || isUpload(p.avatar), 'Некорректный аватар');
    if (p.avatar && /\.(mp4|webm|gif)$/.test(p.avatar)) need(C.isPremium(u), 'Анимированный аватар — для подписчиков: тариф Plus и выше');
    u.avatar = p.avatar || undefined;
    if (p.avatar) { u.avatars = [p.avatar, ...(u.avatars || []).filter(a => a !== p.avatar)].slice(0, 12); }
  }
  if (p.delAvatar) { u.avatars = (u.avatars || []).filter(a => a !== p.delAvatar); if (u.avatar === p.delAvatar) u.avatar = u.avatars[0]; }
  if (p.avatar !== undefined || p.delAvatar) C.releaseFiles(oldAvatars);      // сотрутся только те, что выпали из списка
  if (p.color !== undefined) u.color = int(p.color, 0, 7);
  if (p.status !== undefined) u.status = p.status && (p.status.e || p.status.t) ? { e: str(p.status.e, 16), t: str(p.status.t, 80), until: p.status.until ? int(p.status.until, 0, 1e15) : undefined } : undefined;
  if (p.links !== undefined) u.links = (Array.isArray(p.links) ? p.links : []).slice(0, 5).map(l => ({ t: str(l.t, 40), u: str(l.u, 200) })).filter(l => /^https?:\/\//i.test(l.u));
  if (p.birthday !== undefined) u.birthday = /^\d{4}-\d{2}-\d{2}$/.test(p.birthday) ? p.birthday : undefined;
  if (p.city !== undefined) u.city = str(p.city, 64);
  if (p.tz !== undefined) u.tz = str(p.tz, 64);
  if (p.email !== undefined) { const e = str(p.email, 120); need(!e || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e), 'Некорректный email'); u.email = e || undefined; }
  if (p.profile !== undefined) u.profile = p.profile ? { color: /^#[0-9a-f]{6}$/i.test(p.profile.color) ? p.profile.color : undefined, wall: str(p.profile.wall, 24) || undefined, emoji: str(p.profile.emoji, 16) || undefined } : undefined;
  if (p.private !== undefined) u.private = !!p.private;
  if (p.hideMeta !== undefined) {      // не хранить IP и название устройства в списке сеансов; уже записанное стираем сразу
    u.hideMeta = !!p.hideMeta || undefined;
    if (u.hideMeta) for (const s of Object.values(db.sessions)) if (s.user === u.id) { delete s.ip; s.ua = 'Неизвестное устройство'; }
  }
  if (p.playing !== undefined) u.playing = str(p.playing, 64) || undefined;
  save(); selfUpdate(u); C.broadcastUser(u);
  return C.selfUser(u);

};
out['me.privacy'] = (c, p) => {
  const u = user(c); u.privacy = u.privacy || {};
  const prem = C.isPremium(u);
  const BASIC = { phone: ['all', 'contacts', 'none'], lastSeen: ['all', 'contacts', 'none'], avatar: ['all', 'contacts', 'none'], bio: ['all', 'contacts', 'none'], invites: ['all', 'contacts', 'none'], stories: ['all', 'contacts', 'none'], calls: ['all', 'contacts', 'none'], msgs: ['all', 'contacts', 'none', 'contacts_premium', 'paid'] };
  for (const k of Object.keys(BASIC)) {
    const v = p[k]; if (v === undefined) continue;
    if (!BASIC[k].includes(v)) continue;
    const adv = (k === 'msgs' || k === 'calls') && (v === 'contacts_premium' || v === 'paid');
    if (adv && !prem) fail('Расширенный лимит «' + (v === 'paid' ? 'сообщения за листики' : 'контакты и премиум-подписчики') + '» доступен с Премиум.');
    u.privacy[k] = v;
  }
  for (const k of ['callsEx', 'msgsEx']) {
    if (p[k] === undefined) continue;
    if (!prem) fail('Исключения в «Кто может» — функция Премиум.');
    if (!Array.isArray(p[k]) || p[k].length > 100) fail('Исключений должно быть до 100');
    u.privacy[k] = [...new Set(p[k].map(x => str(x, 24)))].filter(id => db.users[id] && !db.users[id].deleted);
  }
  save(); selfUpdate(u); C.broadcastUser(u);

};
out['me.settings'] = (c, p) => {
  const s = JSON.stringify(p.settings || {}); need(s.length < 100000, 'Слишком большие настройки');
  user(c).settings = JSON.parse(s); save();
  for (const o of C.conns.get(c.uid) || []) if (o !== c) o.send('settings', user(c).settings);

};
out['me.password'] = (c, p) => {
  const u = user(c);
  if (u.pass) need(A.checkPass(p.old, u.pass), 'Старый пароль неверный');
  need(typeof p.new === 'string' && p.new.length >= 6 && p.new.length <= 200, 'Пароль — минимум 6 символов');
  u.pass = A.hashPass(p.new); delete u.reset; save(); selfUpdate(u);      /* висящая ссылка для сброса больше не нужна */
  return { ok: true };      /* без ответа окно «Сменить пароль» не понимало, что всё получилось, и не закрывалось */

};
// Сменить пароль, не помня старого, — из приложения, где человек уже вошёл. Старый пароль заменяет одно из двух:
//   включена двухфакторная защита — код из приложения-аутентификатора (или код восстановления);
//   не включена — «возраст» сеанса: с этого устройства вошли не меньше суток назад (PASS_RESET_HOURS). Так тот, кто только что
//   попал в аккаунт обманом (выпросил вход по QR, подсмотрел ссылку), не сможет сразу сменить пароль и выгнать хозяина.
// Остальные сеансы не закрываются: если пароль сменил чужой, у хозяина остаётся вход, чтобы всё вернуть. В аккаунт приходит сообщение.
const PASS_RESET_AGE = Math.max(0, Number(process.env.PASS_RESET_HOURS === undefined ? 24 : process.env.PASS_RESET_HOURS) || 0) * 3600e3;
out['me.password.reset'] = (c, p) => {
  const u = user(c), s = db.sessions[c.token]; need(s, 'Сеанс не найден, войдите заново');
  const free = s.at + PASS_RESET_AGE;
  if (p.check) return { totp: !!u.totpOn, wait: !u.totpOn && free > now() && s.via !== 'tg' ? free : 0 };      /* вошёл через Telegram — личность подтверждена, ждать сутки не нужно */
  A.limit('pwreset:' + u.id, 5, 864e5);
  if (u.totpOn) need(A.totpOk(u.totp, p.code) || A.useRecovery(u, p.code), 'Нужен код из приложения-аутентификатора или код восстановления');
  else need(free <= now() || s.via === 'tg', 'С этого устройства вы вошли меньше суток назад. Сменить пароль без старого можно будет позже — или напишите в поддержку.');
  need(typeof p.new === 'string' && p.new.length >= 6 && p.new.length <= 200, 'Пароль — минимум 6 символов');
  u.pass = A.hashPass(p.new); delete u.reset; save(); selfUpdate(u);
  A.sysTell(u, `🔑 **Пароль изменён без старого пароля** — с устройства «${s.ua || 'неизвестное устройство'}». Если это были не вы: зайдите в «Настройки → Аккаунт → Пароль → Не помню пароль», задайте свой и завершите чужие сеансы в «Устройствах».`);
  return { ok: true };

};
out['me.totp.setup'] = c => {
  const u = user(c); need(!u.totpOn, 'Двухфакторная защита уже включена');
  u.totp = A.b32enc(crypto.randomBytes(20)); save();
  const label = encodeURIComponent('Нудист:' + (u.username || u.phone || u.id));
  return { secret: u.totp, uri: `otpauth://totp/${label}?secret=${u.totp}&issuer=${encodeURIComponent('Нудист')}` };

};
out['me.totp.enable'] = (c, p) => {
  const u = user(c); need(u.totp && !u.totpOn, 'Сначала начните настройку');
  need(A.totpOk(u.totp, p.code), 'Код не подошёл. Проверьте время на устройстве.');
  u.totpOn = true; u.recovery = A.newRecovery(); save(); selfUpdate(u);
  return { recovery: u.recovery };

};
out['me.totp.disable'] = (c, p) => {
  const u = user(c); need(u.totpOn, 'Двухфакторная защита не включена');
  need(A.totpOk(u.totp, p.code) || A.useRecovery(u, p.code), 'Неверный код');
  u.totpOn = false; delete u.totp; save(); selfUpdate(u);
  return { ok: true };

};
out['me.recovery.new'] = (c, p) => {
  const u = user(c);
  if (u.totpOn) need(A.totpOk(u.totp, p.code), 'Нужен код из аутентификатора');
  else need(u.pass && A.checkPass(p.password, u.pass), 'Нужен текущий пароль');
  u.recovery = A.newRecovery(); save(); selfUpdate(u);
  return { recovery: u.recovery };

};
out['me.sessions'] = c => Object.entries(db.sessions).filter(([, s]) => s.user === c.uid).map(([t, s]) => ({ id: s.id, ua: s.ua, ip: s.ip, at: s.at, seen: s.seen, current: t === c.token, online: [...(C.conns.get(c.uid) || [])].some(o => o.token === t) })).sort((a, b) => b.seen - a.seen);
out['me.session.kill'] = (c, p) => {
  for (const [t, s] of Object.entries(db.sessions)) if (s.user === c.uid && (p.all ? t !== c.token : s.id === p.id)) A.killSession(t);

};
out['me.logout'] = c => { A.killSession(c.token); };
out['me.delete'] = (c, p) => {
  const u = user(c);
  if (u.pass) need(A.checkPass(p.password, u.pass), 'Неверный пароль');
  else need(p.confirm === 'УДАЛИТЬ', 'Введите слово УДАЛИТЬ для подтверждения');
  A.deleteUser(u);
  return { ok: true };

};
// Согласие с политикой конфиденциальности. Пока человек не принял действующую редакцию, приложение не пускает его дальше окна с текстом.
out['me.policy'] = (c, p) => { const u = user(c); need(p.v === C.POLICY, 'Политика обновилась. Обновите страницу и прочитайте новую редакцию.'); u.policy = { v: C.POLICY, ts: now() }; save(); selfUpdate(u); return { v: C.POLICY }; };
out['me.autodelete'] = (c, p) => { user(c).autodelete = int(p.months, 1, 24, 6); save(); selfUpdate(user(c)); };
out['me.contact'] = (c, p) => {
  const u = user(c), o = getUser(p.id); need(o.id !== u.id, 'Вы и так всегда с собой');
  u.contacts = (u.contacts || []).filter(x => x !== o.id); if (p.on !== false) u.contacts.push(o.id);
  save(); selfUpdate(u); emit(o.id, 'user', pubUser(u, o.id));

};
out['me.block'] = (c, p) => {
  const u = user(c), o = getUser(p.id); need(o.id !== u.id, 'Себя заблокировать нельзя');
  u.blocked = (u.blocked || []).filter(x => x !== o.id); if (p.on !== false) u.blocked.push(o.id);
  save(); selfUpdate(u);

};
out['me.pubkey'] = (c, p) => {
  need(p.jwk && p.jwk.kty === 'EC' && p.jwk.crv === 'P-256' && !p.jwk.d && JSON.stringify(p.jwk).length < 600, 'Некорректный ключ');
  const u = user(c); u.pubKey = { kty: 'EC', crv: 'P-256', x: str(p.jwk.x, 64), y: str(p.jwk.y, 64) }; save(); C.broadcastUser(u);

};
out['me.export'] = c => {
  const u = user(c); const chats = C.userChats(u);
  return { profile: C.selfUser(u), settings: u.settings, sessions: H['me.sessions'](c), chats: chats.map(ch => ({ id: ch.id, type: ch.type, title: ch.title, myMessages: (db.msgs[ch.id] || []).filter(m => m.from === u.id).map(m => ({ id: m.id, ts: m.ts, type: m.type, text: m.text, media: m.media })) })), stories: Object.values(db.stories).filter(s => s.user === u.id), exportedAt: new Date().toISOString() };

};
out['me.phone.drop'] = c => {      /* номер сам по себе ничего не подтверждает: отвязать можно всегда, если есть чем войти */
  const u = user(c); need(u.phone, 'Номер не привязан'); need(u.username && u.pass, 'Сначала задайте username и пароль — иначе в аккаунт будет не войти');
  delete u.phone; save(); selfUpdate(u); C.broadcastUser(u); return { ok: true };

};
out['qr.approve'] = (c, p) => { A.approveQr(user(c), str(p.id, 64)); };

// ───── пользователи: карточка и пачка карточек (их зовут почти все экраны)
// ══════════ ПОЛЬЗОВАТЕЛИ ══════════
out['user.get'] = (c, p) => {
  const o = p.username ? db.users[C.byName.get(str(p.username, 33).replace(/^@/, '').toLowerCase())] : db.users[p.id];
  need(o, 'Пользователь не найден');
  const me = user(c);
  const common = (me.chats || []).map(x => db.chats[x]).filter(ch => ch && ch.type === 'group' && ch.members[o.id]).map(ch => ({ id: ch.id, title: ch.title })).slice(0, 20);
  let gifts = 0; for (const k in db.gifts || {}) { const g = db.gifts[k]; if (g.to === o.id && (!g.hidden || o.id === c.uid)) gifts++; }      // для вкладки «Подарки» в профиле
  const col = o.deleted || o.bot || ((o.settings || {}).hideCol && o.id !== c.uid) ? [] : C.collection(o);      // «коллекция» в профиле; владелец может скрыть её в настройках
  return { user: pubUser(o, c.uid), common, gifts, col, dm: db.chats[C.dmId(c.uid, o.id)] ? C.dmId(c.uid, o.id) : null };
};
out['users.get'] = (c, p) => (Array.isArray(p.ids) ? p.ids : []).slice(0, 200).map(x => pubUser(db.users[x], c.uid)).filter(Boolean);

return out;
};
