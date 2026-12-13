// ───── отпечаток интерфейса: одна формула на сервер, сборку APK и проверки
// Им приложение решает, совпадает ли его встроенная копия с сервером. Считается по index.html И по всем
// файлам интерфейса (/api/web-list): правка в любом сценарии или стиле меняет отпечаток.
// Раньше считали только по index.html — и правки кода не доходили до тех, у кого приложение установлено:
// index.html не менялся, отпечаток совпадал, приложение продолжало показывать старую копию.
//
// Формула: sha256 по «sha256(index.html)» + «/путь» + «размер файла» в порядке списка, 12 символов.
// Размер, а не содержимое: телефону не нужно читать 78 файлов, достаточно того, что записано в APK.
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

/** Отпечаток по списку: { build, files } */
function buildDoc(publicDir) {
  const files = listFiles(publicDir), h = crypto.createHash('sha256');
  h.update(indexHash(publicDir));
  for (const rel of files) {
    let size = 0;
    try { size = fs.statSync(path.join(publicDir, rel)).size; } catch (e) { size = 0; }
    h.update(rel).update(String(size));
  }
  return { build: h.digest('hex').slice(0, 12), files };
}

module.exports = { listFiles, indexHash, buildDoc };
