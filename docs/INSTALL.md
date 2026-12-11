# RMS Panel: установка с локальным Exchange 2019

Инструкция для системного администратора. Команды можно копировать как есть, менять нужно только то, что выделено словом **Замените**.

## Что получится

![Схема](img/shema.png)

Панель у двери открывает страницу на сервере RMS Panel. Сервер читает календари переговорных из Exchange. Сотрудники бронируют в Outlook, как обычно.

| Шаг | Что делаем | Кто делает | Время |
|---|---|---|---|
| 1 | Готовим Exchange | администратор Exchange | 15 мин |
| 2 | Ставим сервер | администратор Linux | 15 мин |
| 3 | Подключаем сервер к Exchange | администратор Linux | 10 мин |
| 4 | Добавляем переговорные | любой | 1 мин на комнату |
| 5 | Настраиваем панели | любой | 10 мин на панель |

## Что понадобится

- Виртуальная машина: **Ubuntu Server 24.04 LTS**, 1 процессор, 2 ГБ памяти, 20 ГБ диска, постоянный IP-адрес.
- На время установки — доступ сервера в интернет (GitHub и репозитории Ubuntu).
- Панели на Android 7 и новее, которым виден сервер.

Откройте в сети:

| Откуда | Куда | Порт |
|---|---|---|
| Панели, рабочие места администраторов | Сервер RMS Panel | TCP 80 |
| Администратор | Сервер RMS Panel | TCP 22 |
| Сервер RMS Panel | Exchange | TCP 443 |
| Сервер и панели | DNS и NTP | 53, UDP 123 |

В примерах ниже: сервер — `10.0.0.20`, домен — `COMPANY`, почта — `company.ru`.

## Шаг 1. Готовим Exchange

Откройте на сервере Exchange **Exchange Management Shell** от имени администратора.

**1.1. Посмотрите список переговорных.** Адреса из второго столбца понадобятся в шаге 4.

```powershell
Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited | Format-Table DisplayName, PrimarySmtpAddress
```

Если нужной переговорной в списке нет, создайте её. **Замените** имя и адрес:

```powershell
New-Mailbox -Room -Name "Владивосток" -Alias vladivostok -PrimarySmtpAddress vladivostok@company.ru
Set-CalendarProcessing vladivostok -AutomateProcessing AutoAccept
```

**1.2. Создайте служебную учётную запись.** Ящик ей нужен: учётной записи без ящика Exchange не даёт выдать права на календарь. Команда спросит пароль, запишите его. **Замените** `company.ru`:

```powershell
$p = Read-Host -AsSecureString "Пароль"
New-Mailbox -Name "svc-rmspanel" -SamAccountName svc-rmspanel -UserPrincipalName svc-rmspanel@company.ru -Password $p
Set-Mailbox svc-rmspanel -HiddenFromAddressListsEnabled $true
```

Если в домене пароли истекают, отключите это для служебной учётной записи, иначе панели однажды перестанут работать.

**1.3. Дайте ей право читать календари переговорных.** Команда сама находит папку календаря на русском и на английском:

```powershell
Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited | ForEach-Object {
  $mail = "$($_.PrimarySmtpAddress)"
  $cal = (Get-MailboxFolderStatistics $mail -FolderScope Calendar | Where-Object { $_.FolderType -eq "Calendar" }).Name
  Add-MailboxFolderPermission "${mail}:\$cal" -User svc-rmspanel -AccessRights Reviewer
}
```

Право даётся на все переговорные сразу, только на чтение. Новой переговорной его нужно выдать отдельно.

**1.4. Решите, что показывать на экране.** По умолчанию Exchange заменяет тему встречи именем организатора. Если на панелях нужна тема, выполните:

```powershell
Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited | Set-CalendarProcessing -DeleteSubject $false -AddOrganizerToSubject $false
```

Подействует на новые встречи.

**1.5. Узнайте адрес EWS.** Запишите `InternalUrl`. Строка `WindowsAuthentication` должна быть `True`:

