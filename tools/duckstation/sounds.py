"""Compares the sound effects of two recordings (record.py and dumpframes.ts), sound by sound:

  python sounds.py crash3 <real folder> <our folder> <level> [--show N]

A sound is a new handle in the voice table: the frame, its script, sample, volume, pitch, reach, and how many frames it
lasted and how it was cut. Sounds are matched by sample and frame (one frame early or late counts as the same).
"""
import argparse
import os
import struct

from games import eid_name, frame_size, game

VOICES, SIZE, FIRST = 0x8006C7D8, 0x50, 16  # Crash 3's table

p = argparse.ArgumentParser()
p.add_argument("game")
p.add_argument("real")
p.add_argument("ours")
p.add_argument("level")
p.add_argument("--show", type=int, default=12)
a = p.parse_args()
G = game(a.game)


def sounds(folder):
    data = open(os.path.join(folder, a.level + ".bin"), "rb").read()
    first = open(os.path.join(folder, a.level + ".first"), "rb").read()
    pool, player = struct.unpack_from("<II", data)
    size, seen, order = frame_size(G), {}, []
    names = G["globals"][1] + G["pool_count"] * G["obj_size"] + G["player_size"]
    for f in range((len(data) - 8) // size):
        o = 8 + f * size
        for v in range(FIRST, 24):
            at = o + VOICES - G["globals"][0] + v * SIZE
            handle, flags, _, obj, word, _ = struct.unpack_from("<iIIIII", data, at)
            if not flags & 8:
                continue
            repeat, priority, volume, delay, pitch = struct.unpack_from("<BBhhH", data, at + 0x1C)
            if handle in seen:
                s = seen[handle]
                s["last"], s["end"], s["fade"] = f, volume, s["fade"] or bool(flags & 2)
                continue
            if not word & 1:  # an entry's address: its EID is there
                word = struct.unpack_from("<I", first, (word & 0xFFFFFF) + 4)[0]
            i = G["pool_count"] if obj == player else (obj - pool) // G["obj_size"]
            who = struct.unpack_from("<I", data, o + names + 4 * i)[0] if 0 <= i <= G["pool_count"] else 0
            seen[handle] = s = dict(f=f, voice=v, name=eid_name(word), who=eid_name(who) if who else "-", volume=volume,
                                    pitch=pitch, reach=flags >> 9 & 15, reverb=flags >> 13 & 1, prio=priority,
                                    delay=delay, repeat=repeat, last=f, end=volume, fade=bool(flags & 2))
            order.append(s)
    return order


real, ours = sounds(a.real), sounds(a.ours)
left, pairs, missing = list(ours), [], []
for r in real:
    near = [s for s in left if s["name"] == r["name"] and abs(s["f"] - r["f"]) <= 1]
    if near:
        o = min(near, key=lambda s: (abs(s["f"] - r["f"]), s["who"] != r["who"], s["voice"] != r["voice"]))
        left.remove(o)
        pairs.append((r, o))
    else:
        missing.append(r)
print("%s: real %d, ours %d; the same %d, only in the real game %d, only in ours %d" % (
    a.level, len(real), len(ours), len(pairs), len(missing), len(left)))
for k in ("f", "who", "volume", "pitch", "reach", "reverb", "prio", "delay", "repeat", "voice", "last", "fade"):
    bad = [(r, o) for r, o in pairs if r[k] != o[k]]
    if bad:
        print("  %-6s differs in %d: %s" % (k, len(bad), ", ".join(
            "%d %s %s/%s" % (r["f"], r["name"], r[k], o[k]) for r, o in bad[:a.show])))
for title, some in (("only real", missing), ("only ours", left)):
    if some:
        print("  %s: %s" % (title, ", ".join("%d %s by %s" % (s["f"], s["name"], s["who"]) for s in some[:a.show])))
