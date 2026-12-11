const express = require('express');
const path = require('path');
const fs = require('fs');
const fetch = require('node-fetch');
const xml2js = require('xml2js');
const ICAL = require('ical.js');
// uuid больше не нужен - используем простые числовые ID
const os = require('os');
const multer = require('multer');
const ews = require('./ews');

// Часовой пояс: по умолчанию московский
process.env.TZ = process.env.TZ || 'Europe/Moscow';

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 8085;
const HOST = process.env.HOST || '0.0.0.0';

// Настройка multer для загрузки файлов
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadDir = path.join(__dirname, 'public', 'uploads');
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        const roomId = req.params.id || 'temp';
        cb(null, `bg_${roomId}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
    fileFilter: (req, file, cb) => {
        const allowedTypes = /jpeg|jpg|png|gif|webp/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);
        if (extname && mimetype) {
            cb(null, true);
        } else {
            cb(new Error('Только изображения (jpeg, jpg, png, gif, webp)'));
        }
    }
});

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Путь к файлу с данными комнат
const ROOMS_FILE = path.join(__dirname, 'data', 'rooms.json');

// Создаём папку data если нет
if (!fs.existsSync(path.join(__dirname, 'data'))) {
    fs.mkdirSync(path.join(__dirname, 'data'));
}

// Загрузка комнат
function loadRooms() {
    try {
        if (fs.existsSync(ROOMS_FILE)) {
            return JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
        }
    } catch (e) {
        console.error('Ошибка загрузки rooms.json:', e);
    }
    return {};
}

// Сохранение комнат
function saveRooms(rooms) {
    fs.writeFileSync(ROOMS_FILE, JSON.stringify(rooms, null, 2));
}

// Генерация следующего числового ID
function getNextRoomId(rooms) {
    const ids = Object.keys(rooms).map(id => parseInt(id)).filter(id => !isNaN(id));
    if (ids.length === 0) return '1';
    return String(Math.max(...ids) + 1);
}

// Получение IP адресов сервера
function getServerIPs() {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                ips.push(iface.address);
            }
        }
    }
    return ips;
}

// Получение имени организатора
function getOrganizerName(vevent) {
    const organizer = vevent.getFirstProperty('organizer');
    if (organizer) {
        const cn = organizer.getParameter('cn');
        if (cn) return cn;
        const val = organizer.getFirstValue();
        if (val) return val.replace('mailto:', '');
    }
    return null;
}

// Парсинг iCalendar данных с поддержкой повторяющихся событий
function parseICalendar(icalData) {
    const events = [];

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    try {
        const jcalData = ICAL.parse(icalData);
        const vcalendar = new ICAL.Component(jcalData);
        const vevents = vcalendar.getAllSubcomponents('vevent');

        for (const vevent of vevents) {
            const event = new ICAL.Event(vevent);

            // Пропускаем события с RECURRENCE-ID (они обрабатываются отдельно)
            if (vevent.hasProperty('recurrence-id')) {
                const recurrenceId = vevent.getFirstProperty('recurrence-id');
                const recStart = recurrenceId.getFirstValue().toJSDate();

                // Проверяем, попадает ли перенесённое событие на сегодня
                const start = event.startDate.toJSDate();
                const end = event.endDate.toJSDate();

                if (start >= today && start < tomorrow) {
                    events.push({
                        name: event.summary,
                        dateFrom: start,
                        dateTo: end,
                        organizer: getOrganizerName(vevent),
                        description: event.description
                    });
                }
                continue;
            }

            // Повторяющееся событие
            if (event.isRecurring()) {
                const iterator = event.iterator();
                let next;
                let count = 0;
                const maxIterations = 500; // защита от бесконечного цикла

                while ((next = iterator.next()) && count < maxIterations) {
                    count++;
                    const occurrenceStart = next.toJSDate();

                    // Прошли сегодняшний день - выходим
                    if (occurrenceStart >= tomorrow) break;

                    // Ещё не дошли до сегодня - пропускаем
                    if (occurrenceStart < today) continue;

                    // Проверяем EXDATE (исключённые даты)
                    const dominated = event.getOccurrenceDetails(next);

                    const duration = event.duration;
                    const endTime = new Date(occurrenceStart.getTime() + duration.toSeconds() * 1000);

                    events.push({
                        name: event.summary,
                        dateFrom: occurrenceStart,
                        dateTo: endTime,
                        organizer: getOrganizerName(vevent),
                        description: event.description
                    });
                }
            } else {
                // Обычное одиночное событие
                const start = event.startDate.toJSDate();
                const end = event.endDate.toJSDate();

                if (start >= today && start < tomorrow) {
                    events.push({
                        name: event.summary,
                        dateFrom: start,
                        dateTo: end,
                        organizer: getOrganizerName(vevent),
                        description: event.description
                    });
                }
            }
        }
    } catch (e) {
        console.error('Ошибка парсинга iCal:', e);
    }

    // Убираем дубликаты по времени начала
    const unique = [];
    const seen = new Set();
    for (const ev of events) {
        const key = `${ev.dateFrom.getTime()}-${ev.name}`;
        if (!seen.has(key)) {
            seen.add(key);
            unique.push(ev);
        }
    }

    return unique;
}

// Получение событий из CalDAV
async function fetchCalDAVEvents(caldavUrl, username, password) {
    try {
        const auth = Buffer.from(`${username}:${password}`).toString('base64');

        // Определяем даты для запроса (сегодня)
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today);
        tomorrow.setDate(tomorrow.getDate() + 1);

        // Сначала пробуем простой GET запрос (для публичных .ics)
        if (caldavUrl.endsWith('.ics')) {
            const response = await fetch(caldavUrl, {
                headers: {
                    'Authorization': `Basic ${auth}`
                }
            });

            if (response.ok) {
                const icalData = await response.text();
                const allEvents = parseICalendar(icalData);

                // Фильтруем события на сегодня
                return allEvents.filter(event => {
                    if (!event.dateFrom) return false;
                    const eventDate = new Date(event.dateFrom);
                    return eventDate >= today && eventDate < tomorrow;
                });
            }
        }

        // CalDAV REPORT запрос
        const reportBody = `<?xml version="1.0" encoding="utf-8" ?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT">
        <C:time-range start="${today.toISOString().replace(/[-:]/g, '').split('.')[0]}Z"
                      end="${tomorrow.toISOString().replace(/[-:]/g, '').split('.')[0]}Z"/>
      </C:comp-filter>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`;

        const response = await fetch(caldavUrl, {
            method: 'REPORT',
            headers: {
                'Authorization': `Basic ${auth}`,
                'Content-Type': 'application/xml',
                'Depth': '1'
            },
            body: reportBody
        });

        if (!response.ok) {
            console.error('CalDAV error:', response.status, await response.text());
            return [];
        }

        const xmlData = await response.text();
        const parser = new xml2js.Parser();
        const result = await parser.parseStringPromise(xmlData);

        const events = [];
        // Парсим ответ CalDAV
        const responses = result['D:multistatus']?.['D:response'] ||
                         result['d:multistatus']?.['d:response'] ||
                         result['multistatus']?.['response'] || [];

        for (const resp of responses) {
            const propstat = resp['D:propstat'] || resp['d:propstat'] || resp['propstat'];
            if (propstat) {
                const prop = propstat[0]?.['D:prop'] || propstat[0]?.['d:prop'] || propstat[0]?.['prop'];
                const calData = prop?.[0]?.['C:calendar-data'] || prop?.[0]?.['cal:calendar-data'] || prop?.[0]?.['calendar-data'];
                if (calData) {
                    const icalStr = Array.isArray(calData) ? calData[0] : calData;
                    const parsed = parseICalendar(typeof icalStr === 'string' ? icalStr : icalStr._);
                    events.push(...parsed);
                }
            }
        }

        return events;
    } catch (error) {
        console.error('Ошибка получения CalDAV:', error);
        return [];
    }
}

// События комнаты на сегодня: Exchange, если указан ящик, иначе CalDAV
async function getRoomEvents(room) {
    let events = [];
    if (room.ewsMailbox) {
        events = await ews.fetchEwsEvents(room.ewsMailbox);
    } else if (room.caldavUrl) {
        events = await fetchCalDAVEvents(room.caldavUrl, room.username, room.password);
    }
    return events.sort((a, b) => new Date(a.dateFrom) - new Date(b.dateFrom));
}

// Комната для админки: без пароля
function publicRoom({ password, ...room }) {
    return { ...room, hasPassword: Boolean(password) };
}

// ============== API ==============

// Получить все комнаты
app.get('/api/rooms', (req, res) => {
    const rooms = loadRooms();
    const ips = getServerIPs();
    const safe = Object.fromEntries(Object.entries(rooms).map(([id, room]) => [id, publicRoom(room)]));
    res.json({ rooms: safe, serverIPs: ips, port: PORT, ewsConfigured: ews.isConfigured() });
});

// Добавить комнату
app.post('/api/rooms', (req, res) => {
    const { name, ewsMailbox, caldavUrl, username, password } = req.body;

    if (!name) {
        return res.status(400).json({ error: 'Название комнаты обязательно' });
    }

    const rooms = loadRooms();
    const id = getNextRoomId(rooms);

    rooms[id] = {
        id,
        name,
        ewsMailbox: (ewsMailbox || '').trim(),
        caldavUrl: caldavUrl || '',
        username: username || '',
        password: password || '',
        createdAt: new Date().toISOString()
    };

    saveRooms(rooms);
    res.json({ success: true, room: publicRoom(rooms[id]) });
});

// Обновить комнату
app.put('/api/rooms/:id', (req, res) => {
    const { id } = req.params;
    const { name, ewsMailbox, caldavUrl, username, password } = req.body;

    const rooms = loadRooms();

    if (!rooms[id]) {
        return res.status(404).json({ error: 'Комната не найдена' });
    }

    rooms[id] = {
        ...rooms[id],
        name: name || rooms[id].name,
        ewsMailbox: ewsMailbox !== undefined ? ewsMailbox.trim() : rooms[id].ewsMailbox,
        caldavUrl: caldavUrl !== undefined ? caldavUrl : rooms[id].caldavUrl,
        username: username !== undefined ? username : rooms[id].username,
        password: password || rooms[id].password // пустое поле — пароль не меняем
    };

    saveRooms(rooms);
    res.json({ success: true, room: publicRoom(rooms[id]) });
});

// Удалить комнату
app.delete('/api/rooms/:id', (req, res) => {
    const { id } = req.params;
    const rooms = loadRooms();

    if (!rooms[id]) {
        return res.status(404).json({ error: 'Комната не найдена' });
    }

    // Удаляем фоновую картинку если есть
    if (rooms[id].background) {
        const bgPath = path.join(__dirname, 'public', rooms[id].background);
        if (fs.existsSync(bgPath)) {
            fs.unlinkSync(bgPath);
        }
    }

    delete rooms[id];
    saveRooms(rooms);
    res.json({ success: true });
});

// Загрузить фоновую картинку для комнаты
app.post('/api/rooms/:id/background', upload.single('background'), (req, res) => {
    const { id } = req.params;
    const rooms = loadRooms();

    if (!rooms[id]) {
        return res.status(404).json({ error: 'Комната не найдена' });
    }

    if (!req.file) {
        return res.status(400).json({ error: 'Файл не загружен' });
    }

    // Удаляем старый фон если есть
    if (rooms[id].background) {
        const oldPath = path.join(__dirname, 'public', rooms[id].background);
        if (fs.existsSync(oldPath)) {
            fs.unlinkSync(oldPath);
        }
    }

    rooms[id].background = `/uploads/${req.file.filename}`;
    saveRooms(rooms);

    res.json({ success: true, background: rooms[id].background });
});

// Удалить фоновую картинку комнаты
app.delete('/api/rooms/:id/background', (req, res) => {
    const { id } = req.params;
    const rooms = loadRooms();

    if (!rooms[id]) {
        return res.status(404).json({ error: 'Комната не найдена' });
    }

    if (rooms[id].background) {
        const bgPath = path.join(__dirname, 'public', rooms[id].background);
        if (fs.existsSync(bgPath)) {
            fs.unlinkSync(bgPath);
        }
        delete rooms[id].background;
        saveRooms(rooms);
    }

    res.json({ success: true });
});

// Получить события комнаты
app.get('/api/rooms/:id/events', async (req, res) => {
    const { id } = req.params;
    const rooms = loadRooms();

    if (!rooms[id]) {
        return res.status(404).json({ error: 'Комната не найдена' });
    }

    const room = rooms[id];

    let events;
    try {
        events = await getRoomEvents(room);
    } catch (e) {
        return res.json({ events: [], currentEvent: null, isFree: null, error: e.message });
    }

    // Определяем текущее событие
    const now = new Date();
    let currentEvent = null;

    for (const event of events) {
        const start = new Date(event.dateFrom);
        const end = new Date(event.dateTo);
        if (now >= start && now < end) {
            currentEvent = event;
            break;
        }
    }

    res.json({
        events,
        currentEvent,
        isFree: currentEvent === null
    });
});

// ============== Страницы комнат ==============

// Страница комнаты по ID
app.get('/room/:id', async (req, res) => {
    const { id } = req.params;
    const rooms = loadRooms();

    if (!rooms[id]) {
        return res.status(404).send('Комната не найдена');
    }

    const room = rooms[id];
    let events = [];
    let currentEvent = null;
    let isFree = true;

    let offline = false;

    try {
        events = await getRoomEvents(room);
    } catch (e) {
        offline = true; // нет данных — не показываем комнату свободной
    }

    const now = new Date();
    for (const event of events) {
        const start = new Date(event.dateFrom);
        const end = new Date(event.dateTo);
        if (now >= start && now < end) {
            currentEvent = event;
            isFree = false;
            break;
        }
    }

    // Проверяем rmspanel параметр
    const desiredParam = offline ? 'white' : isFree ? 'green' : 'red';
    const currentParam = req.query.rmspanel;

    if (currentParam !== desiredParam) {
        return res.redirect(`/room/${id}?rmspanel=${desiredParam}`);
    }

    // Отправляем HTML
    res.send(generateRoomHTML(room, events, currentEvent, isFree, offline));
});

// Генерация HTML страницы комнаты
function generateRoomHTML(room, events, currentEvent, isFree, offline = false) {
    const eventsHTML = events.map(event => {
        const startTime = new Date(event.dateFrom).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        const endTime = new Date(event.dateTo).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        const now = new Date();
        const isCurrent = currentEvent && event.dateFrom === currentEvent.dateFrom;
        return `
            <li class="${isCurrent ? 'current' : ''}">
                <span class="time">${startTime} – ${endTime}${isCurrent ? ' (сейчас)' : ''}</span>
                <span class="name">${escapeHtml(event.name || 'Событие')}</span>
            </li>
        `;
    }).join('');

    let remainingMinutes = 0;
    if (currentEvent) {
        remainingMinutes = Math.floor((new Date(currentEvent.dateTo) - new Date()) / 60000);
    }

    // Находим ближайшее событие (после текущего времени)
    const now = new Date();
    let nextEvent = null;
    for (const event of events) {
        const start = new Date(event.dateFrom);
        if (start > now) {
            nextEvent = event;
            break;
        }
    }

    // Определяем что показывать в футере - всегда показываем
    let footerContent;
    if (offline) {
        footerContent = 'Расписание временно недоступно';
    } else if (nextEvent) {
        const nextTime = new Date(nextEvent.dateFrom).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        footerContent = `Следующее: ${escapeHtml(nextEvent.name || 'Событие')} в ${nextTime}`;
    } else {
        footerContent = 'На сегодня ближайших событий не запланировано';
    }

    // Фоновая картинка
    const backgroundStyle = room.background
        ? `background: url('${room.background}') center center / cover no-repeat;`
        : `background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);`;

    return `<!DOCTYPE html>
