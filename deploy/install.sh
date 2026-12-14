#!/bin/bash
# Установка сервера RMS Panel на Ubuntu 24.04 LTS.
# Запуск: cd /opt/rms-panel && sudo bash deploy/install.sh
# Повторный запуск безопасен: настройки, пароли и список комнат сохраняются.
set -euo pipefail

APP=/opt/rms-panel
CONF=/etc/rms-panel
NODE_MAJOR=24
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

step() { echo; echo "==> $*"; }
die() { echo; echo "ОШИБКА: $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "запустите через sudo: sudo bash deploy/install.sh"
[ "$SRC" = "$APP" ] || die "программа должна лежать в $APP, а сейчас она в $SRC"
command -v apt-get >/dev/null || die "нужна Ubuntu Server 24.04 LTS"
export DEBIAN_FRONTEND=noninteractive

step "1/7 Пакеты"
apt-get update -q
apt-get install -y -q nginx openssl ufw curl ca-certificates gnupg

step "2/7 Node.js $NODE_MAJOR"
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ "$(node_major)" -lt 20 ]; then
    key=/usr/share/keyrings/nodesource.gpg
    curl -fsSL --retry 3 https://deb.nodesource.com/gpgkey/nodesource.gpg.key | gpg --dearmor --yes -o "$key" \
        || die "нет доступа к deb.nodesource.com. Откройте его на время установки и повторите команду"
    chmod 644 "$key"
    echo "deb [signed-by=$key] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
    apt-get update -q
    apt-get install -y -q nodejs
fi
[ "$(node_major)" -ge 20 ] || die "нужен Node.js 20 или новее, установлен $(node -v)"
echo "Node.js $(node -v)"

