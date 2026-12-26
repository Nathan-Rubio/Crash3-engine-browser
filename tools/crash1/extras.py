"""Crash 1 smaller formats: NSD loading screens, PBAK demo recordings, LDAT, level names.

Usage:
  python -I extras.py loading <out dir>          every NSD's loading banner -> PNG
  python -I extras.py demos                      list every PBAK demo (level, frames, start state)
  python -I extras.py demo <level.NSF> [n]       dump a demo's first n pad records
  python -I extras.py names                      level ID -> name table (read from the loading banners by hand)

Formats (see CRASH_RE_NOTES.md "Loading screens, demos, LDAT"):
  NSD loading image (loading_screen_draw 800322CC): NSD +0x40C flag, +0x410 width, +0x414 height; at
      NSD + 0x730 + entry_count * 8 (right after the level header): 256-colour palette (512 bytes), then width x height
      8-bit pixels. Drawn while the level loads; nsf_open then trims the NSD buffer to drop it.
  PBAK (type 19, one item; EID = 0x3258004B | level << 7, e.g. pb0aB):
      +0x00 record count   +0x04 RNG seed   +0x08 level ID   +0x0C game timer at start
      +0x10 checkpoint struct (0x13F words, see checkpoint_restore)
      +0x50C -> frame +0x7C   +0x510..+0x527 -> player object +0x08..+0x1F   +0x528 -> previous frame +0x84
      +0x52C records, 8 bytes: u32 recorded frame stamp (ignored on playback), u32 pad-1 buttons
      demo_playback_start (8002E8CC) sets g_demoMode = 2; pad_update (800167A4) feeds one record per frame;
      any of the buttons 0x9F0 or the end of the records stops it (event 14 to the demo controller object).
  LDAT (type 6, only level 4): an old-style level header stored as an entry ([0]=1, [1]=level, GOOL map at +0x14).
"""
import glob
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402
import textures  # noqa: E402
import wgeo  # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extracted")
LEVEL_NAMES = {
    0x03: "Cortex Power", 0x05: "Generator Room", 0x06: "Heavy Machinery", 0x07: "Toxic Waste", 0x08: "Pinstripe",
    0x09: "N. Sanity Beach", 0x0A: "Papu Papu", 0x0C: "Jungle Rollers", 0x0E: "Boulders", 0x0F: "Upstream",
    0x11: "Hog Wild", 0x12: "The Great Gate", 0x13: "Boulder Dash", 0x14: "Road to Nowhere", 0x15: "Rolling Stones",
    0x16: "The High Road", 0x17: "Ripper Roo", 0x18: "Up the Creek", 0x19: "Map (and title)",
    0x1A: "Native Fortress", 0x1B: "Nitrus Brio", 0x1C: "Temple Ruins", 0x1D: "Jaws of Darkness", 0x1E: "Whole Hog",
    0x1F: "Dr. Neo Cortex", 0x20: "The Lost City", 0x21: "Koala Kong", 0x22: "Stormy Ascent", 0x23: "Sunset Vista",
    0x24: "Bonus Round", 0x25: "Bonus Round", 0x28: "Lights Out", 0x29: "The Lab", 0x2A: "Fumbling in the Dark",
    0x2C: "The Great Hall", 0x2E: "Slippery Climb", 0x33: "Bonus Round", 0x34: "Bonus Round",
    0x37: "Castle Machinery"}


def loading_image(nsd):
    ec = struct.unpack_from("<I", nsd, 0x404)[0]
    flag, w, h = struct.unpack_from("<III", nsd, 0x40C)
    img = 0x730 + ec * 8
    if not (flag and w and h) or img + 0x200 + w * h > len(nsd):
        return None
    pal = [textures.bgr555(struct.unpack_from("<H", nsd, img + 2 * i)[0]) for i in range(256)]
    rgb = bytearray()
    for b in nsd[img + 0x200:img + 0x200 + w * h]:
        rgb += bytes(pal[b])
    return w, h, rgb


def demo(items):
    b = items[0]
    n, seed, level, timer = struct.unpack_from("<4I", b, 0)
    recs = [struct.unpack_from("<II", b, 0x52C + 8 * i) for i in range(n)]
    return {"frames": n, "seed": seed, "level": level, "timer": timer,
            "player": struct.unpack_from("<6i", b, 0x510), "records": recs}


def main():
    cmd = sys.argv[1]
    if cmd == "loading":
        out = sys.argv[2]
        os.makedirs(out, exist_ok=True)
        for p in sorted(glob.glob(os.path.join(ROOT, "S*", "*.NSD"))):
            r = loading_image(open(p, "rb").read())
            if r:
                wgeo.write_png(os.path.join(out, os.path.basename(p)[:-4] + ".png"), *r)
                print("wrote", os.path.basename(p)[:-4], "%dx%d" % r[:2])
    elif cmd == "demos":
        for p in sorted(glob.glob(os.path.join(ROOT, "S*", "*.NSF"))):
            for e, (t, it) in nsf.load_entries(p).items():
                if t == 19:
                    d = demo(it)
                    print("%s level %02X %-16s %4d frames (%.1f s), seed %d" % (
                        nsf.ename(e), d["level"], LEVEL_NAMES.get(d["level"], "?"), d["frames"],
                        d["frames"] / 30, d["seed"]))
    elif cmd == "demo":
        n = int(sys.argv[3]) if len(sys.argv) > 3 else 40
        for e, (t, it) in nsf.load_entries(sys.argv[2]).items():
            if t == 19:
                d = demo(it)
                print(nsf.ename(e), {k: v for k, v in d.items() if k != "records"})
                for i, (stamp, pad) in enumerate(d["records"][:n]):
                    print("%4d  stamp %6d  pad %04x" % (i, stamp, pad))
    elif cmd == "names":
        for k, v in sorted(LEVEL_NAMES.items()):
            print("%02X  %s" % (k, v))


if __name__ == "__main__":
    main()
