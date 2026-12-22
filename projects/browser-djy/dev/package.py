"""Package an audited Main tree without collecting unrelated local files."""
import base64
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def check(condition, reason):
    if not condition:
        raise SystemExit(reason)


def read_json(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8-sig"))


def same(left, right):
    check((ROOT / left).read_bytes() == (ROOT / right).read_bytes(),
          f"Mirror mismatch: {left} and {right}")


def sources():
    # This reviewed inventory is also included in the next developer package.
    names = (ROOT / "dev/release-files.txt").read_text(encoding="utf-8").splitlines()
    check(len(names) == len(set(n.casefold() for n in names)), "Duplicate release path")
    for name in names:
        path = ROOT / name
        parts = name.lower().split("/")
        check(path.resolve().is_relative_to(ROOT) and path.is_file() and
              path.resolve().relative_to(ROOT).as_posix() == name and
              not any(c in name for c in ("\\", ":")), f"Missing or unsafe path: {name}")
        check(parts[0] not in {"runtime", "identity", "sessions", "logs", "backups", "profiles"}
              and "__pycache__" not in parts and ".state" not in parts
              and parts[-1] not in {"native-host.json", "user.key", "leases.json", ".env"}
              and not name.lower().endswith((".tmp", ".pyc", ".session", ".jsonl")),
              f"Private path: {name}")
    return names


def pack(target, entries):
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name, path in entries:
            z.write(path, name)
    with zipfile.ZipFile(target) as z:
        check(z.testzip() is None, f"CRC failed: {target}")
        check(z.namelist() == [name for name, _ in entries], "Unexpected archive contents")


def main():
    check(len(sys.argv) == 2, "Usage: package.py OUTPUT_DIRECTORY")
    out = Path(sys.argv[1]).resolve()
    check(not out.is_relative_to(ROOT), "Use a directory outside Main")
    version = read_json("package.json")["version"]
    check(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "Invalid version")
    lock = read_json("package-lock.json")
    check(version == lock["version"] == lock["packages"][""]["version"], "Lock version mismatch")
    prefix = "Browser-DJY-" + version
    target = out / (prefix + ".zip")
    check(not target.exists(), f"Output exists: {target}")
    names = sources()
    required = {"src/install-user.js",'src/unix.js','src/unix-entry.js','src/unix-host.js','src/unix-identity.js','install-unix.js','dev/unix-smoke.mjs',
                "dev/migrate-identity.py","dev/test-identity.py","dev/background-live.mjs","dev/codex/hooks.py","dev/codex/release.py","dev/codex/runtime/release.js","dev/codex/test-release.py","src/sequence.js","test/sequence.test.js","dev/cursor-results.json","src/cursor.js", "dev/cursor-live.mjs", "test/cursor.test.js","dev/package.py", "dev/build.ps1", "dev/compare.py", "dev/release-files.txt", "NativeHost.cs",
                "DJY.Host.exe", "cli.cmd", "mcp.cmd", "install.cmd", "test.cmd",
                "LICENSE.browser-use", "dev/browser-use/LICENSE", "bin/node.exe", "python/python.exe",
                "origins.json", "package.json", "package-lock.json", "dev/HANDOFF.md",
                "README.md", "INSTALL.md", "AGENTS.md", "DEVELOPMENT.md", "ARCHITECTURE.md",
                "PROTOCOL.md", "TESTING.md", "TROUBLESHOOTING.md", "RELEASE.md", "CHANGELOG.md"}
    check(required.issubset(names), f"Missing release entries: {required.difference(names)}")
    for filename in ("dispatch.js", "leases.js", "policy.js"):
        same("dev/codex/runtime/" + filename, "dev/zcode/runtime/" + filename)
    same("dev/browser-use/browser_use/djy.py", "python/Lib/site-packages/browser_use/djy.py")
    for browser in ("edge", "chrome"):
        same("src/sequence.js", f"dev/extensions/{browser}/sequence.js")
        same("src/cursor.js", f"dev/extensions/{browser}/overlay.js")
    same("dev/extensions/edge/worker.js", "dev/extensions/chrome/worker.js")
    origins = read_json("origins.json")
    extensions = {}
    for browser in ("edge", "chrome"):
        folder = f"dev/extensions/{browser}/"
        manifest = read_json(folder + "manifest.json")
        digest = hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()[:32]
        extension_id = "".join(chr(97 + int(n, 16)) for n in digest)
        check(extension_id == origins[browser], f"Extension identity mismatch: {browser}")
        files = [(n[len(folder):], ROOT / n) for n in names if n.startswith(folder)]
        check({"sequence.js", "overlay.js", "manifest.json", "worker.js", "browser.js", "popup.html"} <= {n for n, _ in files},
              f"Incomplete extension: {browser}")
        print(browser, "bridge", manifest["version"])
        extensions[browser] = files
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        work = Path(tmp)
        archives = [(prefix + "-Main.zip", [(n, ROOT / n) for n in names])]
        for browser, entries in extensions.items():
            archives.append((prefix + "-" + browser.title() + "-Extension.zip", entries))
        for name, entries in archives:
            pack(work / name, entries)
        bundle = work / target.name
        with zipfile.ZipFile(bundle, "w", zipfile.ZIP_STORED) as z:
            for name, _ in archives:
                z.write(work / name, name)
            z.write(ROOT / "INSTALL.md", "INSTALL.md")
        with zipfile.ZipFile(bundle) as z:
            check(len(z.namelist()) == 4 and z.testzip() is None, "Invalid bundle")
        # On Windows rename refuses an existing target even if another build won the race.
        bundle.rename(target)
    print(target, hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
