"""Portable Browser-DJY entry point for Windows."""
from pathlib import Path
import os
import sys

root = Path(__file__).resolve().parent
os.environ["BROWSER_USE_SETUP_LOGGING"] = "false"
os.environ["ANONYMIZED_TELEMETRY"] = "false"
os.environ.setdefault("BH_RUNTIME_DIR", str(root / "runtime" / "harness"))
os.environ.setdefault("DJY_BROWSER_RUNTIME", str(root / "runtime" / "slots"))
from browser_use.cli import main

sys.argv[1:1] = ["--djy", "--runtime", str(root), "--include-slots"]
raise SystemExit(main())
