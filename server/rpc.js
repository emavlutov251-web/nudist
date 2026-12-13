'use strict';
// RPC-обработчики: аккаунт, чаты, сообщения, истории, поиск, листики.
const crypto = require('crypto');
const C = require('./core');
const A = require('./auth');
const { db, save, now, id, token, fail, need, str, int, emit, st, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today } = C;
const Funnel = require('./funnel');

const H = {};
// ───── общий контекст
// Помощники (getChat, getUser, usersFor, uname, selfUpdate, sys) и точки интеграции магазина (hook)
// живут в server/rpc/ctx.js: их используют все части, и вторая копия — это два разных поведения.
const RC = require('./rpc/ctx');
const { getChat, getUser, usersFor, uname, user, hook, selfUpdate } = RC;
const { boostLevel, chatPreview, serverPreview } = require('./rpc/preview.js');

// ───── служебные функции, нужные снаружи (боты, магазин, приглашения)
function ensureSaved(u) {
  let ch = (u.chats || []).map(x => db.chats[x]).find(x => x && x.type === 'saved');
  if (!ch) { ch = C.newChat('saved', { title: 'Избранное' }); C.addToChat(ch, u.id, 'owner'); save(); }
  return ch;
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

function resolveTarget(q) {
  q = str(q, 300);
  const inv = q.match(/(?:join=|\+)([\w-]{6,})$/); if (inv && db.invites[inv[1]]) q = inv[1];
  if (db.invites[q]) { const i = db.invites[q]; if ((i.exp && i.exp < now()) || (i.max && i.uses >= i.max)) fail('Приглашение истекло. Вечеринка закончилась.'); return { invite: i, chat: db.chats[i.chat], server: db.servers[i.server] }; }
  const n = q.replace(/^.*[@/]/, '').toLowerCase();
  if (C.chatNames.has(n)) return { chat: db.chats[C.chatNames.get(n)] };
  if (C.byName.has(n)) return { user: db.users[C.byName.get(n)] };
  return {};
}

function startCaptcha(ch, uid) {
  const icons = ['🌵', '🍃', '🧦', '🩳', '🧤'].sort(() => Math.random() - 0.5).slice(0, 4);
  if (!icons.includes('🍃')) icons[Math.floor(Math.random() * 4)] = '🍃';
  const u = db.users[uid];
  const m = postMessage(ch, sys(), { text: `${u.username ? '@' + u.username : uname(u)}, докажите, что вы не бот: нажмите на фиговый листок. На раздумья 3 минуты.`, btn: [icons.map(e => ({ t: e, d: 'cap:' + uid + ':' + e }))] }, { quiet: true });
  ch.caps = ch.caps || {}; ch.caps[uid] = { m: m.id, exp: now() + 180e3 };
}

// ───── сборка обработчиков
// Обработчики разложены по темам в server/rpc/: аккаунт, чаты, сообщения (там же mediaOf, buildPayload,
// checkSend), поиск, истории, листики, приколы. ctx.attach дописывает их в этот же H — снаружи
// (require('./rpc').H) набор методов прежний. Два файла с одним методом — ошибка сборки.
RC.attach(H);

// storyPush объявлен в server/rpc/stories.js рядом со своими помощниками; LEAF, цены и списания — в leaves.js.
const storyPush = require('./rpc/stories.js').storyPush;
const { LEAF, PREMIUM_PRICE, BOOST_PRICE, spend, giveCheck, leafLog } = RC.tools;
// buildPayload и checkSend нужны снаружи (сервер зовёт их для ботов и отложенных сообщений).
const { buildPayload, checkSend } = require('./rpc/messages.js');

module.exports = { storyPush, H, getChat, getUser, uname, usersFor, ensureSaved, joinChat, chatPreview, serverPreview, resolveTarget, checkSend, buildPayload, hooksEdit: H.hooksEdit || [], selfUpdate, spend, giveCheck, leafLog, boostLevel, BOOST_PRICE, PREMIUM_PRICE, LEAF, hook };
