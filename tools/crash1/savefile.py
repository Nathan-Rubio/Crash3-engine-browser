"""Crash Bandicoot (NTSC-U, SCUS-94900) memory card save reader/editor.

Format worked out from the executable (see CRASH_RE_NOTES.md, "Save format"):
  save file = 1 card block, written as 128-byte frames:
    frame 0     PS1 title frame: "SC", 0x13 (3-frame icon), 1 block, title "Crash (NN%)" (Shift-JIS), palette at +0x60
    frames 1-3  icon bitmaps (16x16, 4 bpp)
    frames 4-8  five identical copies of the 0x80-byte save record (the game loads the first one with a valid checksum)
  file name: "BASCUS-94900" + 2-digit slot + 6-digit random number.
  record (32 little-endian words):
    [0] summary: progress | gems << 5 | keys << 10   [1] progress reached (level progress index)
    [2] starting lives (x.8, 0x400 = 4)              [3] unknown (0)
    [4] mono (0 = stereo)   [5] sound volume (0-255)  [6] music volume (0-255)
    [7] collected bits low  [8] collected bits high   [9..30] 0
    [31] checksum: s = 0x12345678; for each of the 128 bytes (with [31] = 0): s = rotl32(s + byte, 3)

Usage:
  python -I savefile.py info <card image>                 list Crash saves and decode them
  python -I savefile.py edit <card image> <out image> [--progress N] [--gems all|none] [--keys all|none]
                         [--lives N] [--sound V] [--music V] [--mono 0|1] [--slot K]
  python -I savefile.py selftest
A card image is a raw 128 KB PS1 memory card dump (.mcr / .mcd / .srm / .mc).
"""
import struct
import sys

FRAME = 0x80
BLOCK = 0x2000
GEM_BITS_LO = [1, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13, 14, 15, 16, 18, 19, 20, 21, 23, 24, 25, 26, 27, 29]
GEM_BITS_HI = [8, 18]
KEY_BITS_HI = [10, 20]
RECORD_FRAMES = range(4, 9)


def checksum(rec):
    s = 0x12345678
    for b in rec:
        t = (s + b) & 0xFFFFFFFF
        s = ((t << 3) | (t >> 29)) & 0xFFFFFFFF
    return s


def record_valid(rec):
    w = list(struct.unpack("<32I", rec))
    stored = w[31]
    w[31] = 0
    return checksum(struct.pack("<32I", *w)) == stored


def count_bits(v, bits):
    return sum(1 for b in bits if v >> b & 1)


def decode(rec):
    w = struct.unpack("<32I", rec)
    gems = count_bits(w[7], GEM_BITS_LO) + count_bits(w[8], GEM_BITS_HI)
    keys = count_bits(w[8], KEY_BITS_HI)
    return {
        "summary": w[0], "progress": w[1], "lives": w[2] / 256, "word3": w[3], "mono": w[4],
        "sound": w[5], "music": w[6], "collect_lo": w[7], "collect_hi": w[8], "gems": gems, "keys": keys,
        "percent": percent(w[1], gems, keys), "checksum_ok": record_valid(rec),
    }


def percent(progress, gems, keys):
    """Completion percentage as the game computes it for the save title (GamOC sub_15c)."""
    return ((progress - 1) * 2 + gems + 3 * keys) * 100 // 88


def encode(progress, lives_x8, word3, mono, sound, music, lo, hi):
    gems = count_bits(lo, GEM_BITS_LO) + count_bits(hi, GEM_BITS_HI)
    keys = count_bits(hi, KEY_BITS_HI)
    w = [0] * 32
    w[0] = (progress & 0x1F) | (gems << 5) | (keys << 10)
    w[1:9] = [progress, lives_x8, word3, mono, sound, music, lo, hi]
    w[31] = checksum(struct.pack("<32I", *w))
    return struct.pack("<32I", *w)


