// Рост и удержание: приглашения друзей, «огонёк» серии переписки, одноразовые фото и видео, установка как приложения.
import { chatInfo, html, useState, useEffect, S, bump, rpc, on, toast, Icon, Avatar, cx, openModal, closeModal, Modal, userName, copyText, local, Spinner, plural, fmtNum, Toggle, upload, download, fmtShort, promptDlg } from './lib.js';
import { nativeApp, nativePush } from './store.js';

// ───── приглашения
// Ссылка вида https://…/?ref=username. Открыл не вошедший человек — запоминаем, кто позвал, и показываем регистрацию.
// Метки кампании с посадочной и из рекламы: utm_source/medium/campaign/content. Только безопасные символы, как на сервере.
const utmClean = (v, n = 48) => String(v || '').toLowerCase().replace(/[^a-z0-9_.\-]/g, '').slice(0, n);
export function takeRef() {
  try {
    const q = new URLSearchParams(location.search), r = utmClean(q.get('ref'), 32);
    if (r) local.set('ref', r);
    const u = {};
    for (const [k, key] of [['utm_source', 'src'], ['utm_medium', 'med'], ['utm_campaign', 'cam'], ['utm_content', 'cnt']]) { const v = utmClean(q.get(k)); if (v) u[k] = v; }
    if (u.utm_source || u.utm_medium || u.utm_campaign || u.utm_content) local.set('utm', JSON.stringify(u));
    if (r || Object.keys(u).length) history.replaceState(history.state, '', location.pathname + location.hash);
  } catch (e) { /* адрес без параметров */ }
}
export const pendingRef = () => local.get('ref') || '';
export const clearRef = () => local.set('ref', null);
export const pendingUtm = () => { try { const u = JSON.parse(local.get('utm') || 'null'); return u && typeof u === 'object' ? u : undefined; } catch (e) { return undefined; } };
export const clearUtm = () => local.set('utm', null);
export const inviteLink = () => location.origin + '/?ref=' + ((S.me && S.me.username) || '');

// QR-код рисует panels.js — подгружаем его только когда окно приглашений открыли.
function QRlazy(props) {
  const [M, setM] = useState(null);
  useEffect(() => { import('./panels.js').then(m => setM(() => m.QR)).catch(() => {}); }, []);
  return M ? html`<${M} ...${props} />` : null;
}

