"""Lock the website (docs/) behind a login.

The whole app is bundled into one HTML page and encrypted with a random site key (AES-256-GCM).
Each user's password unlocks a copy of the site key (PBKDF2-SHA256, 600,000 rounds).
Only encrypted data is published; the site key and passwords stay in the private secrets folder.

Usage:
  python3 tools/lock_site.py adduser <name>     # creates a login, password saved to SECRETS/website-logins.txt
  python3 tools/lock_site.py build              # encrypts docs/ in place (run after copying the app into docs/)
"""
import base64
import json
import os
import re
import secrets
import string
import sys
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
SECRETS = Path(os.environ.get("STOCKPAPER_SECRETS", "/mnt/project-files/stock-app/signing"))
KEY_FILE = SECRETS / "site.key"
USERS_FILE = ROOT / "tools" / "site-users.json"   # holds only password-wrapped keys: safe to publish
ITER = 600_000
b64 = lambda b: base64.b64encode(b).decode()


def site_key() -> bytes:
    if KEY_FILE.exists():
        return KEY_FILE.read_bytes()
    SECRETS.mkdir(parents=True, exist_ok=True)
    k = secrets.token_bytes(32)
    KEY_FILE.write_bytes(k)
    return k


def users() -> dict:
    return json.loads(USERS_FILE.read_text()) if USERS_FILE.exists() else {}


def add_user(name: str):
    name = name.strip().lower()
    alphabet = string.ascii_letters + string.digits
    password = "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))
    salt, iv = secrets.token_bytes(16), secrets.token_bytes(12)
    wk = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITER).derive(password.encode())
    wrapped = AESGCM(wk).encrypt(iv, site_key(), None)
    u = users()
    u[name] = {"salt": b64(salt), "iv": b64(iv), "iter": ITER, "wrapped": b64(wrapped)}
    USERS_FILE.write_text(json.dumps(u, indent=1))
    with open(SECRETS / "website-logins.txt", "a") as f:
        f.write(f"username: {name}   password: {password}\n")
    print(f"Added user {name}; password saved to {SECRETS / 'website-logins.txt'}")


def bundle() -> str:
    """Inline every local stylesheet and script into index.html."""
    html = (DOCS / "index.html").read_text()

    def css(m):
        return "<style>" + (DOCS / m.group(1)).read_text() + "</style>"

    def js(m):
        code = (DOCS / m.group(1)).read_text().replace("</script", "<\\/script")
        return "<script>" + code + "</script>"

    html = re.sub(r'<link rel="stylesheet" href="([^"]+)">', css, html)
    html = re.sub(r'<script src="([^"]+)"></script>', js, html)
    return html


LOGIN = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<title>Stock Paper</title>
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="Stock Paper">
<meta name="theme-color" content="#0f172a"><meta name="robots" content="noindex, nofollow">
<link rel="apple-touch-icon" href="icon-180.png"><link rel="manifest" href="manifest.webmanifest">
<style>
html,body{margin:0;background:#0f172a;color:#e2e8f0;font:15px/1.4 system-ui,-apple-system,Roboto,sans-serif}
.box{max-width:360px;margin:18vh auto 0;padding:24px}
h1{font-size:24px;margin:0 0 4px}.m{color:#94a3b8;font-size:13px;margin-bottom:22px}
input{width:100%;box-sizing:border-box;background:#0b1222;color:#e2e8f0;border:1px solid #334155;border-radius:8px;padding:12px;font-size:16px;margin:6px 0}
button{width:100%;background:#38bdf8;color:#0f172a;border:0;border-radius:8px;padding:13px;font-weight:700;font-size:16px;margin-top:10px}
label{display:flex;gap:8px;align-items:center;color:#94a3b8;font-size:13px;margin-top:8px}label input{width:auto;margin:0}
.e{color:#f87171;font-size:13px;min-height:18px;margin-top:10px}
</style></head><body>
<div class="box" id="box" style="display:none">
<h1>Stock Paper</h1><div class="m">Private app. Please log in.</div>
<form id="f"><input id="u" placeholder="Username" autocapitalize="none" autocomplete="username">
<input id="p" type="password" placeholder="Password" autocomplete="current-password">
<label><input type="checkbox" id="r" checked> Remember this device</label>
<button id="b">Log in</button><div class="e" id="e"></div></form></div>
<script>
const USERS=__USERS__, P=__PAYLOAD__;
const d=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)), e=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
async function openWith(raw){const k=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
 const html=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:d(P.iv)},k,d(P.ct)));
 document.open();document.write(html);document.close();}
async function unlock(user,pass){const u=USERS[user.trim().toLowerCase()];if(!u)throw 0;
 const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']);
 const wk=await crypto.subtle.deriveKey({name:'PBKDF2',salt:d(u.salt),iterations:u.iter,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['decrypt']);
 return crypto.subtle.decrypt({name:'AES-GCM',iv:d(u.iv)},wk,d(u.wrapped));}
document.getElementById('f').onsubmit=async ev=>{ev.preventDefault();const b=document.getElementById('b'),er=document.getElementById('e');
 b.textContent='Checking...';er.textContent='';
 try{const raw=await unlock(document.getElementById('u').value,document.getElementById('p').value);
  if(document.getElementById('r').checked)localStorage.setItem('sp_key',e(raw));await openWith(raw);}
 catch(x){er.textContent='Wrong username or password';b.textContent='Log in';}};
window.spLogout=()=>{localStorage.removeItem('sp_key');location.reload();};
(async()=>{const s=localStorage.getItem('sp_key');if(s){try{await openWith(d(s));return;}catch(x){localStorage.removeItem('sp_key');}}
 document.getElementById('box').style.display='';})();
</script></body></html>
"""


def build():
    users_ = users()
    if not users_:
        sys.exit("No users yet: run adduser first")
    html = bundle()
    iv = secrets.token_bytes(12)
    ct = AESGCM(site_key()).encrypt(iv, html.encode(), None)
    for f in list(DOCS.iterdir()):
        if f.suffix in (".js", ".css") or f.name == "index.html":
            f.unlink()
    page = LOGIN.replace("__USERS__", json.dumps(users_)).replace("__PAYLOAD__", json.dumps({"iv": b64(iv), "ct": b64(ct)}))
    (DOCS / "index.html").write_text(page)
    print(f"docs/ locked for {len(users_)} user(s)")


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "adduser":
        add_user(sys.argv[2])
    elif len(sys.argv) == 2 and sys.argv[1] == "build":
        build()
    else:
        print(__doc__)
