"""Compares a recording of the real game (record.py) with one of our engine (engine/tools/dumpframes.ts).

  python compare.py <crash2|crash3> <real folder> <our folder> <level> [--limit N] [--start F] [--only WillC,BoxsC] [--all]
                    [--trace script,entity,nth --at 60,64,68 --frames F1-F2]

Objects are matched by script name, entity ID and order, not by pool slot; pointers to objects are compared by which
object they mean. Every field is reported once, at the first frame it differs. Look at the EARLIEST difference: later
ones usually follow from it. Known harmless ones: fields kept only for drawing, pointers into the level file's pages.
--trace prints chosen fields of one object in both games, frame by frame (R real, O ours).
"""
import argparse
import os
import struct

from games import eid_name, frame_size, game

p = argparse.ArgumentParser()
p.add_argument("game"), p.add_argument("real"), p.add_argument("ours"), p.add_argument("level")
p.add_argument("--limit", type=int, default=60)
p.add_argument("--start", type=int, default=1)
p.add_argument("--only", default="")
p.add_argument("--all", action="store_true", help="every object field, not only the ones in games.py")
p.add_argument("--trace"), p.add_argument("--at", default="60,64,68"), p.add_argument("--frames", default="0-20")
a = p.parse_args()
G = game(a.game)
OFF, POOL, SIZE, PLAYER = G["off"], G["pool_count"], G["obj_size"], G["player_size"]
BASE, WINDOW = G["globals"]
FRAME, WORDS = frame_size(G), frame_size(G) // 4
NAMES = (WINDOW + POOL * SIZE + PLAYER) // 4


class Rec:
    def __init__(self, folder):
        d = open(os.path.join(folder, a.level + ".bin"), "rb").read()
        self.pool, self.player = struct.unpack("<II", d[:8])
        self.data, self.count = d[8:], (len(d) - 8) // FRAME

    def frame(self, k):
        return struct.unpack("<%dI" % WORDS, self.data[k * FRAME:(k + 1) * FRAME])

    def slot(self, ptr):
        if self.pool <= ptr < self.pool + POOL * SIZE and (ptr - self.pool) % SIZE == 0:
            return (ptr - self.pool) // SIZE
        return POOL if ptr == self.player else None

    @staticmethod
    def base(i):
        return (WINDOW + i * SIZE) // 4

    def objects(self, f):
        """The live objects in update order: {(script, entity, nth): slot}."""
        found, count = {}, {}

        def walk(ptr):
            for _ in range(200):
                i = self.slot(ptr)
                if i is None:
                    return
                b = self.base(i)
                if f[b]:
                    k = (eid_name(f[NAMES + i]), f[b + OFF["entity"] // 4] >> 8)
                    n = count.get(k, 0)
                    count[k] = n + 1
                    found[k + (n,)] = i
                    walk(f[b + OFF["child"] // 4])
                ptr = f[b + OFF["next"] // 4]

        for l in range(8):
            walk(f[(G["lists"] - BASE) // 4 + 2 * l + 1])
        return found

    def meaning(self, v, slots):
        """An object pointer as (object, offset); anything else as it is."""
        if self.pool <= v < self.pool + POOL * SIZE:
            return "%s+%x" % (slots.get((v - self.pool) // SIZE, "dead"), (v - self.pool) % SIZE)
        if self.player <= v < self.player + PLAYER:
            return "%s+%x" % (slots.get(POOL, "dead"), v - self.player)
        return v


show = lambda v: v if isinstance(v, str) else hex(v)
file_ptr = lambda x, y: all(not isinstance(v, str) and 0x80000000 <= v < 0x81000000 for v in (x, y))
R, O = Rec(a.real), Rec(a.ours)
frames = min(R.count, O.count)
print("level %s: %d real frames, %d of ours" % (a.level, R.count, O.count))

if a.trace:
    name, entity, nth = a.trace.split(",")
    lo, hi = map(int, a.frames.split("-"))
    for k in range(lo, min(hi, frames)):
        for tag, rec in (("R", R), ("O", O)):
            f = rec.frame(k)
            i = rec.objects(f).get((name, int(entity), int(nth)))
            print(k, tag, "-" if i is None else " ".join("%x" % f[rec.base(i) + int(x, 16) // 4] for x in a.at.split(",")))
    raise SystemExit

only = [s for s in a.only.split(",") if s]
state, seen, lines = OFF["state"] // 4, set(), 0


def say(*what):
    global lines
    lines += 1
    print(*what)


for k in range(a.start, frames):
    if lines >= a.limit:
        break
    x, y = R.frame(k), O.frame(k)
    ra, ob = R.objects(x), O.objects(y)
    rs, os_ = {v: q for q, v in ra.items()}, {v: q for q, v in ob.items()}
    for side, mine, other in (("real", ra, ob), ("ours", ob, ra)):
        for q in mine:
            if q not in other and (side, q) not in seen:
                seen.add((side, q))
                say("frame", k, "only in", side, q)
    for q in ra:
        if q not in ob or (only and q[0] not in only):
            continue
        bx, by = R.base(ra[q]), O.base(ob[q])
        for w in range((SIZE if ra[q] != POOL else PLAYER) // 4) if a.all else [f // 4 for f in G["fields"]]:
            if x[bx + w] == y[by + w] or (q, w) in seen:
                continue
            u, v = R.meaning(x[bx + w], rs), O.meaning(y[by + w], os_)
            if u == v or file_ptr(u, v):
                continue
            seen.add((q, w))
            say("frame", k, q, "state %d/%d" % (x[bx + state], y[by + state]), "+%x" % (4 * w), "real", show(u), "ours", show(v))
    if not only:
        for lo, hi in G["watch"]:
            for at in range(lo, hi, 4):
                w = (at - BASE) // 4
                if x[w] == y[w] or at in seen:
                    continue
                u, v = R.meaning(x[w], rs), O.meaning(y[w], os_)
                if u == v or file_ptr(u, v):
                    continue
                seen.add(at)
                n = (at - G["script_globals"]) // 4
                say("frame", k, "%08x" % at, "g[%d]" % n if n >= 0 else "", "real", show(u), "ours", show(v))
print("%d differences up to frame %d" % (lines, k if frames > a.start else 0))
