"""Per-state summary of a GOOL script: what each state/subroutine animates, plays, sends, spawns and jumps to.

Usage:
  python -I goolsum.py <level.NSF> <entry>           summary of one GOOL entry
  python -I goolsum.py <level.NSF> <entry> --full    also the full disassembly after the summary

Blocks are the disassembler's labels (states' ev/trans/code entry points, subroutines, event handlers). For each block
the instructions up to the next label are grouped by kind: anim, sound, send (events, with names), spawn (with the
spawned type's GOOL entry name from the level's GOOL map), -> (state changes / branches to states), gstore/gload,
call. Event names follow CRASH_RE_NOTES.md "Event IDs" (tentative ones end in ?).
"""
import collections
import os
import re
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gooldis  # noqa: E402
import nsf  # noqa: E402

EVENTS = {0: "landed_on", 1: "child_done1?", 2: "pickup", 3: "hurt", 4: "spin_hit", 6: "mask", 8: "child_done",
          9: "fall_death", 10: "rammed", 12: "instant_death", 14: "death14", 15: "reset", 16: "enemy_killed",
          17: "pickup_ack", 19: "preload", 21: "bounce", 22: "warp", 24: "kill", 25: "enemy_death",
          27: "ev27?", 28: "ev28?", 29: "chain_hit", 30: "crushed", 32: "scripted_walk", 34: "stop", 35: "death35",
          36: "pickup36", 37: "enemy_touch", 39: "mask39", 40: "mask40", 42: "fruit_pickup", 44: "death44"}
KINDS = ("anim", "animv", "sound", "send", "send2", "bcast", "spawn", "spawn.r", "->", "gstore", "gload", "call",
         "game")


def type_names(nsf_path, ents):
    nsd = nsf_path[:-4] + ".NSD"
    names = {}
    try:
        for i, eid in enumerate(nsf.load_gool_map(nsd)):
            if eid != nsf.NULL_EID:
                names[i] = nsf.ename(eid)
    except OSError:
        pass
    for e, (t, it) in ents.items():
        if t == 11:
            names.setdefault(struct.unpack_from("<I", it[0], 0)[0], nsf.ename(e))
    return names


def blocks(items):
    hdr = struct.unpack("<6I", items[0])
    nev = hdr[4]
    smap = struct.unpack("<%dH" % (len(items[3]) // 2), items[3])
    labels = collections.defaultdict(list)
    for i, sv in enumerate(smap[:nev]):
        if sv != 0xFF and sv & 0x8000:
            labels[sv & 0x7FFF].append("event%d.handler" % i)
    states = []
    for i in range(len(items[4]) // 16):
        f, w2, ext, ea, eb, ec = struct.unpack_from("<IIHHHH", items[4], i * 16)
        states.append((f, w2, ext, ea, eb, ec))
        if ext == 0:
            for x, n in ((ea, "ev"), (eb, "trans"), (ec, "code")):
                if x != 0x3FFF:
                    labels[x].append("s%d.%s" % (i, n))
    code = struct.unpack("<%dI" % (len(items[1]) // 4), items[1])
    for w in code:
        if w >> 24 == 0x86 and w & 0x3FFF != 0x3FFF:
            labels[w & 0x3FFF].append("sub_%03x" % (w & 0x3FFF))
    return hdr, smap, states, code, {k: list(dict.fromkeys(v)) for k, v in labels.items()}


def ev_name(text):
    m = re.search(r"#(-?\d+)", text)
    if not m:
        return text
    n = int(m.group(1))
    return text.replace("#%d" % n, "#%d(%s)" % (n, EVENTS.get(n, "?")), 1)


def summarize(nsf_path, name, full=False):
    ents = nsf.load_entries(nsf_path)
    eid = [e for e in ents if nsf.ename(e) == name and ents[e][0] == 11][0]
    items = ents[eid][1]
    tnames = type_names(nsf_path, ents)
    d = gooldis.Dis(items)
    hdr, smap, states, code, labels = blocks(items)
    nev = hdr[4]
    out = ["; %s  type %d (%s)  category %#x  %d instructions, %d states" % (
        name, hdr[0], tnames.get(hdr[0], "?"), hdr[1], len(code), len(states))]
    evmap = {}
    for i, sv in enumerate(smap[:nev]):
        if sv != 0xFF:
            evmap["%d(%s)" % (i, EVENTS.get(i, "?"))] = "sub@%03x" % (sv & 0x7FFF) if sv & 0x8000 else "state %d" % sv
    out.append("; events -> " + ", ".join("%s: %s" % kv for kv in evmap.items()))
    out.append("; subtypes -> state: %s" % {i: s for i, s in enumerate(smap[nev:]) if s != 0xFF})
    for i, (f, w2, ext, ea, eb, ec) in enumerate(states):
        out.append("; state %2d: flags=%06x mask=%x%s ev=%s trans=%s code=%s" % (
            i, f, w2, " ext=%d" % ext if ext else "",
            *["--" if x == 0x3FFF else "@%03x" % x for x in (ea, eb, ec)]))
    starts = sorted(labels)
    if not starts or starts[0] != 0:
        starts = [0] + starts
        labels.setdefault(0, ["entry"])
    for bi, s in enumerate(starts):
        e = starts[bi + 1] if bi + 1 < len(starts) else len(code)
        groups = collections.OrderedDict()
        for pc in range(s, e):
            txt = d.ins(pc, code[pc])
            mn = txt.split()[0] if txt.split() else ""
            if mn not in KINDS:
                continue
            rest = txt[len(mn):].strip()
            if mn in ("send", "send2", "bcast"):
                rest = ev_name(rest)
            if mn in ("spawn", "spawn.r"):
                m = re.search(r"type=0x([0-9a-f]+)", rest)
                if m:
                    rest += " [%s]" % tnames.get(int(m.group(1), 16), "?")
            g = groups.setdefault(mn, [])
            if rest not in g:
                g.append(rest)
        out.append("== %s (%d ins)" % (", ".join(labels[s]), e - s))
        for mn, vals in groups.items():
            shown = vals[:10]
            out.append("   %-7s %s%s" % (mn, " | ".join(shown), " ..." if len(vals) > 10 else ""))
    if full:
        out.append("")
        for pc, w in enumerate(code):
            if pc in labels:
                out.append("%s:" % ", ".join(labels[pc]))
            out.append("  %03x  %08x  %s" % (pc, w, d.ins(pc, w)))
    return "\n".join(out)


if __name__ == "__main__":
    print(summarize(sys.argv[1], sys.argv[2], "--full" in sys.argv))
