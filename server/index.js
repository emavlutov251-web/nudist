'use strict';
// «Нудист» — точка входа: HTTP (статика, загрузки, авторизация, Bot API, вебхуки) + WebSocket (RPC и события) + фоновые задачи.
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { WebSocketServer } = require('./vendor/ws');
const C = require('./core');
const Cloud = require('./cloud');
const Release = require('./release');
const ServeApk = require('./serve-apk');
const WsTicket = require('./ws-ticket');
const A = require('./auth');
const Hub = require('./hub');
const Rave = require('./rave');
require('./rp');
require('./awards');
const GuildsSeed = require('./guilds-seed');
const Cards = require('./cards');
const Rp = require('./rp');
require('./feed');
require('./rewards');
const Push = require('./push');
const Ask = require('./ask');
const Share = require('./share');
const Pay = require('./pay');
require('./tips');
const R = require('./rpc');
const G = require('./guild');
const B = require('./bots');
const Adm = require('./admin');
require('./gifts');
require('./events');
require('./year');
require('./calm');
require('./perks');
require('./quiet');
require('./lobby');
require('./cards');
const Tg = require('./tg');
require('./tgpacks');
require('./nearby');
require('./dating');
require('./rave');
require('./biz');
require('./fcm');
require('./tunes');
require('./common');
const Streak = require('./streak');
const Funnel = require('./funnel');
const Seed = require('./seed');
const { db, save, now, emit } = C;

const PORT = Number(process.env.PORT) || 3000;
let memberCache = null;      // счётчик людей для /api/config: не пересчитываем на каждый запрос
const PUBLIC = path.join(C.ROOT, 'public');
const MIME = { apk: 'application/vnd.android.package-archive', html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff2: 'font/woff2', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', pdf: 'application/pdf', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8' };
const INLINE_UPLOAD = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'mp4', 'webm', 'mov', 'mp3', 'ogg', 'oga', 'opus', 'wav', 'm4a', 'aac', 'flac', 'pdf', 'txt']);
// Плеер YouTube в рейве создаётся страницей через его собственный скрипт API (iframe_api) — поэтому
// скрипты разрешены с youtube.com, а рамка с i.ytimg.com нужна для превью ролика.
const CSP = "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src 'self' https:; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; base-uri 'self'";

// Адрес клиента. На Render перед нами Cloudflare: он сам пишет настоящий адрес в cf-connecting-ip, а первый элемент x-forwarded-for клиент может подделать.
// Адрес клиента. Заголовкам X-Forwarded-For и подобным верим, только если запрос пришёл от своего прокси
// (Caddy, nginx, балансировщик хостинга). Иначе любой мог бы прислать заголовок с выдуманным адресом и обойти
// ограничения на подбор пароля и флуд. TRUST_PROXY: не задано — прокси считается тот, кто подключился с локального
// или внутреннего адреса; off — заголовкам не верить никогда; число — сколько прокси стоит перед сервером;
// cloudflare — брать адрес из заголовка Cloudflare.
const TRUST = String(process.env.TRUST_PROXY || '').trim().toLowerCase().replace(/^auto$/, '');
const HOPS = /^[1-9]\d?$/.test(TRUST) ? Number(TRUST) : 1;
const innerAddr = ip => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:)/i.test(ip);
const ipOf = req => {
  const h = req.headers, peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const viaProxy = TRUST === 'off' || TRUST === '0' ? false : (TRUST || process.env.RENDER) ? true : innerAddr(peer);
  if (!viaProxy) return peer;
  const cf = (process.env.RENDER || TRUST === 'cloudflare') && (h['cf-connecting-ip'] || h['true-client-ip']);
  if (cf) return String(cf).trim().replace(/^::ffff:/, '');
  const xs = String(h['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);      // ближайший прокси дописывает адрес в конец
  return (xs[Math.max(0, xs.length - HOPS)] || peer).replace(/^::ffff:/, '');
};
// Из какой страны пришёл запрос (две буквы) — по заголовку Cloudflare, если он стоит перед нами; иначе пусто. Нужно только телевизору:
// с включённым VPN эфиры пишут «канал не доступен в вашем регионе», и мы заранее подсказываем, в чём дело. Нигде не сохраняется.
const countryOf = req => { const c = (process.env.RENDER || TRUST === 'cloudflare') ? String(req.headers['cf-ipcountry'] || '').trim().toUpperCase() : ''; return /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : ''; };
// Загрузка файлов: не больше стольких штук и мегабайт в час с одного аккаунта (и втрое больше с одного адреса).
const UP_N = Number(process.env.UPLOADS_PER_HOUR) || 200, UP_MB = Number(process.env.UPLOAD_MB_PER_HOUR) || 1024;
const upBytes = new Map();
const upUsed = k => { const t = Date.now() - 3600e3, a = (upBytes.get(k) || []).filter(x => x[0] > t); if (a.length) upBytes.set(k, a); else upBytes.delete(k); return a.reduce((n, x) => n + x[1], 0); };
const upAdd = (k, n) => { const a = upBytes.get(k) || []; a.push([Date.now(), n]); upBytes.set(k, a); };
setInterval(() => { for (const k of [...upBytes.keys()]) upUsed(k); }, 600e3).unref();
const json = (res, code, body) => { const s = JSON.stringify(body); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(s); };
function readBody(req, max = 100000) {
  return new Promise((resolve, reject) => { const ch = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { reject(new C.PubError('Слишком большой запрос')); req.destroy(); } else ch.push(d); }); req.on('end', () => resolve(Buffer.concat(ch))); req.on('error', reject); });
}
async function readJson(req) { const b = await readBody(req); if (!b.length) return {}; try { const ct = req.headers['content-type'] || ''; return /urlencoded/.test(ct) ? Object.fromEntries(new URLSearchParams(b.toString())) : JSON.parse(b.toString('utf8')); } catch (e) { throw new C.PubError('Некорректный JSON'); } }
const sessionOf = req => { const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const s = db.sessions[A.sid(t)]; return s && db.users[s.user] && !db.users[s.user].banned ? { s, u: db.users[s.user], t } : null; };

