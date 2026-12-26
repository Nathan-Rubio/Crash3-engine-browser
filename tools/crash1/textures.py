"""Crash 1 textures: export texture chunks (TPAG) and render textured models / worlds.

Usage:
  python -I textures.py <level.NSF> pages <out dir>                     raw views of every texture chunk
  python -I textures.py <level.NSF> model <SVTX name> <frame> <out.png> [size]
  python -I textures.py <level.NSF> world <out.png> [size]
  python -I textures.py <level.NSF> materials <out.png>                 atlas of every texture the level's models/world use

How texturing works (see CRASH_RE_NOTES.md "Textures"):
  A texture chunk (chunk type 1, id = TPAG EID) is uploaded whole to VRAM as 256 x 128 halfwords (the first 16 bytes
  are the chunk header). Texels and palettes (CLUTs) are addressed inside the chunk:
    texture info word ti:  V offset = (ti & 0x1F) * 4, CLUT row = (ti >> 6) & 0x7F,
                           U offset = (((ti >> 13) & 0x1F) << 3) >> mode, page column = (ti >> 18) & 3,
                           mode = (ti >> 20) & 3 (0 = 4-bit, 1 = 8-bit, 2 = 15-bit), template = ti >> 22
    flags byte (top byte of the material's first word): low nibble = CLUT x / 16 halfwords
    UV template: g_uvTemplates (exe 80051774) entry = 4 corners (u, v); triangles use corners 0, 1, 2
    (triangle templates mark the unused 4th corner as (99, 99)).
  Texel (u, v): row v; 4-bit = nibble (u & 3) of halfword [col*64 + u/4]; 8-bit = byte (u & 1) of [col*64 + u/2];
  15-bit = halfword [col*64 + u]. Colours are PS1 BGR555; 0x0000 is transparent.
"""
import math
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import model  # noqa: E402
import nsf  # noqa: E402
import wgeo  # noqa: E402

EXE_BASE = 0x8000F800
_UV = None


