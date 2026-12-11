# RMS Panel

Панели бронирования переговорных: планшет у двери показывает расписание комнаты и подсвечивает статус (зелёный — свободно, красный — занято).

Календари: локальный Exchange Server (EWS) и CalDAV (Яндекс 360 и другие).

- **[Инструкция по установке с Exchange 2019](docs/INSTALL.md)** ([PDF](docs/RMS_Panel_установка_Exchange.pdf))
- Приложение для панели: `public/apk/rms-panel.apk`

Установка сервера на Ubuntu 24.04:

```bash
sudo apt update && sudo apt install -y git
sudo git clone https://github.com/Korvova/rms-panel.git /opt/rms-panel
cd /opt/rms-panel && sudo bash deploy/install.sh
```
