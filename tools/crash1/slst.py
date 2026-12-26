"""Crash 1 sort lists (SLST, entry type 4): rebuild the world draw order for every camera path point.

Usage:
  python -I slst.py <level.NSF> check            apply every SLST's deltas and validate the lists
  python -I slst.py <level.NSF> dump <zone> <path> [point]

An SLST has points + 1 items. Item 0 = full list for the first point (u16 count, u16 type 0, then u16 entries
world << 12 | polygon, drawn from the end = back to front). Items 1..n = deltas between neighbouring points
(u16 length, u16 type 1, u16 removal_end, u16 addition_end, then removal records, addition records, swap records;
the *_end values are halfword indices minus 2). apply_forward() mirrors the hand-written MIPS routine at 800334A0.
"""
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402

BIG = 0xFFFF << 8


def halfwords(b):
    return list(struct.unpack("<%dH" % (len(b) // 2), b))


def apply_forward(old, delta):
    """old: list of u16 entries; delta: SLST delta item bytes. Mirrors 800334A0."""
    h = halfwords(delta) + [0xFFFF] * 4   # the game may read a word past the end; it is never used
    rem_end = h[2] + 2          # halfword index where removals end ((h[2] * 2 + 4) bytes)
    add_end = h[3] + 2
    swp_end = h[0] + 2
    s0, t7 = 4, rem_end         # read cursors (removals start at byte 8)
    gp = len(old)
    out = []
    v1 = t5 = 0                 # old entries consumed, removed so far

    def rd_rem():
        nonlocal s0
        at = h[s0]
        s0 += 1
        if s0 < rem_end and at != 0xFFFF:
            t1, t3 = at & 0xFFF, (at >> 12) + 1
        else:
            t1, t3 = BIG, 0
        if t3 > 0:
            s0 += 1             # the record's first value word (read into t8 by the game)
        return t1, t3

    def rd_add():
        nonlocal t7
        at = h[t7]
        t7 += 1
        if t7 < add_end and at != 0xFFFF:
            t0, t2 = at & 0xFFF, (at >> 12) + 1
        else:
            t0, t2 = BIG, 0
        s7 = h[t7] if t2 > 0 else 0
        if t2 > 0:
            t7 += 1
        return t0, t2, s7

    t1, t3 = rd_rem()
    t0, t2, s7 = rd_add()
    while v1 < gp or t2 > 0 or t3 > 0:
        if v1 < gp and t3 > 0 and t1 - 1 == v1:
            # remove old[v1]
            t3 -= 1
            t5 += 1
            v1 += 1
            if t3 > 0:
                t8 = h[s0]
                s0 += 1
                t1 += t8 >> 15
            else:
                t1, t3 = rd_rem()
            continue
        if t2 > 0 and t0 + t5 - v1 == 0:
            out.append(s7 & 0x7FFF)
            t2 -= 1
            if t2 > 0:
                s7 = h[t7]
                t7 += 1
                t0 += s7 >> 15
            else:
                t0, t2, s7 = rd_add()
            continue
        if v1 < gp:
            out.append(old[v1])
            v1 += 1
            continue
        break   # nothing left that can apply (malformed delta)
    # swaps
    i, s4 = add_end, 0
    while i < swp_end:
        at = h[i]
        i += 1
        if at == 0xFFFF:
            break
        if at & 0x8000:
            s3, s4 = (at & 0x7800) >> 11, at & 0x7FF
        elif at & 0xC000 == 0x4000:
            s3, s4 = (at & 0x1F) + 0x10, s4 + ((at & 0x3FE0) >> 5)
        else:
            s4 = at & 0xFFF
            s3 = h[i] & 0xFFF
            i += 1
        a, b = s4, s4 + s3 + 1
        if b < len(out):
            out[a], out[b] = out[b], out[a]
    return out


def full_list(item):
    h = halfwords(item)
    return h[2:2 + h[0]]


def path_lists(slst_items):
    lists = [full_list(slst_items[0])]
    for d in slst_items[1:]:
        hd = struct.unpack_from("<HH", d, 0)
        lists.append(full_list(d) if hd[1] & 1 == 0 else apply_forward(lists[-1], d))
    return lists


def zone_world_polys(ents, zone_items):
    h = zone_items[0]
    n = struct.unpack_from("<I", h, 0)[0]
    out = []
    for i in range(n):
        eid = struct.unpack_from("<I", h, 4 + 0x40 * i)[0]
        out.append(struct.unpack_from("<I", ents[eid][1][0], 0x0C)[0] if eid in ents else None)
    return out


def check(nsf_path, verbose=False):
    ents = nsf.load_entries(nsf_path)
    stats = {"paths": 0, "points": 0, "bad_refs": 0, "dups": 0, "missing": 0}
    for zeid, (t, zit) in ents.items():
        if t != 7:
            continue
        polys = zone_world_polys(ents, zit)
        nhdr, npath = struct.unpack_from("<II", zit[0], 0x204)
        for p in range(npath):
            path = zit[nhdr + p]
            seid = struct.unpack_from("<I", path, 0)[0]
            if seid not in ents or ents[seid][0] != 4:
                stats["missing"] += 1
                continue
            lists = path_lists(ents[seid][1])
            stats["paths"] += 1
            for L in lists:
                stats["points"] += 1
                if len(set(L)) != len(L):
                    stats["dups"] += 1
                for e in L:
                    w, pi = e >> 12, e & 0xFFF
                    if w >= len(polys) or polys[w] is None or pi >= polys[w]:
                        stats["bad_refs"] += 1
                        break
    return stats


def main():
    path, cmd = sys.argv[1], sys.argv[2]
    if cmd == "check":
        print(check(path))
    elif cmd == "dump":
        ents = nsf.load_entries(path)
        zit = [it for e, (t, it) in ents.items() if t == 7 and nsf.ename(e) == sys.argv[3]][0]
        nhdr = struct.unpack_from("<I", zit[0], 0x204)[0]
        seid = struct.unpack_from("<I", zit[nhdr + int(sys.argv[4])], 0)[0]
        lists = path_lists(ents[seid][1])
        pts = [int(sys.argv[5])] if len(sys.argv) > 5 else range(len(lists))
        for i in pts:
            print("point %d: %d polygons" % (i, len(lists[i])))


if __name__ == "__main__":
    main()
