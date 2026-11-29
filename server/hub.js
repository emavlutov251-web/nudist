// «Нудист»: развлекательная часть — музыка, клипы, прямые эфиры, каталог мини-приложений и техподдержка.
'use strict';
const C = require('./core');
const R = require('./rpc');
const A = require('./auth');
const { db, save, now, id, need, str, int, emit, isUpload, pubUser } = C;
const H = R.H;

db.tracks = db.tracks || {};      // музыка: id → трек
db.clips = db.clips || {};        // клипы: id → клип
db.tickets = db.tickets || {};    // поддержка: id пользователя → обращение

const upMb = u => Number(process.env.MAX_UPLOAD_MB) || (u && C.isPremium(u) ? 400 : 100);      // тот же предел, что и в загрузке файлов
const extOf = url => String(url).split('.').pop().toLowerCase();
const isMod = u => !!u && ['moderator', 'admin', 'superadmin'].includes(u.admin);
const me = c => db.users[c.uid];
const usersOf = (ids, vid) => { const o = {}; for (const i of ids) if (i && !o[i] && db.users[i]) o[i] = pubUser(db.users[i], vid); return o; };
// Простой ограничитель «не чаще N раз в сутки» на пользователя.
function perDay(u, key, max, msg) {
  const d = C.today(); u.lim = u.lim || {}; const k = u.lim[key];
  if (!k || k.d !== d) u.lim[key] = { d, n: 0 };
  need(u.lim[key].n < max, msg); u.lim[key].n++;
}

// ───────────────────────────── музыка
const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac']);
const MUSIC_MAX = Number(process.env.MUSIC_MAX_TRACKS) || 300;      // треков в одной библиотеке
const trackView = (t, u) => ({ id: t.id, title: t.title, artist: t.artist, url: t.url, dur: t.dur, size: t.size, ts: t.ts, by: t.by, pub: !!t.pub, plays: t.plays || 0, cover: t.cover || (t.ext && t.ext.cover) || undefined, own: t.by === u.id, mine: (u.music || []).includes(t.id), ext: t.ext });      // ext — трек не лежит у нас, а играет с чужого сайта (см. tunes.js)
const cleanLib = u => { u.music = (u.music || []).filter(i => db.tracks[i] && (db.tracks[i].pub || db.tracks[i].by === u.id)); return u.music; };

H['music.add'] = (c, p) => {
  const u = me(c), m = p.media || {};
  need(isUpload(m.url) && AUDIO_EXT.has(extOf(m.url)), 'Нужен аудиофайл: mp3, m4a, ogg, wav или flac');
  need(cleanLib(u).length < MUSIC_MAX, `В библиотеке уже ${MUSIC_MAX} треков. Удалите что-нибудь из старого.`);
  const imp = C.canImport(u); if (!imp) perDay(u, 'music', 100, 'На сегодня хватит загрузок. Уши тоже должны отдыхать.');
  const raw = str(m.name, 200).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
  let title = str(p.title, 120), artist = str(p.artist, 120);
  if (!title) { const parts = raw.split(/\s+[-–—]\s+/); if (parts.length > 1) { artist = artist || parts[0].trim(); title = parts.slice(1).join(' - ').trim(); } else title = raw || 'Без названия'; }
  const cover = isUpload(p.cover) && ['jpg', 'jpeg', 'png', 'webp'].includes(extOf(p.cover)) ? p.cover : undefined;      /* картинка из тегов файла: её достаёт и загружает браузер */
  const t = { id: id(), by: u.id, title: title.slice(0, 120), artist: artist || 'Неизвестный исполнитель', cover, url: m.url, size: int(m.size, 0, 2e9), dur: Math.round(Number(m.dur) || 0), ts: imp && Number(p.ts) > 0 ? Math.min(now() + 31 * 864e5, Math.round(Number(p.ts))) : now(), pub: !!p.pub, plays: 0 };
  db.tracks[t.id] = t; u.music.unshift(t.id); save();
  return trackView(t, u);
};
H['music.list'] = (c, p) => {
  const u = me(c), q = str(p.q, 60).toLowerCase(), tab = p.tab === 'all' ? 'all' : 'my';
  let list;
  // Своя музыка — это и загруженные треки, и те, что человек добавил из общей волны. Раньше список собирался
  // только по «выложенным» трекам, и у того, кто держал свои записи закрытыми, экран оставался пустым.
  if (tab === 'my') list = cleanLib(u).map(i => db.tracks[i]).filter(Boolean);
  else { list = []; const t = now(); for (const k in db.tracks) if (db.tracks[k].pub && db.tracks[k].ts <= t) list.push(db.tracks[k]); list.sort((a, b) => (b.plays || 0) - (a.plays || 0) || b.ts - a.ts); }
  if (q) list = list.filter(t => (t.title + ' ' + t.artist).toLowerCase().includes(q));
  const off = int(p.off, 0, 1e6), page = list.slice(off, off + 100);
  return { tracks: page.map(t => trackView(t, u)), total: list.length, max: MUSIC_MAX, mb: upMb(u), users: usersOf(page.map(t => t.by), c.uid) };
};
H['music.save'] = (c, p) => {
  const u = me(c), t = db.tracks[str(p.id, 32)]; need(t && (t.pub || t.by === u.id), 'Трек не найден');
  cleanLib(u);
  if (p.on === false) { need(t.by !== u.id, 'Свой трек можно только удалить'); u.music = u.music.filter(i => i !== t.id); }
  else if (!u.music.includes(t.id)) { need(u.music.length < MUSIC_MAX, `В библиотеке уже ${MUSIC_MAX} треков`); u.music.unshift(t.id); }
  save(); return trackView(t, u);
};
H['music.edit'] = (c, p) => {
  const u = me(c), t = db.tracks[str(p.id, 32)]; need(t && t.by === u.id, 'Править можно только свои треки');
  if (p.title !== undefined) { const v = str(p.title, 120); need(v, 'У трека должно быть название'); t.title = v; }
  if (p.artist !== undefined) t.artist = str(p.artist, 120) || 'Неизвестный исполнитель';
  if (p.pub !== undefined) t.pub = !!p.pub;
  save(); return trackView(t, u);
};
H['music.del'] = (c, p) => {
  const u = me(c), t = db.tracks[str(p.id, 32)]; need(t && (t.by === u.id || isMod(u)), 'Удалять можно только свои треки');
  delete db.tracks[t.id]; u.music = (u.music || []).filter(i => i !== t.id); if (!t.ext) { C.dropUpload(t.url); if (t.cover) C.dropUpload(t.cover); } save();
};
H['music.play'] = (c, p) => { const t = db.tracks[str(p.id, 32)]; if (t) { t.plays = (t.plays || 0) + 1; if (t.by !== c.uid) C.markSeen(t, c.uid, 'heard'); save(); } };
H['music.listeners'] = (c, p) => { const t = db.tracks[str(p.id, 32)]; need(t && t.by === c.uid, 'Кто слушал трек, видит только тот, кто его загрузил'); return { ...C.viewersOf(t, c.uid, 'heard'), total: t.plays || 0 }; };

