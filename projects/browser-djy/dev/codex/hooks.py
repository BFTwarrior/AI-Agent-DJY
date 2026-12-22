"""Install or remove only Browser-DJY hooks. Keep other handlers and their order."""
from pathlib import Path
import json
import os
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
EVENTS = ("Interrupt", "Stop", "SessionEnd")


def configure(home, remove=False):
    path = home / "hooks.json"
    original = path.read_bytes() if path.exists() else None
    data = json.loads(original) if original is not None else {}
    hooks = data.setdefault("hooks", {})
    exe = str(ROOT / "python/python.exe").replace("'", "''")
    script = str(ROOT / "dev/codex/release.py").replace("'", "''")
    command = f"& '{exe}' -B -X utf8 '{script}' --djy-release"
    changed = False
    for event in EVENTS:
        groups = hooks.get(event, [])
        kept = []
        for group in groups:
            handlers = group["hooks"]
            rest = [h for h in handlers if not (
                h.get("commandWindows", "").endswith("--djy-release")
                and "dev\\codex\\release.py" in h["commandWindows"]
                and (not remove or h["commandWindows"] == command))]
            if rest == handlers:
                kept.append(group)
            elif rest:
                kept.append({**group, "hooks": rest})
        if not remove:
            kept.append({"hooks": [{"type": "command", "command": "true", "commandWindows": command,
                                     "timeout": 3 if event != "Stop" else 10}]})
        if kept != groups:
            hooks[event] = kept
            changed = True
    if not changed:
        return
    home.mkdir(parents=True, exist_ok=True)
    if original is not None:
        backup = ROOT / "runtime/backups" / ("hooks-" + uuid.uuid4().hex + ".json")
        backup.parent.mkdir(parents=True, exist_ok=True)
        backup.write_bytes(original)
        print("Backup", backup)
    with tempfile.NamedTemporaryFile(dir=home, delete=False) as file:
        temp = Path(file.name)
        file.write((json.dumps(data, indent=2, ensure_ascii=False)+"\n").encode())
    try:
        if (path.read_bytes() if path.exists() else None) != original:
            raise RuntimeError("Concurrent hooks.json update")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


if __name__ == "__main__":
    configure(Path(os.environ.get("CODEX_HOME") or Path.home()/".codex"), "--remove" in sys.argv)
