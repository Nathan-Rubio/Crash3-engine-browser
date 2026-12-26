"""Crash 1 object models: SVTX (animated vertex frames) + TGEO (polygons/materials). Info, OBJ export, PNG preview.

Usage:
  python -I model.py <level.NSF> list                         SVTX entries with their TGEO and frame counts
  python -I model.py <level.NSF> obj <SVTX name> <frame> <out.obj>
  python -I model.py <level.NSF> png <SVTX name> <frame> <out.png> [size]
  python -I model.py <level.NSF> sheet <SVTX name> <out.png> [cols]   all frames side by side

Formats (from FUN_80018964 / 8003460C, see CRASH_RE_NOTES.md "Graphics formats"):
  SVTX item (one per frame): u32 vertex count, u32 TGEO EID, s32 offset x/y/z, s32 box min x/y/z, max x/y/z,
       3 more words; vertices from +0x38, 6 bytes: u8 x, y, z, s8 normal x, y, z.
       position = (byte + offset - 128) * 4.
  CVTX (type 20): same layout, but the last 3 vertex bytes are a pre-lit vertex colour (0x80 = neutral), modulated
       by the material colour (model_render_cvtx 80034B08). list/obj/png/sheet accept CVTX names too.
  TGEO item0: u32 polygon count, u32 scale x/y/z (0x1000 = 1.0), u32 material word count, then materials:
       word 0 = RGB + flags byte (0x80 textured, 0x60 semi-transparency, 0x10 double-sided, low nibble CLUT x);
       textured materials add 2 words [TPAG EID, texture info word], untextured ones are 1 word.
  TGEO item1: polygons, 8 bytes: u16 vertex A, B, C byte offsets (index * 6), u16 bit 15 = unlit, bits 0-14 = material
       word offset.
"""
import math
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402
import wgeo  # noqa: E402


def load(nsf_path):
    return nsf.load_entries(nsf_path)


