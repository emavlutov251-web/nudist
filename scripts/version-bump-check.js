'use strict';
// Номер версии приложения должен расти, когда меняется само приложение или его интерфейс.
//
// Случай, который это ловит (13 декабря 2026): выкладка 5.1 принесла в приложение закрепление ключа
// сервера (Pinning.java), шифрованное хранилище токена (Secure.java) и новый интерфейс. Но номер
// остался 50, а public/apk.json тоже говорил 50. Для телефона это «та же версия»: обновление не
// предлагается, человек остаётся на старой сборке — и никогда об этом не узнает.
//
// Правило простое: если android/ или public/ изменились, а APP_VERSION и code в apk.json не выросли
// относительно предыдущей версии в истории — ошибка. Первый коммит в репозитории проверку пропускает.
//
// Запуск: node scripts/version-bump-check.js   (в CI — на каждом коммите, история есть)
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();

function versionAt(ref) {
  try {
    const java = execFileSync('git', ['show', `${ref}:android/src/ru/nudist/app/MainActivity.java`], { cwd: ROOT, encoding: 'utf8' });
    const m = java.match(/APP_VERSION = (\d+)/);
    if (!m) return null;
    let code = null;
    try { code = Number(JSON.parse(execFileSync('git', ['show', `${ref}:public/apk.json`], { cwd: ROOT, encoding: 'utf8' })).code) || null; } catch (e) { /* нет файла */ }
    return { app: Number(m[1]), code };
  } catch (e) { return null; }
}

const now = versionAt('HEAD');
if (!now) { console.log('· номер версии не читается — проверка пропущена'); process.exit(0); }

let prev = null, base = '';
// Ищем предыдущую версию: сначала родитель, потом (на случай merge) — предыдущие коммиты.
for (const ref of ['HEAD~1', 'HEAD~2', 'HEAD~3']) {
  prev = versionAt(ref);
  if (prev) { base = ref; break; }
}
if (!prev) { console.log('· истории нет (первый коммит) — проверка пропущена'); process.exit(0); }

// Что менялось в этом коммите относительно предыдущей версии
let changed = [];
try { changed = git('diff', '--name-only', base, 'HEAD').split('\n').filter(Boolean); } catch (e) { /* пусто */ }
const touchApp = changed.some(f => f.startsWith('android/') && !f.endsWith('.apk'));
const touchWeb = changed.some(f => f.startsWith('public/') && !f.endsWith('.apk'));

console.log(`версия сейчас: приложение ${now.app}, apk.json ${now.code}`);
console.log(`было (${base}): приложение ${prev.app}, apk.json ${prev.code}`);
console.log(`менялось: приложение ${touchApp ? 'да' : 'нет'}, интерфейс ${touchWeb ? 'да' : 'нет'}`);

let bad = 0;
if (now.code !== now.app) { bad++; console.log(`✗ code в apk.json (${now.code}) не равен APP_VERSION (${now.app}) — телефон сравнивает числа, они обязаны совпадать`); }
else console.log('✓ номер в приложении и в apk.json совпадает');

if (touchApp && now.app < prev.app) { bad++; console.log(`✗ номер версии уменьшился: было ${prev.app}, стало ${now.app}`); }
else if (touchApp && !touchWeb && now.app === prev.app) {
  bad++;
  console.log(`✗ приложение изменилось, а номер остался ${now.app}: телефон предложит обновление, только если код больше установленного. Поднимите APP_VERSION и code в public/apk.json.`);
} else if (touchApp && now.app === prev.app) {
  // Интерфейс зашивается в APK: без нового номера правка интерфейса доедет только через сайт, но не в приложение.
  bad++;
  console.log(`✗ интерфейс внутри приложения изменился, а номер остался ${now.app}: сборка выйдет «той же версией», и обновление не предложат. Поднимите APP_VERSION и code.`);
} else if (touchApp) {
  console.log(`✓ номер вырос: ${prev.app} → ${now.app}`);
} else {
  console.log('· приложение и интерфейс не менялись — номер может оставаться прежним');
}

console.log(bad ? `ПРОВАЛОВ: ${bad}` : 'Номер версии в порядке.');
process.exit(bad ? 1 : 0);