def find_saves(card):
    """Yield (directory slot, file name, data block offset) for Crash saves in a 128 KB card image."""
    if card[:2] != b"MC":
        raise ValueError("not a PS1 memory card image (no 'MC' header)")
    for slot in range(1, 16):
        d = card[slot * FRAME:(slot + 1) * FRAME]
        name = d[0x0A:0x1E].split(b"\0")[0].decode("ascii", "replace")
        if d[0] == 0x51 and name.startswith("BASCUS-94900"):
            yield slot, name, slot * BLOCK


def best_record(block):
    for f in RECORD_FRAMES:
        rec = block[f * FRAME:(f + 1) * FRAME]
        if record_valid(rec):
            return f, rec
    return None, block[4 * FRAME:5 * FRAME]


def cmd_info(path):
    card = open(path, "rb").read()
    found = False
    for slot, name, off in find_saves(card):
        found = True
        block = card[off:off + BLOCK]
        f, rec = best_record(block)
        info = decode(rec)
        valid = [record_valid(block[k * FRAME:(k + 1) * FRAME]) for k in RECORD_FRAMES]
        print("slot %d  %s" % (slot, name))
        print("  copies valid: %s (using frame %s)" % (valid, f))
        for k, v in info.items():
            print("  %-12s %s" % (k, hex(v) if k.startswith("collect") or k == "summary" else v))
    if not found:
        print("no Crash Bandicoot saves found")


def cmd_edit(path, out, args):
    card = bytearray(open(path, "rb").read())
    opts = dict(zip(args[::2], args[1::2]))
    saves = list(find_saves(card))
    if not saves:
        sys.exit("no Crash Bandicoot saves found")
    want = int(opts.get("--slot", saves[0][0]))
    slot, name, off = [s for s in saves if s[0] == want][0]
    _, rec = best_record(card[off:off + BLOCK])
    w = list(struct.unpack("<32I", rec))
    progress, lives, word3, mono, sound, music, lo, hi = w[1:9]
    if "--progress" in opts:
        progress = int(opts["--progress"], 0)
    if "--lives" in opts:
        lives = int(float(opts["--lives"]) * 256)
    if "--sound" in opts:
        sound = int(opts["--sound"], 0)
    if "--music" in opts:
        music = int(opts["--music"], 0)
    if "--mono" in opts:
        mono = int(opts["--mono"], 0)
    gem_lo = sum(1 << b for b in GEM_BITS_LO)
    gem_hi = sum(1 << b for b in GEM_BITS_HI)
    key_hi = sum(1 << b for b in KEY_BITS_HI)
    if opts.get("--gems") == "all":
        lo, hi = lo | gem_lo, hi | gem_hi
    elif opts.get("--gems") == "none":
        lo, hi = lo & ~gem_lo, hi & ~gem_hi
    if opts.get("--keys") == "all":
        hi |= key_hi
    elif opts.get("--keys") == "none":
        hi &= ~key_hi
    new = encode(progress, lives, word3, mono, sound, music, lo & 0xFFFFFFFF, hi & 0xFFFFFFFF)
    for f in RECORD_FRAMES:
        card[off + f * FRAME:off + (f + 1) * FRAME] = new
    open(out, "wb").write(card)
    print("wrote %s: slot %d %s -> %s" % (out, slot, name, decode(new)))
    print("note: the title frame still shows the old percentage until the game saves again")


def selftest():
    rec = encode(29, 0x400, 0, 0, 0xFF, 0xFF, sum(1 << b for b in GEM_BITS_LO),
                 sum(1 << b for b in GEM_BITS_HI + KEY_BITS_HI))
    info = decode(rec)
    assert info["checksum_ok"] and info["gems"] == 26 and info["keys"] == 2 and info["percent"] == 100, info
    bad = bytearray(rec)
    bad[5] ^= 1
    assert not record_valid(bytes(bad))
    # checksum of an all-zero buffer, by hand: 128 rotations of 0x12345678 by 3 = rotation by 384 = 0 mod 32
    assert checksum(bytes(128)) == 0x12345678
    print("selftest ok:", info)


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ("info", "edit", "selftest"):
        sys.exit(__doc__)
    if sys.argv[1] == "info":
        cmd_info(sys.argv[2])
    elif sys.argv[1] == "edit":
        cmd_edit(sys.argv[2], sys.argv[3], sys.argv[4:])
    else:
        selftest()
