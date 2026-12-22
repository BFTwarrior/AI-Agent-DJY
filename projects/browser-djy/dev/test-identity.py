"""Test upgrades without touching the user registry or production credentials."""
from pathlib import Path
from importlib.util import module_from_spec, spec_from_file_location
from tempfile import TemporaryDirectory
from contextlib import nullcontext

spec = spec_from_file_location("migration", Path(__file__).with_name("migrate-identity.py"))
migration = module_from_spec(spec)
spec.loader.exec_module(migration)


class Registry:
    REG_BINARY = 3
    KEY_QUERY_VALUE, KEY_SET_VALUE, HKEY_CURRENT_USER = 1, 2, object()
    paths, shared = {}, {}

    @staticmethod
    def OpenKey(hive, name):
        assert hive is Registry.HKEY_CURRENT_USER
        if name not in Registry.paths:
            raise FileNotFoundError
        return nullcontext({"": (str(Registry.paths[name]), 1)})

    @staticmethod
    def CreateKeyEx(hive, name, reserved, flags):
        assert name == r"Software\Browser-DJY" and flags == 3
        return nullcontext(Registry.shared)

    @staticmethod
    def QueryValueEx(store, name):
        if name not in store:
            raise FileNotFoundError
        return store[name]

    @staticmethod
    def SetValueEx(store, name, reserved, kind, blob):
        store[name] = blob, kind


migration.winreg = Registry
with TemporaryDirectory(dir=Path(__file__).resolve().parents[2]) as tmp:
    root = Path(tmp)
    key = Path("runtime/identity/user.key")
    registry = {}
    migration.migrate(root/"old", [], {})
    old = root/"old"/key
    migration.migrate(root/"new", [old], registry)
    migration.migrate(root/"next", [], registry)
    assert old.read_bytes() == (root/"new"/key).read_bytes() == (root/"next"/key).read_bytes()
    migration.migrate(root/"other", [], {})
    try:
        migration.migrate(root/"blocked", [root/"other"/key], registry)
        raise AssertionError("conflict not rejected")
    except ValueError as exc:
        assert "identity_conflict" in str(exc)
    assert not (root/"blocked"/key).exists()
    script = Path(__file__).parents[1].joinpath("register.ps1").read_text()
    assert script.index("migrate-identity.py") < script.index("WriteAllText") < script.index("$key.SetValue")
    edge = r"Software\Microsoft\Edge\NativeMessagingHosts\com.djy.bridge"
    chrome = r"Software\Google\Chrome\NativeMessagingHosts\com.djy.bridge"
    Registry.paths[edge] = root/"old/native-host.json"
    Registry.paths[chrome] = root/"other/native-host.json"
    migration.__file__ = str(root/"installed/dev/migrate-identity.py")
    try:
        migration.install()
        raise AssertionError("different browser keys accepted")
    except ValueError as exc:
        assert "identity_conflict" in str(exc)
    assert not Registry.shared and not (root/"installed"/key).exists()
    Registry.paths[chrome] = Registry.paths[edge]
    migration.install()
    assert (root/"installed"/key).read_bytes() == old.read_bytes()
print("PASS previous key, upgrade, reinstall and conflict")
