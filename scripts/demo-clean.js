'use strict';
// Чистка демо-контента: убирает из базы записи, клипы и каналы, которые были залиты для наполнения,
// вместе с лайками и комментариями этих аккаунтов под чужими записями.
//
// Зачем: живая лента из 448 постов, где 418 — от одного «аккаунта-генератора», убивает доверие.
// Ценность «Нудиста» — в людях, которые пишут сами. Пустая честная лента лучше полной и фальшивой.
//
// Запуск (сначала сухой прогон — он ничего не меняет):
//   node scripts/demo-clean.js                 # показать, что будет удалено
//   node scripts/demo-clean.js --apply         # удалить
// Флаги:
//   --users a,b          какие аккаунты считать демо (по умолчанию — список DEFAULT_USERS)
//   --channels a,b       какие каналы удалить вместе с сообщениями (DEFAULT_CHANNELS)
//   --keep-channels      каналы не трогать, только посты/клипы
//   --purge-users        пометить демо-аккаунты удалёнными (по умолчанию: удаляется только контент,
//                        аккаунт остаётся, чтобы не рассыпались чаты и подписки)
//   --db PATH            путь к базе (по умолчанию берётся DATA_DIR как в сервере)
//
// Скрипт правит файл базы напрямую. На рабочем сервере останавливать службу перед --apply:
//   sudo systemctl stop nudist && node scripts/demo-clean.js --apply && sudo systemctl start nudist
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const has = f => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const DEFAULT_USERS = 'tokyoelkadu,memday,vopros,kosmos,freemusic';
const DEFAULT_CHANNELS = 'golye_fakty,kosmos_na_noch,vopros_dnya';

const APPLY = has('--apply');
const KEEP_CHANNELS = has('--keep-channels');
const PURGE_USERS = has('--purge-users');
const users = String(opt('--users', DEFAULT_USERS)).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const chans = KEEP_CHANNELS ? [] : String(opt('--channels', DEFAULT_CHANNELS)).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const DB = opt('--db', path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'db.json'));
if (!fs.existsSync(DB)) { console.error('Не нашёл базу:', DB); process.exit(1); }
const db = JSON.parse(fs.readFileSync(DB, 'utf8'));
const byName = new Map();
for (const u of Object.values(db.users || {})) if (u.username) byName.set(String(u.username).toLowerCase(), u);

const demoIds = new Set(), missing = [];
for (const n of users) { const u = byName.get(n); if (u) demoIds.add(u.id); else missing.push(n); }
const chanIds = new Set(), chanMissing = [];
for (const n of chans) {
  const ch = Object.values(db.chats || {}).find(c => String(c.username || '').toLowerCase() === n);
  if (ch) chanIds.add(ch.id); else chanMissing.push(n);
}
const nameOf = id => (db.users[id] && db.users[id].username) || id;

// ───── что попадёт под нож
const posts = Object.values(db.posts || {}).filter(p => demoIds.has(p.by));
const clips = Object.values(db.clips || {}).filter(k => demoIds.has(k.by));
const chanMsgs = []; let chanMsgCount = 0;
for (const cid of chanIds) chanMsgCount += (db.msgs[cid] || []).length;
// чужие записи, которые демо-аккаунты лайкали или комментировали: сами записи остаются, следы убираем
let foreignLikes = 0, foreignCm = 0;
for (const p of Object.values(db.posts || {})) {
  if (demoIds.has(p.by)) continue;
  for (const uid of Object.keys(p.likes || {})) if (demoIds.has(uid)) foreignLikes++;
  for (const k of (p.cm || [])) if (demoIds.has(k.by)) foreignCm++;
}
let clipLikes = 0;
for (const k of Object.values(db.clips || {})) { if (demoIds.has(k.by)) continue; for (const uid of Object.keys(k.likes || {})) if (demoIds.has(uid)) clipLikes++; }

console.log('База:', DB);
console.log('Демо-аккаунты:', [...demoIds].map(nameOf).join(', ') || '—', missing.length ? '(не найдены: ' + missing.join(', ') + ')' : '');
console.log('Удаляемые каналы:', KEEP_CHANNELS ? 'не трогаем (--keep-channels)' : ([...chanIds].map(id => (db.chats[id].title || id)).join(', ') || '—'), chanMissing.length ? '(не найдены: ' + chanMissing.join(', ') + ')' : '');
console.log('─────────────────────────────────────');
console.log('Записей демо-аккаунтов:   ', posts.length);
console.log('Клипов демо-аккаунтов:    ', clips.length);
console.log('Сообщений в каналах:      ', chanMsgCount, '(' + chanIds.size + ' канал(ов))');
console.log('Их лайков под чужими:     ', foreignLikes + clipLikes);
console.log('Их комментариев под чужими:', foreignCm);
if (PURGE_USERS) console.log('Аккаунты будут помечены удалёнными:', demoIds.size);
console.log('Всего записей было:', Object.keys(db.posts || {}).length, '→ останется', Object.keys(db.posts || {}).length - posts.length);
console.log('Всего клипов было: ', Object.keys(db.clips || {}).length, '→ останется', Object.keys(db.clips || {}).length - clips.length);

if (!APPLY) { console.log('\nЭто сухой прогон. Чтобы применить: --apply'); process.exit(0); }

// ───── применяем
for (const p of posts) delete db.posts[p.id];
for (const k of clips) delete db.clips[k.id];
for (const cid of chanIds) {
  delete db.msgs[cid]; delete db.chats[cid];
  for (const u of Object.values(db.users || {})) if (u.chats) u.chats = u.chats.filter(x => x !== cid);
  if (db.meta && db.meta.factChannel === cid) { db.meta.factChannel = null; db.meta.lastFact = 0; }
}
for (const p of Object.values(db.posts || {})) {
  let touched = false;
  for (const uid of Object.keys(p.likes || {})) if (demoIds.has(uid)) { delete p.likes[uid]; touched = true; }
  if (p.cm && p.cm.length) { const before = p.cm.length; p.cm = p.cm.filter(k => !demoIds.has(k.by)); touched = touched || p.cm.length !== before; }
  if (p.seen) for (const uid of Object.keys(p.seen)) if (demoIds.has(uid)) { delete p.seen[uid]; touched = true; }
}
for (const k of Object.values(db.clips || {})) for (const uid of Object.keys(k.likes || {})) if (demoIds.has(uid)) delete k.likes[uid];
// подписки туда-обратно на демо-аккаунты
for (const u of Object.values(db.users || {})) {
  if (u.follows) u.follows = u.follows.filter(x => !demoIds.has(x) || x === u.id);
  if (u.contacts) u.contacts = u.contacts.filter(x => !demoIds.has(x));
}
if (PURGE_USERS) {
  for (const id of demoIds) { const u = db.users[id]; if (!u) continue; u.deleted = 1; u.username = u.username + '_arch'; u.name = 'Удалённый аккаунт'; delete u.pass; }
}
db.meta = db.meta || {};
db.meta.demoCleaned = new Date().toISOString();
fs.writeFileSync(DB + '.clean.bak', fs.readFileSync(DB));      // страховка перед перезаписью
fs.writeFileSync(DB, JSON.stringify(db));
console.log('\nГотово. Резервная копия исходной базы:', DB + '.clean.bak');
console.log('Записей осталось:', Object.keys(db.posts || {}).length, '| клипов:', Object.keys(db.clips || {}).length, '| каналов:', Object.values(db.chats || {}).filter(c => c.type === 'channel').length);
