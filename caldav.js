// Календарь переговорной по CalDAV: Яндекс 360, RuPost, Nextcloud и другие.
const crypto = require('crypto');
const xml2js = require('xml2js');
const ICAL = require('ical.js');
const { cached } = require('./cache');

const TIMEOUT_MS = 15000;
const MAX_OCCURRENCES = 20000; // защита от бесконечной серии

const NETWORK = {
    ENOTFOUND: 'имя сервера календаря не найдено, проверьте адрес и DNS',
    ECONNREFUSED: 'сервер календаря отклонил соединение',
    ETIMEDOUT: 'сервер календаря недоступен'
};

function organizerName(vevent) {
    const organizer = vevent.getFirstProperty('organizer');
    if (!organizer) return null;
    return organizer.getParameter('cn') || String(organizer.getFirstValue() || '').replace(/^mailto:/i, '') || null;
}

// Встречи, которые пересекаются с промежутком [from, to)
function parseICalendar(text, from, to) {
    const root = new ICAL.Component(ICAL.parse(text));
    for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz);

    const vevents = root.getAllSubcomponents('vevent');
    // Перенесённые и отменённые встречи серии: у них свой RECURRENCE-ID
    const moved = new Set();
    for (const v of vevents) {
        const id = v.getFirstPropertyValue('recurrence-id');
        if (id) moved.add(`${v.getFirstPropertyValue('uid')}|${id.toUnixTime()}`);
    }

    const events = [];
    const add = (vevent, start, end) => {
        if (!(start < to && end > from)) return;
        const isPrivate = ['PRIVATE', 'CONFIDENTIAL'].includes(String(vevent.getFirstPropertyValue('class') || '').toUpperCase());
        const organizer = organizerName(vevent);
        events.push({
            name: isPrivate ? 'Занято' : String(vevent.getFirstPropertyValue('summary') || '').trim() || organizer || 'Занято',
            organizer: isPrivate ? null : organizer,
            dateFrom: start,
            dateTo: end
        });
    };

    for (const vevent of vevents) {
        if (String(vevent.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') continue;
        const event = new ICAL.Event(vevent);
        if (!event.startDate) continue;

        if (vevent.hasProperty('recurrence-id') || !event.isRecurring()) {
            add(vevent, event.startDate.toJSDate(), event.endDate.toJSDate());
            continue;
        }
        const iterator = event.iterator();
        const length = event.duration.toSeconds() * 1000;
        let next;
        for (let i = 0; i < MAX_OCCURRENCES && (next = iterator.next()); i++) {
            const start = next.toJSDate();
            if (start >= to) break;
            if (moved.has(`${event.uid}|${next.toUnixTime()}`)) continue;
            add(vevent, start, new Date(start.getTime() + length));
        }
    }
    return events;
}

const utc = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

async function request(url, options) {
    let response;
    try {
        response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
        if (e.name === 'TimeoutError') throw new Error('сервер календаря не ответил за 15 секунд');
        const code = e.cause?.code;
        throw new Error(`${NETWORK[code] || e.cause?.message || e.message}${code ? ` (${code})` : ''}`);
    }
    if (response.ok) return response.text();
    await response.body?.cancel();
    if (response.status === 401) throw new Error('календарь отклонил логин или пароль (401). Нужен пароль приложения, а не обычный пароль');
    if (response.status === 403) throw new Error('у этой учётной записи нет права на календарь (403)');
    if (response.status === 404) throw new Error('календарь по этому адресу не найден (404)');
    throw new Error(`сервер календаря ответил кодом ${response.status}`);
}

async function fetchFresh({ caldavUrl, username, password }) {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);

    let url;
    try { url = new URL(caldavUrl); } catch (e) { throw new Error('адрес календаря записан неверно'); }
    if (!/^https?:$/.test(url.protocol)) throw new Error('адрес календаря должен начинаться с https://');
    const headers = username || password
        ? { Authorization: 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64') }
        : {};

    if (url.pathname.endsWith('.ics')) {
        return parseICalendar(await request(url, { headers }), from, to);
    }

    const xml = await request(url, {
        method: 'REPORT',
        headers: { ...headers, 'Content-Type': 'application/xml; charset=utf-8', Depth: '1' },
        body: `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
<D:prop><D:getetag/><C:calendar-data/></D:prop>
<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">
<C:time-range start="${utc(from)}" end="${utc(to)}"/>
</C:comp-filter></C:comp-filter></C:filter>
</C:calendar-query>`
    });

    let doc;
    try {
        doc = await xml2js.parseStringPromise(xml, { tagNameProcessors: [xml2js.processors.stripPrefix] });
    } catch (e) {
        throw new Error('по этому адресу не календарь CalDAV');
    }
    if (doc === null || !('multistatus' in doc)) throw new Error('по этому адресу не календарь CalDAV');

    const events = [];
    for (const item of doc.multistatus?.response || []) {
        for (const propstat of item.propstat || []) {
            const data = propstat.prop?.[0]?.['calendar-data']?.[0];
            const text = data && typeof data === 'object' ? data._ : data;
            if (text) events.push(...parseICalendar(text, from, to));
        }
    }
    return events;
}

function fetchCalDAVEvents(room) {
    const secret = crypto.createHash('sha256').update(`${room.username}\0${room.password}`).digest('hex');
    return cached(`caldav|${room.caldavUrl}|${secret}`, `CalDAV «${room.name}»`, () => fetchFresh(room));
}

module.exports = { fetchCalDAVEvents, fetchFresh, parseICalendar };
