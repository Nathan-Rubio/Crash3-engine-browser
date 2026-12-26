"""Minimal GOOL bytecode emulator: runs one object's subroutines with fake globals.

Implements the parts of gool_interpret (800201DC) needed for pure logic: operands, opcodes 0x00-0x27 (except the
math/collision helpers), 0x82 branch/return, 0x86 call, 0x8A/0x91 spawn (recorded, not executed). Other 0x8x opcodes
are skipped. Used by password.py to run CardC's own password encoder/decoder.
"""
import os
import random
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gooldis  # noqa: E402

M32 = 0xFFFFFFFF


def s32(v):
    v &= M32
    return v - 0x100000000 if v & 0x80000000 else v


class StateChange(Exception):
    pass


class GoolEmu:
    def __init__(self, items, globals_=None):
        self.code = struct.unpack("<%dI" % (len(items[1]) // 4), items[1])
        self.const = struct.unpack("<%dI" % (len(items[2]) // 4), items[2])
        self.vars = [0] * 512          # object variables v0..; v64+ = private
        self.stack = [0] * 512
        self.sp = 0
        self.fp = 0
        self.g = dict(globals_ or {})
        self.spawns = []
        self.steps = 0
        self.rng = random.Random(1)

    # ---- operands -------------------------------------------------------------------------------------
    def _loc(self, o, push=False):
        """Return ('v'|'s'|'g'|'k', index) or ('i', value) for a 12-bit operand."""
        if not o & 0x800:
            return ("i", s32(self.const[o & 0x3FF]))
        if o & 0xE00 == 0x800:
            return ("i", gooldis.sx(o & 0x1FF, 9) << 8)
        if o & 0xF00 == 0xA00:
            return ("i", gooldis.sx(o & 0xFF, 8) << 4)
        if o & 0xF80 == 0xB00:
            return ("s", self.fp + gooldis.sx(o & 0x7F, 7))
        if o == 0xBE0:
            return ("n", None)
        if o & 0xE00 == 0xC00:
            if (o >> 6) & 7 == 0:          # self.field
                return ("v", o & 0x3F)
            return ("i", 0)                # other objects don't exist here
        if o & 0xFFF == 0xE1F:
            if push:
                self.sp += 1
                return ("s", self.sp - 1)
            self.sp -= 1
            return ("s", self.sp)
        return ("v", o & 0x1FF)

    def read(self, o):
        kind, i = self._loc(o)
        if kind == "i":
            return i
        if kind == "s":
            return self.stack[i]
        if kind == "v":
            return self.vars[i]
        return None

    def dest(self, o):
        return self._loc(o, push=True)

    def store(self, loc, value):
        kind, i = loc
        if kind == "s":
            self.stack[i] = s32(value)
        elif kind == "v":
            self.vars[i] = s32(value)

    def push(self, v):
        self.stack[self.sp] = s32(v)
        self.sp += 1

    def pop(self):
        self.sp -= 1
        return self.stack[self.sp]

    def gidx(self, o):
        return self.read(o) >> 8

    # ---- execution ------------------------------------------------------------------------------------
    def call(self, target, args=(), max_steps=2_000_000):
        """Run subroutine at word offset `target` with args pushed; returns when it returns."""
        for a in args:
            self.push(a)
        base_sp = self.sp
        self.push(0)
        self.push(-1)                       # return pc = -1 ends emulation
        self.push(((base_sp - len(args)) & 0xFFFF) | ((self.fp & 0xFFFF) << 16))
        self.fp = base_sp
        pc = target
        while pc != -1:
            self.steps += 1
            if self.steps > max_steps:
                raise RuntimeError("step limit")
            w = self.code[pc]
            pc += 1
            pc = self.exec(w, pc)
        return

    def exec(self, w, pc):
        op = w >> 24
        A, B = (w >> 12) & 0xFFF, w & 0xFFF
        if op <= 0x10 or op in (0x15, 0x1E):
            a = self.read(A)
            b = self.read(B)
            r = {0x00: lambda: b + a, 0x01: lambda: b - a, 0x02: lambda: a * b,
                 0x03: lambda: int(b / a) if a else 0, 0x04: lambda: int(a == b),
                 0x05: lambda: int(bool(a) and bool(b)), 0x06: lambda: int(bool(a) or bool(b)),
                 0x07: lambda: a & b, 0x08: lambda: a | b, 0x09: lambda: int(b < a), 0x0A: lambda: int(b <= a),
                 0x0B: lambda: int(b > a), 0x0C: lambda: int(b >= a),
                 0x0D: lambda: (abs(b) % abs(a)) * (1 if b >= 0 else -1) if a else 0,
                 0x0E: lambda: a ^ b, 0x0F: lambda: int((a & b) == a),
                 0x10: lambda: b + (self.rng.randrange(a - b) if a - b > 0 else 0),
                 0x15: lambda: (b >> (-a & 31)) if a < 0 else (b << (a & 31)),  # interpreter masks to 5 bits
                 0x1E: lambda: 0}[op]()
            self.push(r)
            return pc
        if op in (0x11, 0x12, 0x17, 0x19):
            a = self.read(A)
            d = self.dest(B)
            self.store(d, {0x11: a, 0x12: int(not a), 0x17: ~a, 0x19: abs(a)}[op])
            return pc
        if op == 0x16:
            b = self.read(B) if B != 0xBE0 else None
            a = self.read(A) if A != 0xBE0 else None
            # interpreter order: operand A decoded first, then B; push B then A
            if b is not None:
                self.push(b)
                if a is not None:
                    self.push(a)
            return pc
        if op == 0x1F:
            self.push(self.g.get(self.gidx(B), 0))
            return pc
        if op == 0x20:
            a = self.read(A)
            self.g[self.gidx(B)] = s32(a)
            return pc
        if op == 0x18:
            d = (w >> 14) & 0x3F
            self.store(("s", self.sp) if d == 0x1F else ("v", d), w & 0x3FFF)
            if d == 0x1F:
                self.sp += 1
            return pc
        if op in (0x82, 0x88, 0x89):
            kind, cond, v = (w >> 22) & 3, (w >> 20) & 3, (w >> 14) & 0x3F
            if cond == 0:
                ok = True
            else:
                val = self.pop() if v == 0x1F else self.vars[v]
                ok = bool(val) if cond == 1 else not val
            if not ok:
                return pc
            if kind == 0:
                self.sp -= (w >> 10) & 0xF
                return pc + gooldis.sx(w & 0x3FF, 10)
            if kind == 1:
                raise StateChange(w & 0x3FFF)
            if kind == 2:  # return
                packed = self.stack[self.fp + 2]
                ret = self.stack[self.fp + 1]
                self.sp = packed & 0xFFFF
                self.fp = (packed >> 16) & 0xFFFF
                return ret
            return pc
        if op == 0x86:
            argc = (w >> 20) & 0xF
            base = self.sp
            self.push(0)
            self.push(pc)
            self.push(((base - argc) & 0xFFFF) | ((self.fp & 0xFFFF) << 16))
            self.fp = base
            t = w & 0x3FFF
            return t if t != 0x3FFF else pc
        if op in (0x8A, 0x91):
            argc = (w >> 20) & 0xF
            cnt = w & 0x3F
            if cnt == 0:
                cnt = self.stack[self.sp - argc - 1]
                argc += 1
            args = self.stack[self.sp - ((w >> 20) & 0xF):self.sp]
            self.spawns.append(((w >> 12) & 0xFF, (w >> 6) & 0x3F, list(args)))
            self.sp -= argc
            return pc
        if op == 0x87 or op == 0x90 or op == 0x8F:
            self.sp -= (w >> 18) & 7       # event args
            return pc
        if op == 0x1A:
            self.push(0)                    # no buttons pressed
            return pc
        if op == 0x1C:
            self.push(0)
            return pc
        # anim / sound / vector / collision etc.: no effect on the logic we emulate
        if op == 0x84 or op == 0x8D or op == 0x85 or op == 0x8E or op == 0x8B or op == 0x8C:
            if op == 0x8B:
                pass
            return pc
        return pc
