// Календарь переговорной из локального Exchange Server (EWS).
// Настройки берутся из переменных окружения, см. deploy/rms-panel.env.example
const http = require('http');
const https = require('https');
const xml2js = require('xml2js');
const ntlm = require('./ntlm');

const CACHE_MS = (parseInt(process.env.EWS_CACHE_SECONDS, 10) || 30) * 1000;
const STALE_MS = 10 * 60 * 1000; // столько показываем прошлое расписание, если Exchange не отвечает
const TIMEOUT_MS = 15000;

const ERRORS = {
    ErrorNonExistentMailbox: 'ящик не найден в Exchange, проверьте адрес',
    ErrorFolderNotFound: 'нет права на календарь этого ящика',
    ErrorItemNotFound: 'нет права на календарь этого ящика',
    ErrorAccessDenied: 'нет права на календарь этого ящика',
    ErrorMailboxMoveInProgress: 'ящик сейчас переносится',
    ErrorMailboxStoreUnavailable: 'база ящика недоступна'
};

function config() {
    return {
        url: process.env.EWS_URL || '',
        user: process.env.EWS_USER || '',
        password: process.env.EWS_PASSWORD || '',
        auth: (process.env.EWS_AUTH || 'ntlm').toLowerCase()
    };
}

function isConfigured() {
    const c = config();
    return Boolean(c.url && c.user && c.password);
}

const escapeXml = s => String(s).replace(/[<>&"']/g, ch => `&#${ch.charCodeAt(0)};`);

function request(url, agent, headers, body, onSocket) {
    return new Promise((resolve, reject) => {
        const lib = url.protocol === 'https:' ? https : http;
        const req = lib.request(url, {
            method: 'POST',
            agent,
            headers: {
                'Content-Type': 'text/xml; charset=utf-8',
                'Content-Length': Buffer.byteLength(body),
                'User-Agent': 'RMS-Panel',
                ...headers
            }
        }, res => {
            if (onSocket) onSocket(res.socket);
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('error', reject);
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                text: Buffer.concat(chunks).toString('utf8')
            }));
        });
        req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('Exchange не ответил за 15 секунд')));
        req.on('error', reject);
        req.end(body);
    });
}

async function post(body) {
    const c = config();
    const url = new URL(c.url);
    if (c.auth === 'basic') {
        if (url.protocol !== 'https:') throw new Error('Basic разрешён только по https');
        const token = Buffer.from(`${c.user}:${c.password}`).toString('base64');
        return request(url, undefined, { Authorization: 'Basic ' + token }, body);
    }

    // NTLM проверяет соединение, а не запрос: оба шага идут по одному сокету
    const lib = url.protocol === 'https:' ? https : http;
    const agent = new lib.Agent({ keepAlive: true, maxSockets: 1 });
    try {
        let certDer = null;
        const t1 = ntlm.type1();
        const first = await request(url, agent, { Authorization: 'NTLM ' + t1.toString('base64') }, '', socket => {
            if (socket.getPeerCertificate) certDer = socket.getPeerCertificate().raw || null;
        });
        if (first.status !== 401) return first;
        const m = /NTLM ([A-Za-z0-9+/=]+)/.exec(first.headers['www-authenticate'] || '');
        if (!m) throw new Error('Exchange не предлагает NTLM для EWS, включите проверку подлинности Windows');

        let domain = '';
        let user = c.user;
        const slash = user.indexOf('\\');
        if (slash > 0) {
            domain = user.slice(0, slash);
            user = user.slice(slash + 1);
        }
        const t3 = ntlm.type3({
            challengeMsg: Buffer.from(m[1], 'base64'), negotiateMsg: t1,
            user, domain, password: c.password, certDer, host: url.hostname
        });
        return await request(url, agent, { Authorization: 'NTLM ' + t3.toString('base64') }, body);
    } finally {
        agent.destroy();
    }
}

