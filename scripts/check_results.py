#!/usr/bin/env python3
"""Checks the pictures that the finished Windows app produced:  check_results.py OUTPUT PICTURES"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
out, pictures = Path(sys.argv[1]), Path(sys.argv[2])
results = json.loads((out / "results.json").read_text(encoding="utf-8"))
failed = 0


def check(text, ok):
    global failed
    print(("ok      " if ok else "FAILED  ") + text)
    failed += not ok


def near(a, b, tolerance=26):
    return max(abs(int(x) - int(y)) for x, y in zip(a, b)) <= tolerance


cat = np.asarray(Image.open(pictures / "Çiçekli kedi фото №1.png").convert("RGB"), float)
for key in ("fast", "photo", "illustration"):
    if key not in results:
        check(f"{key}: there is a result", False)
        continue
    image = Image.open(Path(results[key]["folder"]) / "result.png")
    w, h = results[key]["sourceWidth"], results[key]["sourceHeight"]
    check(f"{key}: size {image.size}", image.size == (2 * w, 2 * h))
    source = np.asarray(Image.fromarray(cat.astype(np.uint8)).resize((w, h), Image.LANCZOS), float)
    small = np.asarray(image.convert("RGB").resize((w, h), Image.BOX), float)
    check(f"{key}: colours (difference {np.abs(small - source).mean():.2f}/255)", np.abs(small - source).mean() < 12)
    image.save(out / f"result-{key}.png")
if "sideways" in results:
    image = Image.open(Path(results["sideways"]["folder"]) / "result.png").convert("RGB")
    w, h = image.size
    check(f"sideways: upright {w}x{h}", (w, h) == (240, 360) or (w, h) == (120, 180))
    check("sideways: corners", near(image.getpixel((w // 4, h // 6)), (230, 30, 30)) and near(image.getpixel((w * 3 // 4, h * 5 // 6)), (250, 220, 40)) and near(image.getpixel((w * 3 // 4, h // 6)), (40, 90, 200)))
if "disc" in results:
    image = Image.open(Path(results["disc"]["folder"]) / "result.png")
    a = np.asarray(image)
    check("disc: has transparency", image.mode == "RGBA" and a[2, 2, 3] == 0 and a[a.shape[0] // 2, a.shape[1] // 2, 3] == 255)
    solid = a[a[..., 3] > 128]
    check(f"disc: no green or dark outline (largest green {solid[:, 1].max()})", solid[:, 1].max() < 90 and solid[:, 0].min() > 150)
    for name in ("export.jpg", "export.webp", "saved.png"):
        if not (out / name).exists():
            check(f"{name} exists", False)
            continue
        e = Image.open(out / name)
        check(f"{name}: {e.format} {e.size}", e.size == image.size)
        if name == "export.jpg":
            check("export.jpg: white behind transparency", near(e.convert("RGB").getpixel((3, 3)), (255, 255, 255), 6))
        else:
            check(f"{name}: keeps transparency", e.convert("RGBA").getpixel((3, 3))[3] < 6)
if "large" in results:
    image = Image.open(Path(results["large"]["folder"]) / "result.png")
    check(f"large: at least as many pixels as the original {image.size}", image.size[0] >= 6144 and image.size[1] >= 8160)
    image.load()
    print("        upright:", image.convert("RGB").getpixel((100, 100)), image.convert("RGB").getpixel((image.size[0] - 100, image.size[1] - 100)))
sys.exit(1 if failed else 0)
