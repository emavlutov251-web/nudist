#!/usr/bin/env bash
# Автообновление сервера с GitHub. Ставит таймер: раз в две минуты смотрит ветку (по умолчанию release) и, если она сдвинулась,
# забирает код, проверяет синтаксис и перезапускает службу. Ветку release двигает GitHub Actions только после успешных проверок,
# так что на сервер попадает только то, что прошло тесты. Ключи и доступы для этого не нужны (репозиторий открытый).
#
#   sudo bash deploy/auto-update.sh https://github.com/ИМЯ/nudist.git [ветка]
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Запустите от root: sudo bash $0 $*"; exit 1; }
REPO="${1:?Укажите адрес репозитория}"; BRANCH="${2:-release}"
command -v git >/dev/null || { apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git >/dev/null; }
cat > /usr/local/bin/nudist-update <<U
#!/bin/sh
set -e
SRC=/opt/nudist-src; APP=/opt/nudist
[ -d "\$SRC/.git" ] || git clone -q --depth 1 -b "$BRANCH" "$REPO" "\$SRC"
cd "\$SRC"
git fetch -q --depth 1 origin "$BRANCH"
NEW=\$(git rev-parse FETCH_HEAD); OLD=\$(cat "\$APP/.rev" 2>/dev/null || true)
[ "\$NEW" = "\$OLD" ] && exit 0
git reset -q --hard FETCH_HEAD
for f in server/*.js; do node --check "\$f"; done
# Точка возврата: помним, что было до обновления. Если служба не поднялась — сами откатываемся,
# иначе сервер молча лежит, пока кто-нибудь не посмотрит журнал.
PREV=\$(cat "\$APP/.rev-prev" 2>/dev/null || true)
# Снимок базы перед каждой выкладкой: код откатить легко, данные — нет. Храним 10 последних
# (по одной на выкладку). База лежит НЕ в каталоге кода: DATA_DIR задан в /etc/nudist.env
# (/var/lib/nudist), поэтому APP/data здесь не бывает — берём путь из того же файла, что и служба.
# У копий прежний владелец и права: чужой файл после восстановления сервер не прочтёт.
if [ -f "$ENVF" ]; then . "$ENVF" 2>/dev/null || true; fi
D="\${DATA_DIR:-/var/lib/nudist}"
# Общий предел: 10 копий, но не больше \$LIMIT_MB мегабайт всего (база растёт — 50 МБ × 10 = 500 МБ).
LIMIT_MB=256
# Путь к базе ищем по порядку: DATA_DIR из окружения службы → /etc/nudist.env → /var/lib/nudist → data рядом
# с кодом (так её кладёт локальный запуск). Молча пропустить снимок нельзя: это и есть страховка выкладки.
for CAND in "\$D" "$DATA" "\$APP/data"; do [ -n "\$CAND" ] && [ -f "\$CAND/db.json" ] && { D="\$CAND"; break; }; done
if [ -f "\$D/db.json" ]; then
  BK="\$D/backup-db"; mkdir -p "\$BK"
  STAMP=\$(date -u +%Y%m%d-%H%M%S)
  cp -p "\$D/db.json" "\$BK/db.json.\${OLD:-pre}-\$STAMP" 2>/dev/null || true
  # Копии принадлежат службе (nudist), а обновление идёт от root: без этого каталог стал бы root:root,
  # и после восстановления сервер не смог бы прочитать собственную базу.
  chown --reference="\$D/db.json" "\$BK" "\$BK/db.json.\${OLD:-pre}-\$STAMP" 2>/dev/null || true
  ls -1t "\$BK"/db.json.* 2>/dev/null | tail -n +11 | xargs -r rm -f
  while [ "\$(du -sm "\$BK" 2>/dev/null | cut -f1)" -gt "\$LIMIT_MB" ]; do
    ls -1t "\$BK"/db.json.* 2>/dev/null | tail -1 | xargs -r rm -f
  done
  logger -t nudist-update "снимок базы: \$BK/db.json.\${OLD:-pre}-\$STAMP (всего \$(du -sh "\$BK" | cut -f1))"
fi
[ -n "\$OLD" ] && echo "\$OLD" > "\$APP/.rev-prev"
rsync -a --delete --exclude data --exclude android --exclude node_modules --exclude .git --exclude .rev --exclude .rev-prev --exclude releases ./ "\$APP"/
echo "\$NEW" > "\$APP/.rev"; chown -R root:root "\$APP"; chmod -R a+rX "\$APP"
systemctl restart nudist
# Ждём, пока сервер ответит (до 30 с), и только тогда считаем обновление удавшимся.
OK=""
for i in \$(seq 1 30); do curl -fsS --max-time 2 http://127.0.0.1:3000/api/health >/dev/null 2>&1 && { OK=1; break; }; sleep 1; done
if [ -z "\$OK" ] && [ -n "\$OLD" ]; then
  logger -t nudist-update "обновление до \$NEW не поднялось — возвращаю \$OLD"
  git reset -q --hard "\$OLD" || true
  rsync -a --delete --exclude data --exclude android --exclude node_modules --exclude .git --exclude .rev --exclude .rev-prev --exclude releases ./ "\$APP"/ || true
  echo "\$OLD" > "\$APP/.rev"
  systemctl restart nudist
  logger -t nudist-update "откат на \$OLD выполнен"
  exit 1
fi
logger -t nudist-update "обновлено до \$NEW"
# Выпуск приложения мог обновиться вместе с сервером: если сервер не может его раздавать (нет /nudist.apk),
# просим его забрать файл из GitHub Releases и пишем в журнал, что получилось.
if ! curl -fsS --max-time 3 -o /dev/null "http://127.0.0.1:3000/nudist.apk" 2>/dev/null; then
  ( cd "$APP" && node -e "require('./server/release').fetchFromReleases('$APP', console.log).then(r=>{if(r&&!r.skipped)console.log('[apk] выпуск '+r.code)})" || true ) 2>&1 | logger -t nudist-update
fi
U
chmod 755 /usr/local/bin/nudist-update
cat > /etc/systemd/system/nudist-update.service <<'U'
[Unit]
Description=Nudist update from GitHub
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/bin/nudist-update
U
cat > /etc/systemd/system/nudist-update.timer <<'U'
[Unit]
Description=Nudist update check every two minutes
[Timer]
OnBootSec=3min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
U
systemctl daemon-reload
systemctl enable --now nudist-update.timer >/dev/null
echo "Автообновление включено: ветка $BRANCH, проверка раз в две минуты. Журнал: journalctl -t nudist-update"
