// An R3000 integer core for the native code inside Crash 2 GOOL (opcode 0x49, handler 8003AAD4 `jalr s5`).
// The interpreter enters a block with its registers live: s0 = object, s1 = interpreter flags, s2 = result pointer,
// s3/s4 = constants of obj+0x14 / obj+0x10, s5 = the native code's address, s6 = GOOL stack pointer, s7 = frame
// pointer, fp = the scratchpad (gool_interpret 8003A014). A block leaves with `jalr s5,ra` (GOOL goes on at s5, the
// word after the delay slot) or `jr ra` with s5 = 0 set in the delay slot (the GOOL routine returns).
// Branch delay slots and load delay slots are emulated as on the R3000: the instruction after a load still sees the
// register's old value, and the load is lost if that instruction writes the same register.
// Only the instructions found in Crash 2's native blocks are needed (CRASH2_RE_NOTES.md, "Native code"); anything
// else (coprocessors, syscalls, absolute jumps) stops the block with a fault instead of being guessed.
import type { Ram } from "../ram.ts";

export const R = { zero: 0, at: 1, v0: 2, v1: 3, a0: 4, a1: 5, a2: 6, a3: 7, s0: 16, s1: 17, s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23, gp: 28, sp: 29, fp: 30, ra: 31 };

/** Where the interpreter's handler 8003AAD4 waits for the block: any address that is not code works here. */
export const RETURN_ADDRESS = 0x800398f0 | 0;
const MAX_STEPS = 100000;

export class NativeFault extends Error {}

export class R3000 {
  readonly r = new Int32Array(32);
  hi = 0;
  lo = 0;
  steps = 0;
  /** The most instructions a block may run (tests of whole functions need more). */
  maxSteps = MAX_STEPS;
  /** Allow absolute jumps (j, jal): off for GOOL blocks, on when a test runs a function of the executable itself. */
  absoluteJumps = false;

  /**
   * The GTE, for tests that run code of the executable which uses it: a cop2 word, with the register's or memory's
   * value it moves in; returns what it moves out (null: nothing). Without it such words are faults.
   */
  gte: ((w: number, value: number) => number | null) | null = null;

