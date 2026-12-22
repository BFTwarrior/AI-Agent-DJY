"""Carry the current user's protected key forward during Windows registration only."""
import os
from pathlib import Path
import tempfile
import winreg
import win32crypt

HOST = r"NativeMessagingHosts\com.djy.bridge"


def unpack(blob):
    value = win32crypt.CryptUnprotectData(blob, None, None, None, 1)[1]
    if len(value) != 32:
        raise ValueError("invalid_identity")
    return value


def migrate(root, previous, registry):
    key = root / "runtime/identity/user.key"
    sources = []
    try:
        blob, kind = winreg.QueryValueEx(registry, "IdentityV1")
        if kind != winreg.REG_BINARY:
            raise ValueError("invalid_identity")
        sources.append(blob)
    except FileNotFoundError:
        pass
    for path in [*previous, key]:
        if path.is_file():
            sources.append(path.read_bytes())
    if not sources:
        sources.append(win32crypt.CryptProtectData(os.urandom(32), "Browser-DJY", None, None, None, 1))
    secret = unpack(sources[0])
    if any(unpack(blob) != secret for blob in sources[1:]):
        raise ValueError("identity_conflict: keep the registered installation and use a fresh Main extraction")
    # Never replace a key generated concurrently by a CLI or another installer.
    if not key.exists():
        key.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=key.parent, delete=False) as tmp:
            tmp.write(sources[0])
        try:
            Path(tmp.name).rename(key)
        except FileExistsError:
            Path(tmp.name).unlink()
    if unpack(key.read_bytes()) != secret:
        raise ValueError("identity_changed")
    winreg.SetValueEx(registry, "IdentityV1", 0, winreg.REG_BINARY, sources[0])


def install():
    previous = []
    for browser in (r"Software\Microsoft\Edge", r"Software\Google\Chrome"):
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, browser + "\\" + HOST) as registration:
                manifest = Path(winreg.QueryValueEx(registration, "")[0])
        except FileNotFoundError:
            continue
        if manifest.is_absolute() and manifest.name == "native-host.json":
            previous.append(manifest.parent / "runtime/identity/user.key")
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, r"Software\Browser-DJY", 0,
                            winreg.KEY_QUERY_VALUE | winreg.KEY_SET_VALUE) as registry:
        migrate(Path(__file__).resolve().parents[1], previous, registry)


if __name__ == "__main__":
    install()
