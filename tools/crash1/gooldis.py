"""GOOL disassembler for Crash 1, built from the gool_interpret (800201DC) analysis.

Usage: python -I gooldis.py <level.NSF> <GOOL entry name, e.g. ShadC>
"""
import struct
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402

VECS = ["pos", "rot", "scale", "vel", "turn", "vec5", "vec6", "vec7"]
LINKS = ["self", "parent", "sibling", "child", "creator", "player", "collider", "sender"]
# Object variables: obj + 0x60 + 4*i. v0-v63 are engine fields, v64+ are per-type private vars.
# Names come from engine code (see CRASH_RE_NOTES.md, "GOOL object variables"); "?" = tentative.
VARS = {0: "self", 1: "parent", 2: "sibling", 3: "child", 4: "creator", 5: "player",
        6: "collider", 7: "sender",
        8: "pos.x", 9: "pos.y", 10: "pos.z", 11: "rot.x", 12: "rot.y", 13: "rot.z",
        14: "scale.x", 15: "scale.y", 16: "scale.z", 17: "vel.x", 18: "vel.y", 19: "vel.z",
        20: "turn_rate", 21: "heading", 22: "target_rot.x", 23: "vec5.x", 24: "vec5.y", 25: "vec5.z",
        26: "status", 27: "mode", 28: "state_mask", 29: "subtype", 30: "entity_id",
        31: "sp", 32: "pc", 33: "fp", 34: "trans_pc", 35: "event_pc", 36: "pending_pc", 37: "result",
        39: "frame_updated", 40: "frame_state_entered", 41: "lock_timer", 42: "anim", 43: "anim_frame", 44: "entity", 46: "path_len",
        45: "path_pos", 47: "floor_y", 48: "state_flags", 49: "speed", 50: "effect", 51: "effect_frame",
        52: "frame_landed", 53: "landing_vel.y", 54: "sprite_angle?", 55: "last_event", 57: "turn_rate.x",
        59: "sound", 61: "path_max_dist", 62: "light_code"}


def sx(v, bits):
    return v - (1 << bits) if v & (1 << (bits - 1)) else v


