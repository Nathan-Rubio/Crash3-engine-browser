"""Crash 1 NSD/NSF reader (walks the whole NSF, decompressing 0x1235 chunks).

Usage: python -I nsf.py <level.NSF>          list entries
"""
import struct
import sys

CHARSET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_!"
TYPES = {1: "SVTX", 2: "TGEO", 3: "WGEO", 4: "SLST", 5: "TPAG", 6: "LDAT", 7: "ZDAT", 8: "CPAT",
         9: "BINF", 10: "OPAT", 11: "GOOL", 12: "ADIO", 13: "MIDI", 14: "INST", 15: "IMAG",
         16: "LINK", 17: "MDAT", 18: "IPAL", 19: "PBAK", 20: "CVTX"}
NULL_EID = 0x6396347F


def ename(eid):
    if eid == NULL_EID:
        return "NONE!"
    return "".join(CHARSET[(eid >> s) & 0x3F] for s in (25, 19, 13, 7, 1))


def decompress_chunk(d, o):
    """Decompress a Crash 1 chunk (magic 0x1235) at offset o. Returns (64 KB chunk, bytes consumed).

    Header: u16 0x1235, u16 0, u32 length (bytes produced by the LZ stage), u32 skip.
    LZ stream: prefix byte p; p & 0x80 -> back-reference (next byte s: span = s & 7 (7 -> 64, else +3),
    distance = (s >> 3) | ((p & 0x7F) << 5)); otherwise copy p literal bytes. Then skip `skip` bytes and copy the
    remaining 64 KB - length bytes raw.
    """
    magic, _, length, skip = struct.unpack_from("<HHII", d, o)
    if magic != 0x1235:
        raise ValueError("not a compressed chunk at 0x%x" % o)
    res = bytearray(0x10000)
    pos, i = 0, o + 12
    while pos < length:
        p = d[i]
        i += 1
        if p & 0x80:
            s = d[i]
            i += 1
            span = s & 7
            span = 64 if span == 7 else span + 3
            seek = (s >> 3) | ((p & 0x7F) << 5)
            for k in range(span):
                res[pos + k] = res[pos - seek + k]
            pos += span
        else:
            res[pos:pos + p] = d[i:i + p]
            i += p
            pos += p
    i += skip
    rest = 0x10000 - length
    res[length:] = d[i:i + rest]
    return bytes(res), i + rest - o


def iter_chunks(nsf_path):
    """Yield every 64 KB chunk in file order, decompressing 0x1235 chunks. Unknown data skips to the next sector."""
    d = open(nsf_path, "rb").read()
    o = 0
    while o + 4 <= len(d):
        magic = struct.unpack_from("<H", d, o)[0]
        if magic == 0x1235:
            c, used = decompress_chunk(d, o)
            yield c
            o += used
        elif magic == 0x1234:
            yield d[o:o + 0x10000]
            o += 0x10000
        else:
            o = (o + 0x800) & ~0x7FF


def load_entries(nsf_path):
    """Return {eid: (type, [item bytes...])} for every entry in normal (type 0) chunks of the whole file."""
    entries = {}
    for c in iter_chunks(nsf_path):
        magic, ctype = struct.unpack_from("<HH", c, 0)
        if magic != 0x1234 or ctype != 0:
            continue
        count = struct.unpack_from("<I", c, 8)[0]
        offs = struct.unpack_from("<%dI" % (count + 1), c, 16)
        for i in range(count):
            e = c[offs[i]: offs[i + 1]]
            if len(e) < 16:
                continue
            emagic, eid, etype, nitems = struct.unpack_from("<IIII", e, 0)
            if emagic != 0x0100FFFF or eid in entries:
                continue
            ioffs = struct.unpack_from("<%dI" % (nitems + 1), e, 16)
            items = [e[ioffs[j]: ioffs[j + 1]] for j in range(nitems)]
            entries[eid] = (etype, items)
    return entries


def load_gool_map(nsd_path):
    n = open(nsd_path, "rb").read()
    ec = struct.unpack_from("<I", n, 0x404)[0]
    hdr = 0x520 + ec * 8
    return list(struct.unpack_from("<64I", n, hdr + 0x14))


if __name__ == "__main__":
    ents = load_entries(sys.argv[1])
    for eid, (t, items) in sorted(ents.items(), key=lambda x: (x[1][0], x[0])):
        if t == 11:
            print(ename(eid), hex(eid), TYPES.get(t, t), [len(i) for i in items])
