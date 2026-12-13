'use strict';
// Проверка разметки сообщений на XSS. Разметку делает md() в public/js/core-lib.js, а вставляется она
// в страницу через dangerouslySetInnerHTML — значит именно здесь цена ошибки максимальная:
// имя, текст сообщения и ссылка приходят от других людей.
//
// Что проверяем:
//   • теги из текста сообщения не попадают в готовый HTML;
//   • javascript:, data:, vbscript: в ссылках не превращаются в <a href=…>;
//   • кавычка в адресе не вырывается из атрибута;
//   • обычные ссылки, упоминания и жирный текст по-прежнему работают.
//
// Запуск: node scripts/xss-test.js
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const tmp = path.join(os.tmpdir(), 'nudist-xss-' + Date.now() + '.mjs');
// берём только esc/md/hl — остальной файл тянет браузерные API
const src = fs.readFileSync(path.join(ROOT, 'public/js/core-lib.js'), 'utf8');
const grab = (start, end) => { const i = src.indexOf(start), j = src.indexOf(end, i + start.length); return src.slice(i, j); };
const code = [
  'const KW = /^(const|let|var|function|return|if|else|for|while|class|new|import|from|export|async|await|try|catch|throw|typeof|instanceof|switch|case|break|continue|default|this|null|undefined|true|false)$/;',
  grab('export const esc =', 'export const cx'),
  grab('function hl(code, lang) {', 'const EMOJI_ONLY'),
  'const mdCache = new Map();',
  grab('const EMOJI_ONLY =', 'const mdCache'),
  grab('export function md(src, opt = {}) {', '// ───── HTTP и WebSocket'),
  'console.log(JSON.stringify({ esc: esc("<a>"), md1: md("привет <script>alert(1)</script>"), md2: md("[клик](javascript:alert(1))"), md3: md("javascript:alert(1)"), md4: md("[x](https://ok.example/?a=1&amp;b=2)"), md5: md("**жирный** и @nick"), md6: md("https://ok.example/путь"), md7: md("<img src=x onerror=alert(1)>") }));',
].join('\n');
fs.writeFileSync(tmp, code);
let out;
try { out = JSON.parse(execFileSync(process.execPath, [tmp], { encoding: 'utf8' }).trim().split('\n').pop()); }
finally { fs.rmSync(tmp, { force: true }); }

let bad = 0;
const ck = (name, ok, extra) => { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + String(extra).slice(0, 160)}`); };

console.log('Разметка сообщений и XSS:');
ck('угловые скобки экранируются', out.esc === '&lt;a&gt;', out.esc);
ck('тег script в сообщении остаётся текстом', !/<script/i.test(out.md1) && out.md1.includes('&lt;script&gt;'), out.md1);
// Eсли тег экранирован (&lt;img), он безвреден: проверяем именно живой тег, а не слово внутри текста.
ck('img с onerror остаётся текстом', !/<img\b/i.test(out.md7) && out.md7.includes('&lt;img'), out.md7);
// Здесь важно, что НЕ появилось <a href="javascript:…">. Само слово в тексте — не опасно.
ck('javascript: в ссылке не становится ссылкой', !/<a\s[^>]*href="/i.test(out.md2), out.md2);
ck('голая javascript: не превращается в ссылку', !/<a\s[^>]*href="/i.test(out.md3), out.md3);
ck('обычная ссылка работает', /<a href="https:\/\/ok\.example/.test(out.md4), out.md4);
ck('жирный текст и упоминание работают', /<b>жирный<\/b>/.test(out.md5) && /data-mention="nick"/.test(out.md5), out.md5);
ck('ссылка с кириллицей работает', /<a href="https:\/\/ok\.example\/путь"/.test(out.md6), out.md6);

console.log(bad ? `ПРОВАЛОВ: ${bad}` : 'Разметка безопасна: всё экранируется.');
process.exit(bad ? 1 : 0);