def fx(v):
    """Format a fixed-point x.8 value."""
    if v % 256 == 0:
        return str(v // 256)
    return "%.3f" % (v / 256)


class Dis:
    def __init__(self, items):
        self.items = items
        self.code = struct.unpack("<%dI" % (len(items[1]) // 4), items[1])
        self.const = struct.unpack("<%dI" % (len(items[2]) // 4), items[2])

    def var(self, i):
        return VARS.get(i, ("p%d" % (i - 64)) if i >= 64 else "v%d" % i)

    def op(self, o, dest=False):
        if not o & 0x800:
            idx = o & 0x3FF
            src = "ext" if o & 0x400 else "c"
            if src == "c" and idx < len(self.const):
                v = self.const[idx]
                if v & 1 and 0 < v >> 24 < 0xF0 and nsf.ename(v)[-1].isupper():
                    return "c[%d]=%s" % (idx, nsf.ename(v))
                iv = sx(v, 32)
                return "c[%d]=%s" % (idx, iv if -0x1000 < iv < 0x1000 else hex(v))
            return "%s[%d]" % (src, idx)
        if o & 0xE00 == 0x800:
            return "#" + fx(sx(o & 0x1FF, 9) << 8)
        if o & 0xF00 == 0xA00:
            v = sx(o & 0xFF, 8) << 4
            return "#0x%x" % v if v >= 0 else "#-0x%x" % -v
        if o & 0xF80 == 0xB00:
            return "[fp%+d]" % sx(o & 0x7F, 7)
        if o == 0xBE0:
            return "null"
        if o == 0xBF0:
            return "pair"
        if o & 0xE00 == 0xC00:
            return "%s.%s" % (LINKS[(o >> 6) & 7], self.var(o & 0x3F))
        if o & 0xE00 == 0xE00:
            if o & 0xFFF == 0xE1F:
                return "push" if dest else "pop"
            return self.var(o & 0x1FF)
        return "?%03x" % o

    def cond(self, w):
        c = (w >> 20) & 3
        v = (w >> 14) & 0x3F
        vn = "pop" if v == 0x1F else self.var(v)
        return {0: "", 1: " if %s" % vn, 2: " if !%s" % vn, 3: " if ?3"}[c]

    def ins(self, pc, w):
        opc = w >> 24
        A, B = (w >> 12) & 0xFFF, w & 0xFFF
        a, b = self.op(A), self.op(B)
        bin_ops = {0: "add", 1: "sub", 2: "mul", 3: "div", 4: "eq", 5: "andl", 6: "orl", 7: "and",
                   8: "or", 9: "lt", 0xA: "le", 0xB: "gt", 0xC: "ge", 0xD: "mod", 0xE: "xor",
                   0xF: "tst", 0x10: "rand", 0x15: "shift", 0x1B: "speed", 0x1D: "trig",
                   0x1E: "timemod", 0x21: "angf21", 0x22: "approach", 0x25: "angf25", 0x13: "approach"}
        if opc in bin_ops:
            # left operand is B, right operand is A (A is popped first)
            return "%-9s %s, %s" % (bin_ops[opc], b, a)
        if opc in (0x11, 0x12, 0x14, 0x17, 0x19):
            n = {0x11: "mov", 0x12: "notl", 0x14: "lea", 0x17: "not", 0x19: "abs"}[opc]
            return "%-9s %s <- %s" % (n, self.op(B, True), a)
        if opc == 0x16:
            return "%-9s %s, %s" % ("push", b, a)
        if opc == 0x26:
            return "%-9s &%s, &%s" % ("pushaddr", b, a)
        if opc == 0x18:
            d = (w >> 14) & 0x3F
            t = w & 0x3FFF
            return "%-9s %s <- %s" % ("codeaddr", "push" if d == 0x1F else self.var(d),
                                      "null" if t == 0x3FFF else "@%03x" % t)
        if opc == 0x1A:
            return "%-9s %s" % ("pad", pad_desc(w & 0x1FFFFF))
        if opc == 0x1C and (w >> 20) & 0xF in (3, 4):
            sub = (w >> 20) & 0xF
            return "%-9s %s.var[%s]%s" % ("getvar" if sub == 3 else "setvar", LINKS[(w >> 12) & 7], b,
                                          "" if sub == 3 else " <- pop")
        if opc == 0x1C and (w >> 20) & 0xF in (8, 10, 11, 12):
            sub, imm = (w >> 20) & 0xF, sx((w >> 15) & 0x1F, 5)
            if sub == 8:
                return "%-9s %s 0x2 of entity %s" % ("eflag", "set" if imm == 0 else "clear", b)
            if sub == 10:
                n = {0: "clear 0x4", 1: "set 0x4", 2: "clear 0x8", 3: "set 0x8", 4: "clear 0x8 +unrecord",
                     5: "set 0x8 +record", 8: "clear 0x1", 9: "set 0x1"}.get(imm, "nop%d" % imm)
                return "%-9s %s of entity %s" % ("eflag", n, b)
            if sub == 11:
                n = {1: "!0x2", 2: "0x4", 3: "0x8"}.get(imm, "?%d" % imm)
                return "%-9s %s of entity %s" % ("etest", n, b)
            n = {0: "cmd0_80026460", 1: "cmd1_80026650", 2: "move_to_list", 3: "nop(stub)", 4: "set_zone",
                 5: "cmd5_800313B4", 6: "cmd6_800313C4", 7: "zone_reset?", 8: "pitch_to", 9: "set_next_level",
                 10: "cd_seek_level", 11: "cmd11_80026200"}.get(imm, "?%d" % imm)
            return "%-9s %s %s" % ("game", n, b)
        if opc == 0x1C:
            sub, imm, lk = (w >> 20) & 0xF, sx((w >> 15) & 0x1F, 5), LINKS[(w >> 12) & 7]
            n = {0: "loadfield %s[%d]" % (b, imm),
                 1: "dist self -> %s%s" % (lk, " (xz)" if imm & 2 else ""),
                 2: "angle %s -> %s" % (lk, b),
                 5: "angle_diff heading -> %s" % lk,
                 6: "dist %s -> %s%s" % (b, lk, " (xz)" if imm & 2 else ""),
                 7: "find_entity %s" % b,
                 9: "set_zone %s <- zone at %s" % (lk, b),
                 13: "find_nearest cats=%d ev=%s from %s" % (imm & 0x1F, b, lk),
                 14: "inside_box %s of %s" % (b, lk),
                 15: "memcard cmd %d %s" % (imm, b)}.get(sub)
            if n:
                return "%-9s %s" % ("misc", n)
            return "%-9s sub=%d link=%s imm=%d %s" % ("misc", sub, lk, imm, b)
        if opc == 0x1F:
            return "%-9s %s" % ("gload", gname(self, B) or "g[%s]" % b)
        if opc == 0x20:
            return "%-9s %s <- %s" % ("gstore", gname(self, B) or "g[%s]" % b, a)
        if opc == 0x23:
            return "%-9s %s.h[%d]" % ("loadh", LINKS[(w >> 12) & 7], (w >> 15) & 0x3F)
        if opc == 0x24:
            return "%-9s %s.h[%d] <- %s" % ("storeh", LINKS[(w >> 12) & 7], (w >> 15) & 0x3F, b)
        if opc == 0x27:
            return "%-9s %s <- anim[%s]" % ("animaddr", self.op(B, True), a)
        if opc in (0x80, 0x81):
            return "nop"
        if opc in (0x82, 0x88, 0x89):
            kind = (w >> 22) & 3
            name = {0x82: "", 0x88: "ev.acc ", 0x89: "ev.rej "}[opc]
            if kind == 0:
                off = sx(w & 0x3FF, 10)
                pops = (w >> 10) & 0xF
                s = "%sbra @%03x" % (name, pc + 1 + off)
                if pops:
                    s += " (pop %d)" % pops
                if opc != 0x82:
                    return s + " unless" + self.cond(w)[3:]
                return s + self.cond(w)
            if kind == 1:
                return "%sstate %d%s" % (name, w & 0x3FFF, self.cond(w))
            if kind == 2:
                return "%sret%s" % (name, self.cond(w))
            return "%s?kind3%s" % (name, self.cond(w))
        if opc == 0x83:
            return "%-9s frame=%d anim=+0x%x wait=%d dir=%d" % (
                "anim", w & 0x7F, (w >> 5) & 0x7FC, (w >> 16) & 0x3F, (w >> 22) & 3)
        if opc == 0x84:
            return "%-9s frame=%s wait=%d dir=%d" % ("animv", b, (w >> 16) & 0x3F, (w >> 22) & 3)
        if opc == 0x85:
            sub, va, vb = (w >> 18) & 7, VECS[(w >> 12) & 7], VECS[(w >> 15) & 7]
            n = {0: "%s <- path point %s" % (va, b),
                 1: "%s <- screen(%s) scale %s" % (vb, va, b),
                 2: "%s <- velocity(heading, speed %s)" % (va, b),
                 4: "%s <- %s + rot/scale * pop3" % (vb, va),
                 5: "%s <- %s + heading * pop3" % (vb, va),
                 6: "%s <- vertex %s of %s's model" % (va, b, LINKS[(w >> 21) & 7]),
                 7: "%s <- camera_space(%s)" % (vb, va)}.get(sub, "sub=%d %s, %s, %s" % (sub, va, vb, b))
            return "%-9s %s" % ("vec", n)
        if opc == 0x86:
            t = w & 0x3FFF
            return "%-9s %s argc=%d" % ("call", "null" if t == 0x3FFF else "@%03x" % t, (w >> 20) & 0xF)
        if opc in (0x87, 0x8F, 0x90):
            n = {0x87: "send", 0x8F: "bcast", 0x90: "send2"}[opc]
            c = (w >> 12) & 0x3F
            cs = "" if c == 0 else " if " + ("pop" if c == 0x1F else self.var(c))
            tgt = "x=%d" % ((w >> 21) & 7) if opc == 0x8F else LINKS[(w >> 21) & 7]
            return "%-9s %s ev=%s argc=%d%s" % (n, tgt, b, (w >> 18) & 7, cs)
        if opc in (0x8A, 0x91):
            cnt = w & 0x3F
            return "%-9s type=0x%x sub=%d count=%s argc=%d" % (
                "spawn" if opc == 0x8A else "spawn.r", (w >> 12) & 0xFF, (w >> 6) & 0x3F,
                cnt if cnt else "pop", (w >> 20) & 0xF)
        if opc == 0x8B:
            return "%-9s %s, %s" % ("entry", a, b)
        if opc == 0x8C:
            return "%-9s %s vol %s" % ("sound", b, a)
        if opc == 0x8D:
            what = {0: "volume", 1: "pitch", 2: "pos(world)", 3: "pos", 4: "byteC", 5: "word8", 6: "fade_time",
                    7: "flag10", 8: "set200", 9: "clr200", 10: "flag800", 11: "flag400", 12: "byteD",
                    15: "all"}.get((w >> 20) & 0xF, "?")
            v = (w >> 12) & 0x3F
            return "%-9s voice=%s %s <- %s" % ("sndctl", "last" if v == 0 else self.var(v), what, b)
        if opc == 0x8E:
            sub, va, vb = (w >> 18) & 7, VECS[(w >> 12) & 7], VECS[(w >> 15) & 7]
            n = {0: "line test from %s" % va, 1: "ground follow", 2: "floor probe", 3: "floor probe + light parent",
                 4: "floor probe (alt)", 5: "floor probe (alt) + light parent",
                 6: "relight from entity"}.get(sub, "sub=%d" % sub)
            return "%-9s %s -> %s, out %s" % ("collide", n, vb, b)
        return "??? op=0x%02x" % opc


# GOOL globals g[n] = *(0x8006188C + 4n); see CRASH_RE_NOTES.md "GOOL globals". "?" = tentative.
GLOBALS = {0: "levelId", 1: "screenRequest", 2: "cameraShake", 3: "focusObject", 4: "updateMaskNext", 5: "checkpointCount?",
           6: "hudFruit", 7: "hudLives", 9: "updateMask", 10: "altCameraArg", 12: "pauseObject", 13: "hudFruitPos?",
           14: "hudTokens", 15: "cameraYaw", 16: "akuAku", 17: "gameMode", 18: "menuScreen?", 20: "levelProgressIndex",
           24: "lives", 25: "savedMask", 26: "savedFruit", 27: "savedP6", 28: "savedP8", 29: "savedP7",
           30: "zoneFlags", 31: "startLives", 33: "monoSound", 34: "soundVolume", 35: "musicVolume", 58: "completionPercent",
           97: "gemCount", 98: "keyCount", 36: "cameraFocus", 49: "focusVertex", 50: "windowColour?", 51: "windowA?", 52: "windowB?",
           53: "windowC?", 54: "darkLightSource", 56: "focusZoomSpeed", 57: "focusTurnSpeed", 76: "hudObject?", 37: "camera.x", 38: "camera.y", 39: "camera.z",
           40: "camera.rx", 41: "camera.ry", 42: "camera.rz", 43: "frameTicks", 46: "progressReached",
           62: "boxesBroken", 63: "collectBitsLo", 65: "levelDoneFrame", 68: "debugCheats", 69: "checkpointEntity",
           72: "collectBitsHi", 102: "checkpoint.x", 103: "checkpoint.y", 104: "checkpoint.z", 105: "demoMode",
           106: "screenFade", 107: "screenFadeSpeed"}


def gname(dis, o):
    """Name of the global selected by operand o (an immediate or constant index), else None."""
    if o & 0xE00 == 0x800:
        i = sx(o & 0x1FF, 9)
    elif not o & 0xC00 and (o & 0x3FF) < len(dis.const):
        i = sx(dis.const[o & 0x3FF], 32) >> 8
    else:
        return None
    return "g.%s" % GLOBALS.get(i, "%d" % i)


BUTTONS = ["L2", "R2", "L1", "R1", "Tri", "Circle", "X", "Square", "Select", "L3", "R3", "Start"]


def pad_desc(v):
    """Describe a gool_test_controller (opcode 0x1A) argument."""
    mask = v & 0xFFF
    sel = (v >> 12) & 3
    dmode = (v >> 14) & 3
    dirn = (v >> 16) & 0xF
    names = "+".join(b for i, b in enumerate(BUTTONS) if mask & (1 << i)) or "-"
    word = {0: "", 1: "pressed ", 2: "held ", 3: "pressed* "}[sel]
    s = "%s%s" % (word, names) if sel else ""
    if dmode:
        s += "%sdir%d(mode%d)" % (" & " if s else "", dirn, dmode)
    if not s:
        s = "always"
    if v & 0x100000:
        s = "!(" + s + ")"
    return s


def main():
    ents = nsf.load_entries(sys.argv[1])
    eid = [e for e in ents if nsf.ename(e) == sys.argv[2]][0]
    t, items = ents[eid]
    d = Dis(items)
    hdr = struct.unpack("<6I", items[0])
    print("; %s  header %s" % (sys.argv[2], [hex(x) for x in hdr]))
    nev = hdr[4]
    smap = struct.unpack("<%dH" % (len(items[3]) // 2), items[3])
    evs = {}
    labels = {}
    for i, sv in enumerate(smap[:nev]):
        if sv == 0xFF:
            continue
        if sv & 0x8000:
            evs[i] = "sub@%03x" % (sv & 0x7FFF)
            labels.setdefault(sv & 0x7FFF, []).append("event%d.handler" % i)
        else:
            evs[i] = "state %d" % sv
    print("; events -> ", evs)
    print("; subtypes -> state:", {i: s for i, s in enumerate(smap[nev:]) if s != 0xFF})
    for i in range(len(items[4]) // 16):
        f, w2, ext, ea, eb, ec = struct.unpack_from("<IIHHHH", items[4], i * 16)
        print("; state %d: flags=%x w=%x ext=%d +A=%s +C(trans)=%s +E(code)=%s" % (
            i, f, w2, ext, *["--" if x == 0x3FFF else "@%03x" % x for x in (ea, eb, ec)]))
        if ext == 0:
            for x, n in ((ea, "ev"), (eb, "trans"), (ec, "code")):
                if x != 0x3FFF:
                    labels.setdefault(x, []).append("s%d.%s" % (i, n))
    for pc, w in enumerate(d.code):
        if w >> 24 == 0x86 and w & 0x3FFF != 0x3FFF:
            labels.setdefault(w & 0x3FFF, []).append("sub_%03x" % (w & 0x3FFF))
    for k in labels:
        labels[k] = sorted(set(labels[k]), key=labels[k].index)
    print()
    for pc, w in enumerate(d.code):
        if pc in labels:
            print("%s:" % ", ".join(labels[pc]))
        print("  %03x  %08x  %s" % (pc, w, d.ins(pc, w)))


if __name__ == "__main__":
    main()
