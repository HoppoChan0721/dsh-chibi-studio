"""Rebuild the eight unified chibi packs from generated 4x2 chroma-green sheets.

The source sheets are produced by dfy_image_generate with each model's official
persona references attached (see out/feiyu-redraw-20261220). This script is the
reproducible local half: chroma-key, soft-edge despill, 384x512 cell crops,
cross-pack scale/baseline normalisation, PNG review frames and WebP runtime art.

Frame roles (zero-based, identical for all characters):
  0 neutral open eyes   1 neutral blink      2 warm smile      3 happy open-mouth
  4 focused work open   5 focused work blink 6 sleepy/yawn     7 celebrate

Usage:
  <bundled python> scripts/rebuild-sprites-v21.py \
      --sources F:/DaFeiYu/out/feiyu-redraw-20261220/sources \
      --out F:/DaFeiYu/out/feiyu-redraw-20261220/final

Only Pillow + numpy are required (both ship with the DSH runtime).
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

KEYS = ['deepseek', 'gpt', 'glm', 'claude', 'gemini', 'qwen', 'kimi', 'grok']
ROLES = ['neutral', 'blink', 'smile', 'happy', 'work', 'work_blink', 'sleepy', 'celebrate']
CELL_W, CELL_H = 384, 512
# Every pack is normalised into the same visible height box. Wide signature
# props (Grok's axe, Qwen's fan) may limit a pack by width instead.
TARGET_H, TARGET_W = 448, 360
BASELINE_Y = 500  # exclusive bottom of the visible character in the 384x512 frame
ALPHA_FLOOR = 0.5  # discard faint green-screen haze; keep only confident anti-aliased rim coverage


def _dilate8(mask: np.ndarray) -> np.ndarray:
    p = np.pad(mask, 1, constant_values=False)
    return (p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
            | p[:-2, :-2] | p[:-2, 2:] | p[2:, :-2] | p[2:, 2:])


def _drop_orphans(img: Image.Image) -> tuple[Image.Image, int]:
    """Remove detached fragments (usually a neighbour cell's stray hair/fan tip)
    that touch the crop border. The largest character component is always kept;
    interior disconnected sparkles remain."""
    arr = np.asarray(img).copy()
    mask = arr[..., 3] > 0
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    components: list[list[tuple[int, int]]] = []
    for sy, sx in zip(*np.nonzero(mask)):
        if seen[sy, sx]:
            continue
        stack = [(int(sy), int(sx))]
        seen[sy, sx] = True
        comp = []
        while stack:
            y, x = stack.pop()
            comp.append((y, x))
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        components.append(comp)
    if not components:
        return img, 0
    main = max(range(len(components)), key=lambda i: len(components[i]))
    removed = 0
    for i, comp in enumerate(components):
        if i == main:
            continue
        touches = any(y == 0 or y == h - 1 or x == 0 or x == w - 1 for y, x in comp)
        if touches or len(comp) < 4:
            for y, x in comp:
                arr[y, x] = (0, 0, 0, 0)
            removed += len(comp)
    return Image.fromarray(arr, mode='RGBA'), removed


def key_green(cell: Image.Image) -> tuple[Image.Image, dict]:
    """Chroma matte for a flat #00FF00 backdrop.

    A pixel is spill only when it is green-dominant *and* belongs to the
    background flood connected to pure key pixels. This removes green pockets
    in hair and green-tinted skin rims while enclosed character colours (for
    example dark emerald eyes) stay opaque. The recovered matte is used to
    un-mix the green contribution from semi-transparent rim colours.
    """
    rgb = np.asarray(cell.convert('RGB'), dtype=np.float32)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    score = g - 0.5 * (r + b)
    # The eight generated mascot palettes contain no natural bright green, so
    # every green-dominant pixel is key or green spill, including enclosed
    # pockets between hair strands, fingers, legs and props. Dark navy, violet,
    # cyan-blue hair and warm skin score low or negative here and stay opaque.
    candidate = (score > 6.0) & (g > r - 10.0) & (g > b + 4.0) & (g > 70.0)
    seeds = (score > 150.0) & (g > 180.0) & (r < 125.0) & (b < 125.0)
    alpha = np.ones((CELL_H, CELL_W), dtype=np.float32)
    # The generated key is vivid green with mild RGB noise, not literal 0/255/0.
    # Estimate its local colour from pure-key seeds and solve the matte against it.
    key_rgb = np.array([np.median(r[seeds]), np.median(g[seeds]), np.median(b[seeds])], dtype=np.float32)
    key_score = float(key_rgb[1] - 0.5 * (key_rgb[0] + key_rgb[2]))
    alpha[candidate] = np.clip((key_score - score[candidate]) / key_score, 0.0, 1.0)
    alpha[candidate & (alpha <= ALPHA_FLOOR)] = 0.0
    # Only a two-pixel rim beside real character colour can be anti-aliasing;
    # every deeper green-dominant pixel is backdrop, even when the generator
    # shaded or blurred it so that its naive chroma alpha looked half-opaque.
    solid = ~candidate
    rim = _dilate8(_dilate8(solid))
    alpha[candidate & ~rim] = 0.0
    out = rgb.copy()
    blend = candidate & (alpha > 0.0) & (alpha < 0.999)
    a = alpha[blend]
    for channel, key_channel in enumerate(key_rgb):
        out[..., channel][blend] = np.clip((rgb[..., channel][blend] - (1.0 - a) * key_channel) / a, 0, 255)
    # Resolve remaining green dominance on the recovered spill pixels toward
    # whichever of R/B is stronger; this removes lime halos on warm skin.
    recovered_g = out[..., 1]
    cap = np.maximum(out[..., 0], out[..., 2])
    out[..., 1] = np.where(blend & (recovered_g > cap), cap, recovered_g)
    out[alpha <= 0.0] = 0.0
    rgba = np.dstack([out, alpha * 255.0]).round().astype(np.uint8)
    img = Image.fromarray(rgba, mode='RGBA')
    cleaned, orphans = _drop_orphans(img)
    return cleaned, {'reach_px': int(candidate.sum()), 'soft_px': int(blend.sum()), 'orphan_px': int(orphans)}


def bbox_of(alpha: np.ndarray, threshold: int = 8) -> tuple[int, int, int, int] | None:
    ys, xs = np.nonzero(alpha > threshold)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--sources', required=True, type=Path)
    ap.add_argument('--out', required=True, type=Path)
    ap.add_argument('--repo', default=Path(__file__).resolve().parent.parent, type=Path)
    args = ap.parse_args()
    out = args.out.resolve()
    for sub in ('frames', 'previews', 'manifest'):
        (out / sub).mkdir(parents=True, exist_ok=True)
    web_dir = args.repo / 'assets' / 'web'
    if not web_dir.is_dir():
        raise SystemExit(f'missing repo web asset dir: {web_dir}')
    manifest: dict = {'canvas': [CELL_W, CELL_H], 'target_height': TARGET_H, 'target_width': TARGET_W, 'baseline_y': BASELINE_Y, 'roles': ROLES, 'packs': {}}

    for key in KEYS:
        src_path = args.sources / f'{key}.png'
        if not src_path.is_file():
            raise SystemExit(f'missing source sheet: {src_path}')
        sheet = Image.open(src_path).convert('RGB')
        if sheet.size != (CELL_W * 4, CELL_H * 2):
            raise SystemExit(f'{key}: expected 1536x1024 sheet, got {sheet.size}')
        raw_frames: list[Image.Image] = []
        stats = []
        for index in range(8):
            col, row = index % 4, index // 4
            cell = sheet.crop((col * CELL_W, row * CELL_H, (col + 1) * CELL_W, (row + 1) * CELL_H))
            frame, key_stats = key_green(cell)
            raw_frames.append(frame)
            box = bbox_of(np.asarray(frame)[..., 3])
            if box is None:
                raise SystemExit(f'{key} frame {index}: empty after keying')
            stats.append({'index': index, 'role': ROLES[index], 'raw_bbox': list(box), **key_stats})

        # Union of the eight raw frames: one transform for the whole pack so no
        # frame breathes by changing scale or baseline.
        boxes = [s['raw_bbox'] for s in stats]
        ux0, uy0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
        ux1, uy1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
        uw, uh = ux1 - ux0, uy1 - uy0
        scale = min(TARGET_H / uh, TARGET_W / uw)
        nw, nh = max(1, round(uw * scale)), max(1, round(uh * scale))
        x = (CELL_W - nw) // 2
        y = BASELINE_Y - nh
        if y < 4:
            raise SystemExit(f'{key}: normalized art overflows top (y={y})')

        pack_dir = out / 'frames' / key
        pack_dir.mkdir(parents=True, exist_ok=True)
        archive_dir = args.repo / 'assets' / 'chibi' / key / 'greet' / 'frames'
        if not archive_dir.is_dir():
            raise SystemExit(f'missing repo chibi frame archive: {archive_dir}')
        final_frames: list[Image.Image] = []
        files = []
        for index, frame in enumerate(raw_frames):
            cropped = frame.crop((ux0, uy0, ux1, uy1)).resize((nw, nh), Image.Resampling.LANCZOS)
            canvas = Image.new('RGBA', (CELL_W, CELL_H), (0, 0, 0, 0))
            canvas.alpha_composite(cropped, (x, y))
            final_frames.append(canvas)
            png_name = f'{key}-{index + 1:02d}.png'
            png_path = pack_dir / png_name
            canvas.save(png_path, 'PNG', optimize=True)
            # Keep the repo's editable transparent PNG archive in lockstep with WebP runtime art.
            archive_png = archive_dir / f'greet_{index + 1:02d}.png'
            canvas.save(archive_png, 'PNG', optimize=True)
            webp_name = f'{key}-{index + 1:02d}.webp'
            webp_path = web_dir / webp_name
            canvas.save(webp_path, 'WEBP', quality=90, method=6, alpha_quality=100)
            arr = np.asarray(canvas)
            box = bbox_of(arr[..., 3])
            recorded = {
                'index': index, 'role': ROLES[index], 'png': png_name, 'archive_png': str(archive_png),
                'webp': webp_name, 'webp_bytes': webp_path.stat().st_size,
                'sha256_webp': hashlib.sha256(webp_path.read_bytes()).hexdigest(),
                'bbox': list(box), 'alpha_coverage_pct': round(float((arr[..., 3].astype(np.float64) / 255.0).sum()) / (CELL_W * CELL_H) * 100, 3),
                'raw_bbox': boxes[index], 'raw_key': {'reach_px': stats[index]['reach_px'], 'soft_px': stats[index]['soft_px'], 'orphan_px': stats[index]['orphan_px']},
            }
            files.append(recorded)
        # Guarantee no frame touches the outer cell edge (straight cut warning).
        touching = [f['index'] for f in files if f['bbox'] and (f['bbox'][0] <= 0 or f['bbox'][1] <= 0 or f['bbox'][2] >= CELL_W or f['bbox'][3] >= CELL_H)]
        manifest['packs'][key] = {'source': str(src_path), 'source_sha256': hashlib.sha256(src_path.read_bytes()).hexdigest(), 'raw_union_bbox': [ux0, uy0, ux1, uy1], 'raw_width': uw, 'raw_height': uh, 'scale': round(scale, 6), 'normalized_wh': [nw, nh], 'normalized_xy': [x, y], 'frames': files, 'touching_cells': touching}
        # Per-character review strip on a dark translucent-safe background.
        preview = Image.new('RGBA', (CELL_W * 8, CELL_H), (15, 23, 48, 255))
        for i, frame in enumerate(final_frames):
            preview.alpha_composite(frame, (i * CELL_W, 0))
        preview.convert('RGB').save(out / 'previews' / f'{key}-eight-frames.png', optimize=True)
        print(f"{key}: raw union {uw}x{uh} at ({ux0},{uy0}); scale {scale:.4f} -> {nw}x{nh} at ({x},{y}); webp {sum(f['webp_bytes'] for f in files)/1024:.1f} KiB; touching={touching}")

    all_keys = Image.new('RGB', (CELL_W * 8, CELL_H * len(KEYS)), (15, 23, 48))
    for row, key in enumerate(KEYS):
        strip = Image.open(out / 'previews' / f'{key}-eight-frames.png').convert('RGB')
        all_keys.paste(strip, (0, row * CELL_H))
    all_keys.save(out / 'previews' / 'all-eight-by-eight.png', optimize=True)
    # Idle three-quarter overview: one neutral frame per model, evenly scaled.
    neutral = Image.new('RGB', (384 * 4, 512 * 2), (15, 23, 48))
    for i, key in enumerate(KEYS):
        f = Image.open(out / 'frames' / key / f'{key}-01.png').convert('RGBA')
        bg = Image.new('RGBA', (384, 512), (15, 23, 48, 255))
        bg.alpha_composite(f)
        neutral.paste(bg.convert('RGB'), ((i % 4) * 384, (i // 4) * 512))
    neutral.save(out / 'previews' / 'lineup-neutral.png', optimize=True)
    (out / 'manifest' / 'sprites-v21.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