```powershell
Get-WebServicesVirtualDirectory | Format-List Server, InternalUrl, WindowsAuthentication, ExtendedProtectionTokenChecking
```

Extended Protection отключать не нужно, сервер RMS Panel её поддерживает.

## Шаг 2. Ставим сервер

Подключитесь к серверу Ubuntu по SSH и выполняйте команды по очереди.

**2.1. Скачайте программу:**

```bash
sudo apt update && sudo apt install -y git
sudo git clone https://github.com/Korvova/rms-panel.git /opt/rms-panel
```

**2.2. Запустите установку:**

```bash
cd /opt/rms-panel && sudo bash deploy/install.sh
```

Установщик один раз попросит придумать пароль для админки. Всё остальное он сделает сам: поставит Node.js и nginx, настроит автозапуск и сетевой экран. В конце появится строка `ГОТОВО` с адресом админки.

**2.3. Проверьте часовой пояс.** **Замените** на свой, если не Москва:

```bash
sudo timedatectl set-timezone Europe/Moscow
```

Этот же пояс нужно указать в настройках в шаге 3.

## Шаг 3. Подключаем сервер к Exchange

**3.1. Откройте файл настроек:**

```bash
sudo nano /etc/rms-panel/rms-panel.env
```

**Замените** три строки. Кавычки оставьте одинарными:

```
EWS_URL='https://mail.company.ru/EWS/Exchange.asmx'
EWS_USER='COMPANY\svc-rmspanel'
EWS_PASSWORD='пароль из шага 1.2'
```

Сохранить: `Ctrl+O`, `Enter`. Выйти: `Ctrl+X`.

**3.2. Перезапустите службу:**

```bash
sudo systemctl restart rms-panel
```

**3.3. Проверьте связь.** **Замените** адрес на свою переговорную:

```bash
sudo rms-panel-check vladivostok@company.ru
```

Правильный ответ:

```
OK      vladivostok@company.ru: встреч сегодня — 2
          10:00–11:00  Планёрка
          14:00–15:30  Иванов Иван
```

Если вместо `OK` написано `ОШИБКА`, смотрите таблицу в конце. Пока здесь нет `OK`, дальше не идите.

**3.4. Если ошибка про сертификат.** Значит, сертификат Exchange выпущен вашим внутренним центром. Возьмите корневой сертификат в формате PEM (Base-64), скопируйте на сервер и выполните, **заменив** имя файла:

```bash
sudo install -m 644 company-root.cer /etc/rms-panel/ca.pem
sudo sed -i 's/^#NODE_EXTRA_CA_CERTS/NODE_EXTRA_CA_CERTS/' /etc/rms-panel/rms-panel.env
sudo systemctl restart rms-panel
```

И повторите проверку из 3.3.

## Шаг 4. Добавляем переговорные

Откройте в браузере `http://10.0.0.20/admin`. Логин `admin`, пароль из шага 2.2.

Нажмите **«Добавить комнату»**, заполните название и ящик переговорной. Остальные поля оставьте пустыми.

![Добавление комнаты](img/admin-add.png)

В карточке комнаты появятся встречи и **URL для планшета**. Он понадобится в шаге 5.

![Список комнат](img/admin-rooms.png)

## Шаг 5. Настраиваем панели

Повторите для каждой панели.

**5.1. Подключите панель к сети.** Кабель PoE+ или кабель и блок питания. Затем задайте постоянный адрес: **Settings → Network & internet → Ethernet → static**. Впишите свободный адрес вашей сети, шлюз, маску и DNS, нажмите **CONNECT**.

| 1. Настройки | 2. Network & internet | 3. Ethernet | 4. static | 5. Адреса и CONNECT |
|---|---|---|---|---|
| ![](img/tab-1-settings.jpg) | ![](img/tab-2-network.jpg) | ![](img/tab-3-ethernet.jpg) | ![](img/tab-4-static.jpg) | ![](img/tab-5-ip.jpg) |

