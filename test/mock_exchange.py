"""Имитация Exchange EWS для проверки ews.js: HTTPS, настоящий NTLM (pyspnego), Extended Protection.

Запуск: python test/mock_exchange.py <порт> <папка для сертификата>
Учётка: CORP\\svc-rmspanel / Test-Pass1
"""
import base64, datetime as dt, hashlib, os, re, ssl, sys, ipaddress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, DIR = int(sys.argv[1]), sys.argv[2]
users = os.path.join(DIR, "users.txt")
open(users, "w").write("CORP:svc-rmspanel:Test-Pass1\n")
os.environ["NTLM_USER_FILE"] = users
import spnego, spnego.channel_bindings
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa

key = rsa.generate_private_key(65537, 2048)
name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "mail.corp.test")])
now = dt.datetime.now(dt.timezone.utc)
cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(1).not_valid_before(now - dt.timedelta(days=1)).not_valid_after(now + dt.timedelta(days=2))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), False)
        .add_extension(x509.BasicConstraints(True, None), True).sign(key, hashes.SHA384()))
pem, kpem = os.path.join(DIR, "cert.pem"), os.path.join(DIR, "key.pem")
open(pem, "wb").write(cert.public_bytes(serialization.Encoding.PEM))
open(kpem, "wb").write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
der = cert.public_bytes(serialization.Encoding.DER)
CB = spnego.channel_bindings.GssChannelBindings(application_data=b"tls-server-end-point:" + hashlib.sha384(der).digest())
# Extended Protection = Required. Сам pyspnego нулевую привязку пропускает, поэтому сверяем хеш отдельно
_cbt = b"tls-server-end-point:" + hashlib.sha384(der).digest()
EXPECTED_CBT = b"\x0a\x00\x10\x00" + hashlib.md5(bytes(16) + len(_cbt).to_bytes(4, "little") + _cbt).digest()
STATE = {"down": False, "n": 0}


def item(subj, a, b, org, sens="Normal", cancelled="false"):
    f = lambda t: t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return (f"<t:CalendarItem><t:ItemId Id='x'/><t:Subject>{subj}</t:Subject><t:Sensitivity>{sens}</t:Sensitivity>"
            f"<t:Start>{f(a)}</t:Start><t:End>{f(b)}</t:End><t:IsCancelled>{cancelled}</t:IsCancelled>"
            f"<t:Organizer><t:Mailbox><t:Name>{org}</t:Name></t:Mailbox></t:Organizer></t:CalendarItem>")


def answer(body):
    mbx = re.search(r"EmailAddress>([^<]+)<", body).group(1)
    ns = "xmlns:s='http://schemas.xmlsoap.org/soap/envelope/' xmlns:m='http://schemas.microsoft.com/exchange/services/2006/messages' xmlns:t='http://schemas.microsoft.com/exchange/services/2006/types'"
    err = {"nobody@corp.test": "ErrorNonExistentMailbox", "noright@corp.test": "ErrorAccessDenied"}.get(mbx)
    if err:
        inner = f"<m:FindItemResponseMessage ResponseClass='Error'><m:MessageText>x</m:MessageText><m:ResponseCode>{err}</m:ResponseCode></m:FindItemResponseMessage>"
    else:
        n = dt.datetime.now().astimezone().replace(second=0, microsecond=0)
        m, h = dt.timedelta(minutes=1), dt.timedelta(hours=1)
        its = []
        if mbx.startswith("busy"):
            its.append(item("Совещание по проекту &amp; бюджету", n - 20 * m, n + 40 * m, "Петров Пётр"))
        its += [item("Кадровый вопрос", n + 50 * m, n + 70 * m, "Секретный", "Private"),
                item("Отменённая", n + 50 * m, n + 80 * m, "x", cancelled="true"),
                item("", n + 80 * m, n + 100 * m, "Сидорова Анна")]
        inner = f"<m:FindItemResponseMessage ResponseClass='Success'><m:ResponseCode>NoError</m:ResponseCode><m:RootFolder><t:Items>{''.join(its)}</t:Items></m:RootFolder></m:FindItemResponseMessage>"
    return f"<?xml version='1.0' encoding='utf-8'?><s:Envelope {ns}><s:Body><m:FindItemResponse><m:ResponseMessages>{inner}</m:ResponseMessages></m:FindItemResponse></s:Body></s:Envelope>"


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    ctx = None

    def log_message(self, *a): pass

    def reply(self, code, text="", auth=None):
        b = text.encode()
        self.send_response(code)
        if auth is not None: self.send_header("WWW-Authenticate", auth)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        if self.path in ("/_down", "/_up"):
            STATE["down"] = self.path == "/_down"; return self.reply(200, str(STATE["n"]))
        if STATE["down"]: return self.reply(503, "down")
        STATE["n"] += 1
        m = re.match(r"NTLM (.+)", self.headers.get("Authorization", ""))
        if not m: return self.reply(401, auth="NTLM")
        if self.ctx is None:
            self.ctx = spnego.server(protocol="ntlm", options=spnego.NegotiateOptions.use_ntlm, channel_bindings=CB)
        token = base64.b64decode(m.group(1))
        if token[8] == 3 and EXPECTED_CBT not in token:
            print("AUTH FAIL: нет привязки к каналу", flush=True)
            self.ctx = None; return self.reply(401, auth="NTLM")
        try:
            out = self.ctx.step(token, channel_bindings=CB)
        except Exception as e:
            print("AUTH FAIL", type(e).__name__, str(e)[:120], flush=True)
            self.ctx = None; return self.reply(401, auth="NTLM")
        if not self.ctx.complete: return self.reply(401, auth="NTLM " + base64.b64encode(out).decode())
        self.reply(200, answer(body))


s = ThreadingHTTPServer(("127.0.0.1", PORT), H)
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain(pem, kpem)
s.socket = c.wrap_socket(s.socket, server_side=True)
print("ready", flush=True); s.serve_forever()