// ───── статика
const gzCache = new Map();
// Асинхронное сжатие статики. Уровень brotli пониже максимального: разница в размере около 3 %,
// а времени уходит на порядок меньше и, главное, узел не замирает для других посетителей.
const compressing = new Map();
function compressStatic(file, enc, cb) {
  const key = enc + file;
  if (compressing.has(key)) return compressing.get(key).push(cb);
  compressing.set(key, [cb]);
  const done = (err, buf) => { for (const f of compressing.get(key) || []) { try { f(err, buf); } catch (e) { /* клиент уже ушёл */ } } compressing.delete(key); };
  fs.readFile(file, (e, raw) => {
    if (e) return done(e);
    if (enc === 'br') zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, done);
    else zlib.gzip(raw, { level: 6 }, done);
  });
}

function serveStatic(req, res, rel) {
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^([/\\]?\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'forbidden' });
  fs.stat(file, (err, stt) => {
    if (err || !stt.isFile()) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('404 — тут ничего нет. Совсем голо.'); }
    const ext = path.extname(file).slice(1).toLowerCase(), etag = `"${stt.size}-${Math.round(stt.mtimeMs)}"`;
    const h = { 'content-type': MIME[ext] || 'application/octet-stream', etag, 'cache-control': ext === 'woff2' ? 'public, max-age=31536000, immutable' : /^(png|jpg|ico)$/.test(ext) ? 'public, max-age=86400' : 'no-cache', 'x-content-type-options': 'nosniff' };
    if (ext === 'html') { h['content-security-policy'] = CSP; h['referrer-policy'] = 'no-referrer'; }
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
    // Текст всегда объявляем как UTF-8: без этого браузер, которому не досталось заголовка (кеш, прокси,
    // кривой ответ в WebView), показывал «иероглифы» вместо русских букв. Это стоило нам скриншотов из чата.
    const TEXTUAL = /^(html|js|css|json|svg|txt|webmanifest|xml|map)$/;
    if (TEXTUAL.test(ext) && !/charset/i.test(h['content-type'])) h['content-type'] += '; charset=utf-8';
    if (TEXTUAL.test(ext)) h['content-language'] = 'ru';
    // Встроенный браузер приложения не сжимаем никогда: на части телефонов (старый WebView, MIUI, VPN-прокси)
    // заголовок Content-Encoding теряется и вместо страницы человек видит ромбики с вопросами.
    // Файлы интерфейса и так лежат в приложении — экономить тут нечего.
    const inApp = /NudistAndroid/i.test(String(req.headers['user-agent'] || ''));
    const ae = inApp ? '' : (req.headers['accept-encoding'] || '');
    if (/^(html|js|css|json|svg|webmanifest)$/.test(ext) && /\b(br|gzip)\b/.test(ae)) {      // текст отдаём сжатым: brotli на треть меньше gzip
      const enc = /\bbr\b/.test(ae) ? 'br' : 'gzip', k = enc + file + etag;
      const cached = gzCache.get(k);
      const send = z => { h['content-encoding'] = enc; h.vary = 'accept-encoding'; h['content-length'] = z.length; res.writeHead(200, h); res.end(z); };
      if (cached) return send(cached);
      // Сжимаем в фоне, а не прямо здесь.
      // Раньше стоял brotliCompressSync на максимальном качестве: сервер замирал на время сжатия
      // и остальные запросы страницы (шрифты, скрипты) ждали в очереди. На телефоне это выглядело
      // как «сайт думает полминуты». Теперь сжатие не блокирует ничего.
      return void compressStatic(file, enc, (err, z) => {
        if (err) { h['content-length'] = stt.size; res.writeHead(200, h); return fs.createReadStream(file).pipe(res); }      // не смогли — отдаём как есть
        gzCache.set(k, z); send(z);
      });
    }
    h['content-length'] = stt.size; res.writeHead(200, h); fs.createReadStream(file).pipe(res);
  });
}
// Язык интерфейса по стране посетителя: русский по всему СНГ, английский для остальных.
// Это же значение подставляет страница (см. index.html) и приложение при встраивании интерфейса.
const RU_COUNTRIES = new Set(['RU', 'BY', 'KZ', 'UA', 'MD', 'AM', 'AZ', 'KG', 'UZ', 'TJ', 'TM', 'GE', 'LT', 'LV', 'EE', 'IL', 'CY', 'AE', 'TR', 'TH', 'ID', 'VN', 'RS', 'BG', 'DE', 'ES', 'IT', 'CZ', 'PL', 'FI', 'PT', 'GR', 'HU', 'RO', 'SK', 'SI', 'HR', 'NL', 'AT', 'CH', 'BE', 'DK', 'NO', 'SE', 'FR', 'GB', 'US', 'CA', 'AU', 'NZ', 'BR', 'AR', 'MX', 'IN', 'CN', 'JP', 'KR', 'SG', 'MY', 'PH']);
function uiLang(req) {
  const c = countryOf(req);
  const accept = String(req.headers['accept-language'] || '').toLowerCase();
  if (/^ru\b/.test(accept)) return 'ru';
  if (c) return RU_COUNTRIES.has(c) ? 'ru' : 'en';
  return /^ru\b/.test(accept) || !accept ? 'ru' : 'en';
}

// Что входит в интерфейс: код, стили, шрифты, значки, манифест. Список нужен приложению,
// чтобы скачать ровно эти файлы и больше ничего (фотографии, страницы правил и APK — отдельно).
const WEB_SKIP = /^\/(index\.html|admin\.html|ask\.html|start\.html|start-phone\.jpg|css\/admin\.css|js\/admin\.js|js\/ask\.js|js\/start\.js|js\/start-qr\.js|nudist\.apk|sw\.js|promo\/|miniapps\/)/;
let webListCache = { at: 0, list: [] };
function webListRaw() {
  const t = Date.now();
  if (t - webListCache.at < 60000 && webListCache.list.length) return webListCache.list;
  const list = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { walk(f); continue; }
      const rel = '/' + path.relative(PUBLIC, f).split(path.sep).join('/');
      if (/^\/index\.html$/.test(rel)) continue;      // главную страницу приложение держит внутри: она подставляет адрес сайта
      if (WEB_SKIP.test(rel) || rel === '/og.png') continue;
      if (/\.(html|js|css|woff2|svg|png|webmanifest|json)$/.test(rel)) list.push(rel);
    }
  };
  walk(PUBLIC);
  webListCache = { at: t, list };
  return list;
}

function webList() { return webListRaw(); }

/**
 * Список интерфейса вместе с отпечатком. Отпечаток считается по списку и по размерам файлов — ровно
 * та же формула, что у сборки APK (scripts/web-build.js), поэтому телефон ничего не хеширует.
 */
function webListDoc() { return require('../scripts/web-build.js').buildDoc(PUBLIC); }



