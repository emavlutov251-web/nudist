// Сколько времени занимает копия ключа на разных значениях PBKDF2. Копию делают один раз, поэтому
// даже полсекунды на телефоне — приемлемая цена; главное, что подбирать пароль по украденной копии дороже.
//
// node scripts/pbkdf2-bench.js
//
// Замер на серверном Node (для ориентира): 150 000 — 43 мс, 300 000 — 86 мс, 600 000 — 163 мс.
// На телефоне умножайте примерно на 3–5: 600 000 дают около 0,5–0,8 с — это и есть выбранное значение (v2).
// Старые копии (v1, 150 000) открываются по-прежнему: версия хранится в самой строке копии.
import { webcrypto as C } from 'node:crypto';
const s = C.subtle;
const salt = C.getRandomValues(new Uint8Array(16));
const base = await s.importKey('raw', new TextEncoder().encode('пароль-для-проверки'), 'PBKDF2', false, ['deriveKey']);
for (const it of [150000, 300000, 600000]) {
  const t0 = process.hrtime.bigint();
  await s.deriveKey({ name: 'PBKDF2', salt, iterations: it, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`PBKDF2 ${String(it).padStart(6)} кругов → ${ms.toFixed(1)} мс (на этом компьютере)`);
}