// ───────────────────────────── клипы (короткие вертикальные видео)
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov']);
const CLIP_MAX_SEC = 180;
const count = o => { let n = 0; for (const k in o) n++; return n; };
const clipView = (k, uid) => ({ id: k.id, by: k.by, url: k.url, w: k.w, h: k.h, dur: k.dur, text: k.text, ts: k.ts, likes: count(k.likes), liked: !!k.likes[uid], views: k.views || 0, comments: (k.cm || []).length, own: k.by === uid });
C.hooks.userGone.push(u => { let n = 0; for (const k of Object.keys(db.clips)) if (db.clips[k].by === u.id) { C.releaseFiles(db.clips[k]); delete db.clips[k]; n++; } if (n) clipOrder = null; });      // аккаунт удалён — его клипы тоже
let clipOrder = null;      // id клипов от новых к старым; пересобирается при добавлении и удалении
const order = () => clipOrder || (clipOrder = Object.values(db.clips).sort((a, b) => b.ts - a.ts).map(k => k.id));

H['clip.add'] = (c, p) => {
  const u = me(c), m = p.media || {}; C.needVoice(u);
  need(isUpload(m.url) && VIDEO_EXT.has(extOf(m.url)), 'Нужно видео: mp4, webm или mov');
  const dur = Math.round(Number(m.dur) || 0); need(dur <= CLIP_MAX_SEC, `Клип — это до ${CLIP_MAX_SEC / 60} минут. Остальное называется фильм.`);
  const imp = C.canImport(u); if (!imp) perDay(u, 'clips', 30, 'На сегодня хватит клипов. Оставьте что-нибудь на завтра.');
  const k = { id: id(), by: u.id, url: m.url, w: int(m.w, 0, 20000), h: int(m.h, 0, 20000), dur, size: int(m.size, 0, 2e9), text: str(p.text, 300), ts: imp && Number(p.ts) > 0 ? Math.min(now() + 31 * 864e5, Math.round(Number(p.ts))) : now(), likes: {}, views: 0, cm: [] };
  db.clips[k.id] = k; clipOrder = null; save();
  const rw = imp ? 0 : require('./rewards').onClip(u, k);      // видео — самый дорогой труд, награда только за своё
  const v = clipView(k, u.id); if (rw) v.reward = rw;
  return v;
};
// Порядок клипов — рекомендации: сначала то, что человек ещё не видел; выше свежее, с откликом и от тех, на кого он подписан.
// Соседние клипы одного автора разводятся штрафом. Порядок считается при открытии и держится, пока ленту листают.
const clipRec = new Map();      // id человека → { at, ids }
const noise = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };
function clipRank(u, yt) {
  const t = now(), fol = new Set(u.follows || []), day = C.today(), byAuthor = new Map(), all = [];
  for (const i of order()) {
    const k = db.clips[i]; if (k.ts > t) continue;      // клип с датой в будущем ждёт своего часа
    const a = db.users[k.by]; if (!a || a.deleted || (a.blocked || []).includes(u.id) || (u.blocked || []).includes(k.by)) continue;
    let s = 0.2 + 0.8 / (1 + (t - k.ts) / 36e5 / 72);
    s *= 1 + 0.5 * Math.log2(1 + 2 * count(k.likes) + 3 * (k.cm || []).length);
    s *= (fol.has(k.by) ? 1.8 : 1) * (0.8 + 0.4 * noise(u.id + day + k.id));
    if (k.by === u.id) s *= t - k.ts < 10 * 60e3 ? 100 : 0.03;      // только что выложенный свой клип — первым, остальные свои — в хвост
    else if (k.seen && k.seen[u.id]) s *= 0.03;
    const x = { id: k.id, s }; all.push(x); let arr = byAuthor.get(k.by); if (!arr) byAuthor.set(k.by, arr = []); arr.push(x);
  }
  if (yt) for (const v of ytItems(u)) {      // ролики YouTube из открытых каналов («Независимое видео») и каналов, на которые человек подписан
    let s = (0.2 + 0.8 / (1 + (t - v.ts) / 36e5 / 72)) * (0.8 + 0.4 * noise(u.id + day + v.id)) * (v.short ? 1.25 : 1) * (v.member ? 1.3 : 1);
    if ((u.ytSeen || []).includes(v.yt)) s *= 0.03;
    const x = { id: v, s }; all.push(x); let arr = byAuthor.get('ch.' + v.chat); if (!arr) byAuthor.set('ch.' + v.chat, arr = []); arr.push(x);
  }
  for (const arr of byAuthor.values()) { arr.sort((p, q) => q.s - p.s); arr.forEach((x, n) => { x.s /= 1 + 0.5 * n; }); }
  return all.sort((p, q) => q.s - p.s).map(x => x.id);
}
// Ролики YouTube, которые лежат ссылками в каналах: по одному на сообщение, не старше 45 дней, не больше 40 с канала.
const YT_RE = /(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|(shorts)\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})(?![\w-])/;
function ytItems(u) {
  const out = [], t = now(), seen = new Set();
  const open = Object.values(db.chats).filter(c => c.type === 'channel' && c.pub && !c.server && c.rss && c.rss.length && !c.price).map(c => c.id);
  for (const cid of new Set([...(u.chats || []), ...open])) {
    const ch = db.chats[cid]; if (!ch || ch.type !== 'channel' || !ch.members || ch.server) continue;
    const member = !!ch.members[u.id]; if (!member && !open.includes(cid)) continue;
    if ((u.feedHide || []).includes('ch.' + cid)) continue;
    const arr = db.msgs[cid] || []; let n = 0;
    for (let i = arr.length - 1; i >= 0 && n < 40; i--) {
      const m = arr[i]; if (m.ts > t || t - m.ts > 45 * 864e5) { if (m.ts <= t) break; continue; }
      if (m.type === 'service' || m.enc || m.once || m.thread || !m.text) continue;
      const r = YT_RE.exec(m.text); if (!r || seen.has(r[2])) continue; seen.add(r[2]); n++;
      const title = m.text.split('\n').map(x => x.replace(/^(?:▶️|🔴|⚡)\s*/, '').replace(/\*\*|__|~~|\|\||`/g, '').trim()).filter(x => x && !/^https?:\/\//.test(x))[0] || '';
      out.push({ id: 'yt.' + cid + '.' + m.id, yt: r[2], short: !!r[1] || undefined, text: title.slice(0, 200), chat: cid, title: ch.title, avatar: ch.avatar, color: ch.color || 0, username: ch.username, member: member || undefined, ts: m.ts, views: count(m.ytv) });
    }
  }
  return out;
}
H['clip.feed'] = (c, p) => {
  const off = int(p.off, 0, 1e6), by = str(p.user, 32), t = now(), u = me(c); let ids;
  if (by) ids = order().filter(i => db.clips[i].ts <= t && db.clips[i].by === by);
  else {
    let rc = clipRec.get(u.id);
    if (!off || !rc || rc.yt !== !!p.yt || t - rc.at > 30 * 60e3) { if (clipRec.size > 3000) clipRec.clear(); rc = { at: t, yt: !!p.yt, ids: clipRank(u, !!p.yt) }; clipRec.set(u.id, rc); }
    ids = rc.ids;
  }
  const page = ids.slice(off, off + 8).map(i => (typeof i === 'string' ? db.clips[i] : i)).filter(Boolean);
  return { clips: page.map(k => (k.yt ? k : clipView(k, c.uid))), more: off + 8 < ids.length, next: off + 8, mb: upMb(u), users: usersOf(page.filter(k => !k.yt).map(k => k.by), c.uid) };
};
const clip = p => { const k = db.clips[str(p.id, 32)]; need(k, 'Клип не найден. Возможно, автор одумался.'); return k; };
H['clip.like'] = (c, p) => { const k = clip(p); if (p.on === false) delete k.likes[c.uid]; else k.likes[c.uid] = 1; save(); return { likes: count(k.likes), liked: !!k.likes[c.uid] }; };
const seenClips = new Map();      // кто что уже смотрел с момента запуска: просмотр считается один раз на человека
H['clip.view'] = (c, p) => {
  const ym = /^yt\.([\w-]{1,40})\.([\w-]{1,40})$/.exec(String(p.id || ''));      // ролик из канала: помним, что человек его уже видел, и считаем просмотр в самом сообщении
  if (ym) { const m = C.findMsg(ym[1], ym[2]), r = m && m.text && YT_RE.exec(m.text), u = me(c); if (!r) return; u.ytSeen = (u.ytSeen || []).filter(x => x !== r[2]); u.ytSeen.push(r[2]); if (u.ytSeen.length > 400) u.ytSeen.shift(); m.ytv = m.ytv || {}; if (count(m.ytv) < 5000) m.ytv[c.uid] = 1; save(); return; }
  const k = db.clips[str(p.id, 32)]; if (!k || k.by === c.uid) return;
  let set = seenClips.get(c.uid); if (!set) { if (seenClips.size > 50000) seenClips.clear(); seenClips.set(c.uid, set = new Set()); }
  if (set.has(k.id)) return; if (set.size > 2000) set.clear(); set.add(k.id);
  if (C.markSeen(k, c.uid)) { k.views = (k.views || 0) + 1; save(); }      // кто смотрел, хранится в самом клипе: автор видит список
};
H['clip.viewers'] = (c, p) => { const k = clip(p); need(k.by === c.uid, 'Кто смотрел клип, видит только его автор'); return { ...C.viewersOf(k, c.uid), total: k.views || 0 }; };
H['clip.del'] = (c, p) => { const k = clip(p), u = me(c); need(k.by === u.id || isMod(u), 'Удалять можно только свои клипы'); delete db.clips[k.id]; clipOrder = null; C.dropUpload(k.url); save(); };
H['clip.comments'] = (c, p) => { const k = clip(p), list = (k.cm || []).slice(-200); return { list, users: usersOf(list.map(x => x.by), c.uid) }; };
H['clip.comment'] = (c, p) => {
  const k = clip(p), u = me(c), text = str(p.text, 500); need(text, 'Пустой комментарий'); C.needVoice(u);
  perDay(u, 'clipcm', 300, 'Слишком много комментариев за день');
  const x = { id: id(), by: u.id, text, ts: now() }; k.cm = k.cm || []; k.cm.push(x); if (k.cm.length > 500) k.cm.splice(0, k.cm.length - 500); save();
  return { item: x, comments: k.cm.length, users: usersOf([u.id], c.uid) };
};
H['clip.uncomment'] = (c, p) => { const k = clip(p), u = me(c); const x = (k.cm || []).find(i => i.id === p.cid); need(x && (x.by === u.id || k.by === u.id || isMod(u)), 'Нельзя удалить этот комментарий'); k.cm = k.cm.filter(i => i !== x); save(); return { comments: k.cm.length }; };

// ───────────────────────────── прямые эфиры
// Видео идёт напрямую от ведущего каждому зрителю (WebRTC), сервер только знакомит их друг с другом и ведёт чат.
// Поэтому зрителей на один эфир немного: упираемся в исходящий канал ведущего. Записей эфиров нет.
const LIVE_MAX = Number(process.env.LIVE_MAX_VIEWERS) || 30;
const lives = new Map();      // id → { id, by, conn, title, kind, started, viewers: Map(connId → userId), peak, chat: [] }
const liveView = l => ({ id: l.id, by: l.by, title: l.title, kind: l.kind, started: l.started, viewers: l.viewers.size, peak: l.peak, max: LIVE_MAX });
const liveSend = (l, ev, d, skip) => { for (const cid of [l.conn, ...l.viewers.keys()]) { if (cid === skip) continue; const cn = C.connById.get(cid); if (cn) cn.send(ev, d); } };
const liveAnnounce = () => C.emitAll('live.upd', {});
function endLive(l, why) { if (!lives.has(l.id)) return; lives.delete(l.id); liveSend(l, 'live.end', { id: l.id, why: why || 'Эфир завершён' }); liveAnnounce(); }

H['live.list'] = c => { const list = [...lives.values()].sort((a, b) => b.viewers.size - a.viewers.size || b.started - a.started); return { list: list.map(liveView), users: usersOf(list.map(l => l.by), c.uid), max: LIVE_MAX }; };
H['live.start'] = (c, p) => {
  const u = me(c); need(db.flags.calls !== false, 'Эфиры отключены администратором'); C.needVoice(u);
  for (const l of lives.values()) if (l.by === u.id) endLive(l, 'Ведущий начал новый эфир');
  const l = { id: id(), by: u.id, conn: c.id, title: str(p.title, 120) || `Эфир ${R.uname(u)}`, kind: p.kind === 'screen' ? 'screen' : 'cam', started: now(), viewers: new Map(), peak: 0, chat: [] };
  lives.set(l.id, l); liveAnnounce();
  return { live: liveView(l), ice: iceServers() };
};
H['live.stop'] = (c, p) => { const l = lives.get(str(p.id, 32)); if (l && (l.by === c.uid || isMod(me(c)))) endLive(l, l.by === c.uid ? 'Ведущий завершил эфир' : 'Эфир остановлен модератором'); };
H['live.join'] = (c, p) => {
  const l = lives.get(str(p.id, 32)); need(l, 'Эфир уже закончился');
  need(l.conn !== c.id, 'Это ваш собственный эфир');
  need(l.viewers.has(c.id) || l.viewers.size < LIVE_MAX, `В зале уже ${LIVE_MAX} зрителей — больше канал ведущего не потянет`);
  l.viewers.set(c.id, c.uid); l.peak = Math.max(l.peak, l.viewers.size);
  const host = C.connById.get(l.conn); if (host) host.send('live.viewer', { id: l.id, conn: c.id, user: pubUser(me(c), l.by) });
  liveSend(l, 'live.count', { id: l.id, n: l.viewers.size });
  return { live: liveView(l), ice: iceServers(), you: c.id, chat: l.chat, users: usersOf([l.by, ...l.chat.map(m => m.by)], c.uid) };
};
function leaveLive(l, connId) { if (!l.viewers.delete(connId)) return; const host = C.connById.get(l.conn); if (host) host.send('live.gone', { id: l.id, conn: connId }); liveSend(l, 'live.count', { id: l.id, n: l.viewers.size }); }
H['live.leave'] = (c, p) => { const l = lives.get(str(p.id, 32)); if (l) leaveLive(l, c.id); };
H['live.signal'] = (c, p) => {      // знакомство ведущего со зрителем: только между участниками одного эфира
  const l = lives.get(str(p.id, 32)); if (!l || typeof p.to !== 'string') return;
  const ok = (c.id === l.conn && l.viewers.has(p.to)) || (l.viewers.has(c.id) && p.to === l.conn); if (!ok) return;
  const t = C.connById.get(p.to); if (t) t.send('live.signal', { id: l.id, from: c.id, data: p.data });
};
H['live.chat'] = (c, p) => {
  C.needVoice(db.users[c.uid]);
  const l = lives.get(str(p.id, 32)); need(l && (l.conn === c.id || l.viewers.has(c.id)), 'Вы не в этом эфире');
  const text = str(p.text, 300); need(text, 'Пустое сообщение');
  const m = { id: id(), by: c.uid, text, ts: now() }; l.chat.push(m); if (l.chat.length > 60) l.chat.shift();
  liveSend(l, 'live.msg', { id: l.id, m, user: pubUser(me(c), c.uid) });
};
H['live.react'] = (c, p) => { const l = lives.get(str(p.id, 32)); if (l && (l.conn === c.id || l.viewers.has(c.id))) liveSend(l, 'live.react', { id: l.id, e: str(p.e, 8) || '❤️' }); };
function dropConn(c) { for (const l of [...lives.values()]) { if (l.conn === c.id) endLive(l, 'Связь с ведущим оборвалась'); else leaveLive(l, c.id); } }
// Те же STUN/TURN, что и у звонков.
function iceServers() {
  const host = process.env.TURN_HOST, secret = process.env.TURN_SECRET;
  if (host && secret) {
    const username = String(Math.floor(Date.now() / 1000) + 12 * 3600), credential = require('crypto').createHmac('sha1', secret).update(username).digest('base64'), port = process.env.TURN_PORT || 3478;
    return [{ urls: `stun:${host}:${port}` }, { urls: [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`], username, credential }];
  }
  try { return JSON.parse(process.env.ICE_SERVERS || ''); } catch (e) { return [{ urls: 'stun:stun.l.google.com:19302' }]; }
}

