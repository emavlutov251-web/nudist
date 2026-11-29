import { html, render, useState, useEffect, useRef, S, bump, useStore, http, rpc, toast, Icon, Logo, cx, local, applyTheme, Spinner, download, copyText, boot, login, logout, openChat, closeChat, onReady, accounts, switchAccount, openUser, takeRef, pendingRef, clearRef, pendingUtm, clearUtm, offerSiteUpdate } from './shared.js';
takeRef();      // запомнить, кто позвал, если человек пришёл по ссылке-приглашению

// Офлайн-кеш оболочки: со второго захода приложение открывается с диска. Вышла новая версия — докачается в фоне и предложит обновиться.
function swSetup() {
  if (!('serviceWorker' in navigator) || !/^https:|^http:\/\/(localhost|127\.)/.test(location.href)) return;
  // В приложении интерфейс лежит внутри APK и обновляется сам (MainActivity → syncEmbedded), а не сервис-воркером.
  // Два механизма обновления сразу — лишние сюрпризы: приложение перезагружало бы страницу посреди работы.
  if (window.NudistApp) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) location.reload(); });
  const offer = w => offerSiteUpdate(() => { reloading = true; w.postMessage('skip'); setTimeout(() => location.reload(), 5000); });      // окно «Вышло обновление»; если новая копия не включилась за 5 секунд — просто перезагружаемся
  navigator.serviceWorker.register('/sw.js').then(reg => {
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => { const w = reg.installing; if (w) w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); }); });
    setInterval(() => reg.update().catch(() => {}), 10 * 60e3);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });      // вернулись в приложение — сразу проверяем, не вышла ли новая версия
  }).catch(() => { /* без кеша тоже работает */ });
}
if (document.readyState === 'complete') swSetup(); else addEventListener('load', swSetup);

// ═════ Политика конфиденциальности ═════
// Полный текст — отдельная страница /privacy. Показываем её во фрейме поверх приложения: так она открывается и в APK, и не сбрасывает форму регистрации.
function PolicyView({ onClose }) {
  useEffect(() => { const k = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }; addEventListener('keydown', k, true); return () => removeEventListener('keydown', k, true); }, []);
  return html`<div class="pview" role="dialog" aria-modal="true" aria-label="Политика конфиденциальности"><header><b>Политика конфиденциальности</b><button type="button" class="ib" onClick=${onClose} aria-label="Закрыть"><${Icon} n="x" /></button></header><iframe src="/privacy" title="Политика конфиденциальности"></iframe></div>`;
}
// Пока человек не принял действующую редакцию политики, дальше этого экрана приложение не пускает.
export function PolicyGate() {
  const [full, setFull] = useState(false), [busy, setBusy] = useState(false);
  const accept = async () => { setBusy(true); try { await rpc('me.policy', { v: S.me.policyNeed }); } catch (e) { toast(e.message, 'err'); } setBusy(false); };
  return html`<div class="pgate"><section class="card" role="dialog" aria-modal="true" aria-labelledby="pgate-t">
    <${Logo} s=${56} /><h2 id="pgate-t">Политика конфиденциальности</h2>
    <p class="dim">${S.me.policy ? 'Политика обновилась. Чтобы продолжить, примите новую редакцию.' : 'Прежде чем продолжить, посмотрите, как «Нудист» обращается с вашими данными.'}</p>
    <ul><li>Для аккаунта нужны только username и пароль. Телефон, город и дата рождения — по желанию.</li><li>Год рождения и возраст другим не показываются: в профиле виден только день и месяц.</li><li>Обычные чаты хранятся на сервере, секретные зашифрованы от всех, включая нас.</li><li>Данные не продаются, рекламы нет. Аккаунт можно удалить в настройках.</li></ul>
    <button type="button" class="btn ghost wide" onClick=${() => setFull(true)}><${Icon} n="file-text" s=${16} /> Читать полностью</button>
    <button type="button" class="btn big wide" disabled=${busy} onClick=${accept}>${busy ? 'Секунду…' : 'Принимаю'}</button>
    <button type="button" class="link" onClick=${() => logout()}>Не согласен — выйти из аккаунта</button>
  </section>${full && html`<${PolicyView} onClose=${() => setFull(false)} />`}</div>`;
}

