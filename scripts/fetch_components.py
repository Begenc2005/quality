#!/usr/bin/env python3
"""Downloads the pinned third-party components and checks every byte.

    python3 scripts/fetch_components.py engine ncnn-android

Sizes and SHA-256 hashes live in components.json. A file that does not match
is deleted and the script fails. Nothing from the network is trusted by name.
"""
import hashlib
import json
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "third_party" / ".downloads"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(name: str, spec: dict) -> Path:
    CACHE.mkdir(parents=True, exist_ok=True)
    target = CACHE / spec["url"].rsplit("/", 1)[1]
    if target.exists() and sha256(target) == spec["sha256"]:
        return target
    for attempt in range(4):
        try:
            print(f"[{name}] downloading {spec['url']}")
            request = urllib.request.Request(spec["url"], headers={"User-Agent": "safelight-build/1.0 (+https://github.com/Begenc2005/quality)"})
            with urllib.request.urlopen(request, timeout=120) as response, target.open("wb") as out:
                shutil.copyfileobj(response, out, 1 << 20)
            break
        except OSError as error:
            if attempt == 3:
                raise
            print(f"[{name}] {error}; trying again")
            time.sleep(3 * (attempt + 1))
    size, digest = target.stat().st_size, sha256(target)
    if size != spec["size"] or digest != spec["sha256"]:
        target.unlink()
        sys.exit(f"[{name}] does not match the pinned file (size {size}, sha256 {digest})")
    return target


def safe_target(base: Path, member: str) -> Path:
    path = (base / member).resolve()
    if not path.is_relative_to(base.resolve()):
        sys.exit(f"unsafe path in archive: {member}")
    return path


def extract_all(archive: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    if archive.suffix == ".7z":
        subprocess.run(["7z", "x", "-y", f"-o{dest}", str(archive)], check=True, stdout=subprocess.DEVNULL)
    elif archive.name.endswith(".tar.gz"):
        with tarfile.open(archive) as tar:
            tar.extractall(dest, filter="data")
    else:
        with zipfile.ZipFile(archive) as z:
            for member in z.namelist():
                safe_target(dest, member)
            z.extractall(dest)


def install(name: str, spec: dict) -> None:
    if "extract" in spec:
        if all((ROOT / target).exists() for _, target in spec["extract"]):
            print(f"[{name}] ready")
            return
        with zipfile.ZipFile(download(name, spec)) as z:
            for member, target in spec["extract"]:
                path = safe_target(ROOT, target)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(z.read(member))
    else:
        if (ROOT / spec["marker"]).exists():
            print(f"[{name}] ready")
            return
        extract_all(download(name, spec), ROOT / spec["extractAll"])
        if not (ROOT / spec["marker"]).exists():
            sys.exit(f"[{name}] archive did not contain {spec['marker']}")
    print(f"[{name}] ready")


def main() -> None:
    components = json.loads((Path(__file__).parent / "components.json").read_text())
    names = sys.argv[1:]
    if not names or any(n not in components for n in names):
        sys.exit("usage: fetch_components.py NAME...\nnames: " + ", ".join(components))
    for name in names:
        install(name, components[name])


if __name__ == "__main__":
    main()
