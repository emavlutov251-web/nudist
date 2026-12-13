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

/** Каталог выпусков. RELEASE_DIR — на сервере; иначе <DATA_DIR>/releases, а без него — releases/ рядом с кодом.
 *
 * Почему не рядом с кодом по умолчанию: /opt/nudist принадлежит root (так его ставит установщик и
 * обновление — chown -R root:root), а служба работает от nudist. Скачать туда выпуск она не смогла бы,
 * и «сервер сам забирает APK» тихо не работало бы. Каталог данных у службы свой и доступен на запись. */
function releaseDir(root) {
  const base = root || path.join(__dirname, '..');
  const data = process.env.DATA_DIR || path.join(base, 'data');
  const dir = process.env.RELEASE_DIR || path.join(data, 'releases');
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

// ───── Выпуск из GitHub Releases (когда нет SSH-доступа к серверу)
//
// Беда, которую это лечит: сборка кладёт APK в GitHub Releases, а на сервер его везут по scp — нужен
// приватный ключ в секретах CI. Ключа может не быть (или он не тот), и тогда «выложили обновление»,
// а сайт отвечает «выпусков нет»: телефону скачивать нечего, и человек видит вечную загрузку.
//
// Поэтому сервер умеет забрать выпуск сам — по обычному https, без ключей и без доступа к серверу.
// Включается переменной APK_FROM_RELEASES=owner/repo (например emavlutov251-web/nudist). При старте,
// если каталог выпусков пуст (или в нём нет версии, которую обещает APK_FROM_RELEASES), сервер
// скачивает /releases/latest/download/nudist.apk и apk.json, проверяет размер и номер версии и только
// потом ставит метку current. Скачанное живёт в RELEASE_DIR и переживает перезапуск (rsync исключает data).
//
// Важно: ничего не затирается молча. Уже выложенный выпуск с тем же или большим номером остаётся.
const DEFAULT_REPO = 'emavlutov251-web/nudist';

function repoSlug() {
  const v = String(process.env.APK_FROM_RELEASES || '').trim();
  if (v === 'off' || v === '0') return '';          // выключено намеренно
  const m = /^[\w.-]+\/[\w.-]+$/.test(v) ? v : DEFAULT_REPO;
  return m;
}

/** Скачать текущий выпуск из GitHub Releases. Возвращает { code, bytes } или null. */
async function fetchFromReleases(root, log) {
  const repo = repoSlug();
  if (!repo) return null;
  const say = log || (() => {});
  const base = `https://github.com/${repo}/releases/latest/download`;
  const headers = { 'user-agent': 'NudistServer/1.0' };
  if (process.env.GITHUB_TOKEN) headers.authorization = 'Bearer ' + process.env.GITHUB_TOKEN;   // на случай лимита
  try {
    // 1) Описание — из него узнаём номер версии. Без номера скачивать нечего: телефон сравнивает числа.
    const rj = await fetch(base + '/apk.json', { headers, signal: AbortSignal.timeout(15000), redirect: 'follow' });
    if (!rj.ok) { say(`[apk] GitHub Releases: описания нет (${rj.status})`); return null; }
    const meta = await rj.json().catch(() => null);
    const code = Number(meta && meta.code) || 0;
    if (!code) { say('[apk] GitHub Releases: в apk.json нет кода версии'); return null; }

    const dir = releaseDir(root);
    const have = current(root);
    if (have && have.code >= code) return { code: have.code, bytes: 0, skipped: true };   // уже не хуже

    // 2) Сам файл — во временный каталог, чтобы оборванная загрузка не выглядела выпуском.
    const ra = await fetch(base + '/nudist.apk', { headers, signal: AbortSignal.timeout(120000), redirect: 'follow' });
    if (!ra.ok) { say(`[apk] GitHub Releases: файла нет (${ra.status})`); return null; }
    const buf = Buffer.from(await ra.arrayBuffer());
    if (buf.length < 200 * 1024) { say(`[apk] GitHub Releases: файл подозрительно мал (${buf.length} б)`); return null; }
    if (buf.slice(0, 2).toString('latin1') !== 'PK') { say('[apk] GitHub Releases: это не APK (не zip)'); return null; }

    // 3) Раскладка: <код>/nudist.apk + apk.json. Метку current ставим последней и атомарно.
    const dst = path.join(dir, String(code));
    fs.mkdirSync(dst, { recursive: true });
    const tmp = path.join(dst, 'nudist.apk.part');
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, path.join(dst, 'nudist.apk'));
    fs.writeFileSync(path.join(dst, 'apk.json'), JSON.stringify(meta, null, 2) + '\n');
    if (process.env.APK_EXPECT_SIG) fs.writeFileSync(path.join(dst, 'sig.txt'), process.env.APK_EXPECT_SIG.trim() + '\n');
    const cur = path.join(dir, 'current.tmp');
    fs.writeFileSync(cur, String(code) + '\n');
    fs.renameSync(cur, path.join(dir, 'current'));
    cache = { dir: '', at: 0, info: null };            // сведения перечитаются
    say(`[apk] выпуск ${code} забран из GitHub Releases (${(buf.length / 1048576).toFixed(2)} МБ)`);
    return { code, bytes: buf.length };
  } catch (e) {
    say('[apk] GitHub Releases недоступен: ' + e.message);
    return null;
  }
}

module.exports = { releaseDir, current, info, file, list, signature, fetchFromReleases, repoSlug };
