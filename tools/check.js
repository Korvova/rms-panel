// Проверка связи с календарями.
//   node tools/check.js                      все комнаты из админки
//   node tools/check.js room1@company.ru     ящик Exchange
process.env.TZ = process.env.TZ || 'Europe/Moscow';
const fs = require('fs');
const path = require('path');
const ews = require('../ews');
const caldav = require('../caldav');

const hm = d => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function fromAdmin() {
    let rooms = {};
    try { rooms = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rooms.json'), 'utf8')); } catch (e) { /* комнат ещё нет */ }
    return Object.values(rooms).map(room => ({
        title: `${room.name} (${room.ewsMailbox ? 'Exchange' : 'CalDAV'})`,
        load: () => {
            if (room.ewsMailbox) return ews.fetchFresh(room.ewsMailbox);
            if (room.caldavUrl) return caldav.fetchFresh(room);
            throw new Error('календарь не указан');
        }
    }));
}

(async () => {
    const boxes = process.argv.slice(2);
    const list = boxes.length ? boxes.map(box => ({ title: box, load: () => ews.fetchFresh(box) })) : fromAdmin();
    if (!list.length) {
        console.log('Комнат в админке нет. Чтобы проверить Exchange, укажите ящик: rms-panel-check room1@company.ru');
        process.exit(2);
    }
    let failed = 0;
    for (const { title, load } of list) {
        try {
            const events = (await load()).sort((a, b) => a.dateFrom - b.dateFrom);
            console.log(`OK      ${title}: встреч сегодня — ${events.length}`);
            events.forEach(e => console.log(`          ${hm(e.dateFrom)}–${hm(e.dateTo)}  ${e.name}`));
        } catch (e) {
            failed++;
            const message = e.message.replace(/; if the root CA is installed locally.*/, '');
            console.log(`ОШИБКА  ${title}: ${message}${e.code && !e.message.includes(e.code) ? ` [${e.code}]` : ''}`);
        }
    }
    process.exit(failed ? 1 : 0);
})();
