# RMS Panel

Панели бронирования переговорных. Экран у двери показывает расписание комнаты и подсвечивает статус: зелёный — свободно, красный — занято.

Один сервер работает с двумя видами календарей, можно одновременно:

- **Exchange Server 2019** на своём сервере (EWS, NTLM с Extended Protection);
- **CalDAV**: Яндекс 360, RuPost, Nextcloud и другие.

## С чего начать

1. **[Инструкция по установке с нуля](docs/INSTALL.md)** ([PDF](docs/RMS_Panel_установка.pdf)): от подготовки календаря до панели на двери.
2. **[Сведения для службы безопасности](docs/SECURITY.md)**: порты, права, хранение паролей, состав.
3. Приложение для панели: [rms-panel.apk](public/apk/rms-panel.apk), Android 7 и новее.

## Установка сервера

Чистая Ubuntu Server 24.04 LTS:

```bash
sudo apt update && sudo apt install -y git
sudo git clone https://github.com/Korvova/rms-panel.git /opt/rms-panel
cd /opt/rms-panel && sudo bash deploy/install.sh
```

Установщик сам ставит Node.js и nginx, настраивает автозапуск, HTTPS для админки и сетевой экран.

| Команда | Что делает |
|---|---|
| `sudo rms-panel-exchange` | подключить Exchange или сменить пароль |
| `rms-panel-caldav` | показать адреса календарей CalDAV |
| `sudo rms-panel-check` | проверить связь со всеми комнатами |

## Что в репозитории

| Папка | Содержимое |
|---|---|
| `server.js`, `ews.js`, `ntlm.js`, `caldav.js`, `cache.js` | сервер |
| `public/` | админка, шрифты, приложение |
| `android/` | исходный код приложения для панели |
| `deploy/` | установка и обновление |
| `test/` | проверки: `npm test` |