def decode_frame(ents, frame, cvtx=False):
    """cvtx=True: the last 3 vertex bytes are a vertex colour (CVTX, pre-lit) instead of a normal (SVTX)."""
    nv, tgeo_eid = struct.unpack_from("<II", frame, 0)
    ox, oy, oz = struct.unpack_from("<3i", frame, 8)
    verts = []
    for i in range(nv):
        x, y, z, nx, ny, nz = struct.unpack_from("<BBBBBB" if cvtx else "<BBBbbb", frame, 0x38 + i * 6)
        verts.append(((x + ox - 128) * 4, (y + oy - 128) * 4, (z + oz - 128) * 4, nx, ny, nz))
    t, titems = ents[tgeo_eid]
    h = titems[0]
    npoly, sx, sy, sz, nmatw = struct.unpack_from("<5I", h, 0)
    mats = {}  # keyed by word offset: textured materials (flag 0x80) are 3 words, untextured ones 1 word
    o = 0
    while o < nmatw:
        w0 = struct.unpack_from("<I", h, 0x14 + o * 4)[0]
        mat = {"rgb": (w0 & 0xFF, (w0 >> 8) & 0xFF, (w0 >> 16) & 0xFF), "flags": w0 >> 24}
        if w0 & 0x80000000 and o + 3 <= nmatw:
            tex_eid, texinfo = struct.unpack_from("<II", h, 0x14 + o * 4 + 4)
            mat.update(tpag=nsf.ename(tex_eid), texinfo=texinfo)
            mats[o] = mat
            o += 3
        else:
            mats[o] = mat
            o += 1
    polys = []
    for p in range(npoly):
        a, b, c, m = struct.unpack_from("<4H", titems[1], p * 8)
        polys.append((a // 6, b // 6, c // 6, m & 0x7FFF, bool(m & 0x8000)))
    return {"cvtx": cvtx, "tgeo": nsf.ename(tgeo_eid), "scale": (sx / 4096, sy / 4096, sz / 4096), "verts": verts,
            "mats": mats, "polys": polys}


def svtx_list(ents):
    out = []
    for e, (t, items) in sorted(ents.items()):
        if t in (1, 20) and items:
            tg = struct.unpack_from("<I", items[0], 4)[0]
            out.append((nsf.ename(e), len(items), nsf.ename(tg), tg in ents))
    return out


def find_svtx(ents, name):
    for e, (t, items) in ents.items():
        if t in (1, 20) and nsf.ename(e) == name:
            return items
    raise SystemExit("no SVTX named " + name)


def model_triangles(m, dx=0.0):
    """Triangles in a common format for the PNG rasterizer: (depth, [(sx, sy, depth)...], colour)."""
    sx, sy, sz = m["scale"]
    V = m["verts"]
    light = (0.4, 0.8, -0.45)
    tris = []
    for a, b, c, mi, unlit in m["polys"]:
        if max(a, b, c) >= len(V) or mi not in m["mats"]:
            continue
        pts = []
        shade = 0.0
        for k in (a, b, c):
            x, y, z, nx, ny, nz = V[k]
            X, Y, Z = x * sx + dx, y * sy, z * sz
            pts.append((X * 0.9 - Z * 0.45, -Y + (X * 0.2 + Z * 0.35), X * 0.4 + Z - Y * 0.1))
            ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1
            shade += max(0.0, (nx * light[0] + ny * light[1] + nz * light[2]) / ln)
        r, g, b_ = m["mats"][mi]["rgb"]
        if m.get("cvtx"):
            # pre-lit: average vertex colour, scaled by the material bytes (0x80 = neutral)
            vc = [sum(V[k][3 + j] for k in (a, b, c)) / 3 for j in range(3)]
            col = tuple(min(255, int(vc[j] * ((r, g, b_)[j] / 128.0))) for j in range(3))
            tris.append((sum(q[2] for q in pts) / 3, pts, col))
            continue
        f = 1.0 if unlit else 0.35 + 0.65 * shade / 3
        tris.append((sum(q[2] for q in pts) / 3, pts, tuple(min(255, int(v * f * 1.6)) for v in (r, g, b_))))
    return tris


def rasterize(tris, path, size):
    xs = [q[0] for t in tris for q in t[1]]
    ys = [q[1] for t in tris for q in t[1]]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    scale = (size - 20) / max(maxx - minx, maxy - miny, 1)
    W, H = int((maxx - minx) * scale) + 20, int((maxy - miny) * scale) + 20
    img = bytearray([30, 30, 40] * (W * H))
    for _, pts, col in sorted(tris, key=lambda t: -t[0]):
        P = [((x - minx) * scale + 10, (y - miny) * scale + 10) for x, y, _ in pts]
        (x0, y0), (x1, y1), (x2, y2) = P
        if abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) < 1e-6:
            continue
        for yy in range(int(max(0, min(y0, y1, y2))), int(min(H - 1, max(y0, y1, y2))) + 1):
            for xx in range(int(max(0, min(x0, x1, x2))), int(min(W - 1, max(x0, x1, x2))) + 1):
                px, py = xx + 0.5, yy + 0.5
                w0 = (x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)
                w1 = (x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)
                w2 = (x0 - px) * (y1 - py) - (x1 - px) * (y0 - py)
                if (w0 >= 0 and w1 >= 0 and w2 >= 0) or (w0 <= 0 and w1 <= 0 and w2 <= 0):
                    o = (yy * W + xx) * 3
                    img[o:o + 3] = bytes(col)
    wgeo.write_png(path, W, H, img)
    return W, H


def main():
    ents = load(sys.argv[1])
    cmd = sys.argv[2]
    if cmd == "list":
        for name, n, tg, ok in svtx_list(ents):
            print("%s frames=%d tgeo=%s%s" % (name, n, tg, "" if ok else " (TGEO not in level)"))
        return
    items = find_svtx(ents, sys.argv[3])
    if cmd == "sheet":
        cols = int(sys.argv[5]) if len(sys.argv) > 5 else len(items)
        tris = []
        for i, fr in enumerate(items[:cols]):
            is_cvtx = any(t == 20 and nsf.ename(e) == sys.argv[3] for e, (t, _) in ents.items())
            tris += model_triangles(decode_frame(ents, fr, is_cvtx), dx=i * 1800)
        W, H = rasterize(tris, sys.argv[4], 300 * min(cols, 6))
        print("wrote %s (%d frames, %dx%d)" % (sys.argv[4], min(cols, len(items)), W, H))
        return
    is_cvtx = any(t == 20 and nsf.ename(e) == sys.argv[3] for e, (t, _) in ents.items())
    m = decode_frame(ents, items[int(sys.argv[4])], is_cvtx)
    if cmd == "obj":
        with open(sys.argv[5], "w") as f:
            sx, sy, sz = m["scale"]
            for x, y, z, *_ in m["verts"]:
                f.write("v %.2f %.2f %.2f\n" % (x * sx, y * sy, z * sz))
            for a, b, c, mi, unlit in m["polys"]:
                f.write("f %d %d %d\n" % (a + 1, b + 1, c + 1))
        print("wrote", sys.argv[5], "(%d verts, %d polys, tgeo %s)" % (len(m["verts"]), len(m["polys"]), m["tgeo"]))
    elif cmd == "png":
        size = int(sys.argv[6]) if len(sys.argv) > 6 else 500
        W, H = rasterize(model_triangles(m), sys.argv[5], size)
        print("wrote %s (%dx%d, %d polys, tgeo %s)" % (sys.argv[5], W, H, len(m["polys"]), m["tgeo"]))


if __name__ == "__main__":
    main()
