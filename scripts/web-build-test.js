// Проверка отпечатка интерфейса (scripts/web-build.js).
// Три случая, которых не было раньше и из-за которых люди видели старый интерфейс:
//   1) правка той же длины (было «10 px», стало «12 px» — размер тот же) — отпечаток обязан измениться;
//   2) правка в середине большого файла — тоже;
//   3) отпечаток не зависит от времени правки файлов: свежий клон репозитория даёт тот же результат.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { buildDoc, filePrint, listFiles } = require('./web-build.js');

const PUBLIC = path.join(__dirname, '..', 'public');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-'));
let fails = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? '  ✓' : '  ✗'} ${name}${!cond && extra ? ' — ' + extra : ''}`); if (!cond) fails++; };

// копия интерфейса, чтобы портить её, а не рабочую
const copy = dst => { fs.cpSync(PUBLIC, dst, { recursive: true }); return dst; };

console.log('отпечаток интерфейса');
const base = buildDoc(PUBLIC);
ok('двенадцать символов', /^[0-9a-f]{12}$/.test(base.build), base.build);
ok('файлы интерфейса найдены', base.files.length > 50, String(base.files.length));

// 1. правка той же длины
{
  const dir = copy(path.join(tmp, 'same-length'));
  const f = path.join(dir, 'css', 'all.css');
  const src = fs.readFileSync(f, 'utf8');
  // «10px» → «12px»: длина та же, размер файла тот же
  const m = src.match(/\b(\d)px\b/);
  const bad = src.replace(m[0], m[0].replace(/\d/, d => String((+d + 2) % 10)));
  fs.writeFileSync(f, bad);
  const same = fs.statSync(f).size === Buffer.byteLength(src);
  const got = buildDoc(dir).build;
  ok('правка той же длины меняет отпечаток', same && got !== base.build, same ? `отпечаток не изменился: ${got}` : 'файл не той же длины — тест не сработал');
}

// 2. правка в середине большого файла
{
  const dir = copy(path.join(tmp, 'middle'));
  const f = path.join(dir, 'js', 'shared-bundle.js');
  const buf = fs.readFileSync(f);
  const pos = Math.floor(buf.length / 2);
  buf[pos] = buf[pos] === 0x2f ? 0x2e : 0x2f;                   // '/' ↔ '.'
  fs.writeFileSync(f, buf);
  ok('правка в середине меняет отпечаток', buildDoc(dir).build !== base.build);
}

// 3. время правки не влияет
{
  const dir = copy(path.join(tmp, 'mtime'));
  for (const rel of listFiles(dir)) { const f = path.join(dir, rel); const t = new Date(2001, 1, 1); fs.utimesSync(f, t, t); }
  ok('смена времени правки не меняет отпечаток', buildDoc(dir).build === base.build);
}

// 4. один и тот же файл в разных местах даёт одинаковый отпечаток
{
  const a = path.join(tmp, 'a.txt'), b = path.join(tmp, 'b.txt');
  const text = crypto.randomBytes(9000).toString('hex');
  fs.writeFileSync(a, text); fs.writeFileSync(b, text);
  ok('одинаковое содержимое — одинаковый отпечаток', filePrint(a) === filePrint(b));
  fs.writeFileSync(b, text.slice(0, 4000) + 'X' + text.slice(4001));   // правка в середине, длина та же
  ok('правка в середине ловится и для больших файлов', filePrint(a) !== filePrint(b));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `провалено: ${fails}` : 'отпечаток в порядке');
process.exit(fails ? 1 : 0);
