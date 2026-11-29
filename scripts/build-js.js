// Сборка двух файлов, которые браузер грузит на старте.
//
// Зачем это вообще: браузер грузит ES-модули волнами — каждый import это отдельный запрос и
// отдельное ожидание сервера. На мобильном интернете (150 мс на ответ) двадцать маленьких файлов
// складывались в 7 секунд белого экрана, и человек уходил, не увидев формы входа.
//
// Что собирается:
//   1) shared-bundle.js — общий слой (состояние, сеть, интерфейс, рост). Один файл, один экземпляр:
//      и форма входа, и приложение работают с ОДНИМИ И ТЕМИ ЖЕ данными. Без этого получаются
//      два независимых «Нудиста» в одной вкладке: вход срабатывает, а чаты остаются пустыми.
//   2) boot-login.js — сама форма входа. Тяжёлые разделы (хаб, чаты, настройки, звонки) в него
//      не входят: они грузятся отдельными модулями уже после входа.
//
// Исходники остаются на месте: сборка ничего не затирает. Пересобрать: node scripts/build-js.js
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendorPlugin = {
  name: 'vendor',
  // lib.js и admin.js подключают preact абсолютным путём (/vendor/preact.js) — резолвим к файлу на диске.
  setup(build) { build.onResolve({ filter: /^\/vendor\// }, a => ({ path: path.join(root, 'public', a.path) })); },
};

// Всё это на экране входа не нужно — остаётся отдельными файлами, грузится по требованию.
const heavy = [
  './shell.js', './hub.js', './panels.js', './settings.js', './chat.js', './sidebar.js',
  './media.js', './rtc.js', './events.js', './dock.js', './composer.js', './guildui.js',
  './emoji-data.js', './calm.js', './rave.js', './lobby.js', './feed.js', './perks.js',
  './shop.js', './pay.js', './stickers.js', './version.js', './dating.js', './communities.js',
  './nearby.js', './gifts.js', './gamefull.js', './eventart.js', './giftart.js',
  '/vendor/qrcode.js', '/vendor/lottie.js',
];

const common = { bundle: true, minify: true, format: 'esm', target: 'es2020', legalComments: 'none', plugins: [vendorPlugin], logLevel: 'error', external: heavy };

(async () => {
  await esbuild.build({ ...common, entryPoints: [path.join(root, 'public/js/shared.js')], outfile: path.join(root, 'public/js/shared-bundle.js') });
  await esbuild.build({ ...common, entryPoints: [path.join(root, 'public/js/app.js')], outfile: path.join(root, 'public/js/boot-login.js') });
  for (const f of ['shared-bundle.js', 'boot-login.js']) {
    const p = path.join(root, 'public/js', f);
    console.log(`${f}: ${(fs.statSync(p).size / 1024).toFixed(0)} КБ`);
  }
})();
