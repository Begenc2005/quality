#!/usr/bin/env python3
"""Proves that the engine code gives correct colours and no tile seams.

    python3 scripts/test_engine.py build/core/engine_tool OUTPUT_FOLDER [--gpu]

Runs every model on a photograph. The result is scaled back down and compared with
the input (colours), and a run with small tiles is compared with a run in one piece
(seams). With --gpu the models also run on Vulkan, which may be a software driver,
and must match the CPU result.
"""
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MODELS = {"realesrgan-x4plus": 96, "realesrgan-x4plus-anime": 128, "realesr-animevideov3-x4": 200}


def run(tool, out, name, image, tile, device, cancel=None):
    rgb = out / "in.rgb"
    rgb.write_bytes(image.tobytes())
    png = out / f"{name}-{device}-{tile}.png"
    command = [tool, str(ROOT / "models"), name, str(rgb), str(image.width), str(image.height), str(png), device, str(tile)]
    if cancel:
        command.append(str(cancel))
    done = subprocess.run(command, capture_output=True, text=True)
    return done.returncode, done.stdout, png


def seam_strength(pixels, line):
    """How much a vertical line stands out from the columns next to it, in the worst 64 px stretch."""
    around = range(max(1, line - 14), min(pixels.shape[1], line + 15))
    jumps = np.stack([np.abs(pixels[:, x] - pixels[:, x - 1]).mean(1) for x in around])
    worst = 0.0
    for y in range(0, pixels.shape[0] - 63, 32):
        level = jumps[:, y : y + 64].mean(1)
        here = level[list(around).index(line)]
        worst = max(worst, here / (np.median(level) + 1.0))
    return worst


def main():
    tool, out = sys.argv[1], Path(sys.argv[2])
    gpu = "--gpu" in sys.argv
    out.mkdir(parents=True, exist_ok=True)
    photo = Image.open(ROOT / "third_party/engine/input.jpg").convert("RGB")
    failed = []

    def check(text, ok):
        print(("ok      " if ok else "FAILED  ") + text)
        if not ok:
            failed.append(text)

    for name, size in MODELS.items():
        image = photo.crop((50, 50, 50 + size, 50 + size))
        source = np.asarray(image, float)
        code, log, png = run(tool, out, name, image, 400, "cpu")
        check(f"{name}: runs on the CPU", code == 0)
        full = np.asarray(Image.open(png), float)
        check(f"{name}: exactly 4x larger", full.shape == (size * 4, size * 4, 3))
        small = np.asarray(Image.open(png).resize((size, size), Image.BOX), float)
        check(f"{name}: mean colour within 3/255 (is {np.abs(small.mean((0, 1)) - source.mean((0, 1))).max():.2f})",
              np.abs(small.mean((0, 1)) - source.mean((0, 1))).max() < 3)
        check(f"{name}: average pixel error under 8/255 (is {np.abs(small - source).mean():.2f})", np.abs(small - source).mean() < 8)
        swapped = np.abs(small[..., ::-1] - source).mean()
        check(f"{name}: red and blue are not swapped", swapped > np.abs(small - source).mean() * 1.5)

        # The cat has a sharp cheek next to a blurred room: the hardest case for tiles.
        cat = Image.open(ROOT / "scripts/fixtures/cat.png").convert("RGB").crop((60, 0, 420, 300)).resize((180, 150), Image.LANCZOS)
        code, log, png = run(tool, out, name, cat, 50, "cpu")
        tiled = np.asarray(Image.open(png), float)
        # The picture has natural lines too. A tile border must not stand out more than those do.
        borders, natural = [], []
        for pixels, length, parts in ((tiled, cat.width * 4, 4), (tiled.transpose(1, 0, 2), cat.height * 4, 3)):
            grid = [length * i // parts for i in range(1, parts)]
            borders += [seam_strength(pixels, line) for line in grid]
            natural += [seam_strength(pixels, x) for x in range(20, length - 20, 3) if min(abs(x - line) for line in grid) > 30]
        check(f"{name}: no visible seam between tiles (borders {max(borders):.2f}, the picture's own lines {max(natural):.2f})",
              max(borders) < min(3.5, max(natural)))

        if gpu:
            code, log, png = run(tool, out, name, image, size, "gpu")
            check(f"{name}: runs on Vulkan ({log.splitlines()[0]})", code == 0 and "gpu 1 tile" in log)
            vulkan = np.asarray(Image.open(png), float)
            check(f"{name}: Vulkan and CPU agree (difference {np.abs(vulkan - full).mean():.2f}/255)", np.abs(vulkan - full).mean() < 2)

    image = photo.crop((0, 0, 200, 200))
    code, log, _ = run(tool, out, "realesr-animevideov3-x4", image, 50, "cpu", cancel=3)
    check("cancel stops the engine after the current tile", code == 3 and "tiles 3" in log)
    code, _, _ = run(tool, out, "no-such-model", image, 50, "cpu")
    check("a missing model is reported, not a crash", code == 1)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