<html lang="ru">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Переговорная «${escapeHtml(room.name)}»</title>
    <style>
        @font-face {
            font-family: 'Raleway';
            font-style: normal;
            font-weight: 200;
            src: url('/fonts/raleway-200.woff2') format('woff2');
        }
        @font-face {
            font-family: 'Raleway';
            font-style: normal;
            font-weight: 300;
            src: url('/fonts/raleway-300.woff2') format('woff2');
        }
        @font-face {
            font-family: 'Raleway';
            font-style: normal;
            font-weight: 400;
            src: url('/fonts/raleway-400.woff2') format('woff2');
        }
        @font-face {
            font-family: 'Raleway';
            font-style: normal;
            font-weight: 500;
            src: url('/fonts/raleway-500.woff2') format('woff2');
        }
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
            -webkit-user-select: none;
            -moz-user-select: none;
            -ms-user-select: none;
            user-select: none;
            -webkit-touch-callout: none;
            -webkit-tap-highlight-color: transparent;
        }
        html, body {
            height: 100vh;
            overflow: hidden;
        }
        body {
            font-family: 'Raleway', sans-serif;
            font-weight: 300;
            ${backgroundStyle}
            color: #fff;
            display: flex;
            flex-direction: column;
        }
        .glass {
            backdrop-filter: blur(10px);
            background: rgba(255, 255, 255, 0.1);
            box-shadow: 0 8px 32px 0 rgba(31, 38, 135, 0.37);
            padding: 15px;
            border-radius: 15px;
            margin: 8px;
        }
        .header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-shrink: 0;
        }
        .header h1 {
            font-size: clamp(1rem, 3vw, 1.8rem);
            font-weight: 300;
        }
        #clock {
            font-size: clamp(1.2rem, 3vw, 2rem);
            font-weight: 200;
        }
        .main {
            display: flex;
            flex: 1;
            gap: 10px;
            padding: 10px;
            min-height: 0;
            overflow: hidden;
            align-items: center;
        }
        .current-event {
            flex: 1;
            display: flex;
            flex-direction: column;
            justify-content: center;
            align-items: center;
            position: relative;
            backdrop-filter: blur(5px);
            padding: 70px 50px 90px 50px;
            margin: auto 8px;
            min-width: 75%;
        }
        .current-event.free {
            background: rgba(0, 239, 64, 0.35);
        }
        .current-event.free h2 {
            font-size: clamp(3rem, 10vh, 6rem);
            font-weight: 200;
            margin: 0;
        }
        .current-event.booked {
            background: rgba(255, 0, 0, 0.35);
        }
        .current-event.booked h2 {
            font-size: clamp(2rem, 6vh, 4rem);
            font-weight: 200;
            margin: 0;
        }
        .event-name-wrapper {
            display: flex;
            justify-content: center;
            width: 100%;
            margin: 10px 20px 0 20px;
        }
        .current-event .event-name {
            font-size: clamp(1.2rem, 4vh, 2.5rem);
            font-weight: 300;
            text-align: left;
            max-width: calc(100% - 60px);
        }
        .current-event .details {
            position: absolute;
            bottom: 25px;
            left: 25px;
            font-size: clamp(0.9rem, 2.2vh, 1.3rem);
            text-align: left;
            line-height: 1.6;
        }
        .current-event .details p {
            margin: 4px 0;
        }
        .schedule {
            flex: 0 0 280px;
            display: flex;
            flex-direction: column;
            background: rgba(24, 22, 22, 0.5);
            backdrop-filter: blur(10px);
            min-height: 0;
            overflow: hidden;
            align-self: stretch;
        }
        .schedule h2 {
            margin-bottom: 10px;
            font-size: clamp(1rem, 2.5vh, 1.5rem);
            font-weight: 300;
            flex-shrink: 0;
        }
        .schedule ul {
            list-style: none;
            flex: 1;
            overflow-y: auto;
            min-height: 0;
        }
        .schedule li {
            padding: 8px;
            margin-bottom: 6px;
            border-radius: 8px;
            background: rgba(255, 255, 255, 0.1);
            display: flex;
            flex-direction: column;
            gap: 3px;
        }
        .schedule li.current {
            background: rgba(220, 53, 69, 0.4);
            border-left: 4px solid #dc3545;
        }
        .schedule li .time {
            font-size: clamp(0.7rem, 1.5vh, 0.9rem);
            opacity: 0.8;
        }
        .schedule li .name {
            font-weight: 400;
            font-size: clamp(0.8rem, 1.8vh, 1rem);
        }
        .footer {
            display: flex;
            justify-content: flex-start;
            align-items: center;
            gap: 15px;
            background: rgba(24, 22, 22, 0.5);
            backdrop-filter: blur(10px);
            flex-shrink: 0;
            font-size: clamp(0.8rem, 2vh, 1rem);
        }
        @media (max-width: 768px) {
            .main {
                flex-direction: column;
            }
            .schedule {
                max-width: 100%;
                flex: 0 0 auto;
                max-height: 30vh;
            }
        }
        @media (max-height: 600px) {
            .glass {
                padding: 10px;
                margin: 5px;
                border-radius: 10px;
            }
            .schedule {
                display: none;
            }
        }
    </style>
