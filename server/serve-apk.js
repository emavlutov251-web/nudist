// ───── раздача выпусков APK
// Телефон скачивает текущий выпуск по постоянному адресу /nudist.apk (его знает версия 5.0 и раньше),
// новый код и бот — по /releases/current/nudist.apk. Оба адреса отдают один и тот же файл из каталога
// выпусков (server/release.js), поэтому «выложить обновление» = положить файл в releases/<код>/, а не
// закоммитить мегабайт в git.
//
// Что важно в ответе:
//   • content-length обязателен: телефон считает по нему процент и обрывает загрузку, если байт меньше
//     (MainActivity → fetchUpdate). Без него обновление «качалось» бы бесконечно;
//   • Accept-Ranges: докачка после обрыва мобильного интернета;
//   • ETag по размеру и времени файла — повторный запрос не тянет мегабайт заново (304).
const fs = require('fs');
const path = require('path');
const Release = require('./release');

const MIME_APK = 'application/vnd.android.package-archive';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mb = n => (n / 1048576).toFixed(1).replace('.', ',') + ' МБ';
const day = t => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

/** Страница «все выпуски»: что скачивать сейчас и что было раньше. Без скриптов и внешних стилей. */
function page(cur, all, sig) {
  const row = (r, now) => `<li><a href="/releases/${r.code}/nudist.apk" download="nudist.apk">${esc(r.name || 'выпуск')} (код ${r.code})</a>
    <span class="m">${mb(r.bytes)} · ${day(r.at)}${now ? ' · <b>сейчас раздаётся</b>' : ''}</span></li>`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Выпуски «Нудиста»</title><style>
body{margin:0;padding:28px 20px;background:#0f1512;color:#e6efe9;font:16px/1.55 -apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:640px;margin:0 auto}h1{font-size:26px;margin:0 0 6px}h1 span{color:#8fd6a8}
p.lead{color:#9fb3a8;margin:0 0 22px}
a.btn{display:block;text-align:center;background:#8fd6a8;color:#0f1512;text-decoration:none;font-weight:700;padding:15px 18px;border-radius:14px;margin:0 0 10px}
ul{list-style:none;padding:0;margin:22px 0 0}li{padding:11px 0;border-bottom:1px solid #22302a}
li a{color:#e6efe9;text-decoration:none;font-weight:600}li a:hover{color:#8fd6a8}
.m{display:block;color:#7e948a;font-size:14px}
.sig{margin-top:26px;padding:12px 14px;background:#141d18;border-radius:12px;color:#7e948a;font-size:13px;word-break:break-all}
small{color:#7e948a}
</style></head><body><main>
<h1>Выпуски <span>«Нудиста»</span></h1>
<p class="lead">Все сборки приложения. Скачивать нужно верхнюю — она же по адресу /releases/current/nudist.apk, он не меняется.</p>
${cur ? `<a class="btn" href="/releases/current/nudist.apk" download="nudist.apk">Скачать ${esc(cur.name || 'приложение')} · ${mb(cur.bytes)}</a>` : '<p>Выпусков пока нет.</p>'}
<ul>${all.map((r, i) => row(r, i === 0)).join('')}</ul>
${sig ? `<div class="sig">Отпечаток подписи: ${esc(sig)}<br><small>Если у новой сборки он другой — подпись сменили, и обновиться поверх старой не получится.</small></div>` : ''}
<p><small><a href="/start" style="color:#8fd6a8">Как установить и почему Android предупреждает</a></small></p>
</main></body></html>`;
}

const NAME = 'nudist.apk';

function statOf(file) { try { return fs.statSync(file); } catch (e) { return null; } }

/** Ответ 200/206/304 с файлом. Возвращает true, если ответ отправлен. */
function sendFile(req, res, file, extra) {
  const st = statOf(file);
  if (!st || !st.isFile()) return false;
  const etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
  const h = {
    'content-type': MIME_APK,
    'content-disposition': 'attachment; filename="' + NAME + '"',
    'cache-control': 'no-cache',
    'accept-ranges': 'bytes',
    etag,
    'x-content-type-options': 'nosniff',
    ...(extra || {}),
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); res.end(); return true; }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (range && (range[1] || range[2])) {
    let from = range[1] ? Number(range[1]) : -1, to = range[2] ? Number(range[2]) : st.size - 1;
    if (from < 0) { from = Math.max(0, st.size - to); to = st.size - 1; }      // «последние N байт»
    if (!(from >= 0 && to >= from && from < st.size)) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(), true; }
    to = Math.min(to, st.size - 1);
    res.writeHead(206, { ...h, 'content-range': `bytes ${from}-${to}/${st.size}`, 'content-length': to - from + 1 });
    if (req.method === 'HEAD') return res.end(), true;
    return fs.createReadStream(file, { start: from, end: to }).pipe(res), true;
  }
  h['content-length'] = st.size;
  res.writeHead(200, h);
  if (req.method === 'HEAD') return res.end(), true;
  return fs.createReadStream(file).pipe(res), true;
}

/**
 * Обработчик адресов выпусков. Возвращает true, если запрос его.
 *   /nudist.apk                    текущий выпуск (совместимость со старыми сборками)
 *   /releases/current/nudist.apk   текущий выпуск (постоянный адрес для бота и RuStore)
 *   /releases/<код>/nudist.apk     конкретный выпуск — старые ссылки не ломаются
 *   /releases                      список выпусков и адрес текущего
 */
function handle(req, res, root, json, p) {
  if (p === '/nudist.apk') {
    const f = Release.file(root);
    if (f && sendFile(req, res, f)) return true;
    json(res, 404, { error: 'выпуск не выложен', hint: 'положите APK в releases/<код>/ и укажите номер в releases/current' });
    return true;
  }
  if (p === '/releases' || p === '/releases/') {
    const cur = Release.info(root), all = Release.list(root);
    // Человеку в браузере — страница со списком, боту и скрипту — JSON. Различаем по Accept: так один
    // адрес годится и для ссылки на сайте, и для Telegram-бота, который присылает актуальный файл.
    if (/text\/html/.test(String(req.headers.accept || ''))) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' }); return res.end(page(cur, all, Release.signature(root))), true; }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(JSON.stringify({
      ok: true,
      current: cur ? { code: cur.code, name: cur.name, bytes: cur.bytes, url: '/releases/current/nudist.apk', sig: Release.signature(root) } : null,
      releases: all.map(r => ({ code: r.code, name: r.name, bytes: r.bytes, url: `/releases/${r.code}/nudist.apk`, at: new Date(r.at).toISOString() })),
    }));
    return true;
  }
  const m = /^\/releases\/(current|\d{1,9})\/nudist\.apk$/.exec(p);
  if (m) {
    const file = m[1] === 'current'
      ? Release.file(root)
      : (dir => { const f = path.join(dir, m[1], NAME); const st = statOf(f); return st && st.isFile() ? f : null; })(Release.releaseDir(root));
    if (file && sendFile(req, res, file)) return true;
    json(res, 404, { error: 'нет такого выпуска' });
    return true;
  }
  return false;
}

module.exports = { handle, sendFile };
