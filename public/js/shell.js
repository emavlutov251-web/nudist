import { html, render, useState, useEffect, useRef, S, bump, useStore, rpc, call, toast, Icon, Logo, PolicyGate, cx, closeMenu, closeModal, confirmDlg, local, openModal, userName, applyTheme, boot, login, logout, openChat, closeChat, onReady, onBump, accounts, switchAccount, openUser, BossScreen, funKeys, DAILY_FACTS, pendingRef, clearRef } from './shared.js';
// Каркас приложения после входа: чаты, хаб, звонки, меню, горячие клавиши, ссылки-маршруты.
// Вынесен из app.js целиком: раньше вся эта тяжесть скачивалась и разбиралась ДО экрана входа,
// и на мобильном интернете человек 13 секунд видел заставку вместо формы. Теперь файл приезжает,
// когда он уже вошёл.

import { NavBar, Sidebar } from './sidebar.js';
import { Main } from './chat.js';
import { InfoPanel, JoinPreview, showProfile } from './panels.js';
import { CallLayer } from './rtc.js';
import { MediaViewer, StoryViewer, AudioBar } from './media.js';
import { openSettings } from './settings.js';
import { Hub, openHub, openApps } from './hub.js';
import { Dock, foldDock } from './dock.js';
import { SnowFx } from './events.js';

import { appEntryHints } from './hints.js';
import { connect, live } from './lib.js';
// Признак «каркас уже загрузился в этой вкладке». Форма входа проверяет его, прежде чем открывать
// соединение: если каркас пришёл, токен и socket ведёт он, а не она.
import { StartCards } from './growth.js';
import { hashFromHistory } from './back.js';     // общий экран согласия с политикой

// ═════ Каркас ═════
function Welcome() {
  const fact = DAILY_FACTS[new Date().getDate() % DAILY_FACTS.length];
  return html`<div class="welcome"><${Logo} s=${72} /><h2>С чего начнём?</h2><p>Или просто выберите чат слева. Мы не осуждаем.</p>
    <${StartCards} />
    <div class="tip"><b>Подсказка дня</b><span>${fact}</span></div>
    <div class="row"><button class="btn ghost" onClick=${() => { const c = Object.values(S.chats).find(x => x.type === 'saved'); c ? openChat(c.id) : openUser(S.me.id); }}><${Icon} n="bookmark" s=${16} /> Избранное</button><button class="btn ghost" onClick=${() => { S.ui.boss = true; bump(); }}><${Icon} n="table" s=${16} /> Прикрыться</button></div></div>`;
}
function Toasts() { return html`<div class="toasts" aria-live="polite">${S.toasts.map(t => html`<div key=${t.id} class=${cx('toast', t.kind)}>${t.text}</div>`)}</div>${S.ui.update && !S.modals.length && html`<div class="upd-bar" role="status"><span>Вышла новая версия «Нудиста»</span><button class="btn sm" onClick=${S.ui.update}>Обновить</button></div>`}`; }
// Постоянная плашка «есть новая версия» для старой сборки: окно можно случайно закрыть, а плашка висит,
// пока человек не обновится. Нажатие открывает окно обновления — с кнопкой скачивания.
function ApkBar() {
  const [st, setSt] = useState(() => ({ show: false, name: '' }));
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try {
        if (!(window.NudistApp && window.NudistApp.version)) return;
        const V = await import('./version.js'); const v = await V.versionInfo(); const mine = V.apkCode(), latest = Number(v && v.apk && v.apk.code) || 0;
        if (live) setSt({ show: !!latest && mine > 0 && mine < latest && !local.get('upd.bar.done'), name: (v.apk && v.apk.name) || '' });
      } catch (e) { /* тихо */ }
    };
    tick(); const t = setInterval(tick, 60e3);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!st.show || S.ui.chat) return null;      // в хабе оставляем: человек и там должен видеть, что есть новая версия
  return html`<div class="upd-bar" role="status"><span>Новая версия ${st.name} — обновитесь</span><button class="btn sm" onClick=${async () => { local.set('upd.bar.done', '1'); setSt(s => ({ ...s, show: false })); const G = await import('./growth.js'); G.showUpdateNow(0); }}>Обновить</button></div>`;
}
// В приложении для Android низ экрана занят нативной панелью разделов (её рисует оболочка).
// Меню, окна и подсказки должны заканчиваться выше неё, иначе кнопки уезжают под панель.
export const navH = () => (window.NudistApp && window.NudistApp.nav ? Number(document.documentElement.style.getPropertyValue('--nav-h')) || 56 : 0);
function Menu() {
  const m = S.menu, ref = useRef(); const [sub, setSub] = useState(null);
  useEffect(() => { setSub(null); }, [m]);
  useEffect(() => { const el = ref.current; if (!el || !m) return; const r = el.getBoundingClientRect(); let x = m.right ? m.x - r.width : m.x, y = m.y; const bottom = innerHeight - navH(); if (x + r.width > innerWidth - 8) x = innerWidth - r.width - 8; if (y + r.height > bottom - 8) y = Math.max(8, bottom - r.height - 8); el.style.left = Math.max(8, x) + 'px'; el.style.top = y + 'px'; el.style.visibility = 'visible'; });
  if (!m) return null;
  const items = sub || m.items;
  return html`<div class="menu-bg" onMouseDown=${closeMenu} onContextMenu=${e => { e.preventDefault(); closeMenu(); }}>
    <div class="menu" ref=${ref} role="menu" style="visibility:hidden" onMouseDown=${e => e.stopPropagation()}>
      ${!sub && m.head}
      ${sub && html`<button class="mi" onClick=${() => setSub(null)}><${Icon} n="chevron-left" s=${17} /> Назад</button><hr />`}
      ${items.map(i => i === '-' ? html`<hr />` : html`<button role="menuitem" class=${cx('mi', i.danger && 'danger', i.on && 'on')} disabled=${i.disabled} onClick=${() => { if (i.sub) return setSub(i.sub.filter(Boolean)); closeMenu(); i.run && i.run(); }}>${i.icon && html`<${Icon} n=${i.icon} s=${17} />`}${i.emoji && html`<span class="mi-e">${i.emoji}</span>`}<span>${i.label}</span>${i.hint && html`<small>${i.hint}</small>`}${i.sub && html`<${Icon} n="chevron-right" s=${15} cls="mi-sub" />`}${i.on && html`<${Icon} n="check" s=${15} cls="mi-sub" />`}</button>`)}
    </div></div>`;
}
function Modals() { return S.modals.map(m => html`<${m.c} key=${m.id} id=${m.id} ...${m.props} />`); }

