// ───── общий контекст обработчиков RPC
// server/rpc.js раньше был одним файлом на 985 строк: аккаунт, чаты, сообщения, поиск, истории,
// листики, приколы. Читать его было можно, менять — страшно: одна правка в чатах соседствовала
// с выдачей листиков, и приходилось держать в голове весь файл.
//
// Теперь части лежат в server/rpc/*.js и получают отсюда ОДИН контекст: те же db, save, помощники
// и проверки прав. Это важно: если каждая часть сделает require('./core') сама, ничего не сломается,
// но стоит кому-то завести свой кеш или свою копию H — и появляются две правды об одном и том же.
//
// Сборка H: server/rpc.js ПЕРВЫМ делом наполняет свой H своим кодом (то, что осталось в нём: сообщения
// до проверки прав, служебные функции), затем зовёт ctx.attach(H) — и все части дописывают обработчики
// в этот же объект. Поэтому вызовы require('./rpc').H из других модулей (admin, dating, shop…) видят
// полный набор методов, как раньше.
'use strict';
const C = require('../core');
const A = require('../auth');
const Funnel = require('../funnel');

const { db, save, now, id, token, fail, need, str, int, emit, st, can, isMember, membersOf, chatView, msgView, pubUser, postMessage, service, audit, isUpload, today } = C;

// Точки интеграции магазина (server/shop.js): прибавки подписчикам, эффект сообщения, задания сезона.
// Живут в контексте, потому что нужны сразу и сообщениям, и листикам — и должны быть ОДНИМ объектом.
const hook = { dailyExtra: () => 0, tapPct: () => 0, fx: () => null, sent: null, reacted: null, packOk: () => true };

const user = c => db.users[c.uid];
const uname = u => (u ? [u.name, u.last].filter(Boolean).join(' ') : 'Кто-то');
const sys = () => db.meta.sys;
const selfUpdate = u => emit(u.id, 'me', C.selfUser(u));      // сказать человеку «вот твой обновлённый профиль»

/** Проверка «чат существует и я в нём». */
function getChat(c, cid, { member = true } = {}) {
  const chat = db.chats[typeof cid === 'string' ? cid : ''];
  need(chat, 'Чат не найден');
  if (member) need(isMember(chat, c.uid), 'Вы не участник этого чата');
  return chat;
}

/** Проверка «пользователь существует». */
const getUser = uid => { const u = db.users[typeof uid === 'string' ? uid : '']; need(u && !u.deleted, 'Пользователь не найден'); return u; };

/** Разложить пользователей по id для ответа интерфейсу. */
function usersFor(c, ids) { const o = {}; for (const i of new Set(ids)) if (db.users[i]) o[i] = pubUser(db.users[i], c.uid); return o; }

// Служебные значения из частей (цены, лимиты, списания) — сюда, а не в H: это не методы интерфейса.
const tools = {};
const TOOLS = new Set(['LEAF', 'PREMIUM_PRICE', 'BOOST_PRICE', 'spend', 'giveCheck', 'leafLog']);

// Части регистрируются здесь: имя файла → функция(H). Порядок не важен, имена методов не пересекаются
// (это проверяет scripts/check-project.js: два обработчика с одним именем — ошибка).
const parts = ['account', 'chats', 'messages', 'search', 'stories', 'leaves', 'fun'];

/** Дописать обработчики всех частей в объект H. Вызывает server/rpc.js. */
function attach(H) {
  for (const name of parts) {
    const part = require('./' + name + '.js');
    const before = Object.keys(H).length;
    const extra = part();
    if (typeof extra !== 'object' || extra === null) continue;      // часть может писать в H через ctx.H
    for (const [k, v] of Object.entries(extra)) {
      if (TOOLS.has(k)) { tools[k] = v; continue; }        // цена, лимит или служебная функция, а не обработчик
      if (H[k] && H[k] !== v) throw new Error(`обработчик ${k} объявлен дважды — правьте в одном месте`);
      H[k] = v;
    }
    if (!H.__parts) H.__parts = {};
    H.__parts[name] = Object.keys(extra).length;
    void before;
  }
  return H;
}

module.exports = {
  db, save, now, id, token, fail, need, str, int, emit, st, can, isMember, membersOf, chatView, msgView,
  pubUser, postMessage, service, audit, isUpload, today, Funnel, C, A,
  user, uname, getChat, getUser, usersFor, sys, selfUpdate, attach, tools, hook,
};
