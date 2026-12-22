"""Compare the contents of two same-version distributions, ignoring ZIP metadata."""
import argparse
import hashlib
import io
from pathlib import Path
import zipfile


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def inventory(source):
    records = {}
    with zipfile.ZipFile(source) as outer:
        names = outer.namelist()
        require(len(names) == len(set(names)) == 4 and "INSTALL.md" in names, "Invalid bundle")
        main = next((n for n in names if n.endswith("-Main.zip")), "")
        prefix = main.removesuffix("-Main.zip")
        require(prefix and set(names) == {"INSTALL.md", main, prefix + "-Edge-Extension.zip",
                                         prefix + "-Chrome-Extension.zip"}, "Unexpected archive names")
        records["distribution"] = prefix
        for name in names:
            if name == "INSTALL.md":
                records[name] = hashlib.sha256(outer.read(name)).hexdigest()
                continue
            with zipfile.ZipFile(io.BytesIO(outer.read(name))) as child:
                for entry in child.namelist():
                    key = ("Main" if name == main else name) + "/" + entry
                    require(key not in records, "Duplicate entry: " + key)
                    records[key] = hashlib.sha256(child.read(entry)).hexdigest()
    require(records.get("Main/INSTALL.md") == records["INSTALL.md"], "Install guide mismatch")
    require("Main/DJY.Host.exe" in records, "Native host missing")
    return records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--rebuilt-host", action="store_true",
                        help="Allow only the native executable to differ after an intentional rebuild")
    args = parser.parse_args()
    before = inventory(args.reference)
    after = inventory(args.candidate)
    changes = sorted(k for k in before.keys() | after.keys() if before.get(k) != after.get(k))
    for key in changes:
        print(key, before.get(key), "->", after.get(key))
    allowed = {"Main/DJY.Host.exe"} if args.rebuilt_host else set()
    require(set(changes) <= allowed, "Unexpected differences")
    print("PASS", len(changes), "permitted differences")


if __name__ == "__main__":
    main()
