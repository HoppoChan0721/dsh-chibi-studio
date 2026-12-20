"""Encode the transparent RGBA frame PNGs as compact WebP files for inlining.

Development-time only. Requires Pillow. The generated WebP files are committed,
so end users and `npm run build` need neither Python nor Pillow.
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "chibi"
OUT = ROOT / "assets" / "web"
OUT.mkdir(parents=True, exist_ok=True)

total = 0
for character in ("deepseek", "gpt", "glm", "claude", "gemini", "qwen", "kimi", "grok"):
    for i in range(1, 9):
        src = SRC / character / "greet" / "frames" / f"greet_{i:02d}.png"
        dst = OUT / f"{character}-{i:02d}.webp"
        im = Image.open(src).convert("RGBA")
        im.save(dst, "WEBP", quality=86, method=6, exact=True)
        total += dst.stat().st_size
        print(f"{dst.name}: {dst.stat().st_size} bytes, {im.size}")
print(f"total {total} bytes, {total / 1024:.1f} KiB")