// ───────────────────────────── мини-приложения
const APPS = [
  { id: 'listopad', title: 'Листопад', about: 'Тапайте по листу и зарабатывайте листики 🍃', cat: 'games', emoji: '🍃', bot: 'listopad' },
  { id: 'g2048', title: '2048', about: 'Складывайте плитки до 2048. За крупные плитки дают листики 🍃', cat: 'games', emoji: '🔢', url: '/miniapps/2048.html' },
  { id: 'saper', title: 'Сапёр', about: 'Классика из Windows. За победу — 10 🍃, за ошибку вы голый', cat: 'games', emoji: '💣', url: '/miniapps/saper.html' },
  { id: 'royale', title: 'Банный рояль', about: 'Карточная битва на две дорожки: банщики, моржи и кипяток против чужих башен', cat: 'games', emoji: '♨️', url: '/miniapps/royale.html' },
  { id: 'beer', title: 'Пивная битва', about: 'Кто больше выпьет и не уснёт лицом в стол. Пиво нарисованное', cat: 'games', emoji: '🍺', url: '/miniapps/beer.html' },
  { id: 'shooter', title: 'Комариный спецназ', about: 'Шутер: отстреливайтесь листьями от комаров на нудистском пляже', cat: 'games', emoji: '🦟', url: '/miniapps/shooter.html' },
  { id: 'catch', title: 'Пляжный ловец', about: 'Листик ловит ракушки и мороженое и уворачивается от крабов. Рекорды недели', cat: 'games', emoji: '🍃', art: 'catch', url: '/miniapps/catch.html' },
  { id: 'run', title: 'Пляжная пробежка', about: 'Бег с двойным прыжком: перепрыгивайте крабов, собирайте листики', cat: 'games', emoji: '🏃', art: 'run', url: '/miniapps/run.html' },
  { id: 'pairs', title: 'Пляжные пары', about: 'Найдите все пары рисованных карточек за меньшее число ходов', cat: 'games', emoji: '🃏', art: 'pairs', url: '/miniapps/pairs.html' },
  { id: 'cards', title: 'Нудист в купальнике', about: 'Карточный стол на 2–4 человек: сбрасываем карты по цвету и числу, кто первым останется без карт — победил', cat: 'games', emoji: '🃏', url: '/miniapps/cards.html' },
  { id: 'rp', title: 'Нудищево РП', about: 'Онлайн-город: по улицам ходят другие игроки, работа, шаурма, пляж со спасателями и мечта о «бэхе». Прогресс — в аккаунте', cat: 'games', emoji: '🏘️', url: '/miniapps/rp.html' },
  { id: 'lot', title: 'Жребий', about: 'Монетка, кубик и «кто идёт за пиццей»', cat: 'tools', emoji: '🎲', url: '/miniapps/lot.html' },
  { id: 'breath', title: 'Подышать', about: 'Минута спокойного дыхания: «квадрат», 4-7-8 и долгий выдох. Помогает, когда тревожно', cat: 'tools', emoji: '🌬️', url: '/miniapps/breath.html' },
  { id: 'split', title: 'Скинемся', about: 'Делит счёт на компанию с чаевыми', cat: 'tools', emoji: '🧾', url: '/miniapps/split.html' },
];
// ───── Дуэли. Человек играет партию и вызывает другого: «побей мой результат». Вызов приходит сообщением в личку,
// соперник играет ту же игру один раз, итог объявляется там же. Результаты сообщает браузер, проверить их сервер не может,
// поэтому на кону только честь: листики за дуэли не дают и не забирают.
const DUELS = {
  beer: { name: 'Пивная битва', e: '🍺', unit: ['кружка', 'кружки', 'кружек'], max: 40 },
  royale: { name: 'Банный рояль', title: 'Дуэль на бананах', e: '🍌', unit: ['банан', 'банана', 'бананов'], max: 40 },
  catch: { name: 'Пляжный ловец', e: '🍃', unit: ['очко', 'очка', 'очков'], max: 3000 },
  run: { name: 'Пляжная пробежка', e: '🏃', unit: ['очко', 'очка', 'очков'], max: 3000 },
  pairs: { name: 'Пляжные пары', e: '🃏', unit: ['очко', 'очка', 'очков'], max: 60 },
  shooter: { name: 'Комариный спецназ', e: '🦟', unit: ['волна', 'волны', 'волн'], max: 200 },
  g2048: { name: '2048', e: '🔢', unit: ['очко', 'очка', 'очков'], max: 4000000 },
};
const plur = (n, f) => f[n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 1 : 2];
const duels = () => db.meta.duels || (db.meta.duels = {});
const duelView = (d, uid) => { const g = DUELS[d.app], a = db.users[d.a], b = db.users[d.b]; return { id: d.id, app: d.app, name: g.title || g.name, e: g.e, unit: g.unit, a: d.a, b: d.b, an: a ? a.name : 'Кто-то', bn: b ? b.name : 'Кто-то', sa: d.sa, sb: d.sb, done: d.sb != null, mine: d.a === uid ? 'a' : d.b === uid ? 'b' : undefined, url: (APPS.find(x => x.id === d.app) || {}).url }; };
H['duel.new'] = (c, p) => {
  const u = me(c), app = str(p.app, 16), g = DUELS[app]; need(g, 'В этой игре дуэлей нет');
  const o = db.users[str(p.to, 32)]; need(o && !o.deleted && !o.bot && o.id !== u.id, 'Вызвать можно только живого человека, и не себя');
  const n = Math.floor(Number(p.score)); need(n >= 0 && n <= g.max, 'Такого результата не бывает');
  A.limit('duel:' + u.id, 20, 3600e3);
  const ch = C.openDm(u.id, o.id); R.checkSend(c, ch, { type: 'text' });
  const all = duels(), t = now(); for (const k of Object.keys(all)) if (t - all[k].ts > 14 * 864e5) delete all[k];
  const ks = Object.keys(all); if (ks.length > 3000) for (const k of ks.slice(0, ks.length - 3000)) delete all[k];
  const d = { id: id(), app, a: u.id, b: o.id, sa: n, ts: t }; all[d.id] = d;
  const m = C.postMessage(ch, u.id, { text: `⚔️ ${g.title || 'Дуэль: «' + g.name + '»'}. Мой результат — ${n} ${plur(n, g.unit)} ${g.e}. Сможешь больше?`, duel: { id: d.id, app, name: g.title || g.name, e: g.e, sa: n } });
  d.chat = ch.id; d.mid = m.id; save();
  return { id: d.id, chat: ch.id };
};
H['duel.get'] = (c, p) => { const d = duels()[str(p.id, 32)]; need(d && (d.a === c.uid || d.b === c.uid), 'Дуэль не найдена. Вызовы живут две недели.'); return duelView(d, c.uid); };
H['duel.done'] = (c, p) => {
  const d = duels()[str(p.id, 32)]; need(d && d.b === c.uid, 'Этот вызов бросили не вам'); need(d.sb == null, 'Эта дуэль уже сыграна: одна попытка');
  const g = DUELS[d.app], n = Math.floor(Number(p.score)); need(n >= 0 && n <= g.max, 'Такого результата не бывает');
  d.sb = n; d.at = now();
  const ch = db.chats[d.chat], a = db.users[d.a], b = db.users[d.b], win = n > d.sa ? 'b' : n < d.sa ? 'a' : '';
  if (ch) {
    const m0 = C.findMsg(ch.id, d.mid); if (m0 && m0.duel) { m0.duel = { ...m0.duel, sb: n, win }; C.updateMsg(ch, m0); }
    try { C.postMessage(ch, d.b, { text: `⚔️ ${g.title || 'Дуэль: «' + g.name + '»'} — ${n} против ${d.sa} ${g.e}. ` + (win ? `Победитель — ${(win === 'b' ? b : a).name} 🏆` : 'Ничья: расходимся друзьями 🤝'), reply: d.mid }); } catch (e) { /* собеседник закрылся — итог всё равно записан в вызове */ }
  }
  save();
  return duelView(d, c.uid);
};
// Листики за игры. Игры идут в браузере, и проверить честность партии сервер не может,
// поэтому главный предохранитель — потолок на день по каждой игре (как у «Листопада»).
const EARN = { cards: { cap: 10, what: { win: 3 } }, g2048: { cap: 15, what: { 128: 1, 256: 2, 512: 3, 1024: 5, 2048: 10 } }, saper: { cap: 12, what: { win: 4 } }, royale: { cap: 10, what: { win: 5 } }, beer: { cap: 8, what: { win: 2 } }, shooter: { cap: 8, what: { w5: 2, w10: 4 } }, rp: { cap: 8, what: { job: 1 } }, catch: { cap: 6, what: { p15: 1, p40: 2, p80: 3 } }, run: { cap: 6, what: { p15: 1, p40: 2, p80: 3 } }, pairs: { cap: 6, what: { win: 2, ace: 2 } } };
const EARN_DAY = 30;      // и общий потолок на день по всем играм вместе
const earnRate = new Map();      // пользователь → { t, n }: не больше 20 наград в минуту
H['apps.earn'] = (c, p) => {
  const u = me(c), aid = str(p.app, 16), app = Object.prototype.hasOwnProperty.call(EARN, aid) ? EARN[aid] : null; need(db.flags.stars, 'Листики временно отключены'); need(app, 'В этом приложении листики не выдают');
  const key = str(String(p.what), 8), base = Object.prototype.hasOwnProperty.call(app.what, key) ? app.what[key] : 0; need(base, 'Такой награды нет');
  const t = now(); let r = earnRate.get(u.id); if (!r || t - r.t > 60000) { if (earnRate.size > 50000) earnRate.clear(); earnRate.set(u.id, r = { t, n: 0 }); } need(++r.n <= 20, 'Слишком быстро. Листики не успевают расти.');
  const d = C.today(); if (!u.earn || u.earn.d !== d) u.earn = { d, a: {} };
  const got = u.earn.a[aid] || 0, all = Object.values(u.earn.a).reduce((a, x) => a + x, 0), n = Math.max(0, Math.min(base, app.cap - got, EARN_DAY - all));
  if (n) { u.earn.a[aid] = got + n; u.stars = (u.stars || 0) + n; save(); R.selfUpdate(u); }
  return { n, stars: u.stars || 0, left: app.cap - got - n, cap: app.cap };
};
H['apps.list'] = c => {
  const evs = require('./events'), tiles = evs.gameTiles ? evs.gameTiles() : {};      // игра идущего события встаёт на место обычной и поднимается наверх
  const apps = APPS.map(a => (tiles[a.id] ? { ...a, ...tiles[a.id] } : a)).sort((a, b) => (b.ev ? 1 : 0) - (a.ev ? 1 : 0)).map(a => { const b = a.bot && db.users[C.byName.get(a.bot)]; return { ...a, bot: b ? b.id : undefined }; }).filter(a => a.url || a.bot);
  const builtin = new Set(apps.map(a => a.bot).filter(Boolean));
  const bots = []; for (const k in db.users) { const b = db.users[k]; if (b.bot && b.app && !b.deleted && !b.banned && !builtin.has(b.id) && (b.listed || b.builtin || b.owner === c.uid)) bots.push({ id: 'bot:' + b.id, title: b.name, about: b.bio || 'Мини-приложение бота @' + b.username, cat: 'bots', bot: b.id, avatar: b.avatar, color: b.color || 0 }); if (bots.length >= 100) break; }
  return { apps: apps.concat(bots) };
};

