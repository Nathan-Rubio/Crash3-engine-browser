"""Crash 1 world geometry (WGEO, entry type 3) decoder: stats, OBJ export and a PNG preview.

Usage:
  python -I wgeo.py <level.NSF> info
  python -I wgeo.py <level.NSF> obj <out.obj>          all WGEO entries of the level, placed at their origins
  python -I wgeo.py <level.NSF> png <out.png> [size]  isometric preview with vertex colours

Format (from the world renderer 80035438, see CRASH_RE_NOTES.md "World geometry"):
  item0: header 0x40 bytes: s32 origin x/y/z, u32 polygon count, u32 vertex count, u32 material word count,
         u32 texture page count, u32 flags (1 = sky: drawn around the camera), u32 texture page EIDs[8];
         then the material words.
  item1: polygons, 8 bytes = two LE words w0, w1:
         w0 bits 0-4 anim phase, 5-7 texture slot, 8-19 material index, 20-31 vertex C
         w1 bits 1-4 anim frame mask, 5-7 anim speed, 8-19 vertex B, 20-31 vertex A
  item2: vertices, 8 bytes: bytes 0-2 RGB; x = s16(w1 & 0xFFF8); y = s16((w1 >> 16) & 0xFFF8);
         z = s16(byte3 << 3 | ((w1 >> 1) & 3) << 11 | ((w1 >> 16) & 7) << 13). World position = origin + vertex.
"""
import os
import struct
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402


def s16(v):
    v &= 0xFFFF
    return v - 0x10000 if v & 0x8000 else v


def decode_wgeo(items):
    h = items[0]
    ox, oy, oz, npoly, nvert, nmat, ntex, flags = struct.unpack_from("<3i5I", h, 0)
    verts = []
    for i in range(nvert):
        w0, w1 = struct.unpack_from("<II", items[2], i * 8)
        r, g, b = w0 & 0xFF, (w0 >> 8) & 0xFF, (w0 >> 16) & 0xFF
        x = s16(w1 & 0xFFF8)
        y = s16((w1 >> 16) & 0xFFF8)
        z = s16(((w0 >> 24) << 3) | (((w1 >> 1) & 3) << 11) | (((w1 >> 16) & 7) << 13))
        verts.append((x, y, z, r, g, b))
    polys = []
    for i in range(npoly):
        w0, w1 = struct.unpack_from("<II", items[1], i * 8)
        polys.append({"a": w1 >> 20, "b": (w1 >> 8) & 0xFFF, "c": w0 >> 20, "mat": (w0 >> 8) & 0xFFF,
                      "tex": (w0 >> 5) & 7, "anim": (w1 >> 1) & 0xF})
    texs = [nsf.ename(e) for e in struct.unpack_from("<%dI" % ntex, h, 0x20)]
    return {"origin": (ox, oy, oz), "verts": verts, "polys": polys, "nmat": nmat, "flags": flags, "tex": texs}


def level_worlds(nsf_path):
    ents = nsf.load_entries(nsf_path)
    return [(nsf.ename(e), decode_wgeo(it)) for e, (t, it) in sorted(ents.items()) if t == 3]


def write_png(path, w, h, rgb):
    raw = b"".join(b"\0" + bytes(rgb[y * w * 3:(y + 1) * w * 3]) for y in range(h))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    open(path, "wb").write(png)


def render_png(worlds, path, size=900):
    tris = []
    for name, wg in worlds:
        if wg["flags"] == 1:
            continue  # sky domes surround the camera; skip them in a level overview
        ox, oy, oz = wg["origin"]
        V = wg["verts"]
        for p in wg["polys"]:
            if max(p["a"], p["b"], p["c"]) >= len(V):
                continue
            pts = []
            col = [0, 0, 0]
            for k in (p["a"], p["b"], p["c"]):
                x, y, z, r, g, b = V[k]
                X, Y, Z = ox + x, oy + y, oz + z
                # isometric-ish projection: screen x = X - Z*0.6, screen y = -Y + (X + Z)*0.3
                pts.append((X * 0.8 - Z * 0.6, -Y * 1.0 + (X * 0.25 + Z * 0.45), X + Z - Y * 0.2))
                col[0] += r
                col[1] += g
                col[2] += b
            tris.append((sum(q[2] for q in pts) / 3, pts, tuple(min(255, c * 2 // 3) for c in col)))
    if not tris:
        raise SystemExit("no geometry")
    xs = [q[0] for t in tris for q in t[1]]
    ys = [q[1] for t in tris for q in t[1]]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    scale = (size - 20) / max(maxx - minx, maxy - miny)
    W = int((maxx - minx) * scale) + 20
    H = int((maxy - miny) * scale) + 20
    img = bytearray([24, 24, 32] * (W * H))
    tris.sort(key=lambda t: -t[0])  # painter's algorithm: far first
    for _, pts, col in tris:
        P = [((x - minx) * scale + 10, (y - miny) * scale + 10) for x, y, _ in pts]
        (x0, y0), (x1, y1), (x2, y2) = P
        lo_y, hi_y = int(max(0, min(y0, y1, y2))), int(min(H - 1, max(y0, y1, y2)))
        lo_x, hi_x = int(max(0, min(x0, x1, x2))), int(min(W - 1, max(x0, x1, x2)))
        area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(area) < 1e-6:
            continue
        for yy in range(lo_y, hi_y + 1):
            for xx in range(lo_x, hi_x + 1):
                px, py = xx + 0.5, yy + 0.5
                w0 = (x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)
                w1 = (x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)
                w2 = (x0 - px) * (y1 - py) - (x1 - px) * (y0 - py)
                if (w0 >= 0 and w1 >= 0 and w2 >= 0) or (w0 <= 0 and w1 <= 0 and w2 <= 0):
                    o = (yy * W + xx) * 3
                    img[o:o + 3] = bytes(col)
    write_png(path, W, H, img)
    return len(tris), W, H


def main():
    worlds = level_worlds(sys.argv[1])
    cmd = sys.argv[2] if len(sys.argv) > 2 else "info"
    if cmd == "info":
        for name, wg in worlds:
            V = wg["verts"]
            bad = sum(1 for p in wg["polys"] if max(p["a"], p["b"], p["c"]) >= len(V))
            mats = max((p["mat"] for p in wg["polys"]), default=0)
            print("%s origin=%s polys=%d verts=%d mat words=%d (max index %d) tex=%s sky=%s bad vertex refs=%d" % (
                name, wg["origin"], len(wg["polys"]), len(V), wg["nmat"], mats, wg["tex"], wg["flags"] == 1, bad))
    elif cmd == "obj":
        with open(sys.argv[3], "w") as f:
            base = 1
            for name, wg in worlds:
                ox, oy, oz = wg["origin"]
                f.write("o %s\n" % name)
                for x, y, z, r, g, b in wg["verts"]:
                    f.write("v %d %d %d %.3f %.3f %.3f\n" % (ox + x, oy + y, oz + z, r / 255, g / 255, b / 255))
                for p in wg["polys"]:
                    f.write("f %d %d %d\n" % (base + p["a"], base + p["b"], base + p["c"]))
                base += len(wg["verts"])
        print("wrote", sys.argv[3])
    elif cmd == "png":
        size = int(sys.argv[4]) if len(sys.argv) > 4 else 900
        n, W, H = render_png(worlds, sys.argv[3], size)
        print("wrote %s (%d triangles, %dx%d)" % (sys.argv[3], n, W, H))


if __name__ == "__main__":
    main()