function App() {
  useStore();
  useEffect(() => {
    if (S.ready && S.me && local.get('just.reg')) {
      local.set('just.reg', null);
      const t = setTimeout(() => import('./growth.js').then(g => g.openInvite()).catch(() => {}), 900);      // новый человек: сразу показываем «Позови друзей»
      return () => clearTimeout(t);
    }
  }, [S.ready, S.me && S.me.id]);
  if (S.ready && S.me && S.me.policyNeed && S.me.policy !== S.me.policyNeed) return html`<${PolicyGate} /><${Toasts} />`;
  // Заставка. Если ответ сервера задерживается больше двух секунд, «Снимаем лишнее…» превращается в честное
  // «Связь восстанавливается…»: человек понимает, что приложение не зависло, а ждёт сеть. Раньше заставка
  // молчала, и на слабом мобильном интернете это выглядело как поломка.
  if (!S.ready) return html`<div class="splash"><${Logo} s=${88} /><p>${S.offline ? 'Связь потеряна. Переподключаемся…' : S.waiting > 0 ? 'Связь восстанавливается…' : 'Снимаем лишнее…'}</p></div><${Toasts} />`;
  const chat = S.chats[S.ui.chat];
  return html`<div class=${cx('shell', !S.ui.list && chat && 'in-chat', S.ui.panel && chat && 'with-panel', S.ui.hub && 'hub-open')}>
    <${Sidebar} />
    <main class="main">${S.offline
      ? html`<div class="offline"><${Icon} n="refresh-cw" s=${15} /> Нет связи с сервером. Переподключаемся…</div>`
      : S.waiting > 0 && html`<div class="offline"><${Icon} n="refresh-cw" s=${15} /> Связь восстанавливается…</div>`}<${AudioBar} />${chat ? html`<${Main} key=${chat.id + (S.ui.thread || '')} chat=${chat} />` : html`<${Welcome} />`}</main>
    ${S.ui.panel && chat && html`<${InfoPanel} chat=${chat} />`}
    <${Hub} />
    <${NavBar} />
    <${SnowFx} />
  </div>
  <${Dock} />
  <${CallLayer} /><${Modals} />${S.viewer && html`<${MediaViewer} />`}${S.storyView && html`<${StoryViewer} />`}<${Menu} /><${Toasts} /><${ApkBar} />${S.ui.boss && html`<${BossScreen} />`}`;
}