Адреса на фото — пример, впишите свои.

**5.2. Установите приложение.** На панели откройте браузер и введите:

```
http://10.0.0.20/apk/rms-panel.apk
```

Скачайте файл и откройте его. Если Android спросит про установку из неизвестных источников, разрешите.

Другой способ — с компьютера по USB Type-C, если на панели включена отладка:

```bash
adb install -r rms-panel.apk
```

**5.3. Включите автозапуск.** Нажмите на значок **RmsPanel** и держите палец, выберите **App info → Advanced → Home app**. В списке отметьте **RmsPanel**.

| 1. App info | 2. Advanced | 3. Home app | 4. RmsPanel |
|---|---|---|---|
| ![](img/tab-6-appinfo.jpg) | ![](img/tab-7-advanced.jpg) | ![](img/tab-8-homeapp.jpg) | ![](img/tab-9-rmspanel.jpg) |

**5.4. Укажите комнату.**

1. Нажмите кнопку «Домой», откроется RmsPanel.
2. Проведите пальцем по экрану **слева направо**.
3. Введите код администратора. Его выдаёт поставщик.
4. В поле **«URL страницы»** впишите адрес из шага 4, например `http://10.0.0.20/room/1`.
5. Нажмите **«Применить URL»**, затем внизу **«Скрыть панель»**.

| Адрес комнаты | Готово |
|---|---|
| ![](img/tab-10-url.jpg) | ![](img/tab-11-done.jpg) |

**5.5. Перезагрузите панель.** Она должна сама открыть свою комнату.

| Свободно: зелёная подсветка | Занято: красная подсветка |
|---|---|
| ![Свободно](img/panel-free.png) | ![Занято](img/panel-busy.png) |

## Проверка перед сдачей

1. Забронируйте переговорную в Outlook на ближайшие минуты. Через 1–2 минуты панель станет красной.
2. Отмените встречу. Панель станет зелёной.
3. Перезагрузите сервер: `sudo reboot`. Через пару минут панели должны работать сами.
4. Отключите и включите питание панели. Она должна сама открыть свою комнату.

## Если что-то не работает

| Что видно | Причина и что делать |
|---|---|
| `отклонил логин или пароль (401)` | Проверьте `EWS_USER` в виде `ДОМЕН\логин` и пароль. Если они верны, а между сервером и Exchange стоит балансировщик, укажите в `EWS_URL` сам сервер Exchange |
| `нет права на календарь` | Повторите шаг 1.3 |
| `ящик не найден` | Ошибка в адресе переговорной, сверьте с шагом 1.1 |
| `self-signed certificate`, `unable to verify` | Шаг 3.4 |
| `ENOTFOUND` | Сервер не знает имени Exchange, проверьте DNS |
| `ETIMEDOUT`, `ECONNREFUSED` | Закрыт порт 443 до Exchange |
| `не предлагает NTLM` | Включите проверку подлинности Windows для EWS |
| На панели «Нет связи с календарём» | Запустите проверку из 3.3 |
| Время встреч сдвинуто | Проверьте `TZ` в файле настроек и часы сервера: `timedatectl` |
| Панель пишет «страница недоступна» | Откройте тот же адрес с компьютера в этой же сети. Не открывается — вопрос к сети |
| Подсветка не меняет цвет | На панели нужен root-доступ, обратитесь к поставщику |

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
| Копия настроек | `sudo tar czf ~/rms-backup.tgz /etc/rms-panel /opt/rms-panel/data /opt/rms-panel/public/uploads` |
| Сменить пароль админки | `sudo rm /etc/nginx/rms-panel.htpasswd && cd /opt/rms-panel && sudo bash deploy/install.sh` |

Где что лежит: программа — `/opt/rms-panel`, настройки — `/etc/rms-panel/rms-panel.env`, список комнат — `/opt/rms-panel/data/rooms.json`. В копии настроек есть пароль служебной учётной записи, храните её в закрытом месте.
