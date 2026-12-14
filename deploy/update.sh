#!/bin/bash
# Обновление: sudo bash /opt/rms-panel/deploy/update.sh
set -euo pipefail
main() {
    [ "$(id -u)" = 0 ] || { echo "запустите через sudo" >&2; exit 1; }
    cd /opt/rms-panel
    echo "Было:  $(git log -1 --format='%h %s')"
    git pull --ff-only
    bash deploy/install.sh
    echo "Стало: $(git log -1 --format='%h %s')"
    exit
}
main "$@"
