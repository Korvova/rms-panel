// Показать адреса календарей CalDAV. Пароль берётся из переменной CALDAV_PASSWORD:
//   rms-panel-caldav
const { listCalendars } = require('../caldav');

const [server, username] = process.argv.slice(2);
listCalendars({ server, username, password: process.env.CALDAV_PASSWORD || '' }).then(list => {
    if (!list.length) console.log('Календарей не найдено.');
    list.forEach(c => console.log(`${c.name || '(без названия)'}\n    ${c.url}`));
}).catch(e => {
    console.log(`ОШИБКА  ${e.message}`);
    process.exit(1);
});
