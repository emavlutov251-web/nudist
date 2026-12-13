// ───── поиск и история звонков: часть обработчиков RPC, вынесенная из server/rpc.js: там 985 строк лежали одним файлом.
// Контекст общий — server/rpc/ctx.js собирает его один раз, поэтому у всех частей одни и те же
// db, save, H, проверки прав и помощники. Подключение — внизу server/rpc.js, отдельно ничего не вызывается.
'use strict';
const ctx = require('./ctx');
module.exports = () => {
const out = {};
const { db, save, now, id, fail, need, str, int, emit, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today, user, uname, getChat, getUser, selfUpdate, sys, usersFor, A, C, st } = ctx;
// ══════════ ПОИСК ══════════
const TYPE_MATCH = { photo: m => m.type === 'photo', video: m => m.type === 'video' || m.type === 'round', file: m => m.type === 'file', voice: m => m.type === 'voice', audio: m => m.type === 'audio', gif: m => m.type === 'gif', link: m => /https?:\/\//.test(m.text || ''), media: m => m.type === 'photo' || m.type === 'video' || m.type === 'gif' };
out['calls.history'] = (c) => {
  const res = [];
  for (const ch of C.userChats(user(c))) {
    if (ch.type !== 'dm' && ch.type !== 'secret') continue;
    const s = st(ch, c.uid), arr = db.msgs[ch.id] || [];
    for (let i = arr.length - 1, n = 0; i >= 0 && n < 30; i--) { const m = arr[i]; if (m.seq <= (s.cleared || 0)) break; if (m.type !== 'call' || (m.hid && m.hid.includes(c.uid))) continue; res.push(msgView(m, c.uid)); n++; }
  }
  return res.sort((a, b) => b.ts - a.ts).slice(0, 60);

};
out['msg.search'] = (c, p) => {
  const q = str(p.q, 100).toLowerCase(), limit = int(p.limit, 1, 100, 40);
  const chats = p.chat ? [getChat(c, p.chat)] : C.userChats(user(c));
  const tm = TYPE_MATCH[p.type]; const since = p.since ? +new Date(p.since) : 0, until = p.until ? +new Date(p.until) + 864e5 : Infinity;
  need(q || tm || p.from || since, 'Введите запрос');
  const res = [];
  for (const ch of chats) {
    if (ch.type === 'secret') continue;
    const s = st(ch, c.uid), arr = db.msgs[ch.id] || [];
    for (let i = arr.length - 1; i >= 0; i--) {
      const m = arr[i];
      if (m.seq <= (s.cleared || 0)) break;
      if (m.type === 'service' || (m.hid && m.hid.includes(c.uid))) continue;
      if (p.before && m.seq >= p.before) continue;
      if (tm && !tm(m)) continue;
      if (p.from && m.from !== p.from) continue;
      if (m.ts < since || m.ts > until) continue;
      if (q && !((m.text || '') + ' ' + (m.title || '') + ' ' + ((m.media || {}).name || '') + ' ' + ((m.poll || {}).q || '')).toLowerCase().includes(q)) continue;
      res.push(m); if (res.length >= limit * (p.chat ? 1 : 3)) break;
    }
  }
  res.sort((a, b) => b.ts - a.ts);
  const out = res.slice(0, limit);
  return { msgs: out.map(m => msgView(m, c.uid)), users: usersFor(c, out.map(m => m.from)) };

};
out['search'] = (c, p) => {
  const q = str(p.q, 64).toLowerCase().replace(/^@/, ''); need(q.length >= 1, 'Введите запрос');
  const me = user(c);
  const users = Object.values(db.users).filter(u => !u.deleted && u.id !== me.id && !u.banned && (u.incog ? (u.username || '').toLowerCase() === q || (me.contacts || []).includes(u.id) && uname(u).toLowerCase().includes(q) /* инкогнито находится только по точному @username или у своих контактов */ : ((u.username || '').toLowerCase().startsWith(q)) || (!u.private && uname(u).toLowerCase().includes(q)) || (me.contacts || []).includes(u.id) && uname(u).toLowerCase().includes(q))).slice(0, 20).map(u => pubUser(u, c.uid));
  const chats = db.flags.discovery ? Object.values(db.chats).filter(ch => ch.pub && (ch.type === 'group' || ch.type === 'channel') && !ch.members[c.uid] && ((ch.title || '').toLowerCase().includes(q) || (ch.username || '').toLowerCase().startsWith(q))).slice(0, 20).map(chatPreview) : [];
  const servers = db.flags.discovery ? Object.values(db.servers).filter(s => s.pub && !s.members[c.uid] && s.name.toLowerCase().includes(q)).slice(0, 10).map(serverPreview) : [];
  return { users, chats, servers };

};
return out;
};
