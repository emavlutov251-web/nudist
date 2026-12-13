// ───── предпросмотр чата и сервера для каталогов и приглашений
// Вынесено из server/rpc/chats.js: эти две функции нужны и внутри (resolve, поиск), и снаружи
// (server/guild.js, боты), а дублировать их — значит разойтись в полях ответа.
'use strict';
const C = require('../core');
const boostLevel = n => (n >= 14 ? 3 : n >= 7 ? 2 : n >= 2 ? 1 : 0);      // уровень сервера по числу бустов
const chatPreview = ch => ({ id: ch.id, type: ch.type, title: ch.title, about: ch.about, avatar: ch.avatar, username: ch.username, count: C.size(ch.members), approval: ch.approval, price: ch.price, verified: ch.verified, color: ch.color });
const serverPreview = s => ({ id: s.id, name: s.name, icon: s.icon, banner: s.banner, about: s.about, count: C.size(s.members), verified: s.verified, boosts: s.boosts || 0, level: boostLevel(s.boosts || 0), online: Object.keys(s.members).filter(C.isOnline).length });
module.exports = { boostLevel, chatPreview, serverPreview };