// Главная страница: картинка для ссылок (og:image) должна быть с полным адресом сайта. Адрес берём из SITE_URL, а без него — из запроса,
// чтобы при смене домена превью в соцсетях не продолжало показывать на старый адрес.
const SITE_PUB = (process.env.SITE_URL || '').replace(/\/+$/, ''), indexCache = new Map();
function serveIndex(req, res) {
  const file = path.join(PUBLIC, 'index.html'); let st; try { st = fs.statSync(file); } catch (e) { return serveStatic(req, res, 'index.html'); }
  const host = String(req.headers.host || '').replace(/[^\w.:-]/g, ''), origin = SITE_PUB || (host ? (/^(localhost|127\.|\d+\.\d+\.\d+\.\d+:)/.test(host) ? 'http' : 'https') + '://' + host : '');
  const key = origin + '|' + st.mtimeMs; let c = indexCache.get(key);
  if (!c) {
    if (indexCache.size > 20) indexCache.clear();
    const raw = Buffer.from(fs.readFileSync(file, 'utf8').replace(/(<meta property="og:image" content=")[^"]*(")/, (m, a, b) => a + origin + '/og.png' + b));
    c = { raw, gz: zlib.gzipSync(raw, { level: 9 }), etag: `"${raw.length}-${Math.round(st.mtimeMs)}-${crypto.createHash('md5').update(origin).digest('hex').slice(0, 6)}"` }; indexCache.set(key, c);
  }
  const h = { 'content-type': MIME.html, etag: c.etag, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer', vary: 'accept-encoding' };
  if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, h); return res.end(); }
  // Встроенному браузеру приложения — всегда без сжатия: старые WebView (и VPN-прокси) теряют заголовок
  // Content-Encoding, и человек видит вместо страницы ромбики с вопросами. Это была причина жалоб друзей.
  const app = /NudistAndroid/i.test(String(req.headers['user-agent'] || ''));
  const gz = !app && /\bgzip\b/.test(req.headers['accept-encoding'] || ''), body = gz ? c.gz : c.raw; if (gz) h['content-encoding'] = 'gzip'; else delete h.vary; h['content-length'] = body.length;
  res.writeHead(200, h); res.end(req.method === 'HEAD' ? undefined : body);
}
// ───── отпечаток интерфейса (build)
// Им приложение решает, совпадает ли его встроенная копия с сервером. Считается по index.html И по всем
// файлам из /api/web-list: правка в любом сценарии или стиле меняет отпечаток. Раньше был только index.html —
// поэтому правки кода (в том числе починка двойного сокета) не доходили до тех, у кого приложение установлено:
// index.html не менялся, отпечаток совпадал, и приложение продолжало показывать старую копию.
// Формула одна для сервера и приложения (android/.../MainActivity.java, webBuild): sha256 по строкам
// «отпечаток index.html» + «/путь» + «размер файла» в порядке /api/web-list. Размер, а не содержимое:
// приложению не нужно скачивать 78 файлов на каждую проверку.
function webBuild() { return webListDoc().build; }

// ───── офлайн-кеш оболочки (service worker)
// Браузер один раз скачивает все файлы интерфейса и дальше открывает приложение с диска, без единого запроса за кодом.
// Версия — хеш содержимого: после выкладки новой версии браузер сам докачает её в фоне и предложит обновиться.
const SW_SKIP = /^\/(admin\.html|ask\.html|start\.html|start-phone\.jpg|css\/admin\.css|js\/admin\.js|js\/ask\.js|js\/start\.js|js\/start-qr\.js|nudist\.apk|og\.png|sw\.js)$/;
let swBody = null, buildCache = { at: 0, v: '' };
// Версия интерфейса — хеш всех его файлов. По ней открытое приложение узнаёт, что вышло обновление, и просит обновиться.
// Кеш на 5 секунд: сервер работает долго, а файлы после выкладки меняются — отпечаток должен обновиться сам.
function buildVer() {
  if (Date.now() - buildCache.at > 5000) buildCache = { at: Date.now(), v: webBuild() };
  return buildCache.v;
}
function buildSw() {
  const files = [], hash = crypto.createHash('sha1');
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else { const rel = '/' + path.relative(PUBLIC, f).split(path.sep).join('/'); if (!SW_SKIP.test(rel)) { files.push(rel); hash.update(rel).update(fs.readFileSync(f)); } } } };
  walk(PUBLIC);
  if (process.env.BUILD_SALT) hash.update(process.env.BUILD_SALT);      // для тестов: «выложить новую версию», не меняя файлов
  // Версия кеша оболочки — по ВСЕМ файлам интерфейса и по времени последней правки. Иначе правки в сценариях
  // и стилях не доходили до тех, у кого приложение уже установлено: кеш считал себя свежим, потому что
  // index.html не менялся, и старые файлы оставались на устройстве.
  // Хеш считается один раз, а живёт сервер долго — значит отпечаток должен обновляться сам,
  // иначе после правки файла кеш на устройствах останется прежним до перезапуска сервера.
  let cacheV = '';
  try { let newest = 0; const walk2 = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk2(f); else { const st = fs.statSync(f); if (st.mtimeMs > newest) newest = st.mtimeMs; if (st.size) {} } } }; walk2(PUBLIC); cacheV = crypto.createHash('sha1').update(hash.digest('hex') + ':' + Math.round(newest)).digest('hex').slice(0, 12); }
  catch (e) { cacheV = hash.digest('hex').slice(0, 12); }
  if (process.env.NO_SW) return `self.addEventListener('install',function(){self.skipWaiting()});self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.map(function(x){return caches.delete(x)}))}).then(function(){return self.registration.unregister()}))});`;
  return `// Нудист: кеш оболочки, версия ${cacheV}
var V='nudist-${cacheV}',FILES=${JSON.stringify(files)},SET={};FILES.forEach(function(f){SET[f]=1});
self.addEventListener('install',function(e){e.waitUntil(caches.open(V).then(function(c){return Promise.all(FILES.map(function(f){return fetch(f,{cache:'no-cache',credentials:'same-origin'}).then(function(r){if(!r.ok)throw new Error(f+' '+r.status);return c.put(f,r)})}))}))});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(ks){return Promise.all(ks.filter(function(k){return k.indexOf('nudist-')===0&&k!==V}).map(function(k){return caches.delete(k)}))}).then(function(){return self.clients.claim()}))});
self.addEventListener('message',function(e){if(e.data==='skip')self.skipWaiting()});
self.addEventListener('fetch',function(e){var q=e.request;if(q.method!=='GET')return;var u=new URL(q.url);if(u.origin!==location.origin)return;var p=u.pathname==='/'?'/index.html':u.pathname;if(!SET[p])return;
e.respondWith(caches.open(V).then(function(c){return c.match(p)}).then(function(r){return r||fetch(q)}))});
self.addEventListener('push',function(e){var d={};try{d=e.data?e.data.json():{}}catch(x){}
e.waitUntil(self.registration.showNotification(d.title||'Нудист',{body:d.body||'',tag:d.tag||'nudist',renotify:true,icon:'/icon-192.png',badge:'/icon-192.png',data:{url:d.url||'/'}}))});
self.addEventListener('notificationclick',function(e){e.notification.close();var u=(e.notification.data&&e.notification.data.url)||'/';
e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(function(cs){for(var i=0;i<cs.length;i++){if('focus' in cs[i])return cs[i].focus()}return self.clients.openWindow(u)}))});
`;
}
let swAt = 0;
function serveSw(req, res) {
  // Отдаём свежую версию списка файлов: если в public что-то поменялось, браузер должен это заметить сразу.
  const now2 = Date.now();
  if (!swBody || now2 - swAt > 5000) { swBody = buildSw(); swAt = now2; }
  res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache, max-age=0', 'service-worker-allowed': '/', 'x-content-type-options': 'nosniff' }); res.end(swBody);
}
// ───── загрузки
function serveUpload(req, res, name) {
  if (!/^[\w-]+\.[a-z0-9]{1,8}$/.test(name)) return json(res, 404, { error: 'not found' });
  const file = path.join(C.UPLOADS, name);
  fs.stat(file, async (err, stt) => {
    if (err && Cloud.files && await Cloud.getUpload(name, file)) return serveUpload(req, res, name);   // диск хостинга стёрт — берём из облака
    if (err) return json(res, 404, { error: 'not found' });
    if (Cloud.files && Date.now() - stt.mtimeMs > 3600e3) fs.utimes(file, new Date(), new Date(), () => {});   // отметка «недавно открывали» для чистки кеша
    const ext = name.split('.').pop(), inline = INLINE_UPLOAD.has(ext);
    const q = new URL(req.url, 'http://x').searchParams.get('n');
    const h = { 'content-type': inline ? MIME[ext] : 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'cross-origin-resource-policy': 'same-origin' };
    if (!inline || q) h['content-disposition'] = `${inline && !q ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(q || name)}`;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      let start = range[1] ? parseInt(range[1], 10) : stt.size - parseInt(range[2], 10), end = range[1] && range[2] ? parseInt(range[2], 10) : stt.size - 1;
      start = Math.max(0, start); end = Math.min(end, stt.size - 1);
      if (start > end) { res.writeHead(416, { 'content-range': `bytes */${stt.size}` }); return res.end(); }
      res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${stt.size}`, 'content-length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...h, 'content-length': stt.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}
function handleUpload(req, res) {
  const a = sessionOf(req); if (!a) return json(res, 401, { error: 'Нужна авторизация' });
  if (!db.flags.uploads) return json(res, 403, { error: 'Загрузка файлов отключена администратором' });
  const maxMb = Number(process.env.MAX_UPLOAD_MB) || (C.isPremium(a.u) ? 400 : 100), max = maxMb * 1024 * 1024;
  const len = Number(req.headers['content-length']) || 0;
  const free = C.canImport(a.u), ip = ipOf(req), capMb = UP_MB * (C.isPremium(a.u) ? 3 : 1);      // владельцу и переносу из Telegram ограничения не нужны
  if (!free) {
    try { A.limit('up:' + a.u.id, UP_N, 3600e3); A.limit('upip:' + ip, UP_N * 3, 3600e3); }
    catch (e) { req.resume(); return json(res, 429, { error: 'Слишком много файлов за час. Передохните и попробуйте позже.' }); }
    if (upUsed('u' + a.u.id) + len > capMb * 1048576 || upUsed('i' + ip) + len > capMb * 3 * 1048576) { req.resume(); return json(res, 429, { error: `За час можно загрузить не больше ${capMb} МБ. Попробуйте позже.` }); }
  }
  if (!Cloud.hasRoom(len)) { req.resume(); return json(res, 507, { error: 'Хранилище файлов заполнено. Удалите ненужные треки и клипы или напишите в поддержку.' }); }
  if (len > max) { req.resume(); return json(res, 413, { error: `Файл больше ${maxMb} МБ. ${C.isPremium(a.u) ? '' : 'С Премиумом лимит выше.'}` }); }
  let name = ''; try { name = decodeURIComponent(req.headers['x-name'] || ''); } catch (e) { /* игнор */ }
  name = name.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'file';
  const byMime = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'audio/webm': 'webm', 'video/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'video/mp4': 'mp4' };
  let ext = (/\.([a-z0-9]{1,8})$/i.exec(name) || [])[1] || byMime[(req.headers['content-type'] || '').split(';')[0]] || 'bin';
  ext = ext.toLowerCase();
  const fname = C.id() + crypto.randomBytes(4).toString('hex') + '.' + ext, tmp = path.join(C.UPLOADS, fname);
  const out = fs.createWriteStream(tmp); let size = 0, dead = false;
  req.on('data', d => { size += d.length; if (size > max && !dead) { dead = true; out.destroy(); fs.unlink(tmp, () => {}); json(res, 413, { error: `Файл больше ${maxMb} МБ` }); req.destroy(); } });
  req.pipe(out);
  // Обрыв на середине загрузки. Раньше при обрыве (соединение закрылось до конца файла) поток ещё дописывался,
  // и на диск попадал обрезанный или пустой файл, а клиент получал «всё готово». Такие «битые» треки потом
  // просто молчали. Теперь незавершённая загрузка честно отменяется и не попадает в хранилище.
  req.on('aborted', () => { if (!dead) { dead = true; out.destroy(); fs.unlink(tmp, () => {}); } });
  req.on('close', () => { if (!dead && !req.complete) { dead = true; out.destroy(); fs.unlink(tmp, () => {}); } });
  out.on('finish', async () => {
    if (dead) return;
    // Пустой файл — почти всегда следствие сорванной загрузки. Пусть человек повторит, а не получит нерабочий трек.
    if (!size) { fs.unlink(tmp, () => {}); return json(res, 400, { error: 'Файл пришёл пустым. Попробуйте загрузить ещё раз.' }); }
    if (!free) { upAdd('u' + a.u.id, size); upAdd('i' + ip, size); }
    try { await Cloud.putUpload(fname, tmp); }
    catch (e) { console.error('[cloud] файл не сохранён:', e.message); fs.unlink(tmp, () => {}); return json(res, e.full ? 507 : 502, { error: e.full ? 'Хранилище файлов заполнено. Удалите ненужные треки и клипы или напишите в поддержку.' : 'Не удалось сохранить файл в хранилище. Попробуйте ещё раз.' }); }
    json(res, 200, { url: '/u/' + fname, name, size, mime: (req.headers['content-type'] || 'application/octet-stream').slice(0, 100) });
  });
  out.on('error', () => { if (!dead) { dead = true; json(res, 500, { error: 'Не удалось сохранить файл' }); } });
}

// ───── HTTP
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (p.startsWith('/u/')) return serveUpload(req, res, p.slice(3));
    if (p === '/api/upload' && req.method === 'POST') return handleUpload(req, res);
    if (p === '/api/notify' && req.method === 'GET') { const a = sessionOf(req); if (a) { try { A.limit('notify:' + a.u.id, 90, 60000); } catch (e) { return json(res, 429, { error: 'Слишком часто' }); } } return Push.poll(req, res, url, a, json); }      // лента уведомлений для приложения на Android
    if (p === '/api/health') return json(res, 200, { ok: true, uptime: Math.round(process.uptime()), online: C.conns.size, db: { mb: Math.round((C.metrics.dbBytes || 0) / 104857.6) / 10, saveMs: C.metrics.saveMs || 0, unsavedMs: C.unsavedMs() }, cloud: Cloud.enabled ? { ok: !Cloud.status.lastError, savedAgo: Cloud.status.lastOk ? Math.round((Date.now() - Cloud.status.lastOk) / 1000) : null } : undefined, mirror: Cloud.mirrorStatus(), files: (u => u ? { mb: Math.round(u.bytes / 1048576), maxMb: Math.round(u.max / 1048576), count: u.files } : undefined)(Cloud.usage()) });
    // Одноразовый тикет для WebSocket: страница берёт его по заголовку Authorization, а не токеном в URL.
    // 30 секунд и один раз — перехватить из журнала нечего, повторно не воспользоваться.
    if (p === '/api/ws-ticket' && req.method === 'POST') {
      const s = sessionOf(req);
      if (!s) return json(res, 401, { error: 'Нужен вход' });
      try { A.limit('wst:' + s.u.id, 60, 60e3); } catch (e) { return json(res, 429, { error: 'Слишком часто' }); }
      return json(res, 200, { ticket: WsTicket.issue(A.sid(s.t)), ttl: WsTicket.TTL });      // ключ сеанса в базе = хэш токена
    }
    if (p === '/api/version') return json(res, 200, { build: buildVer(), apk: Push.apkInfo(), cc: countryOf(req), ui: uiLang(req) });      // ui — язык интерфейса для страницы      // что сейчас выложено: интерфейс и сборка для Android
    if (p === '/api/web-list') {      // что входит в интерфейс: приложение обновляет свою копию по этому списку
      // ?build=1 — вместе со списком отдаём отпечаток (сборка APK вшивает его в приложение)
      if (/[?&]build=1(&|$)/.test(req.url || '')) return json(res, 200, webListDoc());
      return json(res, 200, webList());
    }
    if (p === '/api/config') { const t = Date.now(); if (!memberCache || t - memberCache.at > 120000) memberCache = { at: t, n: Object.values(db.users).filter(u => !u.deleted && !u.bot).length }; return json(res, 200, { flags: A.pubFlags(), setup: A.setupNeeded() || undefined, tg: Tg.botName() || undefined, name: 'Нудист', version: '1.0.0', members: memberCache.n }); }
    if (p === '/api/track' && req.method === 'POST') { try { A.limit('trk:' + ipOf(req), 180, 60e3); } catch (e) { return json(res, 429, { error: 'Слишком часто' }); } const b = await readJson(req); return json(res, 200, Funnel.track(String(b.e || b.event || ''), Funnel.cleanUtm(b.utm ? { utm_source: b.utm.src, utm_medium: b.utm.med, utm_campaign: b.utm.cam, utm_content: b.utm.cnt } : b), b.ref, ipOf(req))); }      // статистика посадочной: визит, скачивание, открытие
    if (p === '/api/clientlog' && req.method === 'POST') {      // телефон сообщает, почему приложение не запустилось
      try { A.limit('clog:' + ipOf(req), 20, 600e3); const b = (await readBody(req, 6000)).toString('utf8').replace(/[\r\n]+/g, ' ').slice(0, 1500); console.log('[client]', (req.headers['user-agent'] || '').slice(0, 200), '|', b); } catch (e) { /* лимит или мусор */ }
      return json(res, 200, { ok: true });
    }
    if (p === '/api/yookassa/hook' && req.method === 'POST') { try { A.limit('ykh:' + ipOf(req), 600, 60e3); await Pay.hook(await readJson(req)); } catch (e) { console.warn('[pay] уведомление:', e.message); return json(res, 500, { error: 'retry' }); } return json(res, 200, { ok: true }); }      // уведомления ЮKassa об оплате
    if (p === '/api/tg/health' && req.method === 'GET') return json(res, 200, { ok: true });      // жив ли сайт: телефон проверяет этим адресом обновления и повторной отправкой
  if (p === '/api/tg/hook' && req.method === 'POST') { let code = 200; try { A.limit('tgh:' + ipOf(req), 1200, 60e3); code = Tg.hook(req.headers['x-telegram-bot-api-secret-token'], await readJson(req)); } catch (e) { console.warn('[tg] сообщение боту:', e.message); } return json(res, code, { ok: code === 200 }); }      // сообщения боту от Telegram: вход через Telegram
    if (p === '/api/ask/info' && req.method === 'GET') return json(res, 200, Ask.info(url.searchParams.get('u'), ipOf(req)));
    if (p === '/api/ask' && req.method === 'POST') return json(res, 200, Ask.send(await readJson(req), ipOf(req)));
    if (p === '/api/ask/mine' && req.method === 'POST') return json(res, 200, Ask.asked((await readJson(req)).items, ipOf(req)));
    // Оплата из магазинной сборки: страница /buy в браузере не имеет нашего соединения, поэтому два
    // узких маршрута. Доступ даёт сама одноразовая ссылка (её ключ), а не сеанс. Лимиты — против перебора.
    if ((p === '/api/pay/site' || p === '/api/pay/pay') && req.method === 'POST') {
      const paying = p.endsWith('/pay');
      try {
        A.limit('buyl:' + ipOf(req), paying ? 8 : 30, 600e3);
        const r = await R.H[paying ? 'pay.pay' : 'pay.site']({}, await readJson(req));
        return json(res, 200, r || {});
      } catch (e) {
        if (e instanceof C.PubError) return json(res, 400, { error: e.message });
        console.error('[buy]', e); return json(res, 500, { error: 'Внутренняя ошибка' });
      }
    }
    if (p.startsWith('/api/admin/')) { const r = await Adm.httpApi(p, req.headers.authorization, req.method, req.method === 'POST' ? await readJson(req) : null); return json(res, r.code, r.body); }
    if (p.startsWith('/api/')) {
      const fn = A.api[p.slice(5)];
      if (!fn && req.method === 'POST') {
        // Запасной путь для онлайн-игр, открытых прямо в браузере (без мессенджера вокруг):
        // те же методы, что и по WebSocket, но по обычному запросу — с тем же входом по токену.
        const m = p.slice(5);
        if (/^rp\./.test(m) && R.H[m]) {
          const body = await readJson(req);
          const ses = sessionOf(req);
          if (!ses || !ses.u) return json(res, 401, { error: 'Нужна авторизация' });
          try {
            // Только методы чтения и правил «про себя». Удаление аккаунта и чатов по обычному запросу — нет:
            // такая кнопка не должна срабатывать без явного действия в интерфейсе (мессенджер-«линк» мог бы её дёрнуть).
            if (!/^me\.(set|tg|bind|ghost|incog|near|quiet|notif|settings|list|sync)/.test(m)) return json(res, 403, { error: 'Это действие доступно только из приложения (по защищённому соединению)' });
            const r = await R.H[m]({ uid: ses.u.id, id: 'http:' + ses.u.id + ':' + Date.now(), send: () => {}, raw: () => {} }, body || {});
            return json(res, 200, r || {});
          } catch (e) {
            if (e instanceof C.PubError) return json(res, 400, { error: e.message });
            console.error('[http rpc]', m, e); return json(res, 500, { error: 'Внутренняя ошибка' });
          }
        }
      }
      if (!fn || req.method !== 'POST') return json(res, 404, { error: 'not found' });
      const body = await readJson(req);
      return json(res, 200, await fn(body, { ip: ipOf(req), ua: req.headers['user-agent'] || '' }));
    }
    const bm = /^\/bot([^/]+)\/(\w+)$/.exec(p);
    if (bm) { const q = { ...Object.fromEntries(url.searchParams), ...(req.method === 'POST' ? await readJson(req) : {}) }; const r = await B.botApi(decodeURIComponent(bm[1]), bm[2], q); return json(res, r.code, r.body); }
    const hm = /^\/hook\/([\w-]+)\/([\w-]+)$/.exec(p);
    if (hm && req.method === 'POST') { A.limit('hook:' + hm[1], 30, 10000); const m = G.runHook(hm[1], hm[2], await readJson(req)); return json(res, 200, { ok: true, id: m.id }); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    if (p === '/sw.js') return serveSw(req, res);
    if (p === '/' || p === '/index.html') return serveIndex(req, res);
    if (p === '/admin' || p === '/admin/') return serveStatic(req, res, 'admin.html');
    if (/^\/(start|download)\/?$/.test(p)) return serveStatic(req, res, 'start.html');
    if (/^\/(privacy|policy)\/?$/.test(p)) return serveStatic(req, res, 'privacy.html');      // политика конфиденциальности   // страница для новых людей: скачать APK
    // /rules — правила сообщества. Отдельной страницы нет: правила живут в оферте, раздел 5А («Правила контента и возраст»).
    // Ссылку на /rules просит RuStore и её же дают в карточке приложения — ведём сразу на нужный раздел, а не в 404.
    if (/^\/(rules|pravila|community|guidelines)\/?$/.test(p)) { res.writeHead(302, { location: '/offer#content', 'cache-control': 'no-store' }); return res.end(); }
    // Оплата из приложения в браузере: магазинная сборка присылает сюда одноразовую ссылку (правило 9.1).
    if (/^\/buy\/?$/.test(p)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
      return res.end(req.method === 'HEAD' ? undefined : Pay.buyPage());
    }
    const shop = /^\/(pay|tariffs|prices)\/?$/.test(p) ? 'pay' : /^\/(offer|oferta|terms)\/?$/.test(p) ? 'offer' : /^\/(contacts|rekvizity|requisites)\/?$/.test(p) ? 'contacts' : '';      // цены, оферта, реквизиты — открытые страницы платных услуг
    if (shop) {
      const body = shop === 'pay' ? await Pay.payPage(url.searchParams.get('order')) : shop === 'offer' ? Pay.offerPage() : Pay.contactsPage();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    const pm = /^\/p\/([\w.-]{1,90})\/?$/.exec(p);      // открытая страница одной записи: ею делятся за пределами «Нудиста»
    if (pm) {
      try { A.limit('pp:' + ipOf(req), 180, 60e3); } catch (e) { res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Слишком часто. Передохните минутку.'); }
      const host = String(req.headers.host || '').replace(/[^\w.:-]/g, ''), proto = /^https?$/.test(req.headers['x-forwarded-proto'] || '') ? req.headers['x-forwarded-proto'] : (process.env.RENDER ? 'https' : 'http');
      const r = Share.page(pm[1], proto + '://' + host, url.searchParams.get('r'));
      res.writeHead(r.code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' });
      return res.end(req.method === 'HEAD' ? undefined : r.html);
    }
    if (/^\/q\/[\w.-]{1,40}\/?$/.test(p)) return serveStatic(req, res, 'ask.html');      // «Голая правда»: страница анонимного вопроса
    // Выпуски приложения лежат вне git (server/release.js): /nudist.apk, /releases, /releases/<код>/nudist.apk
    if (ServeApk.handle(req, res, C.ROOT, json, p)) return;
    return serveStatic(req, res, p);
  } catch (e) {
    if (e instanceof C.PubError) return json(res, 400, { error: e.message });
    console.error('[http]', e); if (!res.headersSent) json(res, 500, { error: 'Внутренняя ошибка. Мы уже краснеем.' });
  }
});

// ───── WebSocket
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws') return socket.destroy();
  // Чужой сайт не должен открывать сокет от имени нашего человека (CSWSH). Проверяем Origin до всего.
  const goodHosts = [String(process.env.SITE_URL || '').replace(/^https?:\/\//, '').replace(/\/+$/, '')];
  if (!WsTicket.originOk(req, goodHosts)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
  // Сначала одноразовый тикет (его выдаёт /api/ws-ticket по заголовку Authorization — токен не попадает
  // в журналы). Старый ?token= оставлен для уже установленных сборок, но браузеру с чужим Origin им
  // больше не пройти: Origin проверен выше, а браузер его всегда присылает.
  // В базе ключ сеанса — хэш токена (A.sid). Тикет поэтому хранит не токен, а сразу ключ сеанса:
  // так его не надо хэшировать второй раз и не надо держать сам токен где-то ещё.
  const ticket = url.searchParams.get('ticket');
  const key = ticket ? WsTicket.redeem(ticket) : A.sid(url.searchParams.get('token'));
  const s = db.sessions[key], u = s && db.users[s.user];
  wss.handleUpgrade(req, socket, head, ws => {
    if (!s || !u || u.deleted || u.banned) { ws.send(JSON.stringify({ ev: 'session.killed', d: { reason: u && u.banned ? 'Аккаунт заблокирован' : 'Сеанс недействителен' } })); return ws.close(); }
    onConnect(ws, key, s, u, ipOf(req), String(req.headers['user-agent'] || ''));
  });
});
function presence(u, online) { for (const uid of C.audience(u)) if (C.canSee(u, uid, 'lastSeen')) emit(uid, 'presence', { user: u.id, online, seen: u.seen }); }
function initData(c) {
  const u = db.users[c.uid], chats = C.userChats(u), users = {};
  const add = i => { if (i && !users[i] && db.users[i]) users[i] = C.pubUser(db.users[i], u.id); };
  const views = chats.map(ch => { const v = C.chatView(ch, u.id); add(v.peer); if (v.last) add(v.last.from); return v; });
  (u.contacts || []).forEach(add); add(db.meta.sys);
  const rooms = G.roomsFor(u.id); rooms.forEach(r => r.peers.forEach(p => add(p.user)));
  return { me: C.selfUser(u), settings: u.settings || null, chats: views, servers: (u.servers || []).map(sid => db.servers[sid]).filter(Boolean).map(s => G.serverView(s, u.id)), users, flags: A.pubFlags(), tg: Tg.botName() || undefined, rooms, conn: c.id, session: db.sessions[c.token].id, sys: db.meta.sys, time: now(), prices: { premium: R.PREMIUM_PRICE, boost: R.BOOST_PRICE, leaf: R.LEAF } };
}
function onConnect(ws, tok, sess, u, ip, ua) {
  const c = { id: C.id(), uid: u.id, token: tok, ip, ua: ua || '', ws, alive: true, n: 0, raw: s => { if (ws.readyState === 1) ws.send(s); }, send: (ev, d) => c.raw(JSON.stringify({ ev, d })), close: () => ws.close() };
  const first = !C.conns.has(u.id);
  if (first) C.conns.set(u.id, new Set());
  C.conns.get(u.id).add(c); C.connById.set(c.id, c);
  sess.seen = now(); if (!u.hideMeta) sess.ip = ip; u.seen = now(); C.touchDau(u.id);
  // отметка «доставлено» для личных чатов
  for (const cid of u.chats || []) { const ch = db.chats[cid]; if (ch && (ch.type === 'dm' || ch.type === 'secret') && ch.members[u.id]) { const s = C.st(ch, u.id); if ((s.deliv || 0) < ch.seq) { s.deliv = ch.seq; for (const o in ch.members) if (o !== u.id) emit(o, 'deliv', { chat: ch.id, seq: ch.seq }); } } }
  // Если данные человека почему-то не собираются, входить он всё равно должен: отдаём минимум, а не молча висим.
  let hello; try { hello = { ...initData(c), build: buildVer() }; } catch (e) {
    console.warn('[init] не собрались данные, отдаю минимум:', e.message);
    hello = { me: C.pubUser(u, u.id), settings: u.settings || null, chats: [], servers: [], users: {}, flags: A.pubFlags(), conn: c.id, sys: db.meta.sys, time: now(), partial: 1, prices: { premium: R.PREMIUM_PRICE, boost: R.BOOST_PRICE, leaf: R.LEAF } };
  }
  c.send('init', hello);
  if (first) presence(u, true);
  save();
  ws.on('pong', () => { c.alive = true; });
  // Всё, что приходит от клиента, разбираем внутри try: одна кривая посылка или ошибка в навыке не должна
  // ронять сервер целиком (а раньше падала именно так — и у всех пропадала связь).
  ws.on('message', data => onMessage(c, data).catch(e => { C.metrics.errors++; console.error('[msg]', e && e.message); }));
  async function onMessage(c, data, isBinary) {
    if (isBinary) return G.audio(c, data); // звук звонка, идущий через сервер
    let q; try { q = JSON.parse(data.toString()); } catch (e) { return; }
    if (!q || typeof q.m !== 'string') return;
    // У стола и в комнате рейва своя частота (в server/cards.js и server/rave.js): партия — это десятки быстрых
    // «положить карту / обновить состояние», и общий счётчик на соединение честную игру рвал. Всё остальное — как раньше.
    if (!/^(cards|rave)\./.test(q.m) && ++c.n > 80) return c.raw(JSON.stringify({ id: q.id, e: 'Слишком много запросов. Помедленнее, мы записываем.' }));
    const h = R.H[q.m]; C.metrics.rpc++; minuteCount++;
    if (!h) return c.raw(JSON.stringify({ id: q.id, e: 'Неизвестный метод ' + q.m }));
    if (!db.users[c.uid] || db.users[c.uid].deleted) return;
    try { const r = await h(c, q.p && typeof q.p === 'object' ? q.p : {}); c.raw(JSON.stringify({ id: q.id, r: r === undefined ? null : r })); }
    catch (e) {
      C.metrics.errors++;
      if (e instanceof C.PubError) c.raw(JSON.stringify({ id: q.id, e: e.message }));
      else { console.error('[rpc]', q.m, e); c.raw(JSON.stringify({ id: q.id, e: 'Внутренняя ошибка сервера. Мы уже краснеем.' })); }
    }
  }
  ws.on('close', () => {
    G.dropConn(c); Hub.dropConn(c); Rave.dropConn(c); Rp.dropConn(c); Cards.resetRate(u.id); C.connById.delete(c.id);
    const set = C.conns.get(u.id); if (set) { set.delete(c); if (!set.size) { C.conns.delete(u.id); const cur = db.users[u.id]; if (cur && !cur.deleted) { cur.seen = now(); presence(cur, false); save(); } } }
  });
  ws.on('error', () => {});
}
let minuteCount = 0;

// ───── фоновые задачи
setInterval(() => { for (const set of C.conns.values()) for (const c of set) { c.n = 0; } }, 1000).unref();
// Готовые сообщества для творческих людей и айтишников — один раз при старте, если их ещё нет.
setTimeout(() => { try { GuildsSeed.ensure(); } catch (e) { console.warn('[guilds]', e.message); } }, 4000).unref?.();
setInterval(() => { for (const set of C.conns.values()) for (const c of set) { if (!c.alive) { c.ws.terminate(); continue; } c.alive = false; try { c.ws.ping(); } catch (e) { /* закрыт */ } const s = db.sessions[c.token]; if (s) s.seen = now(); } }, 30000).unref();
setInterval(() => {
  const t = now();
  // исчезающие сообщения
  if (C.expiring.length) { const due = {}; for (let i = C.expiring.length - 1; i >= 0; i--) { const e = C.expiring[i]; if (e.at <= t) { (due[e.c] = due[e.c] || []).push(e.i); C.expiring.splice(i, 1); } } for (const cid in due) if (db.chats[cid]) C.deleteMessages(db.chats[cid], due[cid]); }
  // отложенные сообщения
  for (let i = db.scheduled.length - 1; i >= 0; i--) { const s = db.scheduled[i]; if (s.at > t) continue; db.scheduled.splice(i, 1); const ch = db.chats[s.chat]; if (ch && C.isMember(ch, s.from)) { try { C.postMessage(ch, s.from, s.p); } catch (e) { console.error('[sched]', e.message); } emit(s.from, 'sched.sent', { id: s.id, chat: s.chat }); } save(); }
  // капча в группах и завершение опросов по таймеру
  for (const ch of Object.values(db.chats)) {
    if (ch.caps) for (const uid in ch.caps) if (ch.caps[uid].exp < t) { const cap = ch.caps[uid]; delete ch.caps[uid]; C.deleteMessages(ch, [cap.m]); if (ch.members[uid] && ch.members[uid].pending) { C.service(ch, uid, 'не прошёл(ла) проверку вовремя'); C.removeFromChat(ch, uid); } save(); }
  }
}, 1000).unref();
setInterval(() => {
  C.metrics.perMin.push(minuteCount); minuteCount = 0; if (C.metrics.perMin.length > 60) C.metrics.perMin.shift();
  G.eventReminders(); Seed.factJob();
  try { Streak.remind(); require('./retain').digest(); require('./community').tick(); } catch (e) { console.error('[community]', e.message); }
  const t = now();
  for (const u of Object.values(db.users)) if (u.status && u.status.until && u.status.until < t) { u.status = undefined; C.broadcastUser(u); save(); }
  // истёкшие опросы — разослать финальное состояние
  for (const cid in db.msgs) for (const m of db.msgs[cid].slice(-200)) if (m.poll && m.poll.closeAt && m.poll.closeAt < t && !m.poll.closed) { m.poll.closed = true; if (db.chats[cid]) C.updateMsg(db.chats[cid], m); }
}, 60000).unref();
setInterval(() => B.pollRss().catch(e => console.error('[rss]', e.message)), 10 * 60000).unref();
setInterval(() => { // автоудаление неактивных аккаунтов, чистка старой статистики
  const t = now();
  for (const u of Object.values(db.users)) if (!u.bot && !u.deleted && !C.isOnline(u.id) && u.seen && t - u.seen > (u.autodelete || 6) * 30 * 864e5) { console.log('[autodelete]', u.username || u.id); A.deleteUser(u); }
  const keep = new Set(); for (let i = 0; i < 60; i++) keep.add(C.today(t - i * 864e5)); for (const k of Object.keys(db.daily)) if (!keep.has(k)) delete db.daily[k];
  for (const k of Object.keys(db.invites)) if (db.invites[k].exp && db.invites[k].exp < t - 864e5) delete db.invites[k];
  save();
}, 3600e3).unref();

Seed.seed();
try { Seed.ensureGuide(); } catch (e) { console.error('[guide]', e.message); }
try { require('./community').tick(); } catch (e) { console.error('[community]', e.message); }
try { Seed.ensureTrueFriends(); } catch (e) { console.error('[friends]', e.message); }
try { Streak.seedAll(); } catch (e) { console.error('[streak]', e.message); }
const HOST = process.env.HOST || '0.0.0.0';
server.on('error', e => { console.error('[fatal] сервер не запустился:', e.message); process.exit(1); });
server.listen(PORT, HOST, () => console.log(`🍃 «Нудист» запущен: http://${HOST}:${PORT}  (админка: /admin)`));
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  if (stopping) return; stopping = true;
  if (db.meta) db.meta.savedAt = Date.now();
  C.flushSync();
  Cloud.final(JSON.stringify(db)).catch(e => console.error('[cloud]', e.message)).finally(() => process.exit(0));
});
// ───── не засыпать на бесплатных хостингах (Render усыпляет сервис после 15 минут без входящих запросов)
// KEEP_AWAKE: не задано — будим себя круглые сутки, кроме 02:00–06:00 по Москве (экономия бесплатных часов); always — без ночной паузы; off — выключено.
{
  const self = (process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''), mode = (process.env.KEEP_AWAKE || '').toLowerCase();
  if (self && mode !== 'off' && typeof fetch === 'function') {
    const ping = () => {
      const h = (new Date().getUTCHours() + 3) % 24;
      if (mode !== 'always' && h >= 2 && h < 6 && !C.conns.size) return;
      fetch(self + '/api/health', { headers: { 'user-agent': 'nudist-keep-awake' }, signal: AbortSignal.timeout(20000) }).then(r => r.arrayBuffer()).catch(e => console.error('[keep-awake]', e.message));
    };
    setInterval(ping, 5 * 60000).unref();
    console.log('[keep-awake] сервис будит сам себя: ' + self);
  }
}
process.on('uncaughtException', e => console.error('[fatal]', e));
process.on('unhandledRejection', e => console.error('[rejection]', e));
