#!/bin/bash
# Установка сервера RMS Panel на Ubuntu 24.04 LTS и новее.
# Запуск из папки с программой: sudo bash deploy/install.sh
# Повторный запуск безопасен: настройки и список комнат сохраняются.
set -euo pipefail

APP=/opt/rms-panel
CONF=/etc/rms-panel
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

step() { echo; echo "==> $*"; }
die() { echo "ОШИБКА: $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "запустите через sudo: sudo bash deploy/install.sh"
[ "$SRC" = "$APP" ] || die "программа должна лежать в $APP, а сейчас она в $SRC"

step "Устанавливаю пакеты"
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs npm nginx openssl ufw curl
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 18 ] || die "нужен Node.js 18 или новее, установлен $(node -v). Используйте Ubuntu 24.04"

step "Создаю системного пользователя и папки"
id rms-panel >/dev/null 2>&1 || useradd --system --user-group --home-dir "$APP" --no-create-home --shell /usr/sbin/nologin rms-panel
mkdir -p "$APP/data" "$APP/public/uploads" "$CONF"
chown -R rms-panel:rms-panel "$APP/data" "$APP/public/uploads"
chmod 750 "$APP/data"
if [ ! -f "$CONF/rms-panel.env" ]; then
    cp "$APP/deploy/rms-panel.env.example" "$CONF/rms-panel.env"
    sed -i 's/\r$//' "$CONF/rms-panel.env"
fi
chown root:root "$CONF/rms-panel.env"
chmod 600 "$CONF/rms-panel.env"

step "Устанавливаю зависимости программы"
cd "$APP"
npm ci --omit=dev --no-audit --no-fund

step "Настраиваю автозапуск"
cat > /etc/systemd/system/rms-panel.service <<'UNIT'
[Unit]
Description=RMS Panel
After=network-online.target
Wants=network-online.target

[Service]
User=rms-panel
Group=rms-panel
WorkingDirectory=/opt/rms-panel
EnvironmentFile=/etc/rms-panel/rms-panel.env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/opt/rms-panel/data /opt/rms-panel/public/uploads

[Install]
WantedBy=multi-user.target
UNIT

cat > /usr/local/bin/rms-panel-check <<'CHECK'
#!/bin/bash
# Проверка связи с Exchange: rms-panel-check room1@company.ru
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
exec systemd-run --quiet --pipe --wait --collect -p User=rms-panel \
    -p EnvironmentFile=/etc/rms-panel/rms-panel.env \
    -p WorkingDirectory=/opt/rms-panel /usr/bin/node tools/check-ews.js "$@"
CHECK
chmod 755 /usr/local/bin/rms-panel-check

step "Настраиваю веб-сервер"
if [ ! -f /etc/nginx/rms-panel.htpasswd ]; then
    echo "Придумайте пароль для входа в админку (логин: admin)."
    while true; do
        read -r -s -p "Пароль: " p1; echo
        read -r -s -p "Ещё раз: " p2; echo
        if [ "${#p1}" -lt 8 ]; then echo "Минимум 8 символов."; continue; fi
        if [ "$p1" != "$p2" ]; then echo "Пароли не совпали."; continue; fi
        break
    done
    printf 'admin:%s\n' "$(printf '%s' "$p1" | openssl passwd -apr1 -stdin)" > /etc/nginx/rms-panel.htpasswd
fi
chown root:www-data /etc/nginx/rms-panel.htpasswd
chmod 640 /etc/nginx/rms-panel.htpasswd

cat > /etc/nginx/sites-available/rms-panel <<'NGINX'
server {
    listen 80 default_server;
    server_name _;
    client_max_body_size 12m;

    proxy_set_header Host $host;
    proxy_read_timeout 60s;

    # Админка: только по паролю
    location / {
        auth_basic "RMS Panel";
        auth_basic_user_file /etc/nginx/rms-panel.htpasswd;
        proxy_pass http://127.0.0.1:8085;
    }

    # Страницы для панелей: без пароля
    location ~ ^/(room|fonts|uploads|apk)/ {
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:8085;
    }
}
NGINX
ln -sf /etc/nginx/sites-available/rms-panel /etc/nginx/sites-enabled/rms-panel
rm -f /etc/nginx/sites-enabled/default
nginx -t

step "Настраиваю сетевой экран"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw --force enable >/dev/null

step "Запускаю"
systemctl daemon-reload
systemctl enable -q rms-panel nginx
systemctl restart rms-panel
systemctl reload-or-restart nginx

for _ in $(seq 1 15); do
    curl -fs -o /dev/null http://127.0.0.1:8085/admin && break
    sleep 1
done
curl -fs -o /dev/null http://127.0.0.1:8085/admin || { journalctl -u rms-panel -n 20 --no-pager; die "сервер не запустился, причина выше"; }

echo
echo "ГОТОВО. Админка: http://$(hostname -I | awk '{print $1}')/admin   логин: admin"
echo "Дальше: впишите данные Exchange командой  sudo nano $CONF/rms-panel.env"
