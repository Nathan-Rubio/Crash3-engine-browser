"""Crash Bandicoot (NTSC-U) password generator/decoder, using the game's own GOOL code.

The password system lives in the CardC GOOL object of the title level (S0000019.NSF); this tool runs CardC's
bytecode with goolemu.py, so the results are exactly what the game computes:
  encoder  sub_092  : progress + collected bits -> vel.z / turn_rate (and vel.y = long password)
  display  sub_dff (short, 8 symbols) / sub_f79 (long, 24 symbols)
  entry    sub_12bc : Circle=0, Square=1, Cross=2, Triangle=3; symbol i -> vel.z bits 2i (i < 13), then turn_rate;
                      a password starting with Triangle, Triangle is long (24 symbols), otherwise short (8)
  decoder  sub_1369 : -> v22 (non-zero = invalid), p1 progress, p2 collected bits low, p3 collected bits high
Short passwords carry progress (and keys); passwords with gems are long.

Usage:
  python -I password.py encode <progress> [--gems all|none|N,N,...] [--keys 0|1|2]
  python -I password.py decode <symbols>        e.g. "TTXSCC..." (C=Circle S=Square X=Cross T=Triangle)
  python -I password.py test [count]            random round trips through the game's encoder and decoder
"""
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import goolemu  # noqa: E402
import nsf  # noqa: E402

TITLE_NSF = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extracted", "S1", "S0000019.NSF")
SYM = "CSXT"  # Circle, Square, Cross, Triangle
GEM_BITS_LO = [1, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13, 14, 15, 16, 18, 19, 20, 21, 23, 24, 25, 26, 27, 29]
GEM_BITS_HI = [8, 18]
KEY_BITS_HI = [10, 20]
_CARD = None


def card():
    global _CARD
    if _CARD is None:
        ents = nsf.load_entries(TITLE_NSF)
        _CARD = [it for e, (t, it) in ents.items() if t == 11 and nsf.ename(e) == "CardC"][0]
    return _CARD


def encode(progress, lo, hi):
    em = goolemu.GoolEmu(card(), {46: progress, 20: 0, 63: lo, 72: hi, 99: 0, 110: 0})
    em.call(0x092)
    long_pw = em.vars[18] != 0
    em.spawns = []
    em.call(0xF79 if long_pw else 0xDFF, args=(0, 0))
    syms = [s[2][1] for s in sorted(em.spawns, key=lambda s: s[2][0])]
    return "".join(SYM[s & 3] for s in syms), em.g.get(46)


def decode(text):
    syms = [SYM.index(c) for c in text.upper() if c in SYM]
    em = goolemu.GoolEmu(card(), {99: 0, 110: 0})
    vz = tr = 0
    for i, s in enumerate(syms):
        if i < 13:
            vz |= s << (2 * i)
        else:
            tr |= s << (2 * (i - 13))
    long_pw = len(syms) >= 2 and (vz & 15) == 15
    if len(syms) != (24 if long_pw else 8):
        raise SystemExit("a password has 8 symbols (24 if it starts with TT); got %d" % len(syms))
    em.vars[19], em.vars[20], em.vars[18] = vz, tr, 256 if long_pw else 0
    em.call(0x1369)
    if em.vars[22]:
        return None
    return em.vars[65], em.vars[66] & 0xFFFFFFFF, em.vars[67] & 0xFFFFFFFF


def describe(progress, lo, hi):
    gems = [b for b in GEM_BITS_LO if lo >> b & 1] + ["hi%d" % b for b in GEM_BITS_HI if hi >> b & 1]
    keys = sum(1 for b in KEY_BITS_HI if hi >> b & 1)
    return "progress %d, %d gems, %d keys (bits lo=0x%x hi=0x%x)" % (progress, len(gems), keys, lo, hi)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "test"
    if cmd == "encode":
        progress = int(sys.argv[2])
        opts = dict(zip(sys.argv[3::2], sys.argv[4::2]))
        lo = hi = 0
        g = opts.get("--gems", "none")
        if g == "all":
            lo = sum(1 << b for b in GEM_BITS_LO)
            hi = sum(1 << b for b in GEM_BITS_HI)
        elif g != "none":
            for n in g.split(","):
                n = int(n)
                if n < len(GEM_BITS_LO):
                    lo |= 1 << GEM_BITS_LO[n]
                else:
                    hi |= 1 << GEM_BITS_HI[n - len(GEM_BITS_LO)]
        for k in range(int(opts.get("--keys", "0"))):
            hi |= 1 << KEY_BITS_HI[k]
        pw, p = encode(progress, lo, hi)
        print(pw, "  (", describe(p, lo, hi), ")")
    elif cmd == "decode":
        r = decode(sys.argv[2])
        print("INVALID PASSWORD" if r is None else describe(*r))
    else:
        n = int(sys.argv[2]) if len(sys.argv) > 2 else 200
        rng = random.Random(7)
        bad = 0
        for i in range(n):
            progress = rng.randint(1, 29)
            lo = sum(1 << b for b in GEM_BITS_LO if rng.random() < 0.5) if rng.random() < 0.6 else 0
            hi = (sum(1 << b for b in GEM_BITS_HI if rng.random() < 0.5) if rng.random() < 0.6 else 0) | \
                sum(1 << b for b in KEY_BITS_HI if rng.random() < 0.4)
            pw, p = encode(progress, lo, hi)
            r = decode(pw)
            ok = r is not None and r[0] == p and r[1] == lo and r[2] == hi
            if not ok:
                bad += 1
                if bad <= 5:
                    print("MISMATCH", describe(p, lo, hi), pw, "->", r and describe(*r))
        print("%d round trips, %d mismatches" % (n, bad))


if __name__ == "__main__":
    main()
