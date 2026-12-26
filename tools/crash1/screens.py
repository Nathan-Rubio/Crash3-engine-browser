"""Crash 1 2D tile screens (title level S0000019): MDAT + IMAG + IPAL -> PNG.

Usage:
  python -I screens.py [title.NSF] list
  python -I screens.py [title.NSF] export <out dir>

Format (title-screen code 80031BAC-800333F0, see CRASH_RE_NOTES.md "2D screens"):
  MDAT `<c>MapP` (type 17), item 0 = u32 words:
    [0] width in tiles (= number of IMAG column entries)   [1] height in tiles
    [2] palette count                                      [3] entity count (items 2.. are 28-byte entity records)
    [4] CLUT placement record count                        [5] count of extra entry refs at +0x130
    +0x18  [4] x 3 words: VRAM x, y, number of CLUT rows (where the palettes are uploaded, one row each)
    +0x78  IPAL entry refs, one per 120 palettes            +0x130 extra entry refs (loaded with the screen)
    +0x1B0 IMAG entry refs, one per tile column
  IMAG (type 15): one entry per column, `height` items of 260 bytes: u32 header (bits 0-8 = palette index;
       0xFFFFFFFF or 0xFFFFFFFE = empty tile), then
       16 x 16 pixels at 8 bits per pixel (uploaded as an 8 x 16 halfword VRAM rectangle by 80032DFC).
  IPAL (type 18): each item = one 256-colour palette (512 bytes, 15-bit BGR; colour 0 = transparent).
  The screen renderer (800326D8) draws a 33 x 16 tile window of sprites, scrolled by the state at +0x14/+0x18.
"""
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402
import textures  # noqa: E402
import wgeo  # noqa: E402

TITLE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extracted", "S1", "S0000019.NSF")


def screens(ents):
    by = {e: it for e, (t, it) in ents.items()}
    for e, (t, it) in sorted(ents.items(), key=lambda x: nsf.ename(x[0])):
        if t != 17:
            continue
        w = struct.unpack("<%dI" % (len(it[0]) // 4), it[0])
        width, height, npal, nent, nrec, nextra = w[:6]
        ipal = [x for x in w[0x1E:0x1E + (npal + 119) // 120]]
        cols = list(w[0x6C:0x6C + width])
        yield {"name": nsf.ename(e), "width": width, "height": height, "palettes": npal, "entities": nent,
               "clut_recs": [w[6 + 3 * k:9 + 3 * k] for k in range(nrec)],
               "extra": [nsf.ename(x) for x in w[0x4C:0x4C + nextra]],
               "ipal": ipal, "cols": cols, "by": by}


def palette(s, idx):
    eid = s["ipal"][idx // 120]
    items = s["by"].get(eid)
    if not items or idx % 120 >= len(items):
        return None
    p = items[idx % 120]
    return [textures.bgr555(struct.unpack_from("<H", p, 2 * i)[0]) for i in range(256)]


def render(s):
    W, H = s["width"] * 16, s["height"] * 16
    rgb = bytearray(W * H * 3)
    missing = 0
    cache = {}
    for cx, ceid in enumerate(s["cols"]):
        col = s["by"].get(ceid)
        if not col:
            missing += s["height"]
            continue
        for cy in range(min(s["height"], len(col))):
            tile = col[cy]
            hdr = struct.unpack_from("<I", tile, 0)[0]
            if hdr & 0x80000000:          # 0xFFFFFFFF / 0xFFFFFFFE = empty tile, not drawn
                continue
            pi = hdr & 0x1FF
            if pi not in cache:
                cache[pi] = palette(s, pi)
            pal = cache[pi]
            if pal is None:
                missing += 1
                continue
            for y in range(16):
                o = ((cy * 16 + y) * W + cx * 16) * 3
                for x in range(16):
                    rgb[o + 3 * x:o + 3 * x + 3] = bytes(pal[tile[4 + y * 16 + x]])
    return W, H, rgb, missing


def main():
    args = sys.argv[1:]
    path = args.pop(0) if args and args[0].upper().endswith(".NSF") else TITLE
    ents = nsf.load_entries(path)
    cmd = args[0] if args else "list"
    for s in screens(ents):
        if cmd == "list":
            print("%s %dx%d tiles (%dx%d px), %d palettes, %d entities, extra %s" % (
                s["name"], s["width"], s["height"], s["width"] * 16, s["height"] * 16, s["palettes"],
                s["entities"], s["extra"]))
        else:
            os.makedirs(args[1], exist_ok=True)
            W, H, rgb, missing = render(s)
            out = os.path.join(args[1], s["name"] + ".png")
            wgeo.write_png(out, W, H, rgb)
            print("wrote %s (%dx%d, %d tiles missing)" % (out, W, H, missing))


if __name__ == "__main__":
    main()
