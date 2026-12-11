// NTLMv2 с привязкой к TLS-каналу (Extended Protection).
// Exchange 2019 начиная с CU14 включает Extended Protection по умолчанию:
// без channel binding сервер отвечает 401 даже на верный пароль.
const crypto = require('crypto');

// MD4: в OpenSSL 3 отключён, а NT-хеш считается именно им
function md4(buf) {
    const len = buf.length;
    const padded = Buffer.alloc((((len + 8) >> 6) + 1) * 64);
    buf.copy(padded);
    padded[len] = 0x80;
    padded.writeUInt32LE((len * 8) >>> 0, padded.length - 8);
    const rotl = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
    let [a, b, c, d] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    const rounds = [
        { f: (x, y, z) => (x & y) | (~x & z), k: 0, s: [3, 7, 11, 19], o: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
        { f: (x, y, z) => (x & y) | (x & z) | (y & z), k: 0x5a827999, s: [3, 5, 9, 13], o: [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15] },
        { f: (x, y, z) => x ^ y ^ z, k: 0x6ed9eba1, s: [3, 9, 11, 15], o: [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15] }
    ];
    for (let i = 0; i < padded.length; i += 64) {
        const save = [a, b, c, d];
        for (const { f, k, s, o } of rounds) {
            for (let j = 0; j < 16; j++) {
                const t = (a + f(b, c, d) + padded.readUInt32LE(i + o[j] * 4) + k) >>> 0;
                [a, b, c, d] = [d, rotl(t, s[j % 4]), b, c];
            }
        }
        a = (a + save[0]) >>> 0;
        b = (b + save[1]) >>> 0;
        c = (c + save[2]) >>> 0;
        d = (d + save[3]) >>> 0;
    }
    const out = Buffer.alloc(16);
    [a, b, c, d].forEach((v, i) => out.writeUInt32LE(v >>> 0, i * 4));
    return out;
}

const utf16 = s => Buffer.from(s, 'utf16le');
const hmac = (key, ...parts) => {
    const h = crypto.createHmac('md5', key);
    parts.forEach(p => h.update(p));
    return h.digest();
};

// UNICODE | REQUEST_TARGET | NTLM | ALWAYS_SIGN | EXTENDED_SESSIONSECURITY | TARGET_INFO | 128 | 56
const FLAGS = 0xa0888205;

function type1() {
    const b = Buffer.alloc(40);
    b.write('NTLMSSP\0', 0, 'latin1');
    b.writeUInt32LE(1, 8);
    b.writeUInt32LE(FLAGS, 12);
    b.writeUInt32LE(40, 20);
    b.writeUInt32LE(40, 28);
    return b;
}

// Отпечаток канала tls-server-end-point (RFC 5929): хеш сертификата алгоритмом его подписи,
// вместо MD5 и SHA-1 берётся SHA-256
function channelBinding(certDer) {
    const has = hex => certDer.includes(Buffer.from(hex, 'hex'));
    let alg = 'sha256';
    if (has('2a864886f70d01010c') || has('2a8648ce3d040303')) alg = 'sha384';
    if (has('2a864886f70d01010d') || has('2a8648ce3d040304')) alg = 'sha512';
    const data = Buffer.concat([
        Buffer.from('tls-server-end-point:'),
        crypto.createHash(alg).update(certDer).digest()
    ]);
    const head = Buffer.alloc(20);
    head.writeUInt32LE(data.length, 16);
    return crypto.createHash('md5').update(head).update(data).digest();
}

function type3({ challengeMsg, negotiateMsg, user, domain, password, certDer, host }) {
    if (challengeMsg.length < 48 || challengeMsg.toString('latin1', 0, 8) !== 'NTLMSSP\0') {
        throw new Error('Некорректный ответ NTLM от сервера');
    }
    const serverChallenge = challengeMsg.subarray(24, 32);
    const tiLen = challengeMsg.readUInt16LE(40);
    const tiOff = challengeMsg.readUInt32LE(44);
    const info = challengeMsg.subarray(tiOff, tiOff + tiLen);

    const av = (id, val) => {
        const h = Buffer.alloc(4);
        h.writeUInt16LE(id, 0);
        h.writeUInt16LE(val.length, 2);
        return Buffer.concat([h, val]);
    };
    const pairs = [];
    let timestamp = null;
    let flags = 0;
    for (let p = 0; p + 4 <= info.length;) {
        const id = info.readUInt16LE(p);
        const len = info.readUInt16LE(p + 2);
        if (id === 0) break;
        const val = info.subarray(p + 4, p + 4 + len);
        if (id === 7) timestamp = val;
        if (id === 6) flags = val.readUInt32LE(0);
        else if (id !== 9 && id !== 10) pairs.push(av(id, val));
        p += 4 + len;
    }
    if (timestamp) flags |= 2; // в сообщении есть MIC
    if (flags) {
        const f = Buffer.alloc(4);
        f.writeUInt32LE(flags >>> 0, 0);
        pairs.push(av(6, f));
    }
    pairs.push(av(9, utf16('HTTP/' + host)));
    pairs.push(av(10, certDer ? channelBinding(certDer) : Buffer.alloc(16)));
    pairs.push(av(0, Buffer.alloc(0)));
    const targetInfo = Buffer.concat(pairs);

    let time = timestamp;
    if (!time) {
        time = Buffer.alloc(8);
        time.writeBigUInt64LE((BigInt(Date.now()) + 11644473600000n) * 10000n, 0);
    }
    const ntowf = hmac(md4(utf16(password)), utf16(user.toUpperCase() + domain));
    const blob = Buffer.concat([
        Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), time, crypto.randomBytes(8),
        Buffer.alloc(4), targetInfo, Buffer.alloc(4)
    ]);
    const proof = hmac(ntowf, serverChallenge, blob);
    const sessionKey = hmac(ntowf, proof);

    const fields = [
        Buffer.alloc(24),             // LM не используется
        Buffer.concat([proof, blob]), // NT
        utf16(domain), utf16(user), utf16(''),
        Buffer.alloc(0)               // ключ сессии
    ];
    const head = Buffer.alloc(88);
    head.write('NTLMSSP\0', 0, 'latin1');
    head.writeUInt32LE(3, 8);
    let off = 88;
    fields.forEach((f, i) => {
        head.writeUInt16LE(f.length, 12 + i * 8);
        head.writeUInt16LE(f.length, 14 + i * 8);
        head.writeUInt32LE(off, 16 + i * 8);
        off += f.length;
    });
    head.writeUInt32LE((challengeMsg.readUInt32LE(20) & FLAGS) >>> 0, 60);
    const msg = Buffer.concat([head, ...fields]);
    if (timestamp) hmac(sessionKey, negotiateMsg, challengeMsg, msg).copy(msg, 72);
    return msg;
}

module.exports = { md4, type1, type3, channelBinding };
