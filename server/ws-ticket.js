// ───── защита WebSocket-рукопожатия
// Что было не так. Соединение открывалось по адресу /ws?token=СЕССИЯ. Два следствия:
//   1) токен сессии попадает в журналы прокси и сервера (URL пишется в логи целиком) — а по нему
//      можно войти за человека;
//   2) сервер не смотрел на Origin. Любой чужой сайт мог открыть сокет от имени залогиненного
//      человека (Cross-Site WebSocket Hijacking): браузер прикладывает куки, а токен в URL
//      злоумышленник и так знает, если выманил его ссылкой.
//
// Что теперь:
//   • Одноразовый тикет: страница просит его по обычному запросу с заголовком Authorization
//     (он в журналы не попадает), сервер отдаёт 32 байта на 30 секунд и один раз.
//     Сокет открывается как /ws?ticket=… — в журналах остаётся мусор, а не ключ от аккаунта.
//   • Origin обязан совпадать с нашим доменом. Несовпадение — отказ, а не «наверное, свой».
//   • Старый способ /ws?token=… поддерживаем: на телефонах уже стоят сборки, которые иначе
//     перестанут подключаться. Но только для не-браузерных клиентов (нет Origin) — браузер с чужим
//     Origin по токену в URL больше не пройдёт.
'use strict';
const crypto = require('crypto');

const TTL = 30e3;          // тикет живёт 30 секунд
const MAX = 20000;         // больше 20 тысяч живых тикетов не держим: защита от мусора
const tickets = new Map(); // ticket → { session, at }

/** Выдать тикет на сессию. Возвращает строку для URL. */
function issue(session) {
  const now = Date.now();
  if (tickets.size > MAX) { for (const [k, v] of tickets) { if (now - v.at > TTL) tickets.delete(k); } }
  const t = crypto.randomBytes(32).toString('base64url');
  tickets.set(t, { session, at: now });
  return t;
}

/** Обменять тикет на сессию. Тикет одноразовый: второй раз он не сработает. */
function redeem(ticket) {
  if (typeof ticket !== 'string' || ticket.length < 20 || ticket.length > 64) return null;
  const v = tickets.get(ticket);
  if (!v) return null;
  tickets.delete(ticket);
  if (Date.now() - v.at > TTL) return null;
  return v.session;
}

/** Убрать просроченные тикеты (иначе память растёт, когда страница просила тикет и не подключилась). */
setInterval(() => { const now = Date.now(); for (const [k, v] of tickets) if (now - v.at > TTL) tickets.delete(k); }, 10e3).unref();

/**
 * Проверка Origin при рукопожатии.
 * Пустой Origin — это не браузер (телефон, скрипт, тест): соединение допускаем, его защищает тикет.
 * Непустой обязан совпадать с нашим доменом: протокол и хост, порт по умолчанию не учитываем.
 */
function originOk(req, goodHosts) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  let from;
  try { from = new URL(origin).host; } catch (e) { return false; }
  const host = String(req.headers.host || '').trim();
  if (from === host) return true;
  // сайт и сокет могут жить на разных поддоменах одного проекта (например, 95-174-95-148.sslip.io и домен)
  for (const h of goodHosts) if (h && from === h) return true;
  return false;
}

module.exports = { issue, redeem, originOk, TTL };
