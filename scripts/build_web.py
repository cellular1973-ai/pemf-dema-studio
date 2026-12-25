"""Copy the browser files into a folder that any static host can serve (without the Elmer solver)."""

import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import app  # noqa: E402


def build(target):
    target = Path(target)
    # Same table as the local server, so a new web file is published without a second list.
    for address, (source, _) in app.Handler.assets.items():
        copy = target / (address.lstrip("/") or "index.html")
        copy.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, copy)
    (target / "api/status").write_text(json.dumps({"solver": False, "web": True}), encoding="utf-8")
    shutil.copyfile(ROOT / "LICENSE", target / "LICENSE.txt")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Kullanım: python scripts/build_web.py <hedef klasör>")
    build(sys.argv[1])
