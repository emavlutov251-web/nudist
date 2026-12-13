// ───── приколы: мелкие обработчики без своей темы
// «Пнуть» в личке и группе. Вынесено из конца server/rpc.js, чтобы там остался только сборщик.
'use strict';
const ctx = require('./ctx');
module.exports = () => {
const out = {};
const { need, emit, membersOf, getChat, A } = ctx;
out['fun.buzz'] = (c, p) => { const ch = getChat(c, p.chat); need(ch.type === 'dm' || ch.type === 'group', 'Пинать можно только в личке и группах'); A.limit('buzz:' + c.uid + ch.id, 1, 15000); for (const u of membersOf(ch)) emit(u, 'buzz', { chat: ch.id, user: c.uid }); };
return out;
};
