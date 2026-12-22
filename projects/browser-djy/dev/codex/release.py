"""Fast Windows Codex lifecycle entry. Never use the ambient identity of a different task."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[2]
payload = json.load(sys.stdin)
event = payload.get("hook_event_name")
session = payload.get("session_id")
if event not in ("Interrupt", "Stop", "SessionEnd") or not isinstance(session, str) or not session.strip():
    sys.exit(0)
session = session.strip()
env = dict(os.environ)
env.pop("DJY_CAPABILITY", None)
key = root / "runtime/identity/user.key"
external = key.exists()
if external:
    import win32crypt
    secret = win32crypt.CryptUnprotectData(key.read_bytes(), None, None, None, 1)[1]
    env["DJY_CAPABILITY"] = hmac.new(secret, session.encode(), hashlib.sha256).hexdigest()
if external or (root / "runtime/codex-iab/leases.json").exists():
    result = subprocess.run([root/"bin/node.exe", root/"dev/codex/runtime/release.js"],
                            env=env, cwd=root, input=json.dumps(dict(session=session,event=event)).encode(),
                            creationflags=subprocess.CREATE_NO_WINDOW)
    sys.exit(result.returncode)
