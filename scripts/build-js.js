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
  // lib.js (теперь core-lib.js) и admin.js подключают preact абсолютным путём (/vendor/preact.js) —
  // резолвим к файлу на диске.
  setup(build) { build.onResolve({ filter: /^\/vendor\// }, a => ({ path: path.join(root, 'public', a.path) })); },
};
// Внутри сборки общий слой один: любые './lib.js' и './store.js' ведут на настоящие файлы ядра,
// а не на переадресацию (иначе бандл втягивал бы сам себя и разрастался вдвое).
const aliasCore = {
  name: 'alias-core',
  setup(b) {
    b.onResolve({ filter: /^\.\/(lib|store)\.js$/ }, a => ({ path: path.join(path.dirname(a.importer), a.path.replace(/lib\.js$/, 'core-lib.js').replace(/store\.js$/, 'core-store.js')) }));
    b.onResolve({ filter: /^\.\/shared\.js$/ }, a => ({ path: path.join(path.dirname(a.importer), 'core-shared.js') }));
  },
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
  // Первый шаг: общий слой пишем во временный файл. У shared-bundle.js есть известное ограничение
  // esbuild — «не перезаписывать входной файл», а вход (shared.js) тянет за собой lib.js/store.js,
  // которые ссылаются на уже существующий собранный бандл. Пишем в стороне и подменяем в конце.
  const stage = path.join(root, 'public/js/.shared.next.js');
  await esbuild.build({ ...common, plugins: [vendorPlugin, aliasCore], entryPoints: [path.join(root, 'public/js/core-shared.js')], outfile: stage });
  // Форму входа собираем отдельно от общего слоя. Второй копии состояния при этом не возникает:
  // lib.js и store.js в репозитории — переадресация на собранный shared-bundle.js, поэтому и форма
  // входа, и каркас, который она догружает, работают с ОДНИМ состоянием и ОДНИМ соединением.
  const oldBundle = path.join(root, 'public/js/shared-bundle.old.js');
  if (fs.existsSync(path.join(root, 'public/js/shared-bundle.js'))) fs.renameSync(path.join(root, 'public/js/shared-bundle.js'), oldBundle);
  fs.renameSync(stage, path.join(root, 'public/js/shared-bundle.js'));
  // Форма входа берёт общий слой из собранного файла: './shared.js', './lib.js', './store.js' и
  // './policy.js' во время этой сборки указывают на shared-bundle.js. Поэтому двух копий состояния
  // не бывает — ни в форме входа, ни в каркасе, который она потом догружает.
  // Общий слой делаем ВНЕШНИМ: в boot-login.js останется строка import('./shared-bundle.js').
  // Браузер грузит этот файл один раз на страницу (он же в modulepreload в index.html), и форма
  // входа с каркасом получают ОДИН экземпляр модуля — одно состояние, одно WebSocket. Если собрать
  // копию внутрь, у каркаса будет своя, и вернутся два «init» и двойные события.
  let bundlePath;
  const toBundle = {
    name: 'to-bundle',
    setup(b) {
      b.onResolve({ filter: /^\.\/(shared|lib|store|policy)\.js$/ }, a => {
        if (!bundlePath) bundlePath = path.join(path.dirname(a.importer), 'shared-bundle.js');
        return { path: './shared-bundle.js', external: true };
      });
    },
  };
  await esbuild.build({ ...common, plugins: [vendorPlugin, toBundle], entryPoints: [path.join(root, 'public/js/app.js')], outfile: path.join(root, 'public/js/boot-login.js') });
  if (fs.existsSync(oldBundle)) fs.rmSync(oldBundle);

  for (const f of ['shared-bundle.js', 'boot-login.js']) {
    const p = path.join(root, 'public/js', f);
    console.log(`${f}: ${(fs.statSync(p).size / 1024).toFixed(0)} КБ`);
  }
})();
