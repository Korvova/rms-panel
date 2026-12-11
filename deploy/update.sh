#!/bin/bash
# Обновление: sudo bash /opt/rms-panel/deploy/update.sh
set -euo pipefail
main() {
    [ "$(id -u)" = 0 ] || { echo "запустите через sudo" >&2; exit 1; }
    cd /opt/rms-panel
    echo "Было:  $(git log -1 --format='%h %s')"
    git pull --ff-only
    npm ci --omit=dev --no-audit --no-fund
    systemctl restart rms-panel
    sleep 3
    systemctl is-active --quiet rms-panel || { journalctl -u rms-panel -n 20 --no-pager; exit 1; }
    echo "Стало: $(git log -1 --format='%h %s')"
}
main "$@"
