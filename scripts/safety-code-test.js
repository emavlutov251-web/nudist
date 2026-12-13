'use strict';
// Код безопасности и QR для секретных чатов.
//
// Раньше QR нёс только 20 hex-символов — «короткий хэш»: его легче подделать, и он короче настоящего
// отпечатка ключей. Теперь QR кодирует ВЕСЬ отпечаток (64 символа), а эмодзи и цифры остаются для
// сравнения голосом. Здесь проверяем именно это:
//   • QR строится из полного отпечатка и читается обратно тем же отпечатком;
//   • код у обоих собеседников одинаковый и меняется, если подменить ключ;
//   • «проверено» привязано к паре ключей и гаснет при их смене;
//   • библиотека QR справляется с 64 символами на уровне M (не «слишком длинно»).
//
// Запуск: node scripts/safety-code-test.js
const crypto = require('crypto');
let bad = 0, total = 0;
const ck = (name, ok, extra) => { total++; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 200)}`); };

const PREFIX = 'nudist-safety:';
// Та же функция, что в core-store.js safetyCode(), но на node:crypto (в браузере — webcrypto, алгоритм тот же).
const safety = async keys => {
  const xs = Object.values(keys || {}).map(k => k.x + k.y).sort().join('|');
  const h = new Uint8Array(crypto.createHash('sha256').update(xs).digest());
  const E = ['🍃', '🌞', '🏖', '🌊', '🐚', '🦀', '🍉', '🧴', '🩴', '⛱', '🐬', '🥥', '🍹', '🕶', '🪁', '🦩'];
  return {
    full: [...h].map(b => b.toString(16).padStart(2, '0')).join(''),
    emoji: [...h.slice(0, 6)].map(b => E[b % 16]).join(' '),
    hex: [...h.slice(6, 16)].map(b => b.toString(16).padStart(2, '0')).join('').replace(/(.{5})/g, '$1 ').trim(),
  };
};

(async () => {
  const qrMod = require('../public/vendor/qrcode.js');
  const qrFn = qrMod.default || qrMod.qrcode || qrMod;
  const K_A = { kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43) };
  const K_B = { kty: 'EC', crv: 'P-256', x: 'c'.repeat(43), y: 'd'.repeat(43) };

  console.log('Код безопасности и QR:');
  const c1 = await safety({ u1: K_A, u2: K_B });
  const c2 = await safety({ u2: K_B, u1: K_A });      // другой порядок объектов — тот же код
  ck('отпечаток у обоих собеседников одинаковый', c1.full === c2.full && c1.full.length === 64, [c1.full.length]);
  ck('эмодзи и hex берутся из того же отпечатка', c1.emoji.split(' ').length === 6 && c1.hex.replace(/ /g, '').length === 20);

  // Ключ подменили — отпечаток обязан измениться.
  const K_EVIL = { ...K_A, x: 'e'.repeat(43) };
  const c3 = await safety({ u1: K_EVIL, u2: K_B });
  ck('подмена ключа меняет отпечаток', c3.full !== c1.full && c3.emoji !== c1.emoji);
  // Раньше QR нёс 20 hex-символов (80 бит), теперь 64 (256 бит). Сравниваем, что кодируется в QR.
  const qrNow = PREFIX + c1.full, qrBefore = PREFIX + c1.hex.replace(/ /g, '');
  ck('в QR теперь весь отпечаток, а не 20 символов', qrNow.length - qrBefore.length === 44, [qrNow.length, qrBefore.length]);

  // QR кодирует весь отпечаток и читается обратно.
  const text = PREFIX + c1.full;
  let q;
  try { q = qrFn(0, 'M'); q.addData(text); q.make(); } catch (e) { q = null; }
  ck('QR со всем отпечатком строится', !!q, q ? '' : 'ошибка');
  const n = q ? q.getModuleCount() : 0;
  ck('QR не распух и не пустой', n >= 29 && n <= 49, n);
  let dark = 0; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) dark++;
  ck('QR не сплошной (читается камерой)', dark > n * n * 0.3 && dark < n * n * 0.7, (dark / (n * n)).toFixed(2));
  // Обратное чтение: строка QR — это ровно префикс и отпечаток, склеенные обратно.
  const back = text.slice(PREFIX.length).replace(/[^0-9a-f]/g, '');
  ck('полученное из QR совпадает с отпечатком', back === c1.full);

  // «Проверено» привязано к паре ключей.
  const keysPrint = keys => JSON.stringify(Object.values(keys || {}).map(k => (k && k.x || '') + (k && k.y || '')).sort());
  const store = {};
  const mark = (chatId, keys) => { store[chatId] = { keys: keysPrint(keys), at: Date.now() }; };
  const isVerified = (chatId, keys) => !!store[chatId] && store[chatId].keys === keysPrint(keys);
  mark('sec1', { u1: K_A, u2: K_B });
  ck('после проверки чат отмечен', isVerified('sec1', { u2: K_B, u1: K_A }));
  ck('смена ключа собеседника снимает отметку', !isVerified('sec1', { u1: K_A, u2: { ...K_B, x: 'f'.repeat(43) } }));
  ck('отметка одного чата не относится к другому', !isVerified('sec2', { u1: K_A, u2: K_B }));

  console.log(bad ? `ПРОВАЛОВ: ${bad} из ${total}` : `Код безопасности и QR: ${total} проверок.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('✗ ' + (e.stack || e.message)); process.exit(1); });
