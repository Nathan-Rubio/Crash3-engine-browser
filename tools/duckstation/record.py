"""Records the real game, one frame at a time, from DuckStation's GDB server.

  python record.py <crash2|crash3> <output folder> [--demos N | --level XX --frames N] [--press PLAN]

--demos N       every demo the title starts, until N different levels are done (leave the title alone)
--level XX      N frames of one level (hex), from the first frame the game is in it
--press PLAN    buttons to press on the way: level:frame:button, comma separated, e.g. 3C:200:start,3C:260:x
                (each is held for 4 frames; frames count from the moment the game enters the level)

Writes <level>.bin (pool and player addresses, then the frames; see games.frame_size) and <level>.first (the 2 MB of
RAM on the first frame). Both are game data: write them outside the repository, or into the ignored folder extracted/.
"""
import argparse
import os
import struct

from games import frame_size, game
from gdb import Gdb

p = argparse.ArgumentParser()
p.add_argument("game")
p.add_argument("out")
p.add_argument("--demos", type=int, default=0)
p.add_argument("--level", type=lambda s: int(s, 16))
p.add_argument("--frames", type=int, default=600)
p.add_argument("--press", default="")
a = p.parse_args()
if not a.demos and a.level is None:
    p.error("say what to record: --demos N, or --level XX")
G = game(a.game)
OFF, POOL, SIZE, PLAYER = G["off"], G["pool_count"], G["obj_size"], G["player_size"]
BUTTONS = dict(select=0x01, start=0x08, up=0x10, right=0x20, down=0x40, left=0x80, l2=0x100, r2=0x200, l1=0x400,
               r1=0x800, tri=0x1000, o=0x2000, x=0x4000, sq=0x8000)
plan = [(int(l, 16), int(f), BUTTONS[b]) for l, f, b in (e.split(":") for e in a.press.split(",") if e)]
os.makedirs(a.out, exist_ok=True)

g = Gdb(timeout=200)
print("attached:", g.cmd("?"), flush=True)
g.breakpoint(G["pad_update"])


def frame():
    """One frame's bytes: globals, pool, player, script EIDs."""
    pool, player = g.u32(G["pool_ptr"]), g.u32(G["player_ptr"])
    objs, me = g.read(pool, POOL * SIZE), g.read(player, PLAYER)
    names, known = b"", {}
    for i in range(POOL + 1):
        o = objs[i * SIZE:] if i < POOL else me
        live, script = struct.unpack_from("<I", o, 0)[0], struct.unpack_from("<I", o, OFF["script"])[0]
        ok = live and 0x80010000 <= script < 0x80200000
        if ok and script not in known:
            known[script] = g.read(script + 4, 4)
        names += known[script] if ok else bytes(4)
    data = g.read(*G["globals"]) + objs + me + names
    assert len(data) == frame_size(G)
    return data


now, inside, done, out, n = None, 0, set(), None, 0
while True:
    g.cont()
    level = g.r32(G["level"])
    if level != now:
        now, inside = level, 0
        print("level %02X" % level, flush=True)
    inside += 1
    held = 0
    for l, f, b in plan:
        if l == level and f <= inside < f + 4:
            held |= b
    if plan:  # written before the game reads its pad, so it replaces the real one
        g.write(G["pad_raw"], bytes([0, 0x41, ~held & 0xFF, ~(held >> 8) & 0xFF]))
    want = g.r32(G["demo_mode"]) == 2 if a.demos else level == a.level
    if want and level not in done:
        if out is None:
            g_pool, g_player = g.u32(G["pool_ptr"]), g.u32(G["player_ptr"])
            open(os.path.join(a.out, "%02X.first" % level), "wb").write(g.read(0x80000000, 0x200000))
            out, n, rec = open(os.path.join(a.out, "%02X.bin" % level), "wb"), 0, level
            out.write(struct.pack("<II", g_pool, g_player))
        out.write(frame())
        n += 1
    if out and (not want or (not a.demos and n >= a.frames)):
        out.close()
        out = None
        done.add(rec)
        print("%02X: %d frames" % (rec, n), flush=True)
        if len(done) >= (a.demos or 1):
            break
print("done; the game is paused until something attaches again or DuckStation is closed")
