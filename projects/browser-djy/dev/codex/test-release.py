"""Run with the bundled Windows Python only in a disposable Main extraction."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import threading
import time
import uuid
import win32crypt
import hmac

root = Path(__file__).resolve().parents[2]
runtime = root / "runtime"
home = runtime / ("mock-codex-" + uuid.uuid4().hex)
home.mkdir(parents=True)
config = home / "hooks.json"
other = {"hooks":[{"type":"command","command":"echo test"}]}
config.write_text(json.dumps({"hooks":{"Stop":[other]}}))
env = dict(os.environ, CODEX_HOME=str(home))
def configure(*args):
    subprocess.run([sys.executable,"-B",root/"dev/codex/hooks.py",*args],env=env,check=True)

configure()
first = config.read_bytes()
configure()
assert first == config.read_bytes()
installed = json.loads(first)["hooks"]
assert installed["Stop"][0] == other
directory = runtime/"codex-iab"
directory.mkdir(exist_ok=True)
file = directory/"leases.json"
if file.exists():
    raise SystemExit("Run only in a clean disposable Main. Existing leases file found.")
identity = runtime/"identity"
identity.mkdir(exist_ok=True)
key = identity/"user.key"
if not key.exists():
    key.write_bytes(win32crypt.CryptProtectData(os.urandom(32),"Browser-DJY",None,None,None,1))
secret = win32crypt.CryptUnprotectData(key.read_bytes(),None,None,None,1)[1]
session = str(uuid.uuid4())
digest = lambda s: hashlib.sha256(s.encode()).hexdigest()
expected = digest(hmac.new(secret,session.encode(),hashlib.sha256).hexdigest())
origin = json.loads((root/"origins.json").read_text())["edge"]
host = subprocess.Popen([root/"DJY.Host.exe","chrome-extension://"+origin+"/"],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
def send(obj):
    data=json.dumps(obj,separators=(",",":")).encode()
    host.stdin.write(struct.pack("<I",len(data))+data)
    host.stdin.flush()
def read():
    size=host.stdout.read(4)
    if size:
        return json.loads(host.stdout.read(struct.unpack("<I",size)[0]))
seen=[]
def respond():
    while job:=read():
        if job.get("manage")=="releaseAll":
            seen.append(job["owner"])
        send(dict(id=job["id"],result=dict(released=1,failed=0)))
try:
    uid=str(uuid.uuid4())
    env["DJY_TEST_LAUNCHER"]=uid
    send(dict(protocol=10,bridgeVersion="1.1.4",browser="edge",host="launcher",url=None,connectionId=uid,launcherId=uid))
    assert read()["connected"]
    threading.Thread(target=respond,daemon=True).start()
    for event in ("Interrupt","Stop","SessionEnd"):
        hook=installed[event][-1]["hooks"][0]
        assert "release.py" in hook["commandWindows"]
        expiry=int(time.time()*1000)+900000
        file.write_text(json.dumps({"a":dict(owner=digest(session),expires=expiry),"b":dict(owner=digest("foreign"),expires=expiry)}))
        start=time.monotonic()
        subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",hook["commandWindows"]],
                       input=json.dumps(dict(hook_event_name=event,session_id=session)).encode(),
                       env=env,check=True,timeout=hook["timeout"])
        assert list(json.loads(file.read_bytes()))==["b"]
        assert seen.pop()==expected
        print("PASS",event,round((time.monotonic()-start)*1000),"ms")
finally:
    host.stdin.close()
    host.wait(timeout=4)
    file.unlink(missing_ok=True)
configure("--remove")
assert json.loads(config.read_bytes())["hooks"]["Stop"]==[other]
