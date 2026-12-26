"""Finds an earlier game's named functions in a newer game's program, by what their instructions do.

  python match_functions.py <old exe> <old notes .md> <new exe> [--min 0.6]

Reads "| ADDRESS | name |" rows (also "A / B | name / name") from the old notes. A function is the code from a call target
to its last `jr ra` before the next one; two functions are compared by the runs of four operations they share, without
registers or addresses. Prints old address, new address, score (1 = the same operations), the runner-up's score, sizes in
instructions and the name. These are HINTS: trust a pair only when the score is high, the runner-up clearly lower and the
size alike, and check it in Ghidra. Short functions match by accident. Hand-written assembler without a call to it is
not found.
"""
import argparse
import re
import struct
from collections import Counter

p = argparse.ArgumentParser()
p.add_argument("old"), p.add_argument("notes"), p.add_argument("new")
p.add_argument("--min", type=float, default=0.6)
a = p.parse_args()
JR_RA = 0x03E00008


class Program:
    def __init__(self, path, extra=()):
        d = open(path, "rb").read()
        self.base, size = struct.unpack_from("<II", d, 0x18)
        self.words = struct.unpack_from("<%dI" % (min(size, len(d) - 0x800) // 4), d, 0x800)
        n = len(self.words)
        self.starts = set(extra)
        for w in self.words:
            if w >> 26 == 3:  # jal
                t = 0x80000000 | (w & 0x3FFFFFF) << 2
                if self.base <= t < self.base + 4 * n:
                    self.starts.add(t)
        self.order = sorted(self.starts)

    def body(self, addr):
        i = (addr - self.base) // 4
        later = [s for s in self.order[self.order.index(addr) + 1:][:1]]
        end = min((later[0] - self.base) // 4 if later else len(self.words), i + 4000, len(self.words))
        last = next((k + 2 for k in range(end - 1, i, -1) if self.words[k] == JR_RA), end)
        return self.words[i:min(last, end)]


def grams(words):
    ops = [(w >> 26, w & 63 if w >> 26 in (0, 18) else (w >> 16) & 31 if w >> 26 == 1 else 0) for w in words]
    return Counter(tuple(ops[i:i + 4]) for i in range(len(ops) - 3))


named = {}
for cells, names in re.findall(r"^\| ((?:80[0-9A-F]{6})(?: / 80[0-9A-F]{6})*) \| ([^|]+) \|", open(a.notes, encoding="utf-8").read(), re.M):
    adr, nam = cells.split(" / "), names.strip().split(" / ")
    for i, x in enumerate(adr):
        named.setdefault(int(x, 16), nam[i] if len(nam) == len(adr) else names.strip())

old = Program(a.old, [x for x in named if 0x80010000 <= x < 0x80200000 and x % 4 == 0])
old.order = sorted(x for x in old.starts if x < old.base + 4 * len(old.words))
new = Program(a.new)
bodies = {s: new.body(s) for s in new.order}
targets = {s: (grams(b), len(b)) for s, b in bodies.items() if len(b) >= 8}
rows = found = 0
for addr in sorted(named):
    if addr not in old.order:
        continue
    words = old.body(addr)
    if len(words) < 8 or JR_RA not in words:
        continue
    rows += 1
    mine = grams(words)
    total = sum(mine.values())
    best = []
    for s, (g, n) in targets.items():
        if 0.5 <= n / len(words) <= 2:
            best.append((2 * sum((mine & g).values()) / (total + sum(g.values())), s, n))
    best.sort(reverse=True)
    if best and best[0][0] >= a.min:
        found += 1
        second = best[1][0] if len(best) > 1 else 0
        print("%08X  %08X  %.2f  %.2f  %4d %4d  %s" % (addr, best[0][1], best[0][0], second, len(words), best[0][2], named[addr][:70]))
print("%d of %d named functions matched at %.2f or better" % (found, rows, a.min))