</head>
<body>
    <div class="glass header">
        <h1>Переговорная «${escapeHtml(room.name)}»</h1>
        <div id="clock">--:--:--</div>
    </div>

    <div class="main">
        <div class="glass current-event ${offline ? '' : isFree ? 'free' : 'booked'}">
            ${offline ? `
                <h2>Нет связи с календарём</h2>
            ` : isFree ? `
                <h2>Свободно</h2>
            ` : `
                <h2>Занято</h2>
                <div class="event-name-wrapper"><div class="event-name">${escapeHtml(currentEvent?.name || 'Событие')}</div></div>
                <div class="details">
                    <p>Время: ${formatTime(currentEvent?.dateFrom)} - ${formatTime(currentEvent?.dateTo)}</p>
                    <p id="remaining">До окончания: ${remainingMinutes} мин.</p>
                </div>
            `}
        </div>

        <div class="glass schedule">
            <h2>Расписание на сегодня</h2>
            <ul>
                ${eventsHTML || (offline ? '<li>Нет данных</li>' : '<li>Нет событий</li>')}
            </ul>
        </div>
    </div>

    <div class="glass footer">
        <span>${footerContent}</span>
    </div>

    <script>
        function updateClock() {
            const clock = document.getElementById('clock');
            const now = new Date();
            clock.textContent = now.toLocaleTimeString('ru-RU', {hour: '2-digit', minute:'2-digit', second:'2-digit'});
        }
        setInterval(updateClock, 1000);
        updateClock();

        // Обновление страницы каждые 30 секунд
        setTimeout(function(){
            window.location.reload();
        }, 30000);
    </script>
</body>
</html>`;
}

function escapeHtml(text) {
    if (!text) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatTime(dateStr) {
    if (!dateStr) return '--:--';
    return new Date(dateStr).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

// Админка
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// Главная страница
app.get('/', (req, res) => {
    res.redirect('/admin');
});

app.listen(PORT, HOST, () => {
    const ips = getServerIPs();
    console.log('');
    console.log('╔════════════════════════════════════════════╗');
    console.log('║     RMS Panel Server запущен!              ║');
    console.log('╠════════════════════════════════════════════╣');
    console.log(`║  Админка: http://localhost:${PORT}/admin`);
    console.log('║');
    ips.forEach(ip => {
        console.log(`║  По сети: http://${ip}:${PORT}/admin`);
    });
    console.log('╚════════════════════════════════════════════╝');
    console.log('');
});
