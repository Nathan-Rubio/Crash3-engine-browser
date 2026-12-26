"""Crash 1 sprite animations (GOOL animation records kind 2 and 5) -> PNG frames.

Usage:
  python -I sprites.py <level.NSF> list                       every sprite record (GOOL entry, offset, kind, frames)
  python -I sprites.py <level.NSF> export <out dir> [scale]   one PNG strip per record (all frames side by side)
  python -I sprites.py check                                  decode every sprite record in every level

Animation records live in GOOL item 5 (see CRASH_RE_NOTES.md "Graphics formats"); gool_object_render (8001DE78):
  kind 2 sprite      : u8 2, u8 0, u16 frames, u32 TPAG EID, frames x 8 bytes [RGB + flags, texture info]
                       drawn by sprite_draw (8003A76C) as one screen-facing quad (GPU POLY_FT4, 0x2C / 0x2E when
                       semi-transparent), corners = the texture info's UV template; size from scale.x, angle var 54.
  kind 5 multi-sprite: u8 5, u8 0, u16 frames, u32 TPAG EID, u32 pieces, frames x pieces x 16 bytes
                       [RGB + flags, texture info, s16 x0, y0, x1, y1] drawn by sprite_draw_piece (80018B98):
                       each piece is a quad with corners (x0,y0) (x1,y0) (x0,y1) (x1,y1) in object space.
The RGB + flags word is the same as a TGEO textured material word 0 (flags byte: 0x60 = opaque when both set,
low nibble = CLUT x); the texture info word is the same as everywhere else, sampled with textures.Sampler.
"""
import glob
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402
import textures  # noqa: E402
import wgeo  # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def code_anim_offsets(items):
    """Byte offsets into item 5 that the GOOL code references (opcode 0x83 and 0x27 with an immediate)."""
    offs = set()
    if len(items) < 2:
        return offs
    code = struct.unpack("<%dI" % (len(items[1]) // 4), items[1])
    const = struct.unpack("<%dI" % (len(items[2]) // 4), items[2]) if len(items) > 2 else ()
    for w in code:
        op = w >> 24
        if op == 0x83:
            offs.add((w >> 5) & 0x7FC)
        elif op == 0x27:
            a = (w >> 12) & 0xFFF
            if not a & 0x800 and (a & 0x3FF) < len(const):
                offs.add(const[a & 0x3FF])
            elif a & 0xE00 == 0x800:
                offs.add(((a & 0x1FF) ^ 0x100) - 0x100 << 8)
            elif a & 0xF00 == 0xA00:
                offs.add(((a & 0xFF) ^ 0x80) - 0x80 << 4)
    return offs


def parse_record(data, o):
    """Return (kind, size, record dict) for the record at byte offset o, or None if it is not one."""
    if o < 0 or o + 8 > len(data):
        return None
    kind, zero, frames = struct.unpack_from("<BBH", data, o)
    if zero != 0 or frames == 0:
        return None
    if kind == 1:
        return 1, 8, None
    if kind == 2:
        size = 8 + 8 * frames
        if o + size > len(data):
            return None
        eid = struct.unpack_from("<I", data, o + 4)[0]
        fr = [struct.unpack_from("<II", data, o + 8 + 8 * i) for i in range(frames)]
        return 2, size, {"tpag": eid, "frames": [[(w0, ti, None)] for w0, ti in fr]}
    if kind == 5:
        if o + 12 > len(data):
            return None
        eid, pieces = struct.unpack_from("<II", data, o + 4)
        size = 12 + frames * pieces * 16
        if pieces == 0 or pieces > 64 or o + size > len(data):
            return None
        out = []
        for f in range(frames):
            ps = []
            for p in range(pieces):
                w0, ti, x0, y0, x1, y1 = struct.unpack_from("<IIhhhh", data, o + 12 + (f * pieces + p) * 16)
                ps.append((w0, ti, (x0, y0, x1, y1)))
            out.append(ps)
        return 5, size, {"tpag": eid, "frames": out}
    if kind == 4:
        return 4, None, None
    return None


def sprite_records(items):
    """Yield (offset, kind, record) for every sprite record (kind 2/5) in a GOOL entry's item 5."""
    if len(items) < 6:
        return
    data = items[5]
    starts = sorted(o for o in code_anim_offsets(items) if 0 <= o < len(data)) + [0]
    seen = set()
    for s in sorted(set(starts)):
        o = s
        while o not in seen and o < len(data):
            r = parse_record(data, o)
            if r is None or r[1] is None:
                break
            seen.add(o)
            if r[0] in (2, 5):
                yield o, r[0], r[2]
            o += r[1]


def frame_quads(rec, f):
    """List of (w0, texinfo, corners) for one frame; corners = 4 (x, y) screen points (TL, TR, BL, BR)."""
    out = []
    for w0, ti, rect in rec["frames"][f]:
        if rect is None:
            x0, y0, x1, y1 = -1, -1, 1, 1          # kind 2: unit quad, sized by the object's scale
        else:
            x0, y0, x1, y1 = rect
        out.append((w0, ti, [(x0, y0), (x1, y0), (x0, y1), (x1, y1)]))
    return out


def render_frame(tex_chunk, rec, f, px=32):
    """Rasterize one frame to (w, h, rgba bytes). Kind 2 frames are drawn at their texel size."""
    quads = frame_quads(rec, f)
    samplers = [textures.Sampler(tex_chunk, ti, w0 >> 24) for w0, ti, _ in quads]
    if rec["frames"][f][0][2] is None:
        # kind 2: size the quad by its UV extent (1 texel = 1 pixel)
        s = samplers[0]
        us = [p[0] for p in s.uv if p != (99, 99)]
        vs = [p[1] for p in s.uv if p != (99, 99)]
        w, h = max(1, max(us) - min(us) + 1), max(1, max(vs) - min(vs) + 1)
        quads = [(quads[0][0], quads[0][1], [(0, 0), (w, 0), (0, h), (w, h)])]
    xs = [x for _, _, c in quads for x, _ in c]
    ys = [y for _, _, c in quads for _, y in c]
    minx, miny = min(xs), min(ys)
    span = max(max(xs) - minx, max(ys) - miny, 1)
    sc = 1.0 if rec["frames"][f][0][2] is None else px * 4 / span
    W = max(1, int((max(xs) - minx) * sc) + 1)
    H = max(1, int((max(ys) - miny) * sc) + 1)
    img = bytearray(W * H * 4)
    for (w0, ti, c), smp in zip(quads, samplers):
        uv = smp.uv
        (ax, ay), (bx, by) = c[0], c[3]
        x0, x1 = sorted(((ax - minx) * sc, (bx - minx) * sc))
        y0, y1 = sorted(((ay - miny) * sc, (by - miny) * sc))
        flip_x, flip_y = bx < ax, by < ay
        mod = [(w0 >> (8 * k)) & 0xFF for k in range(3)]
        for y in range(int(y0), min(H, int(y1) + 1)):
            ty = (y - y0) / max(y1 - y0, 1e-6)
            if flip_y:
                ty = 1 - ty
            for x in range(int(x0), min(W, int(x1) + 1)):
                tx = (x - x0) / max(x1 - x0, 1e-6)
                if flip_x:
                    tx = 1 - tx
                # bilinear over the quad's 4 UV corners (TL, TR, BL, BR)
                top = (uv[0][0] + (uv[1][0] - uv[0][0]) * tx, uv[0][1] + (uv[1][1] - uv[0][1]) * tx)
                bot = (uv[2][0] + (uv[3][0] - uv[2][0]) * tx, uv[2][1] + (uv[3][1] - uv[2][1]) * tx)
                u = top[0] + (bot[0] - top[0]) * ty
                v = top[1] + (bot[1] - top[1]) * ty
                t = smp.texel(u, v)
                if t is None:
                    continue
                i = (y * W + x) * 4
                img[i:i + 4] = bytes([min(255, t[k] * mod[k] // 128) for k in range(3)] + [255])
    return W, H, img


def write_rgba_png(path, W, H, rgba):
    import zlib
    raw = b"".join(b"\0" + bytes(rgba[y * W * 4:(y + 1) * W * 4]) for y in range(H))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0)) +
                           chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def strip(tex, rec, scale=1):
    frames = [render_frame(tex, rec, f) for f in range(len(rec["frames"]))]
    H = max(h for _, h, _ in frames)
    W = sum(w for w, _, _ in frames) + 2 * (len(frames) - 1)
    out = bytearray(W * H * 4)
    x = 0
    for w, h, img in frames:
        for y in range(h):
            out[(y * W + x) * 4:(y * W + x + w) * 4] = img[y * w * 4:(y + 1) * w * 4]
        x += w + 2
    if scale > 1:
        big = bytearray(W * scale * H * scale * 4)
        for y in range(H * scale):
            for xx in range(W * scale):
                s = ((y // scale) * W + xx // scale) * 4
                d = (y * W * scale + xx) * 4
                big[d:d + 4] = out[s:s + 4]
        return W * scale, H * scale, big
    return W, H, out


def level_sprites(nsf_path):
    ents = nsf.load_entries(nsf_path)
    for e, (t, items) in sorted(ents.items(), key=lambda x: nsf.ename(x[0])):
        if t == 11:
            for o, kind, rec in sprite_records(items):
                yield nsf.ename(e), o, kind, rec


def main():
    cmd = sys.argv[1] if sys.argv[1] == "check" else sys.argv[2]
    if cmd == "check":
        stats = {"records": 0, "kind2": 0, "kind5": 0, "frames": 0, "quads": 0, "tpag_missing": 0, "bad_template": 0,
                 "levels": 0}
        tpl = len(textures.uv_templates())
        for f in sorted(glob.glob(os.path.join(ROOT, "extracted", "S*", "*.NSF"))):
            tex = textures.load_textures(f)
            stats["levels"] += 1
            for name, o, kind, rec in level_sprites(f):
                stats["records"] += 1
                stats["kind%d" % kind] += 1
                stats["frames"] += len(rec["frames"])
                if rec["tpag"] not in tex:
                    stats["tpag_missing"] += 1
                for fr in rec["frames"]:
                    for w0, ti, _ in fr:
                        stats["quads"] += 1
                        if ti >> 22 >= tpl:
                            stats["bad_template"] += 1
        print(stats)
        return
    path = sys.argv[1]
    if cmd == "list":
        for name, o, kind, rec in level_sprites(path):
            n = len(rec["frames"][0])
            print("%s +0x%04x kind %d  %3d frames%s  TPAG %s" % (
                name, o, kind, len(rec["frames"]), "" if kind == 2 else " x %d pieces" % n, nsf.ename(rec["tpag"])))
    elif cmd == "export":
        out = sys.argv[3]
        scale = int(sys.argv[4]) if len(sys.argv) > 4 else 2
        os.makedirs(out, exist_ok=True)
        tex = textures.load_textures(path)
        n = 0
        for name, o, kind, rec in level_sprites(path):
            if rec["tpag"] not in tex:
                continue
            W, H, img = strip(tex[rec["tpag"]], rec, scale)
            write_rgba_png(os.path.join(out, "%s_%04x_k%d.png" % (name, o, kind)), W, H, img)
            n += 1
        print("wrote %d sprite strips to %s" % (n, out))


if __name__ == "__main__":
    main()