  /** Runs from `pc` until the code jumps to `ra` (RETURN_ADDRESS). */
  run(ram: Ram, pc: number): void {
    const r = this.r;
    r[R.ra] = RETURN_ADDRESS;
    let next = pc + 4;
    let loadReg = 0, loadValue = 0; // the load whose value arrives after the next instruction
    for (let n = 0; ; n++) {
      if (n >= this.maxSteps) throw new NativeFault(`native code at ${hex(pc)} ran ${this.maxSteps} instructions`);
      if (pc === RETURN_ADDRESS) {
        if (loadReg) r[loadReg] = loadValue;
        return;
      }
      const w = ram.r32(pc);
      let target = next + 4;
      const op = w >>> 26, rs = (w >>> 21) & 31, rt = (w >>> 16) & 31, rd = (w >>> 11) & 31;
      const imm = (w << 16) >> 16, uimm = w & 0xffff;
      let write = 0, value = 0; // register written by this instruction
      let newLoad = 0, newValue = 0;
      const a = r[rs], b = r[rt];
      const branch = (taken: boolean) => { if (taken) target = (next + (imm << 2)) | 0; };
      switch (op) {
        case 0: {
          const f = w & 63, sh = (w >>> 6) & 31;
          switch (f) {
            case 0x00: write = rd; value = b << sh; break;
            case 0x02: write = rd; value = b >>> sh; break;
            case 0x03: write = rd; value = b >> sh; break;
            case 0x04: write = rd; value = b << (a & 31); break;
            case 0x06: write = rd; value = b >>> (a & 31); break;
            case 0x07: write = rd; value = b >> (a & 31); break;
            case 0x08: target = a; break; // jr
            case 0x09: target = a; write = rd; value = next + 4; break; // jalr
            case 0x10: write = rd; value = this.hi; break;
            case 0x11: this.hi = a; break;
            case 0x12: write = rd; value = this.lo; break;
            case 0x13: this.lo = a; break;
            case 0x18: { const p = BigInt(a) * BigInt(b); this.lo = Number(BigInt.asIntN(32, p)); this.hi = Number(BigInt.asIntN(32, p >> 32n)); break; }
            case 0x19: { const p = BigInt(a >>> 0) * BigInt(b >>> 0); this.lo = Number(BigInt.asIntN(32, p)); this.hi = Number(BigInt.asIntN(32, p >> 32n)); break; }
            case 0x1a: // div: the R3000's results for x/0 and 0x80000000/-1
              if (b === 0) { this.lo = a >= 0 ? -1 : 1; this.hi = a; }
              else if (a === -0x80000000 && b === -1) { this.lo = a; this.hi = 0; }
              else { this.lo = (a / b) | 0; this.hi = a % b | 0; }
              break;
            case 0x1b:
              if (b === 0) { this.lo = -1; this.hi = a; }
              else { this.lo = ((a >>> 0) / (b >>> 0)) | 0; this.hi = (a >>> 0) % (b >>> 0) | 0; }
              break;
            case 0x20: case 0x21: write = rd; value = (a + b) | 0; break; // add's overflow trap does not happen in GOOL code
            case 0x22: case 0x23: write = rd; value = (a - b) | 0; break;
            case 0x24: write = rd; value = a & b; break;
            case 0x25: write = rd; value = a | b; break;
            case 0x26: write = rd; value = a ^ b; break;
            case 0x27: write = rd; value = ~(a | b); break;
            case 0x2a: write = rd; value = a < b ? 1 : 0; break;
            case 0x2b: write = rd; value = a >>> 0 < b >>> 0 ? 1 : 0; break;
            default: throw new NativeFault(`unsupported instruction ${hex(w)} at ${hex(pc)}`);
          }
          break;
        }
        case 1:
          if (rt === 0) branch(a < 0);
          else if (rt === 1) branch(a >= 0);
          else throw new NativeFault(`unsupported instruction ${hex(w)} at ${hex(pc)}`);
          break;
        case 2: case 3:
          if (!this.absoluteJumps) throw new NativeFault(`unsupported instruction ${hex(w)} at ${hex(pc)}`);
          target = (next & 0xf0000000) | ((w & 0x3ffffff) << 2);
          if (op === 3) { write = R.ra; value = next + 4; }
          break;
        case 4: branch(a === b); break;
        case 5: branch(a !== b); break;
        case 6: branch(a <= 0); break;
        case 7: branch(a > 0); break;
        case 8: case 9: write = rt; value = (a + imm) | 0; break;
        case 10: write = rt; value = a < imm ? 1 : 0; break;
        case 11: write = rt; value = a >>> 0 < imm >>> 0 ? 1 : 0; break;
        case 12: write = rt; value = a & uimm; break;
        case 13: write = rt; value = a | uimm; break;
        case 14: write = rt; value = a ^ uimm; break;
        case 15: write = rt; value = uimm << 16; break;
        case 0x20: newLoad = rt; newValue = (ram.u8at((a + imm) | 0) << 24) >> 24; break;
        case 0x21: newLoad = rt; newValue = ram.s16((a + imm) | 0); break;
        case 0x23: newLoad = rt; newValue = ram.r32((a + imm) | 0); break;
        case 0x24: newLoad = rt; newValue = ram.u8at((a + imm) | 0); break;
        case 0x25: newLoad = rt; newValue = ram.u16((a + imm) | 0); break;
        case 0x22: case 0x26: { // lwl, lwr: part of an unaligned word, over what the register is about to hold
          const at = (a + imm) | 0, s = (at & 3) * 8, m = ram.r32(at & ~3), old = loadReg === rt ? loadValue : b;
          newLoad = rt;
          if (op === 0x22) newValue = (m << (24 - s)) | (s === 24 ? 0 : old & (0xffffff >>> s));
          else newValue = (m >>> s) | (s === 0 ? 0 : old & (-1 << (32 - s)));
          break;
        }
        case 0x2a: case 0x2e: { // swl, swr
          const at = (a + imm) | 0, s = (at & 3) * 8, m = ram.r32(at & ~3);
          if (op === 0x2a) ram.w32(at & ~3, (b >>> (24 - s)) | (s === 24 ? 0 : m & (-1 << (s + 8))));
          else ram.w32(at & ~3, (b << s) | (s === 0 ? 0 : m & (0xffffffff >>> (32 - s))));
          break;
        }
        case 0x28: ram.w8((a + imm) | 0, b & 0xff); break;
        case 0x29: ram.w16((a + imm) | 0, b); break;
        case 0x2b: ram.w32((a + imm) | 0, b); break;
        case 0x12: case 0x32: case 0x3a: {
          if (!this.gte) throw new NativeFault(`unsupported instruction ${hex(w)} at ${hex(pc)}`);
          const out = this.gte(w, op === 0x32 ? ram.r32((a + imm) | 0) : b);
          if (op === 0x3a) ram.w32((a + imm) | 0, out ?? 0);
          else if (op === 0x12 && out !== null) { newLoad = rt; newValue = out; }
          break;
        }
        default: throw new NativeFault(`unsupported instruction ${hex(w)} at ${hex(pc)}`);
      }
      // the previous instruction's load lands now, unless this instruction wrote the same register
      if (loadReg && loadReg !== write) r[loadReg] = loadValue;
      if (write) r[write] = value;
      loadReg = newLoad; loadValue = newValue;
      r[0] = 0;
      pc = next;
      next = target;
      this.steps++;
    }
  }
}

const hex = (v: number) => (v >>> 0).toString(16).padStart(8, "0");
