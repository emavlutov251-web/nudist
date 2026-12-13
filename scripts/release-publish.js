#!/usr/bin/env node
// ───── выпуск APK вне git
// Кладёт собранный файл в каталог выпусков и делает его текущим:
//   releases/<код>/nudist.apk, apk.json, sig.txt, releases/current
// После этого /nudist.apk и /releases/current/nudist.apk отдают новый файл, а /api/version говорит
// телефонам, что вышло обновление. Git тут не участвует вообще: сборка (GitHub Actions) вызывает
//   node scripts/release-publish.js --apk android/nudist-android.apk --code 51 --name 5.1 \
//        --news "что нового" --sig "SHA-256 отпечаток" --dir releases
// и коммитит только крошечные apk.json/sig.txt/current — сам APK уезжает на сервер отдельным шагом
// (scp/rsync) или раздаётся с GitHub Releases.
//
// Локально без сервера: node scripts/release-publish.js --apk public/nudist.apk --dir releases
// Код версии, если не указан, берётся из APK (aapt) или из public/apk.json.
'use strict';
const fs = require('fs');
const path = require('path');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2), v = process.argv[i + 1];
  if (v === undefined || v.startsWith('--')) { args[k] = true; } else { args[k] = v; i++; }
}

const root = path.join(__dirname, '..');
const die = m => { console.error('::error::' + m); process.exit(1); };

const apk = args.apk ? path.resolve(args.apk) : path.join(root, 'public', 'nudist.apk');
if (!fs.existsSync(apk)) die(`нет файла сборки: ${apk}`);
const st = fs.statSync(apk);
if (st.size < 200 * 1024) die(`файл подозрительно мал (${st.size} б) — это не APK`);

// Код версии: аргумент → apk.json → имя каталога. Без кода выпуск не сделать: телефон сравнивает числа.
let code = Number(args.code) || 0;
let meta = {};
try { meta = JSON.parse(fs.readFileSync(path.join(root, 'public', 'apk.json'), 'utf8')); } catch (e) { /* бывает */ }
if (!code) code = Number(meta.code) || 0;
if (!code) die('не знаю номер версии: укажите --code');

const name = String(args.name || meta.name || '');
const news = args.news ? String(args.news).split('|').map(s => s.trim()).filter(Boolean)
  : Array.isArray(meta.news) ? meta.news.map(String) : [];
const sig = args.sig ? String(args.sig).trim() : '';
// Тот же путь по умолчанию, что у сервера (server/release.js): <DATA_DIR>/releases, а без DATA_DIR —
// releases/ рядом с кодом. Иначе публикация кладёт выпуск в одно место, а сервер ищет в другом, и
// «выпуск выложен» превращается в 404 (так и было в проверке сборки 5.1).
const dir = path.resolve(args.dir || process.env.RELEASE_DIR
  || path.join(process.env.DATA_DIR || path.join(root, 'data'), 'releases'));
const dst = path.join(dir, String(code));
fs.mkdirSync(dst, { recursive: true });

const sizeText = (st.size / 1048576).toFixed(1).replace('.', ',') + ' МБ';
fs.copyFileSync(apk, path.join(dst, 'nudist.apk'));
fs.writeFileSync(path.join(dst, 'apk.json'), JSON.stringify({ code, name, size: sizeText, news, bytes: st.size, at: new Date().toISOString() }, null, 2) + '\n');
if (sig) fs.writeFileSync(path.join(dst, 'sig.txt'), sig + '\n');
fs.writeFileSync(path.join(dir, 'current'), String(code) + '\n');

// public/apk.json держим в согласии: его читают старые сборки сервера и проверки проекта.
const pub = path.join(root, 'public', 'apk.json');
const keep = { code, name, size: sizeText, news, ...(meta.sig ? { sig: meta.sig } : {}) };
fs.writeFileSync(pub, JSON.stringify(keep, null, 2) + '\n');

console.log(`выпуск ${code}${name ? ' «' + name + '»' : ''} готов: ${path.join(dst, 'nudist.apk')} (${sizeText})`);
console.log(`текущий выпуск: ${code}`);
if (!sig) console.log('  (отпечаток подписи не передан — добавьте --sig, чтобы видеть, что ключ не сменился)');
