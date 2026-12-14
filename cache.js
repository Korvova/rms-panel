// Общий кэш расписаний: календарь опрашивается раз в 30 секунд, сколько бы панелей его ни показывало.
// При обрыве связи до 10 минут показываем прошлое расписание, потом отдаём ошибку.
const CACHE_MS = (parseInt(process.env.CACHE_SECONDS, 10) || 30) * 1000;
const STALE_MS = 10 * 60 * 1000;

const cache = new Map();

async function cached(key, label, load) {
    const day = new Date().toDateString();
    let c = cache.get(key);
    if (!c || c.day !== day) {
        c = { day, at: 0, events: null, error: null, tried: 0, pending: null };
        cache.set(key, c);
    }
    if (Date.now() - c.tried >= CACHE_MS && !c.pending) {
        c.pending = load()
            .then(events => Object.assign(c, { events, at: Date.now(), error: null }))
            .catch(error => {
                c.error = error;
                console.error(`${label}: ${error.message}`);
            })
            .finally(() => Object.assign(c, { tried: Date.now(), pending: null }));
    }
    if (c.pending) await c.pending;
    if (c.error && (!c.events || Date.now() - c.at > STALE_MS)) throw c.error;
    return c.events.slice();
}

module.exports = { cached };
