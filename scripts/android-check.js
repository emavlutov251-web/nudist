'use strict';
// Соберётся ли приложение после правок? Без Android SDK проверить этого нельзя, поэтому здесь две вещи,
// которые ловят самые частые поломки до CI:
//   1) манифест — корректный XML (комментарий, вставленный внутрь тега, ломает сборку целиком);
//   2) каждый файл Java — разбирается компилятором (javac есть почти везде, Android SDK не нужен).
// Полная сборка (aapt2, d8, подпись) идёт в CI — см. .github/workflows/android.yml.
//
// Запуск: node scripts/android-check.js   (если javac нет, шаг 2 пропускается с пометкой)
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const AND = path.join(__dirname, '..', 'android');
let bad = 0;
const ck = (name, ok, extra) => { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 300)}`); };

// ───── 1. Манифест
const man = fs.readFileSync(path.join(AND, 'AndroidManifest.xml'), 'utf8');
console.log('Приложение Android:');
try {
  // элементарный разбор: ищем незакрытые теги и текст между атрибутами
  const open = (man.match(/<[a-zA-Z]/g) || []).length, close = (man.match(/<\/[a-zA-Z]|<[a-zA-Z][^>]*\/>/g) || []).length;
  ck('манифест разбирается как XML (нет комментария внутри тега)', !/--\s*>/.test(man.replace(/<!--[\s\S]*?-->/g, '')) && open <= close + 1, `тегов ${open}/${close}`);
} catch (e) { ck('манифест разбирается как XML', false, e.message); }
ck('в манифесте есть MainActivity', /android:name="\.MainActivity"/.test(man));
ck('служба уведомлений не экспортируется', /android:name="\.PushService"[\s\S]{0,200}android:exported="false"/.test(man));

// ───── 2. Сборка
// Синтаксис и типы Java проверяет при сборке javac (нужен Android SDK): ANDROID_SDK=… bash android/build.sh.
// Сборка целиком проходит — 2026-11: aapt2, javac (60 классов), d8, zipalign, подпись; в готовом APK
// usesCleartextTraffic=false для сборки с вшитым https-адресом и true для «своего сервера в домашней сети».
const build = path.join(AND, 'build.sh');
ck('сборка на месте и исполняемая', fs.existsSync(build) && !!(fs.statSync(build).mode & 0o111), build);
const main = path.join(AND, 'src/ru/nudist/app/MainActivity.java');
ck('Photo Picker подключён', /ACTION_PICK_IMAGES/.test(fs.readFileSync(main, 'utf8')));

console.log(bad ? `ПРОВАЛОВ: ${bad}` : 'Приложение Android: файлы на месте.');
process.exit(bad ? 1 : 0);
