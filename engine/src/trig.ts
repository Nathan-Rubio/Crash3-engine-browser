// The game's own sine and arctangent, read from its tables in SCUS_941.54 (same code as the GOOL runtime's, which
// reads them from its copy of RAM). Angles are 12-bit: 0x1000 = a full turn; results are 1.0 = 0x1000.
const LOAD = 0x80010000;
const HEADER = 0x800;
const SIN_TABLE = 0x8005bcb0; // quarter-wave sine, 0x401 halfwords (8003A9B8)
const ATAN_TABLE = 0x8005dfcc; // atan2 8004F078

export class Trig {
  private readonly sinT: Int16Array;
  private readonly atanT: Int16Array;

  constructor(exe: Uint8Array) {
    const at = (addr: number, n: number) => {
      const o = addr - LOAD + HEADER;
      const dv = new DataView(exe.buffer, exe.byteOffset + o, n * 2);
      return Int16Array.from({ length: n }, (_, i) => dv.getInt16(2 * i, true));
    };
    this.sinT = at(SIN_TABLE, 0x401);
    this.atanT = at(ATAN_TABLE, 0x401);
  }

  /** sin12 (8003A9B8). */
  sin(a: number): number {
    const t = this.sinT;
    a &= 0xfff;
    if (a < 0x400) return t[a];
    if (a < 0x800) return t[0x800 - a];
    if (a < 0xc00) return -t[a - 0x800];
    return -t[0x1000 - a];
  }

  /** cos12 (8003D360). */
  cos(a: number): number {
    const t = this.sinT;
    a &= 0xfff;
    if (a < 0x400) return t[0x400 - a];
    if (a < 0x800) return -t[a - 0x400];
    if (a < 0xc00) return -t[0xc00 - a];
    return t[a - 0xc00];
  }

  /** atan2 (8004F078), arguments in the game's order (y, x). */
  atan2(y: number, x: number): number {
    const negX = x < 0, negY = y < 0;
    if (negX) x = -x | 0;
    if (negY) y = -y | 0;
    if (x === 0 && y === 0) return 0;
    const div = (a: number, b: number) => (b === 0 ? 0 : (a / b) | 0);
    let r: number;
    if (y < x) r = this.atanT[(y & 0x7fe00000) === 0 ? div(y << 10, x) : div(y, x >> 10)];
    else r = 0x400 - this.atanT[(x & 0x7fe00000) === 0 ? div(x << 10, y) : div(x, y >> 10)];
    if (negX) r = 0x800 - r;
    if (negY) r = -r;
    return r;
  }
}

/** 80041A78: the integer square root of an unsigned 32-bit number. */
export function isqrt(n: number): number {
  n >>>= 0;
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}
