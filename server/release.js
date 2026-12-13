// ───── выпуски приложения (APK) вне репозитория
// Раньше каждый APK лежал в git: public/nudist.apk и android/nudist-android.apk. Две копии одного файла,
// ~1 МБ каждая, и они остаются в истории навсегда — репозиторий распухает с каждым выпуском, а git clone
// на сервере и в Actions тянет мегабайты, которые ему не нужны.
//
// Теперь так: выпуски лежат на сервере в каталоге RELEASE_DIR (по умолчанию data/releases на боевом,
// releases/ в репозитории для локального запуска — оба вне git).
//   releases/<код>/nudist.apk    сам файл
//   releases/<код>/apk.json      то же, что public/apk.json: название, размер, список изменений
//   releases/<код>/sig.txt       отпечаток сертификата подписи (чтобы видеть: подпись не сменилась)
//   releases/current             номер текущего выпуска
//
// Текущий выпуск отдаётся по адресам, которые уже знают телефон и бот: /nudist.apk и /api/version.
// А /releases и /releases/<код>/nudist.apk — постоянные адреса: их можно вставить в RuStore, в бота
// и в старую сборку, которая умеет ходить только по одному адресу, и они не меняются от выпуска к выпуску.
const fs = require('fs');
const path = require('path');

let cache = { dir: '', at: 0, info: null };

/** Каталог выпусков. RELEASE_DIR — на сервере; иначе releases/ рядом с репозиторием. */
function releaseDir(root) {
  const dir = process.env.RELEASE_DIR || path.join(root || path.join(__dirname, '..'), 'releases');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* нет прав — увидим при чтении */ }
  return dir;
}

/** Текущий выпуск по метке releases/current: { dir, code }. Без метки — null. */
function current(root) {
  const dir = releaseDir(root);
  let code = '';
  try { code = fs.readFileSync(path.join(dir, 'current'), 'utf8').trim(); } catch (e) { return null; }
  if (!/^\d+$/.test(code) || !fs.existsSync(path.join(dir, code, 'nudist.apk'))) return null;
  return { dir: path.join(dir, code), code: Number(code) };
}

/** Сведения о текущем выпуске: { code, name, size, news } или null. Кеш на 5 секунд — как у отпечатка. */
function info(root) {
  if (cache.info && Date.now() - cache.at < 5000) return cache.info;
  const cur = current(root);
  let out = null;
  if (cur) {
    let j = {};
    try { j = JSON.parse(fs.readFileSync(path.join(cur.dir, 'apk.json'), 'utf8')); } catch (e) { /* без описания — не беда */ }
    let bytes = 0;
    try { bytes = fs.statSync(path.join(cur.dir, 'nudist.apk')).size; } catch (e) { bytes = 0; }
    out = {
      code: Number(j.code) || cur.code,
      name: String(j.name || ''),
      size: String(j.size || (bytes ? (bytes / 1048576).toFixed(1).replace('.', ',') + ' МБ' : '')),
      news: Array.isArray(j.news) ? j.news.slice(0, 8).map(String) : [],
      bytes, dir: cur.dir,
    };
  }
  cache = { dir: releaseDir(root), at: Date.now(), info: out };
  return out;
}

/** Путь к текущему APK или null. */
function file(root) {
  const i = info(root);
  if (!i) return null;
  const f = path.join(i.dir, 'nudist.apk');
  try { return fs.statSync(f).isFile() ? f : null; } catch (e) { return null; }
}

/** Список выпусков по убыванию номера: [{ code, name, size, bytes, at }] */
function list(root) {
  const dir = releaseDir(root);
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    const f = path.join(dir, n, 'nudist.apk');
    let st = null;
    try { st = fs.statSync(f); } catch (e) { continue; }
    if (!st.isFile()) continue;
    let j = {};
    try { j = JSON.parse(fs.readFileSync(path.join(dir, n, 'apk.json'), 'utf8')); } catch (e) { /* бывает */ }
    out.push({ code: Number(n), name: String(j.name || ''), bytes: st.size, at: st.mtimeMs, news: Array.isArray(j.news) ? j.news : [] });
  }
  return out.sort((a, b) => b.code - a.code);
}

/** Отпечаток подписи текущего выпуска (sig.txt), если записан при выпуске. */
function signature(root) {
  const cur = current(root);
  if (!cur) return '';
  try { return fs.readFileSync(path.join(cur.dir, 'sig.txt'), 'utf8').trim(); } catch (e) { return ''; }
}

module.exports = { releaseDir, current, info, file, list, signature };