export function InviteFriends({ id }) {
  const [d, setD] = useState(null), me = S.me, link = inviteLink();
  useEffect(() => { rpc('ref.info').then(setD).catch(e => toast(e.message, 'err')); }, []);
  const text = 'Заходи в «Нудист» — тут независимые новости, анонимные вопросы и огоньки за переписку. По моей ссылке обоим дадут по 100 листиков 🍃';
  const share = async () => {
    if (navigator.share) { try { await navigator.share({ title: 'Нудист', text, url: link }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    copyText(text + '\n' + link); toast('Ссылка и текст скопированы. Вставьте в любой чат.');
  };
  if (!me.username) return html`<${Modal} id=${id} title="Позвать друзей" icon="user-plus">
    <p class="hint">Личная ссылка строится на вашем username, а его пока нет. Задайте его в «Настройки → Профиль» и возвращайтесь.</p><//>`;
  return html`<${Modal} id=${id} title="Позвать друзей" icon="user-plus" footer=${html`<button class="btn ghost" onClick=${() => { copyText(link); toast('Ссылка скопирована'); }}><${Icon} n="copy" s=${16} /> Скопировать</button><button class="btn" onClick=${share}><${Icon} n="share-2" s=${16} /> Поделиться</button>`}>
    <div class="inv">
      <div class="inv-qr"><${QRlazy} text=${link} size=${148} /></div>
      <div class="inv-m">
        <b>Ваша ссылка</b>
        <button class="inv-link mono" title="Скопировать" onClick=${() => { copyText(link); toast('Ссылка скопирована'); }}>${link.replace(/^https?:\/\//, '')}</button>
        <p class="hint">Друг открывает её в любом браузере, регистрируется — и вы сразу друг у друга в контактах. Обоим по ${d ? d.bonus : 50} 🍃.</p>
        <div class="inv-stat"><span><b>${d ? fmtNum(d.invited) : '…'}</b><small>${d ? plural(d.invited, ['друг пришёл', 'друга пришли', 'друзей пришли']) : 'считаем'}</small></span><span><b>${d ? fmtNum(d.earned) : '…'} 🍃</b><small>заработано</small></span></div>
      </div>
    </div>
    ${!d ? html`<${Spinner} />` : d.top.length > 0 && html`<h5 class="inv-h">Доска почёта: кто раздел больше всех</h5>
      <div class="inv-top">${d.top.map((t, i) => html`<div class=${cx('inv-row', t.user.id === me.id && 'me')}><i>${i + 1}</i><${Avatar} u=${t.user} src=${t.user.avatar} name=${userName(t.user)} color=${t.user.color} s=${28} /><b>${userName(t.user)}</b><span>${fmtNum(t.n)}</span></div>`)}</div>`}
    ${d && d.by && html`<p class="hint">Вас сюда привёл(а) ${userName(d.by)}. Скажите спасибо.</p>`}<//>`;
}
export const openInvite = () => openModal(InviteFriends);

// ───── «Голая правда»: анонимные вопросы по личной ссылке /q/username
// Ссылку выкладывают в историях других соцсетей; гость спрашивает без регистрации, вопрос приходит в чат с ботом @pravda.
export const askLink = () => location.origin + '/q/' + ((S.me && S.me.username) || '');
// Картинка 1080×1920 для истории: рисуется на устройстве, на сервер не уходит (кроме приложения для Android — там иначе файл не сохранить).
function storyCard(link) {
  const W = 1080, Ht = 1920, c = document.createElement('canvas'); c.width = W; c.height = Ht;
  const x = c.getContext('2d'), F = '"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif';
  const g = x.createLinearGradient(0, 0, W * 0.5, Ht); g.addColorStop(0, '#27B869'); g.addColorStop(0.5, '#0D7C8C'); g.addColorStop(1, '#0E191B'); x.fillStyle = g; x.fillRect(0, 0, W, Ht);
  x.fillStyle = 'rgba(255,255,255,.08)'; for (const [cx0, cy0, r] of [[940, 220, 260], [120, 1500, 320], [980, 1240, 140]]) { x.beginPath(); x.arc(cx0, cy0, r, 0, 7); x.fill(); }
  const rr = (X, Y, w, h, r) => { x.beginPath(); x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath(); };
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff';
  x.font = '150px ' + F; x.fillText('🍃', W / 2, 430);
  x.font = '700 112px ' + F; ['Задай мне', 'анонимный', 'вопрос'].forEach((t, i) => x.fillText(t, W / 2, 660 + i * 132));
  x.font = '400 46px ' + F; x.fillStyle = 'rgba(255,255,255,.88)'; x.fillText('Спроси что угодно.', W / 2, 1090); x.fillText('Кто спросил — не узнает никто.', W / 2, 1152);
  x.shadowColor = 'rgba(0,0,0,.28)'; x.shadowBlur = 40; x.shadowOffsetY = 14; x.fillStyle = '#fff'; rr(90, 1270, W - 180, 170, 44); x.fill(); x.shadowColor = 'transparent';
  let fs = 52; x.fillStyle = '#0E191B'; do { x.font = '600 ' + fs + 'px ' + F; fs -= 2; } while (x.measureText(link).width > W - 260 && fs > 24); x.fillText(link, W / 2, 1356);
  x.fillStyle = 'rgba(255,255,255,.9)'; x.font = '500 42px ' + F; x.fillText('👆 жми на ссылку', W / 2, 1520);
  x.fillStyle = 'rgba(255,255,255,.6)'; x.font = '500 38px ' + F; x.fillText('Нудист — мессенджер, которому нечего скрывать', W / 2, 1780);
  return new Promise(ok => c.toBlob(ok, 'image/png'));
}
// Вопросы, которые человек сам задал другим со страницы /q/…: ключи лежат в этом же браузере (страница и приложение — один сайт).
const askedList = () => { try { const l = JSON.parse(localStorage.getItem('nudist.asked') || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
/** Ответить на анонимный вопрос: ответ уходит спросившему и (если не снять галочку) в истории вместе с вопросом. */
export async function answerAsk(q, after) {
  const t = await promptDlg({ title: 'Ответ на вопрос', label: '«' + String(q.text).slice(0, 140) + '»', value: q.answer || '', area: true, max: 400, placeholder: 'Отвечайте честно. Или смешно.', ok: 'Ответить', hint: 'Ответ вместе с вопросом появится в ваших историях на 24 часа. Спросивший увидит его у себя в «Моих вопросах».' });
  if (t === null || !String(t).trim()) return false;
  try { const r = await rpc('ask.answer', { id: q.id, text: t }); toast(r.story ? 'Ответ опубликован в ваших историях' : 'Ответ отправлен'); if (after) after(); return true; } catch (e) { toast(e.message, 'err'); return false; }
}
export function AskLink({ id }) {
  const [d, setD] = useState(null), [busy, setBusy] = useState(false), me = S.me, link = askLink(), short = link.replace(/^https?:\/\//, '');
  const load = () => rpc('ask.info').then(setD).catch(e => toast(e.message, 'err'));
  const [mine, setMine] = useState(null);
  useEffect(() => { load(); const l = askedList(); if (l.length) rpc('ask.mine', { items: l.map(x => ({ key: x.key, to: x.to })) }).then(r => setMine(r.list)).catch(() => {}); }, []);
  const text = 'Задай мне анонимный вопрос — отвечу честно 🍃';
  const copy = () => { copyText(link); toast('Ссылка скопирована. Вставьте её в историю или в описание профиля.'); };
  const share = async () => {
    if (navigator.share) { try { await navigator.share({ title: 'Анонимный вопрос', text, url: link }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    copyText(text + '\n' + link); toast('Текст и ссылка скопированы. Вставьте в любую соцсеть.');
  };
  const story = async () => {
    if (busy) return; setBusy(true);
    try {
      const blob = await storyCard(short), name = 'nudist-vopros.png';
      let shared = false;
      try { const f = new File([blob], name, { type: 'image/png' }); if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], text: text + '\n' + link }); shared = true; } }
      catch (e) { if (e && e.name === 'AbortError') shared = true; }
      if (!shared) {
        if (/NudistAndroid/.test(navigator.userAgent)) { const up = await upload(new File([blob], name, { type: 'image/png' })); download(name, up.url); }      // приложение не умеет сохранять файлы из памяти, только по адресу
        else download(name, blob, 'image/png');
        copyText(link); toast('Картинка сохранена, ссылка скопирована. Выложите картинку в историю и прикрепите ссылку.');
      }
    } catch (e) { toast(e.message || 'Не получилось сделать картинку', 'err'); }
    setBusy(false);
  };
  const toggle = async on => { try { const r = await rpc('ask.set', { open: on }); setD({ ...d, open: r.open }); toast(r.open ? 'Вопросы открыты' : 'Вопросы закрыты. Ссылка покажет, что вы не принимаете вопросы.'); } catch (e) { toast(e.message, 'err'); } };
  const block = async q => { try { await rpc('ask.block', { id: q.id, undo: q.blocked }); toast(q.blocked ? 'Отправитель разблокирован' : 'Этот отправитель больше не сможет вам писать. Кто он — останется тайной.'); load(); } catch (e) { toast(e.message, 'err'); } };
  return html`<${Modal} id=${id} title="Голая правда" icon="venetian-mask" footer=${html`<button class="btn ghost" onClick=${copy}><${Icon} n="copy" s=${16} /> Скопировать</button><button class="btn ghost" onClick=${share}><${Icon} n="share-2" s=${16} /> Поделиться</button><button class="btn" disabled=${busy} onClick=${story}><${Icon} n="image" s=${16} /> Картинка для истории</button>`}>
    <div class="ask">
      <p class="ask-lead">Выложите ссылку в истории или в профиле любой соцсети. Друзья задают вопросы <b>анонимно и без регистрации</b>, а вы читаете их здесь, в чате с ботом «Голая правда».</p>
      <button class="inv-link mono" title="Скопировать" onClick=${copy}>${short}</button>
      <div class="inv-stat"><span><b>${d ? fmtNum(d.got) : '…'}</b><small>${d ? plural(d.got, ['вопрос получен', 'вопроса получено', 'вопросов получено']) : 'считаем'}</small></span><span><b>${d ? fmtNum(d.blocked) : '…'}</b><small>${d ? plural(d.blocked, ['отправитель заблокирован', 'отправителя заблокировано', 'отправителей заблокировано']) : 'считаем'}</small></span></div>
      ${d && html`<${Toggle} on=${d.open} onChange=${toggle} label="Принимать анонимные вопросы" hint="Выключите, если надоело. Ссылка останется той же." />`}
      ${!d ? html`<${Spinner} />` : d.recent.length > 0 && html`<h5 class="inv-h">Последние вопросы</h5>
        <div class="ask-list">${d.recent.map(q => html`<div class=${cx('askq', q.blocked && 'off')} key=${q.id}><small>${fmtShort(q.ts)}${q.blocked ? ' · отправитель заблокирован' : ''}</small><q>${q.text}</q>${q.answer && html`<p>${q.answer}</p>`}
          <div class="row"><button class="btn sm" onClick=${() => answerAsk(q, load)}><${Icon} n=${q.answer ? 'pencil' : 'reply'} s=${15} /> ${q.answer ? 'Изменить ответ' : 'Ответить'}</button><button class="btn ghost sm" title=${q.blocked ? 'Разблокировать отправителя' : 'Заблокировать отправителя'} aria-label=${q.blocked ? 'Разблокировать отправителя' : 'Заблокировать отправителя'} onClick=${() => block(q)}><${Icon} n=${q.blocked ? 'eye' : 'ban'} s=${15} /></button></div></div>`)}</div>`}
      ${mine && mine.length > 0 && html`<h5 class="inv-h">Мои вопросы другим</h5>
        <div class="ask-list">${mine.map(q => html`<div class="askq" key=${q.key}><small>${q.name || '@' + q.to} · ${fmtShort(q.ts)}</small><q>${q.q}</q>${q.answer ? html`<p>${q.answer.text}</p>` : html`<small>Ответа пока нет</small>`}</div>`)}</div>
        <p class="hint">Здесь вопросы, заданные с этого устройства. Ответ ещё и появляется в историях отвечавшего. Кто спросил, не видит никто.</p>`}
      <p class="hint">Мы не показываем вам, кто спросил, и сами этого не знаем: сервер хранит только обезличенную метку, чтобы работала кнопка блокировки. Ссылки из вопросов вырезаются.</p>
    </div><//>`;
}
export const openAsk = () => openModal(AskLink);

// ───── «С чего начать»: четыре карточки для новичка вместо пустого экрана. Не окно и не всплывашка: блок в списке чатов
// (на телефоне) и на пустом экране (на компьютере); скрывается одной кнопкой и сам пропадает, когда чатов становится много.
const START = [
  ['search', 'Найти друзей', 'Поиск по имени и username', () => import('./panels.js').then(p => openModal(p.ContactsModal))],
  ['circle-help', 'Голая правда', 'Узнай, что о тебе думают анонимно', () => openAsk()],
  ['list', 'Независимые новости', 'Новости и видео в одной ленте', () => import('./hub.js').then(h => h.openHub('feed'))],
  ['user-plus', 'Позвать друга', 'Обоим по 100 листиков 🍃', () => openInvite()],
];
export const startShown = () => !local.get('start.off') && Object.values(S.chats).filter(c => !c.server && c.type !== 'saved').length <= 6;
export function StartCards({ side }) {
  if (side && !startShown()) return null;
  return html`<div class=${cx('start', side && 'start-side')}>
    ${side && html`<div class="start-h"><b>С чего начать</b><button class="ib sm" title="Скрыть подсказки" aria-label="Скрыть подсказки" onClick=${() => { local.set('start.off', 1); bump(); }}><${Icon} n="x" s=${15} /></button></div>`}
    <div class="start-g">${START.map(([ic, t, d, run]) => html`<button class="start-c" onClick=${run}><span class="start-i"><${Icon} n=${ic} s=${20} /></span><b>${t}</b><small>${d}</small></button>`)}</div></div>`;
}

// ───── огонёк: серия переписки, как в TikTok
// Сервер присылает { n, day, hot, me }. День серии — по Москве; после полуночи сами видим, что огонёк остыл (песочные часы) или сгорел.
const mskDay = shift => new Date(Date.now() + 3 * 3600e3 + (shift || 0) * 864e5).toISOString().slice(0, 10);
export function streakNow(chat) {
  const k = chat && chat.streak; if (!k || !k.n) return null;
  if (!k.day) return { n: k.n, hot: !!k.hot, me: !!k.me };      // ответ старого сервера
  if (k.day === mskDay()) return { n: k.n, hot: true, me: !!k.me };
  if (k.day === mskDay(-1)) return { n: k.n, hot: false, me: k.hot ? false : !!k.me };      // k.hot при вчерашнем дне — данные с прошлых суток
  return null;
}
export function Streak({ chat, big }) {
  const k = streakNow(chat);
  if (!k) return big && chat.lost ? html`<span class="streak big lost" title="Огонёк погас — его ещё можно вернуть" onClick=${e => { e.stopPropagation(); openModal(PetModal, { chat: chat.id }); }}><i>🔥</i>${chat.lost.n}</span>`
    : big && chat.pet ? html`<span class="streak big seed" title="Питомец серии: растёт, когда вы общаетесь" onClick=${e => { e.stopPropagation(); openModal(PetModal, { chat: chat.id }); }}><i>🌱</i></span>` : null;
  const days = `${k.n} ${plural(k.n, ['день', 'дня', 'дней'])}`, group = chat.type === 'group';
  const text = k.hot ? `🔥 Огонёк горит ${days} подряд. ${group ? 'Он не гаснет, пока каждый день в группе пишут хотя бы двое.' : 'Пишите друг другу каждый день, чтобы он не погас.'}`
    : `⏳ Огонёк (${days}) погаснет в полночь по Москве. ${group ? 'Чтобы продлить, сегодня должны написать хотя бы двое.' : k.me ? 'Вы сегодня уже написали — ждём ответа собеседника.' : 'Напишите сегодня, чтобы продлить серию.'}`;
  return html`<span class=${cx('streak', !k.hot && 'cold', big && 'big')} title=${text} onClick=${big ? e => { e.stopPropagation(); openModal(PetModal, { chat: chat.id, text }); } : undefined}><i>${k.hot ? '🔥' : '⏳'}</i>${k.n}</span>`;
}

// ───── Питомец серии «Искорка»: растёт от общения, каждые 100 очков — новый облик. Рисунок свой, меняется по ступеням.
const PET_LOOKS = [['#FFE45C', '#FF9A1F'], ['#FFD34D', '#FF7A1A'], ['#FFC23D', '#FF5A36'], ['#FF9EC4', '#F0428A'], ['#A9B8FF', '#6A4DF5'], ['#FFF2A8', '#F5B301']];
export function PetArt({ lvl = 0, sad, s = 150 }) {
  const i = Math.min(lvl, PET_LOOKS.length - 1), [c1, c2] = sad ? ['#D7DADF', '#9AA1AB'] : PET_LOOKS[i], g = 'petg' + i + (sad ? 's' : '');
  return html`<svg class=${cx('pet-art', sad && 'sad')} width=${s} height=${s} viewBox="0 0 160 160" role="img" aria-label="Питомец серии">
    <defs><linearGradient id=${g} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color=${c1} /><stop offset="1" stop-color=${c2} /></linearGradient></defs>
    <ellipse cx="80" cy="148" rx="38" ry="6" fill="rgba(0,0,0,.14)" />
    ${i >= 5 && !sad && html`<g fill="#FFD23F"><circle cx="22" cy="52" r="4" /><circle cx="138" cy="46" r="5" /><circle cx="30" cy="100" r="3" /><circle cx="134" cy="98" r="3.5" /><circle cx="80" cy="8" r="3" /></g>`}
    ${i >= 1 && html`<g stroke=${c2} stroke-width="7" stroke-linecap="round"><path d="M64 132v12M96 132v12" /><path d="M40 96q-12 6 -10 18M120 96q12 6 10 18" fill="none" /></g>`}
    <path d="M80 18c10 16 44 38 44 76a44 44 0 0 1 -88 0c0 -24 14 -34 22 -48c4 10 8 14 12 16c-2 -16 2 -32 10 -44z" fill=${`url(#${g})`} />
    <ellipse cx="80" cy="108" rx="24" ry="20" fill="rgba(255,255,255,.28)" />
    <g class="pet-eyes"><ellipse cx="64" cy="88" rx="11" ry="13" fill="#fff" /><ellipse cx="96" cy="88" rx="11" ry="13" fill="#fff" /><circle cx="66" cy=${sad ? 92 : 89} r="6.5" fill="#3A1D0A" /><circle cx="98" cy=${sad ? 92 : 89} r="6.5" fill="#3A1D0A" /><circle cx="68.5" cy=${sad ? 89.5 : 86.5} r="2.2" fill="#fff" /><circle cx="100.5" cy=${sad ? 89.5 : 86.5} r="2.2" fill="#fff" /></g>
    ${sad ? html`<path d="M70 114q10 -8 20 0" fill="none" stroke="#3A1D0A" stroke-width="3.5" stroke-linecap="round" /><path d="M108 100q4 8 0 11q-4 -3 0 -11z" fill="#7CC4FF" />`
      : html`<path d="M68 108q12 12 24 0" fill="none" stroke="#3A1D0A" stroke-width="3.5" stroke-linecap="round" /><ellipse cx="50" cy="104" rx="6" ry="3.5" fill="rgba(255,90,90,.45)" /><ellipse cx="110" cy="104" rx="6" ry="3.5" fill="rgba(255,90,90,.45)" />`}
    ${i >= 2 && html`<path d="M80 22q-4 -16 -20 -16q2 16 20 16zM80 22q8 -12 20 -8q-6 12 -20 8z" fill="#4CB944" stroke="#2E8B2E" stroke-width="1.5" />`}
    ${i >= 3 && !sad && html`<g><rect x="50" y="78" width="26" height="17" rx="7" fill="#1B1B1F" /><rect x="84" y="78" width="26" height="17" rx="7" fill="#1B1B1F" /><path d="M76 84h8" stroke="#1B1B1F" stroke-width="4" /><path d="M55 82l8 0M89 82l8 0" stroke="rgba(255,255,255,.5)" stroke-width="2.5" stroke-linecap="round" /></g>`}
    ${i >= 4 && html`<path d="M58 40l6 -18l10 12l6 -16l6 16l10 -12l6 18z" fill="#FFD23F" stroke="#D99A00" stroke-width="2" stroke-linejoin="round" />`}
  </svg>`;
}
const PET_TASK_TEXT = { m1: 'Отправьте друг другу по сообщению', p2: 'Поделитесь друг с другом двумя публикациями', m10: 'Отправьте друг другу по 10 сообщений' };
const STREAK_BADGES = [3, 10, 30, 100, 200];
function PetModal({ id, chat: cid, text }) {
  const chat = S.chats[cid], [busy, setBusy] = useState(false), [edit, setEdit] = useState(null);
  if (!chat) return null;
  const k = streakNow(chat), pet = chat.pet, lost = chat.lost, left = chat.fix == null ? 3 : chat.fix, group = chat.type === 'group';
  const peer = !group && chatInfo(chat).user, best = Math.max((chat.streak && chat.streak.best) || 0, k ? k.n : 0, lost ? lost.n : 0);
  const xp = pet ? pet.xp : 0, step = (pet && pet.step) || 100, lvl = Math.floor(xp / step), name = (pet && pet.name) || 'Искорка';
  const restore = async () => { setBusy(true); try { const v = await rpc('streak.restore', { chat: cid }); Object.assign(chat, { streak: v.streak, lost: v.lost, fix: v.fix }); if (!v.lost) delete chat.lost; toast(`Огонёк снова с вами: ${v.streak ? v.streak.n : ''} 🔥`); } catch (e) { toast(e.message, 'err'); } setBusy(false); bump(); };
  const rename = async () => { const v = (edit || '').trim(); setEdit(null); if (v === name || (!v && !pet.name)) return; try { const r = await rpc('pet.name', { chat: cid, name: v }); chat.pet = r.pet; bump(); } catch (e) { toast(e.message, 'err'); } };
  const say = lost && !k ? 'Огонёк погас… Но его ещё можно вернуть!' : k && !k.hot ? (k.me ? 'Ждём ответа — и серия продлится!' : 'Напишите сегодня, а то я погасну!') : pet ? 'Чем больше вы общаетесь, тем больше я расту!' : 'Пишите каждый день — и огонёк не погаснет!';
  return html`<${Modal} id=${id} title="Огонёк" cls="pet-modal">
    <div class="pet-top"><div class="pet-days"><small>Дней серии</small><b>${k ? k.n : 0}</b></div>
      ${!group && html`<div class="pet-duo"><${Avatar} u=${peer} src=${peer && peer.avatar} name=${userName(peer)} color=${peer ? peer.color : 0} s=${46} /><${Avatar} u=${S.me} src=${S.me.avatar} name=${userName(S.me)} color=${S.me.color} s=${46} /></div>`}</div>
    <div class="pet-say">${say}</div>
    <div class="pet-stage"><${PetArt} lvl=${lvl} sad=${!k && !!chat.lost} /></div>
    ${pet && html`<div class="pet-name">${edit === null
      ? html`<b>${name}</b><button class="ib sm" title="Переименовать" aria-label="Переименовать питомца" onClick=${() => setEdit(pet.name || '')}><${Icon} n="pencil" s=${15} /></button>`
      : html`<input value=${edit} maxlength="24" placeholder="Искорка" aria-label="Имя питомца" onInput=${e => setEdit(e.target.value)} onKeyDown=${e => { if (e.key === 'Enter') rename(); }} /><button class="btn sm" onClick=${rename}>Готово</button>`}</div>
    <div class="pet-bar" role="progressbar" aria-valuemin="0" aria-valuemax=${step} aria-valuenow=${xp % step}><i style=${`width:${Math.max(4, (xp % step) / step * 100)}%`}></i><span>${xp % step}/${step}</span></div>
    <p class="pet-hint">${step - xp % step} ${plural(step - xp % step, ['очко', 'очка', 'очков'])} до нового облика${lvl ? ` · облик ${lvl + 1}` : ''}</p>
    <section class="pet-card"><h3>Растите питомца вместе</h3>
      ${pet.tasks.map(t => html`<div class=${cx('pet-task', t.done && 'done')} key=${t.k}><span class="pet-ck"><${Icon} n="check" s=${15} /></span><div><b>${PET_TASK_TEXT[t.k] || t.k}</b><small><em>+${t.xp}</em> ${plural(t.xp, ['очко', 'очка', 'очков'])} роста${t.done ? ' · выполнено' : ` · вы ${t.me}/${t.need}, собеседник ${t.peer}/${t.need}`}</small></div></div>`)}
      <p class="pet-hint">Задания обновляются каждый день в полночь по Москве. Публикация — пересланный пост, фото, видео или ссылка.</p></section>`}
    <section class="pet-card"><h3>Значки серии</h3>
      <div class="pet-badges">${STREAK_BADGES.map(n => html`<span class=${cx('pet-badge', best >= n && 'on')} key=${n}><i>🔥</i><small>${n} дн.</small></span>`)}</div></section>
    <section class="pet-card"><h3>Восстановление огонька</h3>
      <p class="pet-hint">Если огонёк погас, его можно вернуть в течение трёх дней. В этом месяце у вас ${left ? `${plural(left, ['осталась', 'остались', 'осталось'])} ${left} ${plural(left, ['попытка', 'попытки', 'попыток'])} из 3` : 'попыток не осталось'}.</p>
      ${lost && html`<button class="btn" disabled=${busy || !left} onClick=${restore}><${Icon} n="flame" s=${15} /> Вернуть серию: ${lost.n + (lost.plus || 0)} ${plural(lost.n + (lost.plus || 0), ['день', 'дня', 'дней'])}</button>`}</section>
    ${text && html`<p class="pet-hint">${text}</p>`}
  <//>`;
}

// ───── одноразовые фото и видео
function OnceView({ id, media, type }) {
  const [left, setLeft] = useState(type === 'video' ? 0 : 20);
  useEffect(() => { if (!left) return; const t = setTimeout(() => (left <= 1 ? closeModal(id) : setLeft(left - 1)), 1000); return () => clearTimeout(t); }, [left]);
  const no = e => e.preventDefault();
  return html`<${Modal} id=${id} title=${'Одноразовое ' + (type === 'video' ? 'видео' : 'фото')} icon="flame" cls="once-view" wide>
    <div class="once-stage" onContextMenu=${no} onDragStart=${no}>
      ${type === 'video' ? html`<video src=${media.url} autoplay playsinline controls controlsList="nodownload noplaybackrate" disablePictureInPicture onEnded=${() => closeModal(id)}></video>` : html`<img src=${media.url} alt="" draggable="false" />`}
    </div>
    <p class="hint center">${left ? `Закроется через ${left} с. ` : ''}После закрытия файл стирается с сервера. Второго раза не будет.</p><//>`;
}
export function OnceMsg({ m }) {
  const mine = m.from === S.me.id, seen = m.once === 'seen', what = m.kind === 'video' ? 'видео' : 'фото', [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return; setBusy(true);
    try { const r = await rpc('msg.once.open', { chat: m.chat, id: m.id }); openModal(OnceView, { media: r.media, type: r.type }); } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const sub = seen ? (mine ? 'Просмотрено и стёрто' : 'Вы посмотрели. Файл стёрт') : mine ? 'Ещё не открыто' : 'Нажмите — откроется один раз';
  return html`<button class=${cx('once', seen && 'seen')} disabled=${mine || seen || busy} onClick=${open}>
    <span class="once-i"><${Icon} n=${seen ? 'eye-off' : 'flame'} s=${22} /></span><span class="once-t"><b>Одноразовое ${what}</b><small>${sub}</small></span></button>`;
}

// ───── приложение на экран (PWA)
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; bump(); });
addEventListener('appinstalled', () => { installEvt = null; bump(); });
export const isStandalone = () => { try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true || /NudistAndroid/.test(navigator.userAgent); } catch (e) { return false; } };
export const canInstall = () => !!installEvt;
export async function installApp() {
  if (installEvt) { const e = installEvt; installEvt = null; e.prompt(); try { await e.userChoice; } catch (x) { /* отказ */ } bump(); return; }
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  openModal(({ id }) => html`<${Modal} id=${id} title="Установить как приложение" icon="smartphone">
    ${ios ? html`<ol class="steps"><li>Откройте сайт в Safari.</li><li>Нажмите «Поделиться» (квадрат со стрелкой вверх).</li><li>Выберите «На экран „Домой“».</li></ol><p class="hint">Появится значок «Нудиста», откроется без адресной строки, как обычное приложение.</p>`
      : html`<ol class="steps"><li>Откройте меню браузера (три точки справа вверху).</li><li>Выберите «Установить приложение» или «Добавить на главный экран».</li></ol><p class="hint">На компьютере в Chrome и Edge значок установки есть прямо в адресной строке. На Android можно ещё скачать APK в «Настройки → Продвинутые».</p>`}<//>`);
}

// ───── уведомления при закрытом приложении (Web Push)
// Работают в браузере и в приложении, установленном из браузера. В APK на WebView механизма push нет.
const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = k => { const t = atob(k.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - k.length % 4) % 4)), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return a; };
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);
async function pushSub() {
  const reg = await withTimeout(navigator.serviceWorker.ready, 8000, 'Приложение ещё не готово. Обновите страницу и попробуйте снова.'), { key } = await rpc('push.key');
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options && sub.options.applicationServerKey && btoa(String.fromCharCode.apply(null, new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) { await sub.unsubscribe(); sub = null; } // ключ сервера сменился
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await rpc('push.sub', { sub: sub.toJSON() }); local.set('push.on', true); return sub;
}
async function pushOff() {
  local.set('push.on', null);
  const reg = await withTimeout(navigator.serviceWorker.ready, 8000, 'Приложение ещё не готово'), sub = await reg.pushManager.getSubscription();
  if (sub) { await rpc('push.unsub', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
}
// После входа молча обновляем подписку, если человек её уже включал на этом устройстве
on('init', () => { setTimeout(() => { if (pushOk() && Notification.permission === 'granted' && local.get('push.on')) pushSub().catch(() => {}); }, 4000); });
// Приложение для Android: уведомления показывает само приложение (фоновая служба), браузерный механизм не нужен
function AppPush({ id, app }) {
  const read = () => { try { return JSON.parse(app.state()); } catch (e) { return { allowed: true, battery: true, on: false }; } };
  const [st, setSt] = useState(read), [busy, setBusy] = useState(false), enabled = local.get('app.push') !== false;
  useEffect(() => { const t = setInterval(() => setSt(read()), 1500); return () => clearInterval(t); }, []);      // человек возвращается из настроек телефона — статус обновится сам
  const sw = v => { local.set('app.push', v ? null : false); nativePush(); setTimeout(() => setSt(read()), 400); toast(v ? 'Уведомления включены' : 'Уведомления выключены'); };
  const test = async () => { setBusy(true); try { await rpc('push.test', { app: true }); toast('Сверните приложение. Уведомление придёт через 10 секунд.'); } catch (e) { toast(e.message || 'Не получилось', 'err'); } finally { setBusy(false); } };
  return html`<${Modal} id=${id} title="Уведомления" icon="bell">
    <div class="ask">
      <p>Когда «Нудист» свёрнут или закрыт, новые личные сообщения, сообщения в группах, подарки и звонки приходят в шторку телефона. Каналы и группы с комнатами присылают только упоминания, чаты с выключенным звуком молчат.</p>
      <${Toggle} label="Уведомления в шторке" hint="На этом телефоне" on=${enabled} onChange=${sw} />
      ${enabled && !st.allowed && html`<div class="note warn"><span>Телефон запрещает «Нудисту» показывать уведомления.</span><button class="btn sm" onClick=${() => app.askNotify()}>Разрешить</button></div>`}
      ${enabled && !st.battery && html`<div class="note"><span>Телефон экономит батарею и может усыплять приложение: уведомления будут опаздывать. Снимите ограничение.</span><button class="btn sm" onClick=${() => app.askBattery()}>Снять</button></div>`}
      ${enabled && html`<p class="hint">Пока уведомления включены, в шторке висит тихая строка «Нудист на связи»: так Android разрешает приложению ждать сообщения. Её можно скрыть: долгое нажатие на неё → выключить «Связь с сервером». На Xiaomi, Huawei, Honor и Samsung дополнительно включите приложению «Автозапуск» в настройках телефона.</p>
  
      <div class="ask-btns"><button class="btn" disabled=${busy || !st.allowed} onClick=${test}><${Icon} n="bell-ring" s=${16} /> Проверить</button></div>`}
    </div>
  <//>`;
}
// Полоска над чатами в приложении для Android: телефон запрещает уведомления или усыпляет «Нудист». Закрывается крестиком на две недели.
export function PushStrip() {
  const app = nativeApp(), [st, setSt] = useState(null);
  useEffect(() => { if (!app) return; const read = () => { try { setSt(JSON.parse(app.state())); } catch (e) { /* старая версия приложения */ } }; read(); const t = setInterval(read, 5000); return () => clearInterval(t); }, []);
  if (!app || !st || local.get('app.push') === false || (st.allowed && st.battery) || Date.now() - (local.get('push.strip') || 0) < 14 * 864e5) return null;
  return html`<div class="push-strip" role="button" tabIndex="0" onClick=${() => openModal(PushSetup)}>
    <${Icon} n="bell-off" s=${20} /><span><b>${st.allowed ? 'Уведомления могут опаздывать' : 'Уведомления выключены'}</b><small>${st.allowed ? 'Телефон усыпляет «Нудист» ради батареи. Нажмите, чтобы снять ограничение.' : 'Телефон не разрешает их показывать. Нажмите, чтобы разрешить.'}</small></span>
    <button class="ib sm" title="Скрыть" aria-label="Скрыть" onClick=${k => { k.stopPropagation(); local.set('push.strip', Date.now()); bump(); }}><${Icon} n="x" s=${15} /></button>
  </div>`;
}
export function PushSetup({ id }) {
  const app = nativeApp(); if (app) return html`<${AppPush} id=${id} app=${app} />`;
  const oldApk = / NudistAndroid\//.test(navigator.userAgent);
  const [st, setSt] = useState(!pushOk() ? 'none' : Notification.permission === 'denied' ? 'denied' : Notification.permission === 'granted' && local.get('push.on') ? 'on' : 'off'), [busy, setBusy] = useState(false);
  const run = async f => { setBusy(true); try { await f(); } catch (e) { toast(e.message || 'Не получилось', 'err'); } finally { setBusy(false); } };
  const enable = () => run(async () => {
    const perm = await Notification.requestPermission(); if (perm !== 'granted') { setSt(perm === 'denied' ? 'denied' : 'off'); return toast('Без разрешения браузера уведомления не придут', 'err'); }
    await pushSub(); setSt('on'); toast('Уведомления включены на этом устройстве');
  });
  const disable = () => run(async () => { await pushOff(); setSt('off'); toast('Уведомления на этом устройстве выключены'); });
  const test = () => run(async () => { const r = await rpc('push.test'); toast(r.sent ? 'Отправили. Уведомление придёт через пару секунд.' : 'Служба доставки не приняла уведомление. Выключите и включите заново.', r.sent ? undefined : 'err'); });
  return html`<${Modal} id=${id} title="Уведомления" icon="bell">
    <div class="ask">
      <p>Когда «Нудист» закрыт, новые личные сообщения, сообщения в группах, анонимные вопросы и звонки будут приходить уведомлениями. Каналы и группы с комнатами присылают только упоминания, чаты с выключенным звуком молчат.</p>
      ${st === 'none' && (oldApk ? html`<p><b>Нужна новая версия приложения.</b> Уведомления в шторке появились в версии 1.3. Скачайте её и установите поверх старой: переписка и вход сохранятся.</p><a class="btn" href="/nudist.apk" download="nudist.apk"><${Icon} n="download" s=${16} /> Скачать версию 1.3</a>` : html`<p><b>Здесь уведомления недоступны.</b> Этот браузер их не поддерживает. Откройте сайт в Chrome или Яндекс Браузере, нажмите в меню «Установить приложение» и включите уведомления там. На Android проще поставить приложение со страницы /start.</p>`)}
      ${st === 'denied' && html`<p><b>Браузер запретил уведомления для этого сайта.</b> Откройте настройки сайта (значок слева от адреса) и разрешите уведомления, потом вернитесь сюда.</p>`}
      ${st === 'off' && html`<button class="btn" disabled=${busy} onClick=${enable}><${Icon} n="bell-ring" s=${16} /> Включить уведомления</button>`}
      ${st === 'on' && html`<p><b>На этом устройстве включено.</b> На каждом телефоне и компьютере уведомления включаются отдельно.</p>
        <div class="ask-btns"><button class="btn" disabled=${busy} onClick=${test}><${Icon} n="bell-ring" s=${16} /> Проверить</button><button class="btn ghost" disabled=${busy} onClick=${disable}><${Icon} n="bell-off" s=${16} /> Выключить</button></div>`}
    </div>
  <//>`;
}
export const openPush = () => openModal(PushSetup);

// ───── Обновления: просьба обновиться выскакивает всегда, пока человек не обновится
// Обновляются две вещи. Интерфейс (сайт) — после каждой выкладки: достаточно нажать «Обновить», страница перезагрузится с новым кодом.
// Приложение для Android (APK) — реже: его нужно скачать и поставить поверх. Что выложено сейчас, отвечает сервер: GET /api/version.
// Проверяем при запуске, при каждом подключении к серверу, при возвращении в приложение и каждые пять минут.
// «Позже» закрывает окно ненадолго: оно вернётся при следующем заходе в приложение или через несколько минут.
const SITE_AGAIN = 5 * 60e3, APK_AGAIN = 10 * 60e3, CHECK_EVERY = 5 * 60e3;
const U = { build: '', apk: null, siteLater: 0, apkLater: 0, at: 0, hard: 0, told: false };      // siteLater, apkLater — когда окно показывали в последний раз
// Внутри приложения: либо сборка представилась в User-Agent, либо странице доступен её мост.
// Второе — на случай, если метку в UA когда-нибудь переименуют: мост есть только у нашего приложения.
const inApp = () => { try { return !!(window.NudistApp && window.NudistApp.nav) || / NudistAndroid\//.test(navigator.userAgent); } catch (e) { return false; } };
const appVer = () => { try { return window.NudistApp && window.NudistApp.version ? Number(window.NudistApp.version()) || 0 : 0; } catch (e) { return 0; } };
const inCall = async () => { try { return !!(await import('./rtc.js')).RTC.chat; } catch (e) { return false; } };      // во время звонка окнами не мешаем
// Автообновление в приложении: телефон сам качает сборку, человек только подтверждает установку.
// Состояние живёт в самом приложении (window.NudistApp.updateState), поэтому переживает закрытие окна.
const updState = () => { try { return window.NudistApp && window.NudistApp.updateState ? String(window.NudistApp.updateState()) : ''; } catch (e) { return ''; } };
const updPercent = () => { try { return Number(window.NudistApp.updateProgress ? window.NudistApp.updateProgress() : 0) || 0; } catch (e) { return 0; } };
// Канал обновлений. Если приложение установлено из RuStore, правило магазина требует обновляться
// через магазин, а не качать APK: тогда окно ведёт в карточку RuStore. Такие сборки ничего не качают
// сами — самообновление APK для них выключено и в оболочке.
const fromStore = () => { try { return !!(window.NudistApp && window.NudistApp.fromStore && window.NudistApp.fromStore()); } catch (e) { return false; } };
const storeOpen = () => { try { if (window.NudistApp && window.NudistApp.storeOpen) { window.NudistApp.storeOpen(); return; } } catch (e) { /* старое приложение */ } location.href = 'https://www.rustore.ru/catalog/app/ru.nudist.app'; };
function useAutoUpdate(on) {
  const [st, setSt] = useState(() => ({ state: updState(), percent: updPercent() }));
  useEffect(() => {
    if (!on || fromStore()) return;
    try { window.NudistApp.updateFetch(); } catch (e) { /* старое приложение без автообновления */ }
    const t = setInterval(() => setSt({ state: updState(), percent: updPercent() }), 700);
    return () => clearInterval(t);
  }, [on]);
  return st;
}
function UpdateDlg({ id, info }) {
  const [step, setStep] = useState(0);
  const store = inApp() && fromStore();      // сборка из RuStore: обновление идёт через магазин
  const auto = useAutoUpdate(!store && inApp() && !!(window.NudistApp && window.NudistApp.updateFetch));
  if (store) {
    // Правило RuStore: приложение, скачанное из магазина, обновляется через магазин.
    // Никаких APK и «разрешите установку из неизвестных источников» — только карточка в RuStore.
    return html`<${Modal} id=${id} title="Вышло обновление" icon="download">
      <div class="ask">
        <p><b>«Нудист» ${info.name} уже в RuStore.</b> Вы установили приложение из магазина, поэтому обновление придёт через него — так безопаснее и правильнее.</p>
        ${(info.news || []).length > 0 && html`<ul class="upd-news">${info.news.map(n => html`<li>${n}</li>`)}</ul>`}
        <p class="hint">Откройте карточку приложения в RuStore и нажмите «Обновить». Если RuStore предложит обновление сам — просто подтвердите. Вход и переписка сохранятся.</p>
        <div class="ask-btns">
          <button class="btn" onClick=${storeOpen}><${Icon} n="download" s=${16} /> Открыть в RuStore</button>
          <button class="btn ghost" onClick=${() => { local.set('upd.later', String(Date.now())); closeModal(id); }}>Позже</button>
        </div>
        <p class="hint">Обновиться в обход магазина нельзя: у сборок из RuStore самообновление отключено намеренно, этого требует магазин.</p>
      </div>
    <//>`;
  }
  // Сборки до 1.9 подписывались одноразовым ключом (так было в автосборке), а 1.9 подписана постоянным —
  // иначе RuStore не примет обновления. Из-за смены подписи файл не встанет поверх старой версии:
  // об этом честно предупреждаем и даём порядок действий, чтобы человек не остался у разбитого корыта.
  const oldSign = inApp() && appVer() > 0 && appVer() < 19 && Number(info.code) >= 19;
  return html`<${Modal} id=${id} title="Вышло обновление" icon="download">
    <div class="ask">
      <p><b>«Нудист» ${info.name} для Android.</b> У вас стоит ${appVer() ? 'версия ' + (Math.floor(appVer() / 10) + '.' + (appVer() % 10)) : 'старая версия'}. Обновление ставится поверх: вход и переписка сохранятся.</p>
      ${inApp() && appVer() && Number(info.code) > appVer() && html`<p class="hint">Скачается именно ${info.name} (сборка №${info.code}). Если после установки номер версии остался прежним — приложение открыло старый файл; нажмите «Скачать ещё раз».</p>`}
      ${oldSign && html`<div class="note warn"><b>Важно: подпись приложения сменилась</b> (этого требует RuStore, иначе обновления не принимаются).<ol class="steps"><li>Вспомните пароль — он понадобится для входа: переписка и аккаунт на сервере, их удаление приложения не затрагивает.</li><li>Скачайте и откройте <b>nudist.apk</b>. Если телефон скажет «Приложение не установлено» — это ожидаемо.</li><li>Тогда удалите «Нудист» и установите скачанный файл заново. Войдите: имя и пароль, всё на месте.</li></ol><p class="hint">Забыли пароль? Напишите в поддержку из приложения до удаления или на navlutove05@gmail.com — поможем.</p></div>`}
      ${(info.news || []).length > 0 && html`<ul class="upd-news">${info.news.map(n => html`<li>${n}</li>`)}</ul>`}
      ${step === 1 && html`<ol class="steps"><li>Дождитесь загрузки файла nudist.apk (${info.size || 'он маленький'}).</li><li>Откройте его из шторки или из папки «Загрузки» и нажмите «Обновить». Если телефон спросит про установку из этого источника — разрешите.</li></ol>`}
      ${inApp() && auto ? html`<div class="upd-auto">
        ${auto.state === 'downloading' && html`<p class="upd-prog"><span><i style=${`width:${auto.percent}%`}></i></span><b>${auto.percent}%</b></p><p class="hint">Скачиваем новую версию в фоне. Можно закрыть окно — загрузка продолжится.</p>`}
        ${auto.state === 'ready' && html`<p class="hint">Новая версия уже в телефоне. Нажмите «Установить» — телефон попросит разрешение, это его защита.</p>`}
        ${auto.state === 'fail' && html`<p class="hint">Не получилось скачать в фоне (связь оборвалась). Можно скачать кнопкой ниже.</p>`}
        ${auto.state === 'stale' && html`<p class="hint"><b>В телефоне лежал старый файл обновления</b> — мы его выбросили и качаем ${info.name} заново.</p>`}
        ${auto.state === 'ready' && html`<p class="hint">Если после «Установить» телефон пишет, что установка запрещена, — разрешите «Нудисту» установку приложений в настройках телефона и нажмите снова.</p>`}
      </div>` : ''}
      ${inApp() && appVer() > 0 && appVer() < 44 && html`<div class="note warn"><b>Одно действие один раз — и обновление пойдёт гладко</b>
        <p>В вашей сборке есть ошибка: при обновлении телефон мог открыть ранее скачанный файл и поставить старую версию. Поставьте ${info.name} один раз со страницы в браузере — дальше обновления будут ставиться сами.</p>
        <button class="btn" onClick=${() => { try { if (window.NudistApp.updateInBrowser) { window.NudistApp.updateInBrowser(); return; } } catch (e) { /* старая сборка */ } location.href = '/start?download=1'; }}><${Icon} n="download" s=${16} /> Открыть страницу в браузере</button>
        <p class="hint">Или вручную: откройте ${location.host}/start в Chrome и нажмите «Скачать APK». Файл nudist.apk в «Загрузках» телефона лучше удалить — именно он и ставился вместо новой версии.</p></div>`}
      <div class="ask-btns">
        ${inApp() && auto && auto.state === 'ready'
          ? html`<button class="btn" onClick=${() => window.NudistApp.updateInstall()}><${Icon} n="download" s=${16} /> Установить</button>`
          : inApp() && auto && auto.state === 'downloading'
            ? html`<button class="btn" disabled><${Icon} n="download" s=${16} /> Скачиваем… ${auto.percent}%</button>`
            : html`<a class="btn" href="/nudist.apk" download="nudist.apk" onClick=${e => downloadTap(e)}><${Icon} n="download" s=${16} /> ${step ? 'Скачать ещё раз' : 'Скачать и установить'}</a>`}
        ${inApp() && html`<button class="btn ghost" onClick=${() => { try { window.NudistApp.updateInBrowser ? window.NudistApp.updateInBrowser() : (location.href = '/start?download=1'); } catch (e) { location.href = '/start?download=1'; } }}>Скачать в браузере</button>`}
        <button class="btn ghost" onClick=${() => { local.set('upd.later', String(Date.now())); closeModal(id); }}>Позже</button></div>
      <p class="hint">Пока стоит старая версия, окно будет появляться при каждом заходе. Не скачивается — откройте ${location.host}/start в браузере телефона.</p>
    </div>
  <//>`;
}
/**
 * «Скачать и установить» в приложении. Раньше ссылка просто уводила WebView на файл: телефон отдавал
 * загрузку системе, и человек искал nudist.apk в «Загрузках» — или не находил вовсе.
 * Теперь файл скачивает само приложение (то же место, куда его кладёт автообновление),
 * а дальше открывается обычная установка. Ссылка остаётся только для браузера.
 */
async function downloadTap(e) {
  if (!inApp() || !window.NudistApp || !window.NudistApp.updateFetch) return;      // браузер — обычное скачивание
  e.preventDefault();
  if (fromStore()) { storeOpen(); return; }                                        // магазинная сборка: только в RuStore
  // В приложении 4.4+ есть готовая связка «скачать и, если не выйдет, открыть браузер».
  try {
    if (window.NudistApp.updateOrBrowser) { window.NudistApp.updateOrBrowser(); return; }
  } catch (x) { /* старые сборки — идём старым путём ниже */ }
  try { window.NudistApp.updateFetch(); } catch (x) { location.href = '/nudist.apk'; return; }
  const t0 = Date.now();
  while (Date.now() - t0 < 90e3) {
    await new Promise(r => setTimeout(r, 400));
    const st = updState();
    if (st === 'ready') {
      try { window.NudistApp.updateInstall(); } catch (x) { location.href = '/nudist.apk'; }
      return;
    }
    if (st === 'fail') break;
  }
  // Не вышло — не оставляем человека ни с чем: открываем страницу скачивания в браузере телефона.
  toast('Не получилось поставить внутри приложения — открываем страницу скачивания в браузере', 'err');
  setTimeout(() => { location.href = '/start?download=1'; }, 700);
}

function SiteUpdateDlg({ id }) {
  const [busy, setBusy] = useState(false);
  return html`<${Modal} id=${id} title="Вышло обновление" icon="refresh-cw" cls="small">
    <div class="ask">
      <p><b>«Нудист» обновился.</b> Нажмите «Обновить» — приложение перезапустится за пару секунд. Вход и переписка сохранятся.</p>
      <div class="ask-btns"><button class="btn" disabled=${busy} onClick=${() => { setBusy(true); const run = S.ui.update; if (run) run(); else location.reload(); }}><${Icon} n="refresh-cw" s=${16} /> ${busy ? 'Обновляемся…' : 'Обновить'}</button><button class="btn ghost" disabled=${busy} onClick=${() => closeModal(id)}>Позже</button></div>
    </div>
  <//>`;
}
// Жёсткое обновление: забыть сохранённую на устройстве копию интерфейса и загрузить всё заново
async function hardReload() {
  try { if ('serviceWorker' in navigator) { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map(r => r.unregister())); } if (window.caches) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); } } catch (e) { /* перезагрузимся и так */ }
  location.reload();
}
/** Новая версия интерфейса готова. run — как её включить (по умолчанию — жёсткая перезагрузка). */
export function offerSiteUpdate(run) { clearTimeout(U.hard); S.ui.update = run || hardReload; bump(); ask(true); }
const shown = () => S.modals.some(m => m.c === UpdateDlg || m.c === SiteUpdateDlg);
async function ask(fresh) {
  if (shown() || !S.ready || !S.me || await inCall() || shown()) return;
  // Не мешаем: если человек читает чат, смотрит хаб или что-то подтверждает — окно обновления подождёт.
  if ((S.modals || []).length || S.ui.chat || S.ui.hub) return;
  const t = Date.now(), apk = U.apk;
  if (inApp() && apk && Number(apk.code) > appVer()) { if (fresh === 'apk' || t - U.apkLater > APK_AGAIN) { U.apkLater = t; openModal(UpdateDlg, { info: apk }); } return; }      // сначала сборка: с ней обновится и всё остальное
  if (S.ui.update && (fresh === true || t - U.siteLater > SITE_AGAIN)) { U.siteLater = t; openModal(SiteUpdateDlg); }
}
/**
 * Новая сборка качается заранее, в фоне, ещё до того как человек откроет окно.
 * Так к моменту, когда он решит обновиться, файл уже лежит в телефоне и остаётся одно нажатие.
 * Тихо: если приложение старое (без автообновления) — просто ничего не делаем.
 */
function prefetchApk(info) {
  try {
    if (fromStore()) return;                 // сборка из RuStore: APK не качаем ни при каких условиях
    if (!window.NudistApp || !window.NudistApp.updateFetch) return;
    if (!info || Number(info.code) <= appVer()) return;
    if (String(window.NudistApp.updateState ? window.NudistApp.updateState() : '') === 'downloading') return;
    window.NudistApp.updateFetch();
  } catch (e) { /* не наше дело ломать интерфейс */ }
}

/** Спросить сервер, что выложено, и показать просьбу обновиться, если есть что. */
/**
 * Нажали уведомление «Вышло обновление» — показываем окно обновления немедленно,
 * не глядя ни на «Позже», ни на то, что человек сейчас читает. Это прямой запрос человека.
 */
export async function showUpdateNow(code) {
  try {
    const v = await (await fetch('/api/version', { cache: 'no-store' })).json();
    if (v && v.apk) { U.apk = v.apk; prefetchApk(v.apk); }
  } catch (e) { /* офлайн — покажем то, что уже знаем */ }
  const info = U.apk || { code: code || 0, name: '', news: [] };
  local.set('upd.later', '0');                      // «Позже» больше не откладывает: человек сам позвал окно
  U.apkLater = 0;
  if (inApp() && Number(info.code) > appVer()) openModal(UpdateDlg, { info });
  else if (S.ui && S.ui.update) openModal(SiteUpdateDlg);      // сборка свежая, но интерфейс — старый
  else toast('У вас уже последняя версия — обновлять нечего');
}

export async function checkUpdate() {
  const t = Date.now(); if (t - U.at < 20e3) return ask(); U.at = t;
  let v; try { v = await (await fetch('/api/version', { cache: 'no-store' })).json(); } catch (e) { U.at = 0; return; }
  if (v && v.apk) prefetchApk(v.apk);       // сборка качается в фоне, пока человек занимается своими делами
  // Язык интерфейса: сервер знает страну посетителя, страница — нет. Пока человек не выбрал язык сам,
  // берём подсказку сервера (русский для СНГ, английский для остальных) и запоминаем.
  try { if (v.ui && !localStorage.getItem('nudist.lang') && window.NudistI18n) window.NudistI18n.setLang(v.ui === 'en' ? 'en' : 'ru'); } catch (e) { /* не страшно */ }
  const newer = !U.apk || Number(v.apk && v.apk.code) > Number(U.apk.code); if (v.apk && v.apk.code) U.apk = v.apk;
  // Нажали «Позже» — не показываем то же окно при каждом заходе: только через сутки и не поверх других окон.
  const postponed = Number(local.get('upd.later') || 0) > t - 864e5;
  if (inApp() && !U.told) { U.told = true; rpc('app.hello', { v: appVer() }).catch(() => { U.told = false; }); }      // сервер запомнит сборку и напомнит об обновлении в шторке
  if (v.build) {
    if (!U.build) U.build = v.build;
    else if (v.build !== U.build && !S.ui.update) {      // пока приложение было открыто, выложили новый интерфейс
      let sw = null; try { sw = 'serviceWorker' in navigator && navigator.serviceWorker.controller ? await navigator.serviceWorker.getRegistration() : null; } catch (e) { /* нет так нет */ }
      if (sw) { sw.update().catch(() => {}); clearTimeout(U.hard); U.hard = setTimeout(() => { if (!S.ui.update) offerSiteUpdate(); }, 45e3); }      // копия на устройстве докачает новую версию и сама позовёт offerSiteUpdate
      else offerSiteUpdate();
    }
  }
  ask(newer && !postponed ? 'apk' : undefined);
}
on('init', d => { if (d && d.build) { if (!U.build) U.build = d.build; else if (d.build !== U.build) U.at = 0; } setTimeout(checkUpdate, 2500); });
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(checkUpdate, 800); });
  setInterval(() => { if (document.visibilityState === 'visible') checkUpdate(); }, CHECK_EVERY);
}
