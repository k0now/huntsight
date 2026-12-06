"""Builds store-ready zips in ../dist: one for Chrome, one for Firefox.

Each gets its own manifest: Chrome without the Firefox-only keys, Firefox
with a background script instead of a service worker.
"""

import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
FILES = ["LICENSE", *sorted(str(p.relative_to(ROOT)).replace("\\", "/") for d in ("src", "icons")
                            for p in (ROOT / d).rglob("*") if p.is_file())]


def chrome(m):
    m = dict(m, background={"service_worker": m["background"]["service_worker"], "type": "module"})
    m.pop("browser_specific_settings", None)
    return m


def firefox(m):
    m = dict(m, background={"scripts": m["background"]["scripts"], "type": "module"})
    m.pop("minimum_chrome_version", None)
    return m


def main():
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    DIST.mkdir(exist_ok=True)
    for name, build in (("chrome", chrome), ("firefox", firefox)):
        out = DIST / f"k0n-visitor-{manifest['version']}-{name}.zip"
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(build(manifest), indent=2) + "\n")
            for f in FILES:
                z.write(ROOT / f, f)
        print(out.relative_to(ROOT), f"{out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
