"""Dump Crash 1 zones (ZDAT entries): neighbours, resources, camera paths and entities.

Usage: python -I zones.py <level.NSF> [<level.NSD>] [zone name]
Layout as worked out from camera_set_path / camera_update / entity_spawn (see CRASH_RE_NOTES.md, "Zones").
"""
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402

CAM_MODES = {0: "none", 1: "scripted", 3: "scripted", 5: "follow", 6: "follow", 7: "along-path", 8: "step"}


def u32(b, o):
    return struct.unpack_from("<I", b, o)[0]


TRIGGER_EVENTS = {1: 7, 2: 12, 3: 33, 4: 31, 5: 30, 6: 13, 7: 18, 8: 18, 9: 18, 10: 18, 11: 9, 12: 35}


def collision_leaves(item1):
    """Walk the collision octree in zone item 1; return a Counter of leaf values (child & 0x3FFE) and node count."""
    import collections
    root, mx, my, mz = struct.unpack_from("<4H", item1, 0x1C)
    leaves = collections.Counter()
    nodes = 0
    stack = [(root, 0)]
    while stack:
        off, d = stack.pop()
        n = 1 << ((d < mx) + (d < my) + (d < mz))
        if n == 1 or off + 2 * n > len(item1):
            continue
        nodes += 1
        for c in struct.unpack_from("<%dH" % n, item1, off):
            if c & 1:
                leaves[c & 0x3FFE] += 1
            elif c and c < len(item1):
                stack.append((c, d + 1))
    return leaves, nodes, (mx, my, mz)


CLASS_NAMES = {0: "ground", 1: "step", 2: "solid-no-ceiling", 3: "pit/water", 4: "passable"}


def leaf_desc(v):
    cls, code, hi = (v & 0xE) >> 1, (v & 0x3F0) >> 4, v >> 10
    s = CLASS_NAMES.get(cls, "class%d" % cls)
    if code:
        s += " code%d" % code + (" (ev %d)" % TRIGGER_EVENTS[code] if code in TRIGGER_EVENTS else "")
    if hi:
        s += " hi%d" % hi
    return s


def dump_zone(name, items, gool_names):
    h = items[0]
    nworld = u32(h, 0)
    nhdr, npath, nent = u32(h, 0x204), u32(h, 0x208), u32(h, 0x20C)
    nnb = u32(h, 0x210)
    print("== %s  items=%d (header items %d, paths %d, entities %d)" % (name, len(items), nhdr, npath, nent))
    print("  world geometry:", [nsf.ename(u32(h, 4 + 4 * i)) for i in range(nworld)])
    print("  neighbours:", [nsf.ename(u32(h, 0x214 + 4 * i)) for i in range(nnb)])
    print("  texture pages:", [nsf.ename(u32(h, 0x23C + 4 * i)) for i in range(u32(h, 0x234))])
    print("  chunks:", [u32(h, 0x25C + 4 * i) for i in range(u32(h, 0x238))])
    ox, oy, oz, sx_, sy_, sz_ = struct.unpack_from("<6i", items[1], 0)
    print("  origin=(%d, %d, %d) size=(%d, %d, %d)  [zone item 1]" % (ox, oy, oz, sx_, sy_, sz_))
    leaves, nodes, depth = collision_leaves(items[1])
    print("  collision: %d nodes, %d leaf cells, max depth x/y/z %s; cells by value: %s" % (
        nodes, sum(leaves.values()), depth,
        ", ".join("0x%x %s: %d" % (v, leaf_desc(v), n) for v, n in leaves.most_common(6))))
    print("  sky split=%d  far=0x%x  flags(+0x2FC)=0x%x" % (u32(h, 0x2E0), u32(h, 0x2E8), u32(h, 0x2FC)))
    for p in range(npath):
        it = items[nhdr + p]
        nlinks = u32(it, 8)
        npts, mode = struct.unpack_from("<HH", it, 0x1E)
        links = []
        for i in range(nlinks):
            d, nb, pi, fl = it[0xC + 4 * i: 0x10 + 4 * i]
            nbname = nsf.ename(u32(h, 0x214 + 4 * nb)) if nb < nnb else "?"
            links.append("%s/path%d dir=%d %s" % (nbname, pi, d, "start" if fl & 1 else "end"))
        first = struct.unpack_from("<6h", it, 0x32)
        print("  path %d: %d points, mode %d (%s), links: %s; point0 pos=%s ang=%s" % (
            p, npts, mode, CAM_MODES.get(mode, "?"), links, first[:3], first[3:]))
    for e in range(nent):
        it = items[nhdr + npath + e]
        flags, kind = struct.unpack_from("<HB", it, 4)
        eid_, npts = struct.unpack_from("<HH", it, 8)
        typ, sub = it[0x12], it[0x13]
        pts = [struct.unpack_from("<3h", it, 0x14 + 6 * i) for i in range(min(npts, 3))]
        tn = gool_names.get(typ, "type%d" % typ) if kind == 3 else "-"
        print("  entity id=%-3d kind=%d %-6s sub=%-3d points=%-3d first=%s%s" % (
            eid_, kind, tn, sub, npts, pts, " ..." if npts > 3 else ""))


def main():
    nsf_path = sys.argv[1]
    nsd_path = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].upper().endswith(".NSD") else nsf_path[:-1] + "D"
    only = sys.argv[-1] if not sys.argv[-1].upper().endswith((".NSF", ".NSD")) else None
    ents = nsf.load_entries(nsf_path)
    gmap = nsf.load_gool_map(nsd_path)
    gool_names = {i: nsf.ename(e) for i, e in enumerate(gmap) if e != nsf.NULL_EID}
    for eid, (t, items) in sorted(ents.items(), key=lambda x: nsf.ename(x[0])):
        if t == 7 and (only is None or nsf.ename(eid) == only):
            dump_zone(nsf.ename(eid), items, gool_names)


if __name__ == "__main__":
    main()
