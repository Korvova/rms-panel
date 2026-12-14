process.env.TZ = 'Europe/Moscow';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { parseICalendar, fetchFresh, listCalendars } = require('../caldav');

const from = new Date('2026-12-14T00:00:00+03:00');
const to = new Date('2026-12-15T00:00:00+03:00');
const cal = body => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:My/Tokyo\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0900\r\nTZOFFSETTO:+0900\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n${body.trim().split('\n').map(s => s.trim()).join('\r\n')}\r\nEND:VCALENDAR\r\n`;
const ev = (uid, lines) => `BEGIN:VEVENT\nUID:${uid}\n${lines.trim()}\nEND:VEVENT\n`;
const run = body => parseICalendar(cal(body), from, to).map(e => `${e.dateFrom.toTimeString().slice(0, 5)}-${e.dateTo.toTimeString().slice(0, 5)} ${e.name}`);

test('обычная встреча, UTC и чужой часовой пояс', () => {
    assert.deepEqual(run(ev(1, 'SUMMARY:А\nDTSTART:20261214T070000Z\nDTEND:20261214T080000Z')), ['10:00-11:00 А']);
    assert.deepEqual(run(ev(1, 'SUMMARY:Б\nDTSTART;TZID=My/Tokyo:20261214T200000\nDTEND;TZID=My/Tokyo:20261214T210000')), ['14:00-15:00 Б']);
});
test('встреча через полночь видна, вчерашняя нет', () => {
    assert.equal(run(ev(1, 'SUMMARY:Ночь\nDTSTART:20261213T200000Z\nDTEND:20261213T220000Z')).length, 1);
    assert.equal(run(ev(1, 'SUMMARY:Вчера\nDTSTART:20261213T100000Z\nDTEND:20261213T110000Z')).length, 0);
});
test('ежедневная серия старше 500 дней', () => {
    assert.deepEqual(run(ev(1, 'SUMMARY:Ежедневная\nDTSTART:20230101T060000Z\nDTEND:20230101T063000Z\nRRULE:FREQ=DAILY')), ['09:00-09:30 Ежедневная']);
});
test('исключённый, перенесённый и отменённый день серии', () => {
    const base = 'SUMMARY:С\nDTSTART:20261201T060000Z\nDTEND:20261201T070000Z\nRRULE:FREQ=DAILY';
    assert.deepEqual(run(ev(1, base + '\nEXDATE:20261214T060000Z')), []);
    assert.deepEqual(run(ev(1, base) + ev(1, 'SUMMARY:Перенос\nRECURRENCE-ID:20261214T060000Z\nDTSTART:20261214T120000Z\nDTEND:20261214T130000Z')), ['15:00-16:00 Перенос']);
    assert.deepEqual(run(ev(1, base) + ev(1, 'SUMMARY:С\nSTATUS:CANCELLED\nRECURRENCE-ID:20261214T060000Z\nDTSTART:20261214T060000Z\nDTEND:20261214T070000Z')), []);
});
test('отменённая не видна, у личной скрыта тема', () => {
    assert.deepEqual(run(ev(1, 'SUMMARY:Х\nSTATUS:CANCELLED\nDTSTART:20261214T070000Z\nDTEND:20261214T080000Z')), []);
    assert.deepEqual(run(ev(1, 'SUMMARY:Секрет\nCLASS:PRIVATE\nDTSTART:20261214T070000Z\nDTEND:20261214T080000Z')), ['10:00-11:00 Занято']);
});

test('CalDAV: вход, ответ сервера и ошибки', async t => {
    const srv = http.createServer((req, res) => {
        if (req.url === '/404') return res.writeHead(404).end();
        if (req.headers.authorization !== 'Basic ' + Buffer.from('u:п').toString('base64')) return res.writeHead(401).end();
        if (req.url === '/html') return res.end('<html><body>вход</body></html>');
        assert.equal(req.method, 'REPORT');
        const d = new Date(); d.setHours(12, 0, 0, 0);
        const z = x => x.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
        res.writeHead(207).end(req.url === '/empty' ? '<d:multistatus xmlns:d="DAV:"/>'
            : `<x:multistatus xmlns:x="DAV:" xmlns:q="urn:ietf:params:xml:ns:caldav"><x:response><x:propstat><x:prop><q:calendar-data>${cal(ev(1, `SUMMARY:Планёрка &amp; Ко\nDTSTART:${z(d)}\nDTEND:${z(new Date(+d + 36e5))}`))}</q:calendar-data></x:prop></x:propstat></x:response></x:multistatus>`);
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const base = `http://127.0.0.1:${srv.address().port}`;
    const go = (url, password = 'п') => fetchFresh({ caldavUrl: base + url, username: 'u', password });
    assert.deepEqual((await go('/cal')).map(e => e.name), ['Планёрка & Ко']);
    assert.deepEqual(await go('/empty'), []);
    await assert.rejects(go('/cal', 'не тот'), /401/);
    await assert.rejects(go('/404'), /404/);
    await assert.rejects(go('/html'), /не календарь CalDAV/);
    await assert.rejects(fetchFresh({ caldavUrl: 'http://127.0.0.1:1/', username: '', password: '' }), /ECONNREFUSED|bad port/);
});

test('список календарей учётной записи', async t => {
    const wrap = s => `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${s}</d:multistatus>`;
    const item = (href, prop) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${prop}</d:prop></d:propstat></d:response>`;
    const srv = http.createServer((req, res) => res.writeHead(207).end(wrap({
        '/': item('/', '<d:current-user-principal><d:href>/p/u/</d:href></d:current-user-principal>'),
        '/p/u/': item('/p/u/', '<c:calendar-home-set><d:href>/cal/u/</d:href></c:calendar-home-set>'),
        '/cal/u/': item('/cal/u/', '<d:resourcetype><d:collection/></d:resourcetype>')
            + item('/cal/u/events-1/', '<d:displayname>Владивосток</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>')
    }[req.url])));
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    const base = `http://127.0.0.1:${srv.address().port}`;
    assert.deepEqual(await listCalendars({ server: base, username: 'u', password: 'p' }), [{ name: 'Владивосток', url: base + '/cal/u/events-1/' }]);
});
