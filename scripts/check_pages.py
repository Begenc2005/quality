#!/usr/bin/env python3
"""Checks that every native library in an APK works on phones with 16 KB memory pages."""
import struct
import sys
import zipfile

bad = 0
with zipfile.ZipFile(sys.argv[1]) as apk:
    libraries = [i for i in apk.infolist() if i.filename.endswith(".so")]
    assert any("arm64-v8a" in i.filename for i in libraries), "no arm64 library"
    for info in libraries:
        data = apk.read(info)
        offset, = struct.unpack_from("<Q", data, 32)
        size, count = struct.unpack_from("<HH", data, 54)
        align = min(struct.unpack_from("<Q", data, offset + i * size + 48)[0] for i in range(count) if struct.unpack_from("<I", data, offset + i * size)[0] == 1)
        ok = align >= 16384
        bad += not ok
        print(f"{'ok ' if ok else 'BAD'} {info.filename}: segments aligned to {align}")
sys.exit(1 if bad else 0)