// ───────────────────────────── техподдержка
// Человек пишет боту «Поддержка» в обычном чате. Частые вопросы бот закрывает сам; остальное попадает в очередь,
// которую видят администраторы (роль «модератор» и выше) и отвечают от имени поддержки.
const FAQ = [
  [/парол|не могу войти|не пуска|восстанов|забыл/i, 'Пароль меняется в «Настройки → Аккаунт → Пароль». Не помните старый — там же «Не помню пароль»: новый задаётся сразу, если с этого устройства вы вошли больше суток назад. Вышли отовсюду — на экране входа «Забыли пароль?» (нужен код восстановления) или «Войти через Telegram», если он привязан. Ничего из этого нет — напишите сюда username, оператор пришлёт одноразовую ссылку.'],
  [/не открыва|впн|vpn|не грузит|не загружа|не работает сайт/i, 'Сервер стоит в России и открывается без VPN. Если не открывается: проверьте адрес (старый адрес сам переносит на новый), попробуйте другую сеть и обновите приложение для Android до 1.6 — старые версии ходят через прежний адрес. Приложение зависло на заставке — нажмите «Повторить».'],
  [/уведомлен|не приход|звук/i, 'Уведомления приходят и при закрытом приложении. В браузере: меню ☰ → «Уведомления» → «Включить» (на каждом устройстве отдельно). В приложении для Android они идут сами; если опаздывают — телефон усыпляет приложение ради батареи, это снимается там же, в «Уведомлениях». Пока вы в сети или были меньше часа назад, лишний раз не дёргаем.'],
  [/звон|камер|микрофон|не слыш/i, 'Для звонков и эфиров нужно разрешение на камеру и микрофон (значок замка в адресной строке, в приложении — в настройках телефона). Если напрямую соединиться не получается, звонок сам идёт через наш ретранслятор. Не слышно — проверьте, не выключен ли микрофон на экране звонка.'],
  [/удал(ить|ение) аккаунт|удалиться|снести аккаунт/i, 'Удалить аккаунт можно самостоятельно: «Настройки → Аккаунт → Удалить аккаунт». Это навсегда, переписка у собеседников останется.'],
  [/листик|преми|звёзд|оплат|купить/i, 'Листики 🍃 — внутренняя валюта: ежедневный бонус, приглашённые друзья, «Листопад». Купить листики или подписку за рубли можно в «Магазине»; если оплата ещё подключается, кнопка так и скажет. Обратно в рубли листики не меняются.'],
  [/музык|трек|mp3|мп3/i, `Музыка: «Хаб» → «Музыка» → «Загрузить». Подходят mp3, m4a, ogg, wav и flac до ${upMb()} МБ. Трек можно оставить личным или выложить в «Общую волну».`],
  [/клип|эфир|стрим|трансляц/i, 'Клипы и эфиры: «Лента» → «Видео». Клип — вертикальное видео до 3 минут. Эфир идёт напрямую от ведущего к зрителям, поэтому зал небольшой: до 30 человек.'],
  [/жалоб|спам|оскорб|мошен|забан|разбан|блокир/i, 'Пожаловаться можно прямо в чате: нажмите на сообщение или профиль → «Пожаловаться». Жалобы разбирают модераторы. Если заблокировали вас и вы не согласны — опишите ситуацию здесь.'],
];
const supportBot = () => db.users[C.byName.get('support')];
const staffIds = () => { const out = []; for (const uid of C.conns.keys()) if (isMod(db.users[uid])) out.push(uid); return out; };
const ticketView = (t, vid) => { const u = db.users[t.user]; return { user: t.user, open: !!t.open, n: t.n, created: t.created, last: t.last, unread: t.unread || 0, text: t.text || '', by: t.by, name: u ? R.uname(u) : 'Удалённый аккаунт' }; };
const staffPing = t => { for (const uid of staffIds()) emit(uid, 'support.upd', { ticket: ticketView(t, uid), user: pubUser(db.users[t.user], uid) }); };
function onSupport(bot, chat, m) {      // вызывается из bots.js на каждое сообщение боту поддержки
  const u = db.users[m.from]; if (!u || u.bot) return;
  const text = String(m.text || '').trim(), say = t => C.postMessage(chat, bot.id, { text: t }, { quiet: true });
  if (/^\/start/.test(text)) return say('**Поддержка «Нудиста» на связи.** 🛟\n\nОпишите, что случилось, одним-двумя сообщениями: что делали, что ожидали и что получилось. Скриншот тоже можно. На частые вопросы отвечу сразу, остальное передам живому человеку.\n\n/help — частые вопросы\n/operator — сразу позвать оператора');
  if (/^\/help/.test(text)) return say('**Частые вопросы.** Напишите одним словом, что интересует: «пароль», «не открывается», «уведомления», «звонки», «музыка», «клипы», «листики», «жалоба», «удалить аккаунт».');
  let t = db.tickets[u.id]; const fresh = !t || !t.open;
  if (!t) t = db.tickets[u.id] = { user: u.id, created: now(), n: 0 };
  const hit = !/^\/operator/.test(text) && fresh && FAQ.find(([re]) => re.test(text));
  if (hit) { say(hit[1] + '\n\nЕсли не помогло — напишите /operator, передам человеку.'); return; }
  if (fresh) { db.meta.ticketSeq = (db.meta.ticketSeq || 0) + 1; t.n = db.meta.ticketSeq; t.open = true; t.created = now(); t.by = undefined; t.unread = 0; }
  t.last = now(); t.unread = (t.unread || 0) + 1; t.text = (text || (m.type === 'photo' ? 'Фото' : 'Вложение')).slice(0, 140); save();
  if (fresh) say(`Обращение №${t.n} принято. Оператор ответит прямо в этом чате. Обычно это недолго, но ночью мы тоже спим — без одежды, зато крепко.`);
  staffPing(t);
}
const staff = c => { const u = me(c); need(isMod(u), 'Очередь обращений видят только администраторы (роль «модератор» и выше)'); return u; };
H['support.open'] = c => { const b = supportBot(); need(b, 'Поддержка ещё не настроена'); const ch = C.openDm(b.id, c.uid); const fresh = !(db.msgs[ch.id] || []).length; if (fresh) C.postMessage(ch, b.id, { text: '**Поддержка «Нудиста» на связи.** 🛟\n\nОпишите, что случилось: что делали, что ожидали и что получилось. На частые вопросы отвечу сразу, остальное передам живому человеку.' }, { quiet: true }); C.emitChat(ch, [c.uid]); return { chat: ch.id, user: pubUser(b, c.uid) }; };
H['support.list'] = (c, p) => {
  staff(c); const all = Object.values(db.tickets).filter(t => (p.closed ? !t.open : t.open) && t.n).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 200);
  return { list: all.map(t => ticketView(t, c.uid)), users: usersOf(all.map(t => t.user), c.uid), open: Object.values(db.tickets).filter(t => t.open).length };
};
const ticket = p => { const t = db.tickets[str(p.user, 32)]; need(t && db.users[t.user], 'Обращение не найдено'); return t; };
H['support.thread'] = (c, p) => {
  staff(c); const t = ticket(p), b = supportBot(), ch = C.openDm(b.id, t.user);
  if (t.unread) { t.unread = 0; save(); }
  return { ticket: ticketView(t, c.uid), bot: b.id, msgs: (db.msgs[ch.id] || []).filter(m => m.type !== 'service').slice(-80).map(m => C.msgView(m, c.uid)), users: usersOf([t.user, b.id, t.by], c.uid) };
};
H['support.reply'] = (c, p) => {
  const u = staff(c), t = ticket(p), b = supportBot(), text = str(p.text, 4000); need(text, 'Пустой ответ');
  const m = C.postMessage(C.openDm(b.id, t.user), b.id, { text, sig: R.uname(u) });
  t.by = u.id; t.unread = 0; t.last = now(); if (!t.open) t.open = true; save(); staffPing(t);
  return { msg: C.msgView(m, c.uid) };
};
H['support.close'] = (c, p) => {
  const u = staff(c), t = ticket(p), b = supportBot(); if (!t.open) return;
  t.open = false; t.unread = 0; t.by = u.id; save();
  C.postMessage(C.openDm(b.id, t.user), b.id, { text: `Обращение №${t.n} закрыто. Если вопрос остался — просто напишите сюда снова.` }, { quiet: true });
  staffPing(t);
};

module.exports = { dropConn, onSupport, lives, trackView, cleanLib, MUSIC_MAX, APPS, DUELS };