// ═════ Сброс пароля по ссылке от администрации: /#reset=КЛЮЧ ═════
// Ключ сразу убираем из адресной строки, чтобы он не остался в истории браузера и на снимках экрана.
const takeReset = () => { const m = /^#reset=([\w-]{20,80})$/.exec(location.hash); if (!m) return false; history.replaceState(history.state, '', location.pathname); S.reset = m[1]; return true; };
takeReset(); addEventListener('hashchange', () => { if (takeReset()) bump(); });
function ResetScreen() {
  const tok = S.reset, [info, setInfo] = useState(null), [err, setErr] = useState(''), [f, setF] = useState({ a: '', b: '' }), [busy, setBusy] = useState(false), [res, setRes] = useState(null);
  useEffect(() => { http('reset/info', { token: tok }).then(setInfo, e => setErr(e.message)); }, []);
  const leave = () => { S.reset = null; bump(); };
  const submit = async e => { e.preventDefault(); if (f.a !== f.b) return setErr('Пароли не совпадают'); setErr(''); setBusy(true); try { setRes(await http('reset', { token: tok, password: f.a })); } catch (x) { setErr(x.message); } setBusy(false); };
  const enter = () => { const t = res.token; S.reset = null; S.adding = false; login(t); };
  return html`<div class="auth">
    <section class="auth-brand"><div class="auth-logo"><${Logo} s=${132} /></div><h1 class="wordmark">НУДИСТ</h1><p class="slogan">Новый пароль — и снова на пляж.</p></section>
    <section class="auth-form">
      ${res ? html`<div class="card reset-card"><h2>Пароль изменён</h2>
          <p class="hint">Прежние сеансы завершены. Сохраните коды восстановления: с любым из них в следующий раз смените забытый пароль сами — «Забыли пароль?» на экране входа. Каждый код срабатывает один раз.</p>
          <div class="codes mono">${res.recovery.map(c => html`<span>${c}</span>`)}</div>
          <div class="reset-acts"><button type="button" class="btn ghost" onClick=${() => { copyText(res.recovery.join('\n')); toast('Коды скопированы'); }}>Скопировать</button><button type="button" class="btn ghost" onClick=${() => download('nudist-recovery-codes.txt', 'Коды восстановления «Нудист»' + (info && info.username ? ' для @' + info.username : '') + '\n\n' + res.recovery.join('\n') + '\n', 'text/plain')}>Скачать</button></div>
          <button type="button" class="btn big" onClick=${enter}>Я сохранил — войти</button></div>`
      : !info ? html`<div class="card reset-card"><h2>Сброс пароля</h2>${err ? html`<p class="err" role="alert">${err}</p><p class="hint">Ссылка работает один раз и живёт сутки. Попросите администратора прислать новую.</p><button type="button" class="btn big" onClick=${leave}>На экран входа</button>` : html`<${Spinner} />`}</div>`
      : html`<form class="card reset-card" onSubmit=${submit}><h2>Новый пароль</h2>
          <p class="hint">Аккаунт <b>${info.username ? '@' + info.username : info.name}</b>. После смены все прежние сеансы завершатся, двухфакторная защита выключится.</p>
          <label class="fld"><span>Новый пароль</span><input type="password" value=${f.a} onInput=${e => setF({ ...f, a: e.target.value })} placeholder="минимум 6 символов" autocomplete="new-password" required minlength="6" autofocus /></label>
          <label class="fld"><span>Ещё раз</span><input type="password" value=${f.b} onInput=${e => setF({ ...f, b: e.target.value })} autocomplete="new-password" required minlength="6" /></label>
          ${err && html`<p class="err" role="alert">${err}</p>`}
          <button class="btn big" disabled=${busy}>${busy ? 'Секунду…' : 'Сменить пароль'}</button>
          <p class="auth-alt"><a onClick=${leave}>Не сейчас</a></p></form>`}
    </section></div>`;
}

// ═════ Вход через Telegram ═════
// Три дороги: кнопка на экране входа (код → бот → возврат), одноразовая ссылка из бота (#tgl=…) и мини-приложение внутри Telegram
// (Telegram сам кладёт подписанные данные в адрес: #tgWebAppData=…). Во всех случаях сервер отвечает одним из трёх: «вошли», «ждём»,
// «нужно согласие и username» — поэтому экран один.
const TGJOB = 'nudist.tgjob';
const tgJob = j => { S.tgEnter = j; try { j && j.code ? sessionStorage.setItem(TGJOB, JSON.stringify({ code: j.code, url: j.url, at: j.at })) : sessionStorage.removeItem(TGJOB); } catch (e) { /* без памяти вкладки */ } bump(); };
const tgSignal = () => { for (const ev of ['web_app_ready', 'web_app_expand']) { try { const m = JSON.stringify({ eventType: ev, eventData: '' }); if (window.TelegramWebviewProxy) window.TelegramWebviewProxy.postEvent(ev, ''); else if (window.external && 'notify' in window.external) window.external.notify(m); else if (window.parent !== window) window.parent.postMessage(m, 'https://web.telegram.org'); } catch (e) { /* не в Telegram */ } } };      /* просим Telegram развернуть окно во всю высоту */
(() => {
  const h = location.hash.slice(1), init = h.includes('tgWebAppData=') ? new URLSearchParams(h).get('tgWebAppData') : null, one = (/^tgl=([\w-]{20,60})$/.exec(h) || [])[1];
  if (init || one) history.replaceState(history.state, '', location.pathname + location.search);
  if (init) tgSignal();
  if (local.get('token')) return;      /* уже вошли на этом устройстве — ничего не трогаем */
  if (init) S.tgEnter = { path: 'tg/app', body: { initData: init } };
  else if (one) S.tgEnter = { path: 'tg/link', body: { token: one } };
  else { try { const j = JSON.parse(sessionStorage.getItem(TGJOB) || 'null'); if (j && Date.now() - j.at < 9 * 60e3) S.tgEnter = { path: 'tg/poll', body: { code: j.code }, ...j }; } catch (e) { /* нечего продолжать */ } }      /* вкладку выгрузило, пока человек был в Telegram, — продолжаем ждать */
})();
function TgEnter() {
  const job = S.tgEnter, [st, setSt] = useState({ phase: job.code ? 'wait' : 'load' }), [f, setF] = useState({ username: '', name: '', totp: '' }), [agree, setAgree] = useState(false), [busy, setBusy] = useState(false), [policy, setPolicy] = useState(false), alive = useRef(true), timer = useRef(0);
  const leave = () => tgJob(null);
  const go = async (extra, quiet) => {
    if (!quiet) setBusy(true);
    try {
      const r = await http(job.path, { ...job.body, ...extra, ref: pendingRef() || undefined }); if (!alive.current) return;
      if (r.token) { clearRef(); S.adding = false; tgJob(null); login(r.token); return; }
      if (r.wait) { setSt(s => (s.phase === 'wait' ? s : { phase: 'wait' })); timer.current = setTimeout(() => go({}, true), 2000); }
      else if (r.need === 'agree') { setF(x => ({ ...x, username: x.username || r.username || '', name: x.name || r.name || '' })); setSt({ phase: 'agree', tg: r.tg }); }
      else if (r.need === 'totp') setSt({ phase: 'totp' });
    } catch (e) { if (alive.current) setSt(s => (s.phase === 'agree' || s.phase === 'totp' ? { ...s, err: e.message } : { phase: 'fail', err: e.message })); }
    if (alive.current && !quiet) setBusy(false);
  };
  useEffect(() => { go({}, true); return () => { alive.current = false; clearTimeout(timer.current); }; }, []);
  const submit = e => { e.preventDefault(); if (st.phase === 'agree') { if (!agree) return setSt(s => ({ ...s, err: 'Чтобы создать аккаунт, подтвердите возраст 18+ и примите политику конфиденциальности' })); setSt(s => ({ ...s, err: '' })); go({ agree: true, adult: true, username: f.username.trim(), name: f.name.trim() }); } else go({ totp: f.totp.trim() }); };
  return html`<div class="auth">
    <section class="auth-brand"><div class="auth-logo"><${Logo} s=${132} /></div><h1 class="wordmark">НУДИСТ</h1><p class="slogan">Из Telegram — в два касания.</p></section>
    <section class="auth-form">
      ${st.phase === 'load' ? html`<div class="card tg-card"><h2>Входим через Telegram…</h2><${Spinner} /></div>`
      : st.phase === 'fail' ? html`<div class="card tg-card"><h2>Не получилось</h2><p class="err" role="alert">${st.err}</p><button type="button" class="btn big" onClick=${leave}>На экран входа</button></div>`
      : st.phase === 'wait' ? html`<div class="card tg-card"><h2>Вход через Telegram</h2>
          <ol class="tg-steps"><li>Откройте бота и нажмите <b>Start</b> («Запустить»).</li><li>Вернитесь сюда — вход выполнится сам.</li></ol>
          <a class="btn big tg-btn" href=${job.url} target="_blank" rel="noopener"><${Icon} n="send" s=${18} /> Открыть Telegram</a>
          <p class="hint tg-wait"><${Spinner} /> Ждём, пока вы нажмёте Start…</p>
          <p class="auth-alt"><a onClick=${leave}>Отмена</a></p></div>`
      : html`<form class="card tg-card" onSubmit=${submit}>
          ${st.phase === 'agree' ? html`<h2>Почти готово</h2>
            <p class="hint">Telegram подтвердил, что это вы${st.tg ? ` (@${st.tg})` : ''}. Выберите имя в «Нудисте». Пароль придумывать не нужно: входить будете через Telegram.</p>
            <label class="fld"><span>Как вас зовут</span><input value=${f.name} onInput=${e => setF({ ...f, name: e.target.value })} maxlength="64" autocomplete="name" /></label>
            <label class="fld"><span>Username</span><input value=${f.username} onInput=${e => setF({ ...f, username: e.target.value })} placeholder="latinica_bez_probelov" autocomplete="username" required /></label>
            <label class="agree"><input type="checkbox" checked=${agree} onChange=${e => setAgree(e.target.checked)} /><span>Мне есть 18 лет. Я принимаю <a role="button" tabindex="0" onClick=${e => { e.preventDefault(); setPolicy(true); }}>политику конфиденциальности</a> и <a href="/offer#content" target="_blank" rel="noopener">правила сообщества</a></span></label>`
          : html`<h2>Двухфакторная защита</h2><label class="fld"><span>Код из приложения-аутентификатора</span><input value=${f.totp} onInput=${e => setF({ ...f, totp: e.target.value })} inputmode="numeric" placeholder="6 цифр или код восстановления" required autofocus /></label>`}
          ${st.err && html`<p class="err" role="alert">${st.err}</p>`}
          <button class="btn big" disabled=${busy}>${busy ? 'Секунду…' : st.phase === 'agree' ? 'Создать аккаунт' : 'Войти'}</button>
          <p class="auth-alt"><a onClick=${leave}>Отмена</a></p></form>`}
    </section>${policy && html`<${PolicyView} onClose=${() => setPolicy(false)} />`}</div>`;
}

// ═════ Вход ═════
const SLOGANS = ['Мессенджер, которому нечего скрывать.', 'Скрывать нечего. Но шифруем на совесть.', 'Голая правда и немного стикеров.', 'Одежда — по желанию. Двухфакторка — обязательно.'];
function Auth() {
  const ref = pendingRef(); const [mode, setMode] = useState(ref ? 'register' : 'login');
  const [f, setF] = useState({ username: '', password: '', name: '', totp: '', rec: '', setup: '' });
  const [cfg, setCfg] = useState(null);      /* что разрешает сервер: вход по номеру (только демо), первый запуск с кодом установки */
  useEffect(() => { fetch('/api/config').then(r => r.json()).then(setCfg).catch(() => {}); }, []);
  /* Вход через Telegram: ссылку на бота готовим заранее, чтобы кнопка открывала Telegram с первого касания (браузеры не дают открыть окно после ожидания ответа). */
  const [tg, setTg] = useState(null);
  useEffect(() => { if (cfg && cfg.tg) http('tg/start').then(r => setTg({ ...r, at: Date.now() })).catch(() => setTg(null)); }, [cfg && cfg.tg]);
  const tgGo = e => {
    if (tg && Date.now() - tg.at < 8 * 60e3) return setTimeout(() => tgJob({ path: 'tg/poll', body: { code: tg.code }, code: tg.code, url: tg.url, at: tg.at }), 50);      /* ссылка свежая: Telegram открывается сам, а здесь — экран ожидания */
    e.preventDefault(); http('tg/start').then(r => tgJob({ path: 'tg/poll', body: { code: r.code }, code: r.code, url: r.url, at: Date.now() })).catch(x => setErr(x.message));
  };
  const [step, setStep] = useState(null); // totp
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [agree, setAgree] = useState(false), [policy, setPolicy] = useState(false);
  const [slogan] = useState(() => SLOGANS[Math.floor(Math.random() * SLOGANS.length)]);
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
  const go = async fn => { setErr(''); setBusy(true); try { await fn(); } catch (e) { setErr(e.message); } setBusy(false); };
  const done = r => { if (r.token) { S.adding = false; login(r.token); return true; } return false; };
  const submit = e => {
    e.preventDefault();
    go(async () => {
      if (mode === 'register') { if (!agree) throw new Error('Чтобы зарегистрироваться, подтвердите возраст 18+ и примите политику конфиденциальности'); const r = await http('register', { username: f.username, password: f.password, name: f.name, agree: true, adult: true, setup: f.setup || undefined, ref: pendingRef() || undefined, utm: pendingUtm() }); if (r.token) local.set('just.reg', '1'); if (done(r)) { clearRef(); clearUtm(); } }
      else if (mode === 'login') { const r = await http('login', { username: f.username, password: f.password, code: f.totp || undefined }); if (!done(r) && r.need === 'totp') setStep('totp'); }
      else if (mode === 'recover') done(await http('recover', { username: f.username, code: f.rec, password: f.password }));
    });
  };
  const sw = m => { setMode(m); setStep(null); setErr(''); };
  const acc = accounts().filter(a => a.name);
  return html`<div class="auth">
    <section class="auth-brand">
      <div class="auth-logo"><${Logo} s=${132} /></div>
      <h1 class="wordmark">НУДИСТ</h1>
      <p class="slogan">${slogan}</p>
      <ul class="auth-points"><li><${Icon} n="message-circle" s=${18} /> Чаты, группы и каналы — как в Telegram</li><li><${Icon} n="headphones" s=${18} /> Группы с комнатами, ролями и голосовыми</li><li><${Icon} n="leaf" s=${18} /> Спойлеры под фиговым листком, мемы и кнопка «Прикрыться»</li></ul>
    </section>
    <section class="auth-form">
      <form class="card" onSubmit=${submit}>
        <div class="tabs auth-tabs"><button type="button" class=${cx((mode === 'login' || mode === 'register' || mode === 'recover') && 'on')} onClick=${() => sw('login')}>Username</button><button type="button" class=${cx(mode === 'qr' && 'on')} onClick=${() => sw('qr')}>QR-код</button></div>
        ${ref && html`<div class="ref-note"><${Icon} n="gift" s=${18} /><span>Вас зовёт <b>@${ref}</b>. Зарегистрируйтесь — и вы сразу окажетесь у него в контактах, а обоим дадут по 100<${Icon} n="leaf" s=${12} cls="tx-leaf" />.</span></div>`}
        ${mode === 'qr' ? html`<${QrLogin} onToken=${t => done({ token: t })} />` : html`
          <h2>${mode === 'register' ? 'Регистрация' : mode === 'recover' ? 'Восстановление доступа' : 'С возвращением'}</h2>
          ${(mode === 'login' || mode === 'register' || mode === 'recover') && html`
            ${mode === 'register' && html`<label class="fld"><span>Как вас зовут</span><input value=${f.name} onInput=${set('name')} placeholder="Имя" maxlength="64" autocomplete="name" /></label>`}
            <label class="fld"><span>Username</span><input value=${f.username} onInput=${set('username')} placeholder="latinica_bez_probelov" autocomplete="username" required autofocus /></label>
            ${mode === 'recover' && html`<label class="fld"><span>Код восстановления</span><input value=${f.rec} onInput=${set('rec')} placeholder="10 символов из списка кодов" required /></label>`}
            <label class="fld"><span>${mode === 'recover' ? 'Новый пароль' : 'Пароль'}</span><input type="password" value=${f.password} onInput=${set('password')} placeholder="минимум 6 символов" autocomplete=${mode === 'login' ? 'current-password' : 'new-password'} required minlength="6" /></label>
            ${mode === 'register' && cfg && cfg.setup && html`<label class="fld"><span>Код установки</span><input value=${f.setup} onInput=${set('setup')} placeholder="из журнала сервера или файла setup-code.txt" autocomplete="off" required /></label>`}
            ${step === 'totp' && html`<label class="fld"><span>Код двухфакторной защиты</span><input value=${f.totp} onInput=${set('totp')} inputmode="numeric" placeholder="6 цифр или код восстановления" autofocus required /></label>`}`}
          ${mode === 'register' && html`<label class="agree"><input type="checkbox" checked=${agree} onChange=${e => { setAgree(e.target.checked); if (e.target.checked) setErr(''); }} /><span>Мне есть 18 лет. Я принимаю <a role="button" tabindex="0" onClick=${e => { e.preventDefault(); setPolicy(true); }} onKeyDown=${e => { if (e.key === 'Enter') { e.preventDefault(); setPolicy(true); } }}>политику конфиденциальности</a> и <a href="/offer#content" target="_blank" rel="noopener">правила сообщества</a></span></label>`}
          ${err && html`<p class="err" role="alert">${err}</p>`}
          <button class="btn big" disabled=${busy}>${busy ? 'Секунду…' : mode === 'register' ? 'Раздеться и войти' : mode === 'recover' ? 'Сменить пароль и войти' : 'Войти'}</button>
          ${cfg && cfg.tg && (mode === 'login' || mode === 'register') && html`<a class="btn big ghost tg-btn" href=${tg ? tg.url : 'https://t.me/' + cfg.tg} target="_blank" rel="noopener" onClick=${tgGo}><${Icon} n="send" s=${18} /> ${mode === 'register' ? 'Через Telegram — без пароля' : 'Войти через Telegram'}</a>`}
          ${mode === 'login' && html`<p class="auth-alt">Впервые здесь? <a onClick=${() => sw('register')}>Создать аккаунт</a> · <a onClick=${() => sw('recover')}>Забыли пароль?</a></p>`}
          ${(mode === 'login' || mode === 'register') && html`<p class="auth-alt"><a class="apk-dl" href="/nudist.apk" download="nudist.apk"><${Icon} n="download" s=${15} /> Скачать приложение для Android</a></p>`}
          ${mode === 'register' && html`<p class="auth-alt">Уже есть аккаунт? <a onClick=${() => sw('login')}>Войти</a></p><p class="hint">${cfg && cfg.setup ? 'Сервер новый: первым регистрируется владелец, он же станет администратором. Остальные смогут зарегистрироваться после него.' : 'Номер и почта не нужны. 500 🍃 приветственный бонус — уже на вашем счету.'}</p>`}
          ${mode === 'recover' && html`<p class="auth-alt"><a onClick=${() => sw('login')}>Вспомнил пароль</a></p><p class="hint">Код восстановления — один из тех, что вы сохранили в «Настройки → Аккаунт». <b>Нет кода?</b> Напишите администратору: он пришлёт одноразовую ссылку для сброса. <a href="/contacts" target="_blank" rel="noopener">Как связаться</a>. Сам пароль не знаем даже мы.</p>`}`}
        <p class="auth-legal"><a href="/pay" target="_blank" rel="noopener">Цены и оплата</a> · <a href="/offer" target="_blank" rel="noopener">Оферта</a> · <a href="/contacts" target="_blank" rel="noopener">Контакты и реквизиты</a></p>
        ${S.adding && acc.length > 0 && html`<p class="auth-alt"><a onClick=${() => { S.adding = false; login(acc[0].token); }}>← Вернуться в аккаунт ${acc[0].name}</a></p>`}
      </form>
    </section>${policy && html`<${PolicyView} onClose=${() => setPolicy(false)} />`}</div>`;
}
function QrLogin({ onToken }) {
  const [q, setQ] = useState(null); const [n, setN] = useState(0);
  useEffect(() => {
    let live = true, timer;
    http('qr/new').then(r => { if (!live) return; setQ(r); const poll = async () => { try { const p = await http('qr/poll', { id: r.id, secret: r.secret }); if (!live) return; if (p.token) return onToken(p.token); if (p.expired) return setN(x => x + 1); } catch (e) { /* повтор */ } timer = setTimeout(poll, 1500); }; poll(); }).catch(e => toast(e.message, 'err'));
    return () => { live = false; clearTimeout(timer); };
  }, [n]);
  const link = q ? location.origin + '/#qr=' + q.id : '';
  return html`<div class="qr-login"><h2>Вход по QR-коду</h2>
    <div class="qr-box">${q ? html`<${QR} text=${link} size=${196} />` : html`<${Spinner} />`}</div>
    <ol><li>Откройте «Нудист» на устройстве, где вы уже вошли</li><li>Настройки → Устройства → <b>Подключить устройство</b></li><li>Наведите камеру на код или вставьте код вручную</li></ol>
    ${q && html`<p class="hint">Код для ручного ввода: <code class="mono">${q.id}</code></p>`}</div>`;
}

// ═════ Запуск ═════
// До входа грузим только форму: каркас (чаты, хаб, звонки, настройки) приезжает отдельным файлом,
// когда человек вошёл. Так экран входа появляется на медленном интернете за секунды, а не за 13.
let shellP = null;
const loadShell = () => (shellP || (shellP = import('./shell.js')));

// Вошёл (или уже был вход) — показываем приложение. Пока shell.js едет, человек видит ту же заставку.
function Mounted() {
  const [, force] = useState(0);
  useEffect(() => { let live = true; loadShell().then(m => { if (live) m.mountApp(); }).catch(e => { console.error('shell', e); toast('Не удалось загрузить приложение. Обновите страницу.', 'err'); }); return () => { live = false; }; }, []);
  return html`<div class="splash"><${Logo} s=${88} /><p>Снимаем лишнее…</p></div><${Toasts} />`;
}

function Toasts() { return html`<div class="toasts" aria-live="polite">${S.toasts.map(t => html`<div key=${t.id} class=${cx('toast', t.kind)}>${t.text}</div>`)}</div>`; }

// QR-код рисует panels.js (26 КБ). Он нужен только на вкладке «QR-код» — грузим в момент открытия.
function QR(props) {
  const [M, setM] = useState(null);
  useEffect(() => { import('./panels.js').then(m => setM(() => m.QR)).catch(() => {}); }, []);
  return M ? html`<${M} ...${props} />` : html`<${Spinner} />`;
}

export const navH = () => (window.NudistApp && window.NudistApp.nav ? Number(document.documentElement.style.getPropertyValue('--nav-h')) || 56 : 0);

function Root() {
  useStore();
  if (S.reset) return html`<${ResetScreen} /><${Toasts} />`;
  if (S.tgEnter && !S.token) return html`<${TgEnter} /><${Toasts} />`;
  if (!S.token) return html`<${Auth} /><${Toasts} />`;
  if (S.ready && S.me && S.me.policyNeed && S.me.policy !== S.me.policyNeed) return html`<${PolicyGate} /><${Toasts} />`;
  return html`<${Mounted} />`;
}

applyTheme();
render(html`<${Root} />`, document.getElementById('app'));
if (window.__boot) window.__boot.ok();
boot();
