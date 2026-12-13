// ───── отпечаток интерфейса: одна формула на сервер, сборку APK и проверки
// Им приложение решает, совпадает ли его встроенная копия с сервером. Считается по index.html И по всем
// файлам интерфейса (/api/web-list): правка в любом сценарии или стиле меняет отпечаток.
// Раньше считали только по index.html — и правки кода не доходили до тех, у кого приложение установлено:
// index.html не менялся, отпечаток совпадал, приложение продолжало показывать старую копию.
//
// Формула: sha256 по «sha256(index.html)» + «/путь» + «содержимое файла» в порядке списка, 12 символов.
//
// ───── почему содержимое, а не размер и не время правки
// Раньше в формулу шёл размер файла (statSync().size). Это пропускает правку той же длины: заменили «10px»
// на «12px» или одно слово на другое такой же длины — размер тот же, отпечаток тот же, у людей остаётся
// старый интерфейс, а вы этого не видите. Проверка scripts/web-build-test.js ловит такой случай.
//
// Соблазн взять время правки (mtime) — понятный, но он ломает всё сильнее. Отпечаток считается в двух местах,
// и они должны совпасть до символа: APK собирается в GitHub Actions на свежем клоне, сервер считает у себя.
// Git время правки не хранит — при клоне все файлы получают время сборки, а rsync/deploy ставят своё.
// Проверено на этом репозитории: у одного и того же файла в клоне и в рабочей копии mtime расходился
// на 10 минут. С mtime сервер и APK не сошлись бы никогда, и приложение тянуло бы интерфейс заново
// на каждом запуске.
//
// Поэтому хешируем содержимое целиком — и это дешевле, чем кажется: весь интерфейс (78 файлов, 2,5 МБ)
// считается за 4 мс, а сервер кеширует результат на 5 секунд. Читать 2,5 МБ раз в 5 секунд при живом
// мессенджере — ничто, а гарантия полная: любая правка любого байта меняет отпечаток.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Что не входит в интерфейс: отдельные страницы, админка, служебные файлы и APK.
// Должно совпадать с WEB_SKIP в server/index.js.
const SKIP = /^\/(index\.html|admin\.html|ask\.html|start\.html|start-phone\.jpg|css\/admin\.css|js\/admin\.js|js\/ask\.js|js\/start\.js|js\/start-qr\.js|nudist\.apk|sw\.js|promo\/|miniapps\/)/;
const EXT = /\.(html|js|css|woff2|svg|png|webmanifest|json)$/;

/** Список файлов интерфейса — путями с ведущим слешем, в том же порядке, что отдаёт сервер. */
function listFiles(publicDir) {
  const out = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { walk(f); continue; }
      const rel = '/' + path.relative(publicDir, f).split(path.sep).join('/');
      if (/^\/index\.html$/.test(rel)) continue;      // главную страницу приложение держит внутри
      if (SKIP.test(rel) || rel === '/og.png') continue;
      if (EXT.test(rel)) out.push(rel);
    }
  };
  walk(publicDir);
  return out;
}

function indexHash(publicDir) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(publicDir, 'index.html'))).digest('hex'); } catch (e) { return ''; }
}

/** Отпечаток одного файла — sha256 его содержимого. Ошибка чтения не роняет сервер: файл считаем пустым. */
function filePrint(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch (e) { return '0'; }
}

/** Отпечаток по списку: { build, files } */
function buildDoc(publicDir) {
  const files = listFiles(publicDir), h = crypto.createHash('sha256');
  h.update(indexHash(publicDir));
  for (const rel of files) h.update(rel).update(filePrint(path.join(publicDir, rel)));
  return { build: h.digest('hex').slice(0, 12), files };
}

module.exports = { listFiles, indexHash, filePrint, buildDoc };
