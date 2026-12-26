"""Whole-game survey: checks GOOL opcodes, zones, camera paths and collision across every level.

Usage: python -I survey.py [extracted dir]   (default ../extracted). Writes a report to stdout.
"""
import collections
import glob
import hashlib
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402
import zones  # noqa: E402

KNOWN_OPS = set(range(0x28)) | set(range(0x80, 0x92))


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extracted")
    gool_seen = {}
    ops = collections.Counter()
    bad_ops = collections.Counter()
    ext_targets = collections.Counter()
    cam_modes = collections.Counter()
    cls = collections.Counter()
    codes = collections.Counter()
    code_levels = collections.defaultdict(set)
    cls3_levels = collections.Counter()
    tree_bad = 0
    nzones = 0
    kinds = collections.Counter()
    for f in sorted(glob.glob(os.path.join(root, "S*", "*.NSF"))):
        lv = int(os.path.basename(f)[1:-4], 16)
        ents = nsf.load_entries(f)
        for eid, (t, items) in ents.items():
            if t == 11:
                key = (eid, hashlib.md5(b"".join(items)).hexdigest())
                if key in gool_seen:
                    continue
                gool_seen[key] = lv
                for w in struct.unpack("<%dI" % (len(items[1]) // 4), items[1]):
                    ops[w >> 24] += 1
                    if w >> 24 not in KNOWN_OPS:
                        bad_ops[(nsf.ename(eid), hex(w >> 24))] += 1
                if len(items) >= 5:
                    consts = struct.unpack("<%dI" % (len(items[2]) // 4), items[2])
                    for i in range(len(items[4]) // 16):
                        x = struct.unpack_from("<H", items[4], i * 16 + 8)[0]
                        if x:
                            v = consts[x] if x < len(consts) else None
                            ext_targets[nsf.ename(v) if v is not None and v & 1 else repr(v)] += 1
            elif t == 7:
                nzones += 1
                h = items[0]
                nhdr, npath, nent = (struct.unpack_from("<I", h, o)[0] for o in (0x204, 0x208, 0x20C))
                for p in range(npath):
                    if nhdr + p < len(items) and len(items[nhdr + p]) >= 0x22:
                        cam_modes[struct.unpack_from("<H", items[nhdr + p], 0x20)[0]] += 1
                for e in range(nent):
                    k = nhdr + npath + e
                    if k < len(items) and len(items[k]) > 0x13:
                        kinds[items[k][6]] += 1
                leaves, _, _ = zones.collision_leaves(items[1])
                for v, n in leaves.items():
                    c, code = (v & 0xE) >> 1, (v & 0x3F0) >> 4
                    cls[c] += n
                    codes[code] += n
                    if code:
                        code_levels[code].add(lv)
                    if c == 3:
                        cls3_levels[lv] += n
    print("distinct GOOL entries: %d, instructions: %d" % (len(gool_seen), sum(ops.values())))
    print("unknown opcodes:", dict(bad_ops) or "none")
    print("known opcodes never used:", [hex(o) for o in sorted(KNOWN_OPS) if not ops[o]])
    print("state ext targets:", dict(ext_targets))
    print("zones: %d, camera path modes: %s, entity kinds: %s" % (nzones, dict(sorted(cam_modes.items())), dict(kinds)))
    print("collision cells per class:", dict(sorted(cls.items())))
    print("cells per trigger code:", dict(sorted(codes.items())))
    print("levels per code:", {c: sorted(hex(x) for x in v) for c, v in sorted(code_levels.items())})
    print("class 3 (pit/water) cells per level:", {hex(k): v for k, v in sorted(cls3_levels.items())})


if __name__ == "__main__":
    main()