// ═════ Глобальные клавиши и ссылки ═════
document.addEventListener('keydown', e => {
  if (funKeys(e)) { e.preventDefault(); return; }
  if (S.ui.boss) return;
  if (e.key === 'Escape') {
    if (S.menu) return closeMenu();
    if (S.viewer) { S.viewer = null; return bump(); }
    if (S.storyView) { S.storyView = null; return bump(); }
    if (S.modals.length) return closeModal();
    if (S.dock && S.dock.open) return foldDock();
    if (S.ui.sel) { S.ui.sel = null; return bump(); }
    if (S.ui.reply || S.ui.edit) { S.ui.reply = null; S.ui.edit = null; return bump(); }
    if (S.ui.thread) { S.ui.thread = null; return bump(); }
    if (S.ui.panel) { S.ui.panel = false; return bump(); }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); const el = document.getElementById('search'); if (el) { S.ui.list = true; bump(); setTimeout(() => el.focus(), 30); } }
  if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); openSettings(); }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && S.ready) { // Alt+↑/↓ — соседний чат
    e.preventDefault(); const list = [...document.querySelectorAll('[data-chat]')].map(x => x.dataset.chat); const i = list.indexOf(S.ui.chat); const n = list[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (n) openChat(n, { keepServer: true });
  }
});
document.addEventListener('click', () => { try { if ('Notification' in window && Notification.permission === 'default' && S.ready && S.settings.notif && !local.get('askedNotif')) { local.set('askedNotif', 1); Notification.requestPermission(); } } catch (e) { /* игнор */ } }, { passive: true });
// Ничего не утаскивается: картинки, ссылки и аватары не перетаскиваются ни внутри страницы, ни в другие приложения,
// а бросить что-то на страницу можно только файлом в открытый чат (там свой обработчик).
addEventListener('dragstart', e => { e.preventDefault(); });
for (const ev of ['dragover', 'drop']) addEventListener(ev, e => { const t = e.target; if (!(t && t.closest && t.closest('.chat')) || !(e.dataTransfer && [...e.dataTransfer.types].includes('Files'))) e.preventDefault(); });
// Страница не должна уезжать: если что-то всё же прокрутило окно (фокус в поле, клавиатура), возвращаем на место.
// Слушаем не сам scroll, а его редкие всплески: при каждом событии scrollTo(0,0) устраивает перерасчёт
// вёрстки и отбирает инерцию у списков, поэтому дёргаем только когда окно реально уехало.
let sbT = 0;
addEventListener('scroll', () => { if (!(scrollX || scrollY) || sbT) return; sbT = setTimeout(() => { sbT = 0; if (scrollX || scrollY) scrollTo(0, 0); }, 80); }, { passive: true });
async function handleHash(first) {
  // Нажали уведомление «Вышло обновление» — сразу показываем окно обновления, а не чат.
  // Так человек, у которого стоит старая сборка, попадает ровно туда, где можно скачать новую.
  if (/^#update(=\d+)?$/.test(location.hash)) {
    const code = Number(location.hash.split('=')[1]) || 0;
    history.replaceState(history.state, '', location.pathname);
    import('./growth.js').then(g => g.showUpdateNow(code)).catch(() => {});
    return;
  }
  if (/^#hub(=\w+)?$/.test(location.hash)) { const t = location.hash.split('=')[1]; history.replaceState(history.state, '', location.pathname); openHub(['feed', 'video', 'user', 'events', 'music', 'clips', 'live', 'apps', 'help'].includes(t) ? t : 'music'); return; }
  if (location.hash === '#events') { history.replaceState(history.state, '', location.pathname); openHub('events'); return; }
  if (/^#shop(=\w+)?$/.test(location.hash)) { const tab = location.hash.split('=')[1]; history.replaceState(history.state, '', location.pathname); import('./shop.js').then(m => m.openShop(tab)); return; }
  if (/^#buy(=[\w]+)?$/.test(location.hash)) { const it = location.hash.split('=')[1]; history.replaceState(history.state, '', location.pathname); import('./pay.js').then(m => (it ? m.buyItem(it) : import('./panels.js').then(p => openModal(p.StarsModal)))); return; }
  if (/^#stickers(=[\w]+)?$/.test(location.hash)) { const n = location.hash.split('=')[1]; history.replaceState(history.state, '', location.pathname); import('./stickers.js').then(m => m.openImport(n ? { link: 'https://t.me/addstickers/' + n } : {})); return; }
  if (location.hash === '#ask') { history.replaceState(history.state, '', location.pathname); import('./growth.js').then(g => g.openAsk()); return; }
  if (location.hash === '#invite') { history.replaceState(history.state, '', location.pathname); import('./growth.js').then(g => g.openInvite()); return; }
  if (/^#dm=/.test(location.hash)) {
    const hp = new URLSearchParams(location.hash.slice(1));
    const name = String(hp.get('dm') || '').replace(/^@/, '').trim(); const payload = String(hp.get('text') || '').slice(0, 500);
    history.replaceState(history.state, '', location.pathname);
    if (name) {
      const found = Object.values(S.users).find(u => u && u.username && u.username.toLowerCase() === name.toLowerCase());
      const open = u => { openUser(u.id); if (payload) S.ui.prefill = payload; };
      if (found) open(found);
      else rpc('user.get', { username: name }).then(r => r.user && open(r.user)).catch(e => toast(e.message || 'Не нашли пользователя', 'err'));
    }
    return;
  }
  if (first && pendingRef()) { const r = pendingRef(); clearRef(); if (S.me && r.toLowerCase() !== (S.me.username || '').toLowerCase()) { showProfile(null, r); return; } }      // уже вошедший открыл чужую ссылку-приглашение — покажем, кто звал
  const h = location.hash.slice(1); if (!h) { if (first && innerWidth > 800) { const l = local.get('lastChat'); if (l && S.chats[l]) openChat(l); } return; }
  const p = new URLSearchParams(h);
  if (p.get('c') && S.chats[p.get('c')]) { if (S.ui.chat !== p.get('c')) openChat(p.get('c')); }
  else if (p.get('qr')) { history.replaceState(history.state, '', location.pathname); if (await confirmDlg({ title: 'Вход на новом устройстве', text: 'Разрешить вход в ваш аккаунт на устройстве, которое показало этот QR-код? Соглашайтесь, только если это вы.', ok: 'Разрешить вход' })) { if (await call('qr.approve', { id: p.get('qr') }) !== undefined) toast('Готово: новое устройство вошло в аккаунт'); } }
  else if (p.get('join')) { history.replaceState(history.state, '', location.pathname); openModal(JoinPreview, { q: p.get('join') }); }
  else if (p.get('u')) { history.replaceState(history.state, '', location.pathname); showProfile(null, p.get('u')); }
}
onReady(first => { handleHash(first); appEntryHints(); });
window.addEventListener('hashchange', () => S.ready && !hashFromHistory() && handleHash(false));

// Точка подключения: app.js зовёт это, когда человек уже вошёл.
// Локальное состояние этой копии общего слоя: вошли ли мы уже (нужно, чтобы не открыть соединение дважды).
let entered = false;

export function mountApp() {
  // Первый раз каркас пришёл в мир формы входа (там boot() не вызывался). Добиваем вход здесь:
  // подтверждаем, что пришли, и открываем ЕДИНСТВЕННОЕ соединение — то, которое будет жить.
  // Вошли (или сменили аккаунт) — открываем соединение, если его ещё нет. Одно на вкладку.
  if (!S.ready && S.token && !live()) connect();
  if (!entered) {
    entered = true;
    S.token = S.token || local.get('token') || null;      // форму входа могли закрыть, не записав токен в общий слой
    // Соединение открывает форма входа (после входа у себя она не подключалась специально для этого):
    // здесь второе не нужно. Если его почему-то нет — пусть откроет connect(), он сам следит,
    // чтобы в вкладке было одно соединение.
    if (S.token && !live()) connect();
  }
  applyTheme();
  // Рисуем в отдельный контейнер: если рисовать в тот же #app, из которого нас позвали,
  // Preact стирает форму входа вместе с компонентом, который вызвал mountApp, — и на экране
  // навсегда остаётся заставка.
  // Вышли из аккаунта — возвращаем форму входа. Каркас живёт в отдельном контейнере (#app-main), а форма
  // входа — в исходном #app, который мы спрятали при монтировании. Без обратного хода после выхода
  // оставался вечный «Снимаем лишнее…»: каркасу рисовать нечего (токена и пользователя нет), а форма
  // входа так и лежала скрытой под ним.
  onBump(() => {
    if (!entered || S.token) return;
    const h = document.getElementById('app-main');
    if (h) { render(null, h); h.remove(); }
    const old = document.getElementById('app');
    if (old) old.style.display = '';
  });
  let host = document.getElementById('app-main');
  if (!host) {
    host = document.createElement('div');
    host.id = 'app-main';
    const old = document.getElementById('app');
    if (old) { old.style.display = 'none'; old.after(host); } else document.body.appendChild(host);
  }
  render(html`<${App} />`, host);
}
