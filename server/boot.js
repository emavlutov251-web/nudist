'use strict';
// Точка входа. Если задано облачное хранилище, сначала скачивает оттуда базу, и только потом запускает сервер.
if (/^https?:\/\//.test(process.env.MOVED_TO || '')) { require('./moved'); return; }      // сервис переехал: на этом адресе только заглушка-переезд, база не открывается
const Cloud = require('./cloud');
(async () => {
  try { await Cloud.restore(); }      // без облака ничего не делает; если основное хранилище недоступно, берёт копию из S3
  catch (e) { console.error('[fatal] базу взять неоткуда (ни Supabase, ни копия в S3 не ответили), сервер не запущен, чтобы не затереть её пустой:', e.message); process.exit(1); }
  Cloud.initFiles();
  // Выпуск приложения: если на сервер его не положили по scp (нет ключа в CI), забираем сами из
  // GitHub Releases. Делается в фоне и не задерживает запуск: без APK сайт работает, а «выпусков нет»
  // лучше, чем «сайт не поднялся».
  try {
    const Release = require('./release');
    Release.fetchFromReleases(require('path').join(__dirname, '..'), msg => console.log(msg))
      .then(r => { if (r && !r.skipped) console.log('[apk] сейчас раздаётся выпуск ' + r.code); })
      .catch(e => console.error('[apk]', e.message));
  } catch (e) { console.error('[apk]', e.message); }
  require('./index.js');
})();
