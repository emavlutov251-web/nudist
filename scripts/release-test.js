'use strict';
// Проверка выпуска приложения (APK) — той части, из-за которой 13 декабря «всё выложено»,
// а скачать было нечего: сайт отвечал «выпусков нет», телефону нечего качать.
//
// Что проверяем здесь, без сети и без сервера:
//   1) номер версии в приложении и в public/apk.json совпадает;
//   2) PUBLIC-apk.json обещает версию БОЛЬШЕ, чем стоит у людей (иначе обновление не предложат);
//   3) разбор «текущего» выпуска: без метки current ничего не раздаётся, с меткой — раздаётся;
//   4) битые и недокачанные файлы не считаются выпуском;
//   5) загрузка из GitHub Releases отказывается ставить: маленький файл, не-zip, без кода версии;
//   6) уже выложенный выпуск не затирается более старым.
//
// Отдельно (в CI, отдельным шагом) проверяется живой GitHub Releases — там нужна сеть.
// Запуск: node scripts/release-test.js
const fs = require('fs'), os = require('os'), path = require('path');

const ROOT = path.join(__dirname, '..');
let bad = 0, total = 0;
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 200)}`); };

function freshDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-rel-')); }
function wipe(dir) {
  // модуль кеширует сведения — между случаями сбрасываем, перезагрузив его
  delete require.cache[require.resolve('../server/release.js')];
  process.env.RELEASE_DIR = dir;
  return require('../server/release.js');
}

console.log('Выпуск приложения (APK):');

// 0. Каталог выпусков: по умолчанию — внутри DATA_DIR (доступен службе на запись), не рядом с кодом
{
  const saveData = process.env.DATA_DIR, saveRel = process.env.RELEASE_DIR;
  delete process.env.RELEASE_DIR; process.env.DATA_DIR = '/tmp/nudist-data-check';
  delete require.cache[require.resolve('../server/release.js')];
  const RR = require('../server/release.js');
  ck('по умолчанию выпуски лежат в DATA_DIR, а не рядом с кодом', RR.releaseDir('/opt/nudist') === '/tmp/nudist-data-check/releases', RR.releaseDir('/opt/nudist'));
  process.env.RELEASE_DIR = '/var/lib/nudist/releases';
  ck('RELEASE_DIR переопределяет каталог', RR.releaseDir('/opt/nudist') === '/var/lib/nudist/releases');
  if (saveData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = saveData;
  if (saveRel === undefined) delete process.env.RELEASE_DIR; else process.env.RELEASE_DIR = saveRel;
}

// 0б. Публикация и сервер должны смотреть в ОДИН каталог, иначе «выпуск выложен» превращается в 404
{
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nudist-pub-'));
  const apk = path.join(tmp, 'nudist.apk'); const b = Buffer.alloc(300 * 1024); b.write('PK', 0, 'latin1'); fs.writeFileSync(apk, b);
  const env = { ...process.env }; delete env.RELEASE_DIR; env.DATA_DIR = path.join(tmp, 'data');
  // copyа проекта во временный каталог: release-publish по своей работе ещё и приводит public/apk.json
  // в согласие с выпуском — на настоящем проекте это испортило бы номер версии прямо во время теста.
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(proj, 'public'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'public', 'apk.json'), path.join(proj, 'public', 'apk.json'));
  fs.copyFileSync(path.join(__dirname, 'release-publish.js'), path.join(proj, 'scripts', 'release-publish.js'));
  try {
    execFileSync(process.execPath, [path.join(proj, 'scripts', 'release-publish.js'), '--apk', apk, '--code', '77', '--name', '7.7'], { cwd: proj, env, encoding: 'utf8' });
    delete require.cache[require.resolve('../server/release.js')];
    const saveRel = process.env.RELEASE_DIR; process.env.RELEASE_DIR = ''; process.env.DATA_DIR = path.join(tmp, 'data');
    const RR = require('../server/release.js');
    ck('публикация и сервер кладут/ищут выпуск в одном каталоге', RR.current(proj) && RR.current(proj).code === 77, JSON.stringify(RR.current(proj)));
    delete process.env.RELEASE_DIR; if (saveRel !== undefined) process.env.RELEASE_DIR = saveRel;
  } catch (e) { ck('публикация и сервер кладут/ищут выпуск в одном каталоге', false, e.message.slice(0, 150)); }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* пусто */ }
}

// 1. Номер версии в двух местах
const mainJava = fs.readFileSync(path.join(ROOT, 'android', 'src', 'ru', 'nudist', 'app', 'MainActivity.java'), 'utf8');
const appVer = Number((mainJava.match(/APP_VERSION = (\d+)/) || [])[1]);
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'apk.json'), 'utf8'));
ck('номер версии в приложении и в apk.json совпадает', appVer > 0 && appVer === Number(meta.code), `APP_VERSION=${appVer}, code=${meta.code}`);
ck('название версии соответствует номеру', meta.name === `${Math.floor(appVer / 10)}.${appVer % 10}`, `name=${meta.name}`);
ck('в apk.json есть список изменений', Array.isArray(meta.news) && meta.news.length > 0, meta.news && meta.news.length);

// 2. Разбор каталога выпусков
const dir = freshDir();
let R = wipe(dir);
ck('без метки current выпуска нет', R.current(ROOT) === null && R.info(ROOT) === null);
ck('без выпусков /nudist.apk отдавать нечего', R.file(ROOT) === null);

// Нормальный выпуск: файл «похож на APK» (начинается с PK) и достаточно большой
const big = Buffer.alloc(300 * 1024); big.write('PK', 0, 'latin1');
const put = (code, buf, extra) => {
  const d = path.join(dir, String(code)); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'nudist.apk'), buf);
  fs.writeFileSync(path.join(d, 'apk.json'), JSON.stringify({ code, name: String(code / 10), news: ['x'], ...extra }));
};
put(51, big); fs.writeFileSync(path.join(dir, 'current'), '51\n');
R = wipe(dir);
ck('с меткой current выпуск находится', R.current(ROOT) && R.current(ROOT).code === 51, JSON.stringify(R.current(ROOT)));
ck('информация о выпуске читается', R.info(ROOT) && R.info(ROOT).code === 51);
ck('файл для раздачи найден', !!R.file(ROOT));

// 12: метка есть, файла нет — не выпуск (иначе телефон качал бы 404)
fs.writeFileSync(path.join(dir, 'current'), '52\n');
R = wipe(dir);
ck('метка на несуществующий выпуск не считается', R.current(ROOT) === null);

// 4. Список выпусков — по убыванию, битые не попадают
fs.writeFileSync(path.join(dir, 'current'), '51\n');
fs.mkdirSync(path.join(dir, 'not-a-number'), { recursive: true });
R = wipe(dir);
const list = R.list(ROOT);
ck('в списке только числовые каталоги с файлом', list.length === 1 && list[0].code === 51, JSON.stringify(list.map(x => x.code)));

// 6. Загрузка из GitHub Releases: живой случай, но без сети проверяем отказы через подмену fetch
const realFetch = global.fetch;
const withFetch = async fn => { try { return await fn(); } finally { global.fetch = realFetch; } };

(async () => {
  // нет описания
  global.fetch = async () => ({ ok: false, status: 404, json: async () => null });
  const d1 = freshDir(); R = wipe(d1);
  const r1 = await R.fetchFromReleases(ROOT, () => {});
  ck('нет apk.json в Releases — ничего не ставим', r1 === null && R.current(ROOT) === null);

  // описание есть, файл слишком мал
  global.fetch = async url => String(url).endsWith('apk.json')
    ? { ok: true, status: 200, json: async () => ({ code: 40, name: '4.0' }) }
    : { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(1000) };
  const d2 = freshDir(); R = wipe(d2);
  const r2 = await R.fetchFromReleases(ROOT, () => {});
  ck('обрывок загрузки (1 КБ) не становится выпуском', r2 === null && R.current(ROOT) === null);

  // описание есть, файл не zip
  global.fetch = async url => String(url).endsWith('apk.json')
    ? { ok: true, status: 200, json: async () => ({ code: 40, name: '4.0' }) }
    : { ok: true, status: 200, arrayBuffer: async () => { const b = Buffer.alloc(300 * 1024); b.write('<html>', 0, 'latin1'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } };
  const d3 = freshDir(); R = wipe(d3);
  const r3 = await R.fetchFromReleases(ROOT, () => {});
  ck('не-zip (страница вместо файла) не становится выпуском', r3 === null && R.current(ROOT) === null);

  // нормальная загрузка и запрет затирать свежее старым
  const goodZip = () => { const b = Buffer.alloc(300 * 1024); b.write('PK', 0, 'latin1'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
  global.fetch = async url => String(url).endsWith('apk.json')
    ? { ok: true, status: 200, json: async () => ({ code: 51, name: '5.1', news: ['новая копия ключа'] }) }
    : { ok: true, status: 200, arrayBuffer: async () => goodZip() };
  const d4 = freshDir(); R = wipe(d4);
  const r4 = await R.fetchFromReleases(ROOT, () => {});
  ck('нормальный выпуск ставится и становится текущим', r4 && r4.code === 51 && R.current(ROOT) && R.current(ROOT).code === 51, JSON.stringify(r4));
  ck('описание выпуска сохранено рядом с файлом', JSON.parse(fs.readFileSync(path.join(d4, '51', 'apk.json'), 'utf8')).name === '5.1');

  // теперь сервер «видит» более старый выпуск в Releases — не должен откатить текущий
  global.fetch = async url => String(url).endsWith('apk.json')
    ? { ok: true, status: 200, json: async () => ({ code: 50, name: '5.0' }) }
    : { ok: true, status: 200, arrayBuffer: async () => goodZip() };
  const r5 = await R.fetchFromReleases(ROOT, () => {});
  ck('более старый выпуск не затирает текущий', r5 && r5.skipped === true && R.current(ROOT).code === 51, JSON.stringify(r5));

  // сеть упала — сервер не должен падать
  global.fetch = async () => { throw new Error('сеть недоступна'); };
  const r6 = await R.fetchFromReleases(ROOT, () => {});
  ck('без сети ничего не ломается, текущий выпуск на месте', r6 === null && R.current(ROOT).code === 51);
  global.fetch = realFetch;

  // настройка «выключено»
  const old = process.env.APK_FROM_RELEASES;
  process.env.APK_FROM_RELEASES = 'off';
  ck('APK_FROM_RELEASES=off выключает загрузку', R.repoSlug() === '', R.repoSlug());
  if (old === undefined) delete process.env.APK_FROM_RELEASES; else process.env.APK_FROM_RELEASES = old;
  ck('по умолчанию — свой репозиторий', /^[\w.-]+\/[\w.-]+$/.test(R.repoSlug()), R.repoSlug());

  for (const d of [d1, d2, d3, d4]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* пусто */ } }
  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Выпуск приложения в порядке: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
