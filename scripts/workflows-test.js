'use strict';
// Проверка всех файлов .github/workflows/*.yml.
//
// Зачем: 13 ноября выкладка чуть не встала из-за двоеточия в названии шага —
//   - name: Секретные чаты (E2EE): шифр, копия ключа
// YAML читает первое «: » как конец ключа, и весь файл перестаёт разбираться. GitHub показал бы
// «Invalid workflow file», проверки не запустились бы вовсе — то есть ошибка тихая и обидная.
//
// Разборщика YAML в зависимостях нет намеренно: тянуть пакет ради одной проверки незачем, а
// install в CI — лишняя точка отказа. Поэтому здесь небольшой разборщик ровно под то подмножество,
// которое встречается в наших workflow: отступы, «- » элементы, скаляры, | и >. Он не притворяется
// полным YAML — он ловит именно тот класс ошибок, который нас укусил: «: » в скаляре, кривой отступ,
// табуляция, незакрытая кавычка, ключ без значения там, где значение обязательно.
//
// Запуск: node scripts/workflows-test.js
const fs = require('fs'), path = require('path');

const DIR = path.join(__dirname, '..', '.github', 'workflows');
let bad = 0;

// Значение-скаляр: голое, в кавычках, блок (| или >) или пустое.
function checkScalar(raw, where, errs) {
  const v = raw.trim();
  if (v === '' || v === '|' || v === '>' || /^[|>][+-]?$/.test(v)) return { block: /^[|>]/.test(v) };
  if (v.startsWith('"') || v.startsWith("'")) {
    const q = v[0];
    // Кавычка должна закрыться в той же строке и быть последним символом.
    let close = -1;
    for (let i = 1; i < v.length; i++) {
      if (v[i] === q && v[i - 1] !== '\\') { close = i; break; }
    }
    if (close < 0) errs.push(`${where}: незакрытая кавычка → ${v.slice(0, 60)}`);
    else if (v.slice(close + 1).trim() && !v.slice(close + 1).trim().startsWith('#')) errs.push(`${where}: мусор после кавычки → ${v.slice(0, 60)}`);
    return { block: false };
  }
  // Голый скаляр: «: » внутри него YAML не прощает — именно так ломался deploy.yml.
  if (v.includes(': ') || v.endsWith(':')) errs.push(`${where}: «: » в незакавыченном значении — YAML прочитает это как новый ключ → ${v.slice(0, 70)}`);
  if (/\s#/.test(v)) return { block: false };       // комментарий после значения — допустим
  if (v.startsWith('{') && !v.endsWith('}')) errs.push(`${where}: незакрытая фигурная скобка → ${v.slice(0, 60)}`);
  if (v.startsWith('[') && !v.endsWith(']')) errs.push(`${where}: незакрытая квадратная скобка → ${v.slice(0, 60)}`);
  return { block: false };
}

function checkFile(file) {
  const errs = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let blockIndent = -1;                              // внутри | или > отступы произвольны
  lines.forEach((line, n) => {
    const where = `${path.basename(file)}:${n + 1}`;
    if (/\t/.test(line)) errs.push(`${where}: табуляция в отступе (YAML её запрещает)`);
    if (/^\s*(#|$)/.test(line)) return;
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (indent > blockIndent) return;              // тело блока
      blockIndent = -1;
    }
    const body = line.trim();
    if (body.startsWith('- ')) {
      const rest = body.slice(2);
      // «- key: value» или «- скаляр»
      const m = rest.match(/^([A-Za-z0-9_.-]+):(\s*)(.*)$/);
      if (m) { if (checkScalar(m[3], where, errs).block) blockIndent = indent; return; }
      // «- https://...» и подобное: голый скаляр, «: » тоже проверяем
      if (rest.includes(': ') && !/^[A-Za-z0-9_.-]+:/.test(rest)) errs.push(`${where}: «: » в элементе списка → ${rest.slice(0, 60)}`);
      return;
    }
    if (body === '-' || body === '---') return;
    const m = body.match(/^([^:]+):(\s*)(.*)$/);
    if (!m) { errs.push(`${where}: строка не похожа ни на «ключ: значение», ни на элемент списка → ${body.slice(0, 60)}`); return; }
    if (/[:#]/.test(m[1].trim()) || m[1].includes(' ')) {
      // «key : value» или «a: b: c» — почти всегда ошибка
      if (!/^"[^"]*"$/.test(m[1].trim())) errs.push(`${where}: подозрительный ключ «${m[1].trim().slice(0, 40)}»`);
    }
    if (checkScalar(m[3], where, errs).block) blockIndent = indent;
  });
  return errs;
}

console.log('Файлы рабочих процессов GitHub (.github/workflows):');
const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /\.ya?ml$/.test(f)) : [];
if (!files.length) { console.log('  ✗ файлов не найдено'); bad++; }
for (const f of files) {
  const errs = checkFile(path.join(DIR, f));
  if (errs.length) { bad++; console.log(`  ✗ ${f}`); for (const e of errs) console.log('      ' + e); }
  else console.log(`  ✓ ${f}`);
}

// Отступы шагов. GitHub разбирает YAML строго: если «- name:» оказался внутри блока run: | (съехавший
// отступ), файл считается невалидным, и запуск падает «failure» без единого job'а. Наш упрощённый
// разбор такое пропускает, поэтому проверяем отдельно: все «- name:» одного уровня (в шагах — 6 пробелов).
console.log('Отступы шагов (- name:):');
for (const f of files) {
  const lines = fs.readFileSync(path.join(DIR, f), 'utf8').split('\n');
  const errs = [];
  let inBlock = -1;                                   // отступ блока run: |, внутри него отступы свободные
  lines.forEach((line, n) => {
    const ind = line.length - line.trimStart().length;
    if (inBlock >= 0) {
      if (line.trim() === '' || ind > inBlock) return; // тело блока (или пустая строка)
      inBlock = -1;
    }
    const m = line.match(/^(\s*)run:\s*[|>][+-]?\s*$/);
    if (m && !/^\s*- name:/.test(line)) inBlock = m[1].length;
    const step = line.match(/^(\s+)- name:/);
    if (step) {
      // Шаг должен быть на одном уровне со своими соседями. У нас все шаги — 6 пробелов в jobs.<id>.steps.
      if (step[1].length !== 6) errs.push(`${f}:${n + 1}: шаг с отступом ${step[1].length}, ожидается 6 → ${line.trim().slice(0, 60)}`);
    }
  });
  if (errs.length) { bad++; console.log(`  ✗ ${f}`); for (const e of errs) console.log('      ' + e); }
  else console.log(`  ✓ ${f}`);
}

// GitHub не разрешает secrets (и env) в условиях if, а также в jobs.<id>.if и в env на уровне workflow.
// Файл при этом перестаёт разбираться ЦЕЛИКОМ: запуск падает «failure» без единого job'а, и понять это
// по интерфейсу нельзя — видно только пустой список шагов. Именно так 13 декабря упала сборка APK.
console.log('secrets и env не используются в условиях (GitHub это запрещает):');
for (const f of files) {
  const lines = fs.readFileSync(path.join(DIR, f), 'utf8').split('\n');
  const hits = lines.map((l, i) => [l, i + 1]).filter(([l]) =>
    /^\s*(if|unless):/.test(l) && /\b(secrets|env|vars)\./.test(l));
  if (hits.length) {
    bad++;
    console.log(`  ✗ ${f}`);
    for (const [l, n] of hits) console.log(`      ${f}:${n}: ${l.trim().slice(0, 90)} — проверку делайте внутри шага (env + if [ -z ])`);
  } else console.log(`  ✓ ${f}`);
}

// Отдельно — то, из-за чего всё затевалось: ни одно название шага не должно содержать «: ».
console.log('Названия шагов без двоеточий:');
for (const f of files) {
  const txt = fs.readFileSync(path.join(DIR, f), 'utf8');
  const hit = txt.split('\n').map((l, i) => [l, i + 1]).filter(([l]) => /^\s*-?\s*name:\s+[^"'].*:/.test(l) && !/^\s*name:\s*[|>]/.test(l));
  if (hit.length) { bad++; console.log(`  ✗ ${f}`); for (const [l, n] of hit) console.log(`      ${f}:${n}: ${l.trim().slice(0, 80)}`); }
  else console.log(`  ✓ ${f}`);
}

console.log(bad ? `ПРОВАЛОВ: ${bad}` : `Рабочие процессы разбираются: ${files.length} файлов.`);
process.exit(bad ? 1 : 0);
