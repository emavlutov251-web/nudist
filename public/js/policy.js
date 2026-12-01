// Экран согласия с политикой конфиденциальности — общий для формы входа (app.js) и каркаса (shell.js).
//
// Раньше он лежал в app.js, и shell.js импортировал его прямо оттуда. Но app.js — точка входа:
// при импорте он делал render(Root) и boot(), то есть поднимал ВТОРОЙ экземпляр приложения в той же
// вкладке: два WebSocket, два init, два экрана поверх друг друга и «то листается, то нет».
// Здесь нет ни render, ни boot — только разметка, поэтому импортировать безопасно откуда угодно.
// Всё берём из общего слоя (shared.js). Раньше здесь стояли './lib.js' и './store.js', и это
// оказалось ловушкой: каркас, догружая policy.js, тянул за собой СЫРЫЕ копии lib и store — со своим
// состоянием S и своим соединением. В итоге на вкладку приходилось два «Нудиста»: два WebSocket,
// два «init», события дважды, и на телефоне это выглядело как «не листается». Общий слой — один.
// Всё из общего слоя. В собранной форме входа этот импорт превращается во внешний
// /js/shared-bundle.js — тот же файл, что грузит и каркас. В браузере модуль по одному URL
// существует в одном экземпляре, значит состояние S и соединение у формы входа и каркаса общие.
import { html, useState, useEffect, Icon, Logo, S, rpc, toast, logout } from './shared.js';

export function PolicyView({ onClose }) {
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
