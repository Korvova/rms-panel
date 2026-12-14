# RMS Panel: установка с нуля

Инструкция для администратора. Идите по шагам сверху вниз. Команды копируйте целиком. Менять нужно только то, рядом с чем написано **Замените**.

**Всё нужное лежит в одном месте:** [github.com/Korvova/rms-panel](https://github.com/Korvova/rms-panel) — программа для сервера, приложение для панелей и эта инструкция.

## Что получится

![Схема](img/shema.png)

Панель у двери показывает расписание комнаты: зелёный — свободно, красный — занято. Данные берёт сервер RMS Panel из вашего календаря. Сотрудники бронируют как обычно, в Outlook или в своём календаре.

| Шаг | Что делаем | Время |
|---|---|---|
| 1 | Готовим календарь и учётную запись | 15 мин |
| 2 | Ставим сервер | 40 мин |
| 3 | Подключаем сервер к календарю | 5 мин |
| 4 | Добавляем переговорные | 1 мин на комнату |
| 5 | Настраиваем панели | 10 мин на панель |

**Какой у вас календарь?** Сервер работает с двумя видами, можно одновременно:

- **Exchange Server 2019** на своём сервере: шаги 1А и 3А.
- **CalDAV** (Яндекс 360, RuPost, Nextcloud и другие): шаги 1Б и 3Б.

## Что приготовить

- Виртуальная машина: 2 ядра, 2 ГБ памяти, 20 ГБ диска.
- Свободный постоянный IP-адрес для неё.
- Образ **Ubuntu Server 24.04 LTS**: [ubuntu.com/download/server](https://ubuntu.com/download/server).
- Панели на Android 7 и новее.

Попросите сетевых администраторов открыть:

| Откуда | Куда | Порт | Зачем |
|---|---|---|---|
| Панели | Сервер RMS Panel | TCP 80 | Страницы комнат |
| Компьютеры администраторов | Сервер RMS Panel | TCP 443, 22 | Админка и SSH |
| Сервер RMS Panel | Exchange или CalDAV | TCP 443 | Чтение календарей |
| Сервер и панели | DNS и NTP | 53, UDP 123 | Имена и точное время |

**Интернет** нужен серверу только на время установки и обновлений: `github.com`, `registry.npmjs.org`, `deb.nodesource.com`, `archive.ubuntu.com`, `security.ubuntu.com`. Для работы интернет не нужен, если календарь внутри сети.

В примерах ниже сервер — `10.0.0.20`, домен — `COMPANY`, почта — `company.ru`.

## Шаг 1А. Готовим Exchange

Откройте на сервере Exchange **Exchange Management Shell** от имени администратора.

**1.1. Посмотрите список переговорных.** Адреса из второго столбца понадобятся в шагах 3 и 4.

```powershell
Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited | Format-Table DisplayName, PrimarySmtpAddress
```

Нужной переговорной нет в списке? Создайте её. **Замените** имя и адрес:

```powershell
New-Mailbox -Room -Name "Владивосток" -Alias vladivostok -PrimarySmtpAddress vladivostok@company.ru
Set-CalendarProcessing vladivostok -AutomateProcessing AutoAccept
```

**1.2. Создайте служебную учётную запись.** Под ней сервер читает календари. Придумайте длинный пароль и запишите: он понадобится в шаге 3. Ящик ей обязателен, без него Exchange не даёт выдать права. **Замените** `company.ru`:

```powershell
$p = Read-Host -AsSecureString "Пароль"
New-Mailbox -Name "svc-rmspanel" -SamAccountName svc-rmspanel -UserPrincipalName svc-rmspanel@company.ru -Password $p
Set-Mailbox svc-rmspanel -HiddenFromAddressListsEnabled $true
```

Закройте ей всё, кроме чтения календарей, и отключите истечение пароля, иначе панели однажды перестанут работать:

```powershell
Set-CASMailbox svc-rmspanel -OWAEnabled $false -ECPEnabled $false -ActiveSyncEnabled $false -PopEnabled $false -ImapEnabled $false -MAPIEnabled $false
Set-ADUser svc-rmspanel -PasswordNeverExpires $true
```

**1.3. Дайте ей право читать календари переговорных.** Право только на чтение и только на переговорные:

```powershell
Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited | ForEach-Object {
  $mail = "$($_.PrimarySmtpAddress)"
  $cal = (Get-MailboxFolderStatistics $mail -FolderScope Calendar | Where-Object { $_.FolderType -eq "Calendar" }).Name
  Add-MailboxFolderPermission "${mail}:\$cal" -User svc-rmspanel -AccessRights Reviewer
}
```

Появится новая переговорная — запустите команду ещё раз. Про старые она напишет, что право уже есть, это нормально.

**1.4. Решите, что показывать на экране.** Обычно Exchange заменяет тему встречи именем организатора. Если нужна тема, выполните команду. Подействует на новые встречи:

```powershell
Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited | Set-CalendarProcessing -DeleteSubject $false -AddOrganizerToSubject $false
```

Тему встреч с пометкой «Частное» панель не показывает никогда, вместо неё пишет «Занято».

**1.5. Узнайте адрес EWS.** Запишите `InternalUrl`. В строке `WindowsAuthentication` должно быть `True`:

```powershell
Get-WebServicesVirtualDirectory | Format-List Server, InternalUrl, WindowsAuthentication, ExtendedProtectionTokenChecking
```

Защиту Extended Protection отключать не нужно, сервер RMS Panel с ней работает.

## Шаг 1Б. Готовим CalDAV

Пропустите, если у вас Exchange.

1. У каждой переговорной должен быть свой календарь. Заведите отдельную учётную запись и дайте ей право просмотра этих календарей.
2. Войдите под этой учётной записью и создайте **пароль приложения** (его ещё называют токеном). Обычный пароль не подойдёт.

| Система | Где взять пароль приложения | Сервер CalDAV |
|---|---|---|
| Яндекс 360 | [id.yandex.ru/security](https://id.yandex.ru/security) → **Пароли приложений** → **Календарь** | `caldav.yandex.ru` |
| Nextcloud | **Настройки → Безопасность → Создать новый пароль приложения** | `https://ваш-сервер/remote.php/dav` |
| RuPost и другие | Спросите администратора почты | Спросите администратора почты |

Скопируйте пароль сразу: его показывают один раз. **В Яндексе новый пароль начинает работать через 2–3 часа.**

## Шаг 2. Ставим сервер

### 2.1. Установите Ubuntu

Создайте виртуальную машину, подключите образ и включите её. В установщике почти везде достаточно **Done** (стрелки и Enter). Внимание на пяти экранах:

**Сеть.** Выберите сетевую карту → **Edit IPv4** → **Manual** и впишите свои адреса. В **Name servers** нужен ваш внутренний DNS, который знает имя Exchange.

![Сеть](img/ubuntu-network.png)

**Диск.** Оставьте всё как есть, **Done**. На вопрос о стирании диска выберите **Continue**.

![Диск](img/ubuntu-confirm.png)

**Учётная запись.** Придумайте логин и пароль администратора этого сервера и запишите их.

![Учётная запись](img/ubuntu-profile.png)

**SSH.** Поставьте пробелом отметку **Install OpenSSH server**.

![SSH](img/ubuntu-ssh.png)

**Список программ (Featured server snaps).** Ничего не отмечайте, **Done**.

В конце выберите **Reboot Now**. Когда появится `Please remove the installation medium`, отключите образ от виртуальной машины и нажмите Enter. Надпись `FAILED` рядом — это нормально.

### 2.2. Подключитесь к серверу

На своём компьютере с Windows откройте **PowerShell**. **Замените** логин и адрес:

```powershell
ssh rmsadmin@10.0.0.20
```

На вопрос `Are you sure` ответьте `yes`, введите пароль из шага 2.1. Все следующие команды выполняйте в этом окне. Вставка — правой кнопкой мыши.

### 2.3. Скачайте программу

```bash
sudo apt update && sudo apt install -y git
```

```bash
sudo git clone https://github.com/Korvova/rms-panel.git /opt/rms-panel
```

### 2.4. Запустите установку

```bash
cd /opt/rms-panel && sudo bash deploy/install.sh
```

Установщик один раз попросит придумать пароль для админки, минимум 12 символов. Остальное он сделает сам: поставит Node.js 24 и nginx, настроит автозапуск, шифрование и сетевой экран. В конце должно быть так:

![Установка закончена](img/term-install.png)

## Шаг 3А. Подключаем Exchange

**3.1. Запустите мастер.** Он спросит адрес из шага 1.5, логин и пароль из шага 1.2 и ящик любой переговорной. Потом сам проверит связь:

```bash
sudo rms-panel-exchange
```

![Мастер подключения](img/term-exchange.png)

Если мастер спросил про сертификат, сверьте отпечаток на сервере Exchange командой, которую он покажет.

**3.2. Если мастер просит файл корневого сертификата.** Значит, сертификат Exchange выпустил внутренний центр вашей компании. Выполните на своём компьютере с Windows, в PowerShell. **Замените** первую строку:

```powershell
$server = "mail.company.ru"
$tcp = New-Object Net.Sockets.TcpClient($server, 443)
$ssl = New-Object Net.Security.SslStream($tcp.GetStream(), $false, {$true})
$ssl.AuthenticateAsClient($server)
$chain = New-Object Security.Cryptography.X509Certificates.X509Chain
[void]$chain.Build([Security.Cryptography.X509Certificates.X509Certificate2]$ssl.RemoteCertificate)
$root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
[IO.File]::WriteAllBytes("$HOME\root.cer", $root.Export("Cert"))
$root | Format-List Subject, Thumbprint
```

Убедитесь, что `Subject` — это ваш центр сертификации. Скопируйте файл на сервер, **заменив** логин и адрес:

```powershell
scp $HOME\root.cer rmsadmin@10.0.0.20:/tmp/root.cer
```

Снова запустите `sudo rms-panel-exchange` и на вопрос о файле ответьте `/tmp/root.cer`.

## Шаг 3Б. Узнаём адреса календарей CalDAV

Пропустите, если у вас Exchange. Команда спросит сервер, логин и пароль приложения из шага 1Б и покажет адреса всех календарей:

```bash
rms-panel-caldav
```

Скопируйте адреса календарей переговорных, они нужны в шаге 4.

## Шаг 4. Добавляем переговорные

Откройте в браузере `https://10.0.0.20/admin`. **Замените** адрес на свой. Логин `admin`, пароль из шага 2.4.

Браузер один раз предупредит, что сертификат не доверенный: сервер выпустил его сам. Нажмите **Дополнительно → Перейти на сайт**. Как поставить сертификат компании, написано в разделе «Обслуживание».

Нажмите **«Добавить комнату»**:

- **Exchange:** название и ящик переговорной. Остальное оставьте пустым.
- **CalDAV:** название, адрес календаря, логин и пароль приложения. Ящик оставьте пустым.

![Добавление комнаты](img/admin-add.png)

В карточке появятся сегодняшние встречи и **URL для планшета**. Он понадобится в шаге 5.

![Список комнат](img/admin-rooms.png)

Проверить все комнаты сразу можно командой:

```bash
sudo rms-panel-check
```

## Шаг 5. Настраиваем панели

Повторите для каждой панели.

**5.1. Подключите панель к сети.** Кабель PoE+ или кабель и блок питания. Затем задайте постоянный адрес: **Settings → Network & internet → Ethernet → static**. Впишите свободный адрес, шлюз, маску и DNS, нажмите **CONNECT**.

| 1. Настройки | 2. Network & internet | 3. Ethernet | 4. static | 5. Адреса и CONNECT |
|---|---|---|---|---|
| ![](img/tab-1-settings.jpg) | ![](img/tab-2-network.jpg) | ![](img/tab-3-ethernet.jpg) | ![](img/tab-4-static.jpg) | ![](img/tab-5-ip.jpg) |

Адреса на фото — пример, впишите свои.

**5.2. Установите приложение.** На панели откройте браузер и введите адрес, **заменив** IP на свой:

```
http://10.0.0.20/apk/rms-panel.apk
```

Откройте скачанный файл. Если Android спросит про неизвестные источники, разрешите.

**5.3. Включите автозапуск.** Нажмите на значок **RmsPanel** и держите палец, выберите **App info → Advanced → Home app**. В списке отметьте **RmsPanel**.

| 1. App info | 2. Advanced | 3. Home app | 4. RmsPanel |
|---|---|---|---|
| ![](img/tab-6-appinfo.jpg) | ![](img/tab-7-advanced.jpg) | ![](img/tab-8-homeapp.jpg) | ![](img/tab-9-rmspanel.jpg) |

**5.4. Укажите комнату.**

1. Нажмите кнопку «Домой», откроется RmsPanel.
2. Проведите пальцем по экрану **слева направо**.
3. В первый раз панель попросит придумать пароль настроек. Запишите его. Забыли — удалите приложение и поставьте заново.
4. В поле **«URL страницы»** впишите адрес из шага 4, например `http://10.0.0.20/room/1`.
5. Нажмите **«Применить URL»**, затем **«Скрыть панель»**.

| Пароль настроек | Адрес комнаты |
|---|---|
| ![](img/app-password.png) | ![](img/app-url.png) |

**5.5. Включите режим киоска.** С ним из приложения нельзя выйти в настройки Android. Нужен компьютер с программой [adb](https://developer.android.com/tools/releases/platform-tools) и кабель USB Type-C.

1. На панели включите отладку: **Settings → About → Build number**, нажмите 7 раз. Затем **Developer options → USB debugging**.
2. Подключите панель к компьютеру и выполните команду. На панели не должно быть добавленных учётных записей Google:

```powershell
adb shell dpm set-device-owner com.example.rmspanel/.AdminReceiver
```

3. Отключите на панели **USB debugging**.
4. Откройте настройки RmsPanel, как в 5.4, и включите **«Киоск-режим»**.

**5.6. Перезагрузите панель.** Она должна сама открыть свою комнату.

| Свободно | Занято |
|---|---|
| ![Свободно](img/panel-free.png) | ![Занято](img/panel-busy.png) |

## Проверка перед сдачей

1. Забронируйте переговорную на ближайшие минуты. Через 1–2 минуты панель станет красной.
2. Отмените встречу. Панель станет зелёной.
3. Перезагрузите сервер: `sudo reboot`. Через пару минут панели должны работать сами.
4. Отключите и включите питание панели. Она должна сама открыть свою комнату.

## Если что-то не работает

Начните с команды `sudo rms-panel-check`: она назовёт причину.

| Что видно | Что делать |
|---|---|
| `отклонил логин или пароль (401)`, Exchange | Проверьте логин в виде `ДОМЕН\логин` и пароль. Если они верны, а перед Exchange стоит балансировщик, укажите в мастере сам сервер Exchange |
| `отклонил логин или пароль (401)`, CalDAV | Нужен пароль приложения, а не обычный. В Яндексе он начинает работать через 2–3 часа |
| `нет права на календарь` | Повторите шаг 1.3 |
| `ящик не найден` | Ошибка в адресе переговорной, сверьте с шагом 1.1 |
| `certificate`, `unable to verify` | Запустите мастер ещё раз, шаг 3А |
| `ENOTFOUND`, «не знает имени» | Сервер не находит имя календаря. Проверьте DNS: `resolvectl status` |
| `ETIMEDOUT`, `ECONNREFUSED`, «не ответил» | Закрыт порт 443 до календаря |
| `не предлагает NTLM` | Включите проверку подлинности Windows для EWS |
| На панели «Нет связи с календарём» | Сервер работает, но не видит календарь. `sudo rms-panel-check` |
| На панели «Нет связи с сервером» | Панель не видит сервер. Откройте адрес комнаты с компьютера в той же сети |
| Время встреч сдвинуто | Часовой пояс: `sudo timedatectl set-timezone Europe/Moscow`, затем тот же пояс в строке `TZ` файла `/etc/rms-panel/rms-panel.env` и `sudo systemctl restart rms-panel` |
| Подсветка не меняет цвет | На панели нужен root-доступ, обратитесь к поставщику панелей |
| `set-device-owner` пишет про accounts | Удалите учётные записи в настройках Android и повторите |

Журнал сервера:

```bash
sudo journalctl -u rms-panel -n 50 --no-pager
```

## Обслуживание

| Задача | Команда |
|---|---|
| Состояние | `systemctl status rms-panel` |
| Перезапуск | `sudo systemctl restart rms-panel` |
| Обновление | `sudo bash /opt/rms-panel/deploy/update.sh` |
| Сменить пароль Exchange | `sudo rms-panel-exchange` |
| Сменить пароль админки | `sudo rm /etc/nginx/rms-panel.htpasswd && cd /opt/rms-panel && sudo bash deploy/install.sh` |
| Копия настроек | `sudo tar czf ~/rms-backup.tgz /etc/rms-panel /etc/nginx/rms-panel.htpasswd /opt/rms-panel/data /opt/rms-panel/public/uploads` |
| Вернуть из копии | `sudo tar xzf ~/rms-backup.tgz -C / && cd /opt/rms-panel && sudo bash deploy/install.sh` |

В копии есть пароли, храните её в закрытом месте.

**Сертификат компании для админки.** Положите свои файлы и перезапустите nginx:

```bash
sudo install -m 644 server.crt /etc/rms-panel/tls/server.crt
sudo install -m 600 server.key /etc/rms-panel/tls/server.key
sudo systemctl reload nginx
```

**Открыть админку только нужным компьютерам.** Впишите адреса в `/etc/rms-panel/admin-allow.conf` по образцу внутри файла и выполните `sudo systemctl reload nginx`.

**Где что лежит:** программа — `/opt/rms-panel`, настройки — `/etc/rms-panel`, список комнат — `/opt/rms-panel/data/rooms.json`.

Сведения для службы безопасности: [SECURITY.md](SECURITY.md).
