// Проверка связи с Exchange: node tools/check-ews.js room1@company.ru [ещё ящики]
process.env.TZ = process.env.TZ || 'Europe/Moscow';
const ews = require('../ews');

const mailboxes = process.argv.slice(2);
if (!mailboxes.length) {
    console.log('Укажите адрес ящика переговорной: rms-panel-check room1@company.ru');
    process.exit(2);
}
const hm = d => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

(async () => {
    console.log(`Exchange: ${process.env.EWS_URL || '(не задан)'}, учётная запись: ${process.env.EWS_USER || '(не задана)'}`);
    let failed = 0;
    for (const mailbox of mailboxes) {
        try {
            const events = await ews.fetchFresh(mailbox);
            console.log(`OK      ${mailbox}: встреч сегодня — ${events.length}`);
            events.forEach(e => console.log(`          ${hm(e.dateFrom)}–${hm(e.dateTo)}  ${e.name}`));
        } catch (e) {
            failed++;
            console.log(`ОШИБКА  ${mailbox}: ${e.message}${e.code ? ` [${e.code}]` : ''}`);
        }
    }
    process.exit(failed ? 1 : 0);
})();
