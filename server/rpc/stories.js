// ───── истории на 24 часа
// Часть обработчиков RPC, вынесенная из server/rpc.js (там 985 строк лежали одним файлом).
// Контекст общий — server/rpc/ctx.js: одни и те же db, save, проверки прав.
'use strict';
const ctx = require('./ctx');

function handlers() {
const out = {};
const { db, save, now, id, need, str, int, emit, C, A, user, usersFor, pubUser, isUpload, postMessage } = ctx;

// Ответ на анонимный вопрос создаёт историю от имени человека (зовёт server/ask.js).
function storyPush(me, o) {
  need(db.flags.stories, 'Истории отключены администратором');
  const s = { id: id(), user: me.id, ts: now(), kind: 'text', text: '', bg: 'leaf', aud: 'all', list: [], views: [], rx: {}, ...o };
  db.stories[s.id] = s; save();
  for (const uid of C.conns.keys()) { const v = db.users[uid]; if (v && storyVisible(s, v)) emit(uid, 'story', { story: storyView(s, uid), user: pubUser(me, uid) }); }
  return s;
}

// ══════════ ИСТОРИИ ══════════
const knows = (a, b) => (a.contacts || []).includes(b.id) || (b.contacts || []).includes(a.id) || !!db.chats[C.dmId(a.id, b.id)];
function storyVisible(s, viewer) {
  if (s.user === viewer.id) return true;
  const a = db.users[s.user]; if (!a || a.deleted || (a.blocked || []).includes(viewer.id)) return false;
  if (!C.canSee(a, viewer.id, 'stories')) return false;
  if (s.aud === 'close' || s.aud === 'selected') return (s.list || []).includes(viewer.id);
  if (s.aud === 'except' && (s.list || []).includes(viewer.id)) return false;
  if (s.aud === 'contacts') return (a.contacts || []).includes(viewer.id);
  return C.isRobot(a.id) || knows(a, viewer);      // подборки редакции видны всем, остальные истории только знакомым
}
const storyView = (s, uid) => ({ id: s.id, user: s.user, ts: s.ts, kind: s.kind, text: s.text, bg: s.bg, media: s.media, aud: s.user === uid ? s.aud : undefined, seen: s.views.some(v => v.u === uid), views: s.user === uid ? s.views.length : undefined, items: s.items, ask: s.ask });
// История, которую создаёт сам сервер (ответ на анонимный вопрос): кладём и рассылаем тем, кому она видна.
out['story.list'] = (c, p) => {
  const me = user(c), t = now() - 864e5;
  const list = Object.values(db.stories).filter(s => (p.archive ? s.user === me.id : s.ts > t && s.ts <= now()) && storyVisible(s, me)).sort((a, b) => a.ts - b.ts);
  return { stories: list.map(s => storyView(s, c.uid)), users: usersFor(c, list.map(s => s.user)) };
};
out['story.post'] = (c, p) => {
  C.needVoice(user(c));
  need(db.flags.stories, 'Истории отключены администратором');
  const me = user(c); A.limit('story:' + c.uid, 30, 864e5);
  const kind = ['text', 'photo', 'video'].includes(p.kind) ? p.kind : 'text';
  const s = { id: id(), user: c.uid, ts: now(), kind, text: str(p.text, 500), bg: str(p.bg, 60), aud: ['all', 'contacts', 'close', 'selected', 'except'].includes(p.aud) ? p.aud : 'all', list: (Array.isArray(p.list) ? p.list : []).slice(0, 500).map(x => str(x, 24)), views: [], rx: {} };
  if (Array.isArray(p.items)) s.items = p.items.slice(0, 12).map(i => ({ k: i.k === 'emoji' ? 'emoji' : 'text', v: str(i.v, 80), x: int(i.x, 0, 100), y: int(i.y, 0, 100), s: int(i.s, 10, 200, 40), c: str(i.c, 20) }));
  if (kind !== 'text') { need(p.media && isUpload(p.media.url), 'Файл не загружен'); s.media = { url: p.media.url, w: int(p.media.w, 0, 20000), h: int(p.media.h, 0, 20000), dur: Math.min(60, Number(p.media.dur) || 0) || undefined }; }
  else need(s.text, 'Пустая история');
  if (p.ts && C.canImport(me)) s.ts = int(p.ts, 1, now() + 31 * 864e5, now());      // отложенная история редакции: появится в своё время
  db.stories[s.id] = s; save();
  if (s.ts <= now()) for (const uid of C.conns.keys()) { const v = db.users[uid]; if (v && storyVisible(s, v)) emit(uid, 'story', { story: storyView(s, uid), user: pubUser(me, uid) }); }
  if (s.ts <= now()) { try { require('./retain').story(s, me, v => storyVisible(s, v)); } catch (e) { console.error('[retain]', e.message); } }
  return storyView(s, c.uid);
};
out['story.view'] = (c, p) => { const s = db.stories[p.id]; if (!s || !storyVisible(s, user(c)) || s.user === c.uid || user(c).incog) return; if (!s.views.some(v => v.u === c.uid)) { s.views.push({ u: c.uid, ts: now() }); save(); emit(s.user, 'story.views', { id: s.id, views: s.views.length }); } };
out['story.react'] = (c, p) => {
  const s = db.stories[p.id]; need(s && storyVisible(s, user(c)), 'История не найдена');
  const e = str(p.e, 16), text = str(p.text, 1000);
  if (e) { s.rx[c.uid] = e; save(); }
  if (s.user !== c.uid && (text || e)) {
    const ch = C.openDm(c.uid, s.user); checkSend(c, ch, {});
    postMessage(ch, c.uid, { text: text || e, quote: 'История: ' + (s.text || (s.kind === 'photo' ? 'фото' : 'видео')).slice(0, 80) });
  }
};
out['story.viewers'] = (c, p) => { const s = db.stories[p.id]; need(s && s.user === c.uid, 'История не найдена'); return { views: s.views.map(v => ({ ...v, e: s.rx[v.u] })), users: usersFor(c, s.views.map(v => v.u)) }; };
out['story.del'] = (c, p) => { const s = db.stories[p.id]; need(s && s.user === c.uid, 'История не найдена'); C.releaseFiles(s); delete db.stories[s.id]; save(); C.emitAll('story.del', { id: s.id }); };


handlers.storyPush = storyPush;    // сборщик берёт функцию отсюда (server/rpc.js)
return out;
};
// Часть отдаёт обработчики и функцию storyPush: сборщик (server/rpc.js) берёт её из этого файла.
module.exports = handlers;
