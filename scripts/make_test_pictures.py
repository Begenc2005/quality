#!/usr/bin/env python3
"""Makes difficult pictures for the tests of the finished apps:  make_test_pictures.py FOLDER"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
cat = Image.open(Path(__file__).parent / "fixtures/cat.png").convert("RGB")
small = cat.crop((60, 0, 420, 300)).resize((180, 150), Image.LANCZOS)
small.save(out / "Çiçekli kedi фото №1.png")
tiny = small.resize((96, 80), Image.LANCZOS)         # software Vulkan is very slow with the large models
tiny.save(out / "cat two.webp", lossless=True)
tiny.save(out / "Göl kenarı.bmp")

# Upright: red top left, yellow bottom right on blue. Stored sideways, as phones do.
up = Image.new("RGB", (120, 180), (40, 90, 200))
d = ImageDraw.Draw(up)
d.rectangle((0, 0, 59, 59), fill=(230, 30, 30))
d.rectangle((60, 120, 119, 179), fill=(250, 220, 40))
exif = Image.Exif()
exif[0x112] = 6
up.transpose(Image.ROTATE_90).save(out / "sideways.jpg", quality=97, subsampling=0, exif=exif)

disc = Image.new("RGBA", (120, 96), (0, 255, 0, 0))
ImageDraw.Draw(disc).ellipse((24, 12, 95, 83), fill=(210, 40, 30, 255))
disc.save(out / "disc.png")

# About 50 megapixels with fine noise and stored sideways: tens of megabytes.
w, h = 8160, 6144
rng = np.random.default_rng(3)
noise = rng.integers(0, 56, (h, w), dtype=np.uint8)
big = np.empty((h, w, 3), np.uint8)
big[..., 0] = np.linspace(20, 190, w, dtype=np.uint8)[None, :] + noise
big[..., 1] = np.linspace(20, 190, h, dtype=np.uint8)[:, None] + noise
big[..., 2] = 80 + noise
Image.fromarray(big).save(out / "Büyük fotoğraf.jpg", quality=96, subsampling=0, exif=exif)
print("large file:", (out / "Büyük fotoğraf.jpg").stat().st_size // 1_000_000, "MB")

cat.save(out / "whole.jpg", quality=95)
data = (out / "whole.jpg").read_bytes()
(out / "cut off.jpg").write_bytes(data[: len(data) // 3])
(out / "whole.jpg").unlink()
(out / "not a picture.jpg").write_text("just text")