function buildFindItem(mailbox, from, to) {
    return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">
<soap:Header><t:RequestServerVersion Version="Exchange2013_SP1"/></soap:Header>
<soap:Body><m:FindItem Traversal="Shallow">
<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>
<t:FieldURI FieldURI="item:Subject"/><t:FieldURI FieldURI="item:Sensitivity"/>
<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/>
<t:FieldURI FieldURI="calendar:Organizer"/><t:FieldURI FieldURI="calendar:IsCancelled"/>
</t:AdditionalProperties></m:ItemShape>
<m:CalendarView StartDate="${from.toISOString()}" EndDate="${to.toISOString()}"/>
<m:ParentFolderIds><t:DistinguishedFolderId Id="calendar"><t:Mailbox><t:EmailAddress>${escapeXml(mailbox)}</t:EmailAddress></t:Mailbox></t:DistinguishedFolderId></m:ParentFolderIds>
</m:FindItem></soap:Body></soap:Envelope>`;
}

const first = v => {
    const x = Array.isArray(v) ? v[0] : v;
    return x && typeof x === 'object' && '_' in x ? x._ : x;
};

async function parseFindItem(xml) {
    let doc;
    try {
        doc = await xml2js.parseStringPromise(xml, { tagNameProcessors: [xml2js.processors.stripPrefix] });
    } catch (e) {
        throw new Error('Exchange вернул не XML, проверьте адрес EWS_URL');
    }
    const body = doc?.Envelope?.Body?.[0];
    if (body?.Fault) throw new Error('Exchange: ' + (first(body.Fault[0].faultstring) || 'ошибка запроса'));
    const msg = body?.FindItemResponse?.[0]?.ResponseMessages?.[0]?.FindItemResponseMessage?.[0];
    if (!msg) throw new Error('Exchange вернул непонятный ответ, проверьте адрес EWS_URL');
    const code = first(msg.ResponseCode);
    if (code !== 'NoError') throw new Error(`Exchange: ${ERRORS[code] || first(msg.MessageText) || code} (${code})`);

    const items = msg.RootFolder?.[0]?.Items?.[0]?.CalendarItem || [];
    return items
        .filter(it => first(it.IsCancelled) !== 'true')
        .map(it => {
            const isPrivate = ['Private', 'Confidential'].includes(first(it.Sensitivity));
            const organizer = first(it.Organizer?.[0]?.Mailbox?.[0]?.Name) || null;
            return {
                name: isPrivate ? 'Занято' : (first(it.Subject) || '').trim() || organizer || 'Занято',
                organizer: isPrivate ? null : organizer,
                dateFrom: new Date(first(it.Start)),
                dateTo: new Date(first(it.End))
            };
        });
}

async function fetchFresh(mailbox) {
    if (!isConfigured()) throw new Error('Exchange не настроен: заполните EWS_URL, EWS_USER и EWS_PASSWORD');
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);

    const res = await post(buildFindItem(mailbox, from, to));
    if (res.status === 401) throw new Error('Exchange отклонил логин или пароль (401)');
    if (res.status === 403) throw new Error('Exchange запретил доступ к EWS (403)');
    if (res.status === 404) throw new Error('Адрес EWS_URL не найден (404)');
    if (res.status !== 200 && !/^\s*<(\?xml|\w+:Envelope)/.test(res.text)) {
        throw new Error(`Exchange ответил кодом ${res.status}`);
    }
    return parseFindItem(res.text);
}

const cache = new Map();

// Один запрос на ящик раз в CACHE_MS, сколько бы панелей его ни показывало
async function fetchEwsEvents(mailbox) {
    const key = mailbox.toLowerCase();
    const day = new Date().toDateString();
    let c = cache.get(key);
    if (!c || c.day !== day) {
        c = { day, at: 0, events: null, error: null, tried: 0, pending: null };
        cache.set(key, c);
    }
    if (Date.now() - c.tried >= CACHE_MS && !c.pending) {
        c.pending = fetchFresh(mailbox)
            .then(events => Object.assign(c, { events, at: Date.now(), error: null }))
            .catch(error => {
                c.error = error;
                console.error(`EWS ${mailbox}: ${error.message}`);
            })
            .finally(() => Object.assign(c, { tried: Date.now(), pending: null }));
    }
    if (c.pending) await c.pending;
    if (c.error && (!c.events || Date.now() - c.at > STALE_MS)) throw c.error;
    return c.events.slice();
}

module.exports = { fetchEwsEvents, fetchFresh, parseFindItem, isConfigured };