step "3/7 Системный пользователь и папки"
id rms-panel >/dev/null 2>&1 || useradd --system --user-group --home-dir "$APP" --no-create-home --shell /usr/sbin/nologin rms-panel
mkdir -p "$APP/data" "$APP/public/uploads" "$CONF/tls"
chown -R rms-panel:rms-panel "$APP/data" "$APP/public/uploads"
chmod 750 "$APP/data"
if [ ! -f "$CONF/rms-panel.env" ]; then
    install -m 600 "$APP/deploy/rms-panel.env.example" "$CONF/rms-panel.env"
    sed -i 's/\r$//' "$CONF/rms-panel.env"
    tz="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
    case "$tz" in ''|UTC|Etc/*) tz=Europe/Moscow; timedatectl set-timezone "$tz" || true ;; esac
    sed -i "s|^TZ=.*|TZ='$tz'|" "$CONF/rms-panel.env"
fi
chown root:root "$CONF/rms-panel.env"
chmod 600 "$CONF/rms-panel.env"

step "4/7 Зависимости программы"
cd "$APP"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund

step "5/7 Автозапуск"
cat > /etc/systemd/system/rms-panel.service <<'UNIT'
[Unit]
Description=RMS Panel
After=network-online.target
Wants=network-online.target

[Service]
User=rms-panel
Group=rms-panel
WorkingDirectory=/opt/rms-panel
Environment=NODE_ENV=production
EnvironmentFile=/etc/rms-panel/rms-panel.env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
UMask=0077
NoNewPrivileges=true
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
PrivateTmp=true
PrivateDevices=true
RestrictSUIDSGID=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
ReadWritePaths=/opt/rms-panel/data /opt/rms-panel/public/uploads

[Install]
WantedBy=multi-user.target
UNIT

cat > /usr/local/bin/rms-panel-check <<'CHECK'
#!/bin/bash
# Проверка связи с календарями: rms-panel-check [room1@company.ru]
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
exec systemd-run --quiet --pipe --wait --collect -p User=rms-panel \
    -p EnvironmentFile=/etc/rms-panel/rms-panel.env \
    -p WorkingDirectory=/opt/rms-panel /usr/bin/node tools/check.js "$@"
CHECK
cat > /usr/local/bin/rms-panel-exchange <<'EX'
#!/bin/bash
# Мастер подключения к Exchange
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
exec bash /opt/rms-panel/deploy/exchange.sh "$@"
EX
cat > /usr/local/bin/rms-panel-caldav <<'DAV'
#!/bin/bash
# Показать адреса календарей CalDAV (Яндекс 360, RuPost, Nextcloud)
read -r -p "Сервер CalDAV, например caldav.yandex.ru: " server
read -r -p "Логин (почта целиком): " user
read -r -s -p "Пароль приложения (не виден при вводе): " CALDAV_PASSWORD; echo
export CALDAV_PASSWORD
exec /usr/bin/node /opt/rms-panel/tools/caldav-list.js "$server" "$user"
DAV
chmod 755 /usr/local/bin/rms-panel-{check,exchange,caldav}

step "6/7 Веб-сервер и вход в админку"
if [ ! -f /etc/nginx/rms-panel.htpasswd ]; then
    echo "Придумайте пароль для входа в админку (логин: admin)."
    echo "Символы при вводе не видны, это нормально."
    while true; do
        read -r -s -p "Пароль: " p1 || die "нужен ввод с клавиатуры"; echo
        read -r -s -p "Ещё раз: " p2 || die "нужен ввод с клавиатуры"; echo
        if [ "${#p1}" -lt 12 ]; then echo "Минимум 12 символов."; continue; fi
        if [ "$p1" != "$p2" ]; then echo "Пароли не совпали."; continue; fi
        break
    done
    ( umask 077; printf 'admin:%s\n' "$(printf '%s' "$p1" | openssl passwd -6 -stdin)" > /etc/nginx/rms-panel.htpasswd )
    unset p1 p2
fi
chown root:www-data /etc/nginx/rms-panel.htpasswd
chmod 640 /etc/nginx/rms-panel.htpasswd

ip="$(hostname -I | awk '{print $1}')"
if [ ! -f "$CONF/tls/server.key" ]; then
    ( umask 077; openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 3650 \
        -subj "/CN=$(hostname)" -addext "subjectAltName=DNS:$(hostname),IP:$ip" \
        -keyout "$CONF/tls/server.key" -out "$CONF/tls/server.crt" 2>/dev/null )
    chmod 644 "$CONF/tls/server.crt"
fi

# Необязательный список адресов, которым доступна админка
[ -f "$CONF/admin-allow.conf" ] || cat > "$CONF/admin-allow.conf" <<'ALLOW'
# Чтобы открыть админку только нужным компьютерам, уберите # и впишите свои адреса:
#allow 10.0.0.15;
#allow 10.0.5.0/24;
#deny all;
ALLOW

cat > /etc/nginx/sites-available/rms-panel <<'NGINX'
limit_req_zone $binary_remote_addr zone=rms_admin:1m rate=10r/s;
server_tokens off;

# Страницы для панелей: только просмотр, без пароля
server {
    listen 80 default_server;
    server_name _;

    location ~ ^/(room|fonts|uploads|apk)/ {
        limit_except GET { deny all; }
        proxy_set_header Host $host;
        proxy_read_timeout 60s;
        proxy_pass http://127.0.0.1:8085;
    }
    location / { return 301 https://$host$request_uri; }
}

# Админка: шифрование и пароль
server {
    listen 443 ssl default_server;
    server_name _;
    ssl_certificate /etc/rms-panel/tls/server.crt;
    ssl_certificate_key /etc/rms-panel/tls/server.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 12m;

    location / {
        include /etc/rms-panel/admin-allow.conf;
        limit_req zone=rms_admin burst=60 nodelay;
        auth_basic "RMS Panel";
        auth_basic_user_file /etc/nginx/rms-panel.htpasswd;
        proxy_set_header Host $host;
        proxy_set_header Authorization "";
        proxy_read_timeout 60s;
        proxy_pass http://127.0.0.1:8085;
    }
}
NGINX
ln -sf /etc/nginx/sites-available/rms-panel /etc/nginx/sites-enabled/rms-panel
rm -f /etc/nginx/sites-enabled/default
nginx -t

step "7/7 Сетевой экран и запуск"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
systemctl daemon-reload
systemctl enable -q rms-panel nginx
systemctl restart rms-panel
systemctl reload-or-restart nginx

ok=
for _ in $(seq 1 15); do
    curl -fs -o /dev/null http://127.0.0.1:8085/admin && { ok=1; break; }
    sleep 1
done
[ -n "$ok" ] || { journalctl -u rms-panel -n 20 --no-pager; die "сервер не запустился, причина выше"; }

echo
echo "ГОТОВО. Сервер работает и сам запустится после перезагрузки."
echo "  Админка:          https://$ip/admin   (логин: admin)"
echo "  Подключить Exchange:  sudo rms-panel-exchange"