def uv_templates():
    global _UV
    if _UV is None:
        exe = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extracted", "SCUS_949.00")
        data = open(exe, "rb").read()[0x80051774 - EXE_BASE:0x80051774 - EXE_BASE + 0x2000]
        _UV = [tuple(data[i * 8:i * 8 + 8]) for i in range(len(data) // 8)]
    return _UV


def load_textures(nsf_path):
    tex = {}
    for c in nsf.iter_chunks(nsf_path):
        magic, ctype, cid = struct.unpack_from("<HHI", c, 0)
        if magic == 0x1234 and ctype == 1 and cid not in tex:
            tex[cid] = c
    return tex


def bgr555(v):
    return ((v & 0x1F) * 255 // 31, ((v >> 5) & 0x1F) * 255 // 31, ((v >> 10) & 0x1F) * 255 // 31)


class Sampler:
    """Looks up texels for one (chunk, texture info, flags) combination."""

    def __init__(self, chunk, ti, flags):
        self.c = chunk
        self.mode = (ti >> 20) & 3
        self.col = (ti >> 18) & 3
        self.voff = (ti & 0x1F) * 4
        self.uoff = (((ti >> 13) & 0x1F) << 3) >> self.mode
        clut_row = (ti >> 6) & 0x7F
        clut_x = (flags & 0xF) * 16
        n = 16 if self.mode == 0 else 256
        o = clut_row * 512 + clut_x * 2
        self.clut = [struct.unpack_from("<H", chunk, (o + 2 * i) % 0x10000)[0] for i in range(n)]
        t = uv_templates()[ti >> 22] if (ti >> 22) < len(uv_templates()) else (0, 0, 0, 0, 0, 0, 0, 0)
        self.uv = [(t[0] + self.uoff, t[1] + self.voff), (t[2] + self.uoff, t[3] + self.voff),
                   (t[4] + self.uoff, t[5] + self.voff), (t[6] + self.uoff, t[7] + self.voff)]

    def texel(self, u, v):
        u, v = int(u) & 0xFF, int(v) & 0x7F
        row = v * 512 + self.col * 128
        if self.mode == 0:
            hw = struct.unpack_from("<H", self.c, row + (u >> 2) * 2)[0]
            px = self.clut[(hw >> ((u & 3) * 4)) & 0xF]
        elif self.mode == 1:
            px = self.clut[self.c[row + (u >> 1) * 2 + (u & 1)]]
        else:
            px = struct.unpack_from("<H", self.c, row + u * 2)[0]
        return None if px == 0 else bgr555(px)


def export_pages(nsf_path, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    for cid, c in sorted(load_textures(nsf_path).items()):
        name = nsf.ename(cid)
        rgb = bytearray()
        for i in range(0, 0x10000, 2):
            rgb += bytes(bgr555(struct.unpack_from("<H", c, i)[0]))
        wgeo.write_png(os.path.join(out_dir, name + "_15bit.png"), 256, 128, rgb)
        grey = bytearray()
        for b in c:
            for nib in (b & 0xF, b >> 4):
                grey += bytes([nib * 17] * 3)
        wgeo.write_png(os.path.join(out_dir, name + "_4bit.png"), 1024, 128, grey)
        print("wrote", name)


def raster_textured(tris, path, size, bg=(30, 30, 40)):
    """tris: (depth, [(x, y, z)]*3, shade 0..1 or rgb tuple, sampler or None, [(u, v)]*3)."""
    xs = [q[0] for t in tris for q in t[1]]
    ys = [q[1] for t in tris for q in t[1]]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    scale = (size - 20) / max(maxx - minx, maxy - miny, 1)
    W, H = int((maxx - minx) * scale) + 20, int((maxy - miny) * scale) + 20
    img = bytearray(bytes(bg) * (W * H))
    for _, pts, colour, smp, uvs in sorted(tris, key=lambda t: -t[0]):
        P = [((x - minx) * scale + 10, (y - miny) * scale + 10) for x, y, _ in pts]
        (x0, y0), (x1, y1), (x2, y2) = P
        area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(area) < 1e-6:
            continue
        for yy in range(int(max(0, min(y0, y1, y2))), int(min(H - 1, max(y0, y1, y2))) + 1):
            for xx in range(int(max(0, min(x0, x1, x2))), int(min(W - 1, max(x0, x1, x2))) + 1):
                px, py = xx + 0.5, yy + 0.5
                w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area
                w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area
                w2 = 1 - w0 - w1
                if w0 < 0 or w1 < 0 or w2 < 0:
                    continue
                if smp is not None:
                    u = w0 * uvs[0][0] + w1 * uvs[1][0] + w2 * uvs[2][0]
                    v = w0 * uvs[0][1] + w1 * uvs[1][1] + w2 * uvs[2][1]
                    t = smp.texel(u, v)
                    if t is None:
                        continue
                    if isinstance(colour, tuple):
                        col = tuple(min(255, a * b // 128) for a, b in zip(t, colour))
                    else:
                        col = tuple(min(255, int(a * colour)) for a in t)
                else:
                    col = colour if isinstance(colour, tuple) else (int(200 * colour),) * 3
                o = (yy * W + xx) * 3
                img[o:o + 3] = bytes(col)
    wgeo.write_png(path, W, H, img)
    return W, H


def textured_model_tris(ents, tex, m):
    sx, sy, sz = m["scale"]
    V = m["verts"]
    light = (0.4, 0.8, -0.45)
    cache = {}
    tris = []
    for a, b, c, mi, unlit in m["polys"]:
        if max(a, b, c) >= len(V) or mi not in m["mats"]:
            continue
        mat = m["mats"][mi]
        pts, shade = [], 0.0
        for k in (a, b, c):
            x, y, z, nx, ny, nz = V[k]
            X, Y, Z = x * sx, y * sy, z * sz
            pts.append((X * 0.9 - Z * 0.45, -Y + (X * 0.2 + Z * 0.35), X * 0.4 + Z - Y * 0.1))
            ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1
            shade += max(0.0, (nx * light[0] + ny * light[1] + nz * light[2]) / ln)
        f = 1.0 if unlit else 0.45 + 0.75 * shade / 3
        smp, uvs = None, None
        if "texinfo" in mat:
            eid = [e for e in tex if nsf.ename(e) == mat["tpag"]]
            if eid:
                key = (eid[0], mat["texinfo"], mat["flags"])
                if key not in cache:
                    cache[key] = Sampler(tex[eid[0]], mat["texinfo"], mat["flags"])
                smp = cache[key]
                uvs = smp.uv[:3]
        colour = f if smp is not None else tuple(min(255, int(v * f * 1.6)) for v in mat["rgb"])
        tris.append((sum(q[2] for q in pts) / 3, pts, colour, smp, uvs))
    return tris


def textured_world_tris(nsf_path, tex):
    ents = nsf.load_entries(nsf_path)
    tris = []
    cache = {}
    for e, (t, items) in sorted(ents.items()):
        if t != 3:
            continue
        wg = wgeo.decode_wgeo(items)
        if wg["flags"] == 1:
            continue
        h = items[0]
        ox, oy, oz = wg["origin"]
        V = wg["verts"]
        tex_eids = list(struct.unpack_from("<%dI" % len(wg["tex"]), h, 0x20))
        for p in wg["polys"]:
            if max(p["a"], p["b"], p["c"]) >= len(V):
                continue
            w0, ti = struct.unpack_from("<II", h, 0x40 + p["mat"] * 4)
            pts, col = [], [0, 0, 0]
            for k in (p["a"], p["b"], p["c"]):
                x, y, z, r, g, b = V[k]
                X, Y, Z = ox + x, oy + y, oz + z
                pts.append((X * 0.8 - Z * 0.6, -Y * 1.0 + (X * 0.25 + Z * 0.45), X + Z - Y * 0.2))
                col[0] += r
                col[1] += g
                col[2] += b
            vcol = tuple(c // 3 for c in col)
            smp = uvs = None
            if w0 & 0x80000000 and p["tex"] < len(tex_eids) and tex_eids[p["tex"]] in tex:
                key = (tex_eids[p["tex"]], ti, w0 >> 24)
                if key not in cache:
                    cache[key] = Sampler(tex[tex_eids[p["tex"]]], ti, w0 >> 24)
                smp = cache[key]
                uvs = smp.uv[:3]
            tris.append((sum(q[2] for q in pts) / 3, pts, vcol, smp, uvs))
    return tris


def used_materials(nsf_path):
    """Distinct (TPAG EID, texture info, flags) triples used by the level's WGEO and TGEO entries."""
    ents = nsf.load_entries(nsf_path)
    used = set()
    for e, (t, items) in ents.items():
        if t == 3:
            h = items[0]
            nmat, ntex = struct.unpack_from("<II", h, 0x14)
            texs = struct.unpack_from("<%dI" % ntex, h, 0x20)
            for k in range(len(items[1]) // 8):
                w0, w1 = struct.unpack_from("<II", items[1], k * 8)
                mi, slot = (w0 >> 8) & 0xFFF, (w0 >> 5) & 7
                if mi + 1 < nmat and slot < ntex:
                    m0, ti = struct.unpack_from("<II", h, 0x40 + mi * 4)
                    if m0 & 0x80000000:
                        used.add((texs[slot], ti, m0 >> 24))
        elif t == 2:
            h = items[0]
            nmatw = struct.unpack_from("<I", h, 0x10)[0]
            o = 0
            while o < nmatw:
                w0 = struct.unpack_from("<I", h, 0x14 + o * 4)[0]
                if w0 & 0x80000000 and o + 3 <= nmatw:
                    eid, ti = struct.unpack_from("<II", h, 0x18 + o * 4)
                    used.add((eid, ti, w0 >> 24))
                    o += 3
                else:
                    o += 1
    return used


def export_atlas(nsf_path, out):
    tex = load_textures(nsf_path)
    tiles = []
    seen = set()
    for eid, ti, flags in sorted(used_materials(nsf_path)):
        if eid not in tex:
            continue
        smp = Sampler(tex[eid], ti, flags)
        raw = uv_templates()[ti >> 22] if (ti >> 22) < len(uv_templates()) else (0,) * 8
        corners = smp.uv if (raw[6], raw[7]) != (99, 99) else smp.uv[:3]  # (99, 99) = unused 4th corner
        us = [c[0] for c in corners]
        vs = [c[1] for c in corners]
        u0, v0 = min(us), min(vs)
        w, h = max(us) - u0 + 1, max(vs) - v0 + 1
        key = (eid, smp.mode, smp.col, (ti >> 6) & 0x7F, flags & 0xF, u0, v0, w, h)
        if key in seen:
            continue  # same texels and palette, only a different UV orientation
        seen.add(key)
        px = []
        for y in range(h):
            for x in range(w):
                t = smp.texel(u0 + x, v0 + y)
                px.append(t if t else (255, 0, 255))
        tiles.append((w, h, px))
    tiles.sort(key=lambda t: -t[1])
    W = 1024
    x = y = rowh = 0
    placed = []
    for w, h, px in tiles:
        if x + w + 2 > W:
            x, y, rowh = 0, y + rowh + 2, 0
        placed.append((x, y, w, h, px))
        x += w + 2
        rowh = max(rowh, h)
    H = y + rowh + 1
    img = bytearray([40, 40, 48] * (W * H))
    for x, y, w, h, px in placed:
        for j in range(h):
            for i in range(w):
                o = ((y + j) * W + x + i) * 3
                img[o:o + 3] = bytes(px[j * w + i])
    wgeo.write_png(out, W, H, img)
    return len(placed), W, H


def main():
    path, cmd = sys.argv[1], sys.argv[2]
    if cmd == "pages":
        export_pages(path, sys.argv[3])
        return
    tex = load_textures(path)
    if cmd == "model":
        ents = nsf.load_entries(path)
        m = model.decode_frame(ents, model.find_svtx(ents, sys.argv[3])[int(sys.argv[4])])
        size = int(sys.argv[6]) if len(sys.argv) > 6 else 500
        W, H = raster_textured(textured_model_tris(ents, tex, m), sys.argv[5], size)
        print("wrote %s (%dx%d)" % (sys.argv[5], W, H))
    elif cmd == "materials":
        n, W, H = export_atlas(path, sys.argv[3])
        print("wrote %s: %d distinct textures (%dx%d, magenta = transparent)" % (sys.argv[3], n, W, H))
    elif cmd == "world":
        size = int(sys.argv[4]) if len(sys.argv) > 4 else 900
        W, H = raster_textured(textured_world_tris(path, tex), sys.argv[3], size, bg=(20, 20, 28))
        print("wrote %s (%dx%d)" % (sys.argv[3], W, H))


if __name__ == "__main__":
    main()
