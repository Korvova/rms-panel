#!/bin/bash
# Мастер подключения к Exchange: спрашивает адрес, логин и пароль, проверяет связь и сохраняет настройки.
set -euo pipefail
ENVF=/etc/rms-panel/rms-panel.env
CA=/etc/rms-panel/ca.pem
[ "$(id -u)" = 0 ] || { echo "запустите через sudo" >&2; exit 1; }
[ -f "$ENVF" ] || { echo "сначала выполните установку: deploy/install.sh" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
ask() { local v; read -r -p "$1" v || exit 1; printf '%s' "$v" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }

# Записать КЛЮЧ=значение. В двойных кавычках systemd понимает \\ \" \$ \`
setenv() {
    local key="$1" val="$2"
    val="${val//\\/\\\\}"; val="${val//\"/\\\"}"; val="${val//\$/\\\$}"; val="${val//\`/\\\`}"
    ( umask 077; grep -vE "^#?${key}=" "$ENVF" > "$tmp/env" || true
      printf '%s="%s"\n' "$key" "$val" >> "$tmp/env" )
    cat "$tmp/env" > "$ENVF"
}

echo "Подключение к Exchange. Прервать: Ctrl+C"
echo
echo "1. Адрес EWS (InternalUrl из шага 1.5). Можно только имя сервера, например mail.company.ru"
while true; do
    url="$(ask 'Адрес: ')"
    [ -n "$url" ] || continue
    case "$url" in http://*) echo "Нужен https."; continue ;; https://*) ;; *) url="https://$url" ;; esac
    case "${url#https://}" in */?*) ;; *) url="${url%/}/EWS/Exchange.asmx" ;; esac
    break
done
hostport="${url#https://}"; hostport="${hostport%%/*}"
host="${hostport%%:*}"; port=443; [ "$hostport" = "$host" ] || port="${hostport##*:}"
echo "   $url"
getent hosts "$host" >/dev/null || { echo "ОШИБКА: сервер не знает имени $host. Проверьте DNS: resolvectl status"; exit 1; }

echo
echo "2. Служебная учётная запись в виде ДОМЕН\\логин, например COMPANY\\svc-rmspanel"
while true; do
    user="$(ask 'Логин: ')"
    case "$user" in ?*\\?*|?*@?*) break ;; *) echo "Нужен домен: ДОМЕН\\логин" ;; esac
done
read -r -s -p "Пароль (не виден при вводе): " pass || exit 1; echo
[ -n "$pass" ] || { echo "ОШИБКА: пустой пароль"; exit 1; }

echo
echo "3. Ящик любой переговорной для проверки, например vladivostok@company.ru"
box="$(ask 'Ящик: ')"

setenv EWS_URL "$url"
setenv EWS_USER "$user"
setenv EWS_PASSWORD "$pass"
unset pass

trust() { install -m 644 "$1" "$CA"; setenv NODE_EXTRA_CA_CERTS "$CA"; }
check() { rms-panel-check "$box" 2>&1 | tee "$tmp/out"; }

echo; echo "Проверяю..."
check || true
if grep -qiE 'certificate|CERT_|unable to (verify|get)' "$tmp/out"; then
    echo
    echo "Сервер не доверяет сертификату Exchange. Так бывает, когда его выпустил внутренний центр компании."
    timeout 20 openssl s_client -connect "$host:$port" -servername "$host" </dev/null 2>/dev/null | openssl x509 -out "$tmp/leaf.pem" 2>/dev/null || true
    [ -s "$tmp/leaf.pem" ] || { echo "ОШИБКА: не удалось получить сертификат"; exit 1; }
    openssl x509 -in "$tmp/leaf.pem" -noout -subject -issuer -enddate -nameopt utf8,sep_comma_plus | sed 's/^/   /'
    if [ "$(openssl x509 -in "$tmp/leaf.pem" -noout -subject_hash)" = "$(openssl x509 -in "$tmp/leaf.pem" -noout -issuer_hash)" ]; then
        echo "   Отпечаток SHA-1 (на сервере Exchange это Thumbprint):"
        echo "   $(openssl x509 -in "$tmp/leaf.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)"
        echo "Сверьте отпечаток на сервере Exchange командой: Get-ChildItem Cert:\\LocalMachine\\My | Format-Table Thumbprint, Subject"
        answer="$(ask 'Отпечаток совпал, доверять? Напишите да: ')"
        case "$answer" in да|Да|ДА|yes|y) trust "$tmp/leaf.pem" ;; *) echo "Не сохраняю."; exit 1 ;; esac
    else
        echo "Нужен корневой сертификат этого центра (шаг 3.2 инструкции)."
        file="$(ask 'Путь к файлу .cer на этом сервере: ')"
        [ -f "$file" ] || { echo "ОШИБКА: файла $file нет"; exit 1; }
        openssl x509 -in "$file" -out "$tmp/ca.pem" 2>/dev/null || openssl x509 -inform DER -in "$file" -out "$tmp/ca.pem" 2>/dev/null \
            || { echo "ОШИБКА: $file не похож на сертификат"; exit 1; }
        trust "$tmp/ca.pem"
    fi
    echo; echo "Проверяю ещё раз..."
    check || true
fi

systemctl restart rms-panel
echo
if grep -q '^OK' "$tmp/out"; then
    echo "ГОТОВО. Exchange подключён, настройки сохранены. Добавляйте комнаты в админке."
else
    echo "Связи пока нет, причина выше. Исправьте и запустите снова: sudo rms-panel-exchange"
    exit 1
fi
