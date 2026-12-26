// The moving water of Crash 3's water levels, as the object scripts see it (all addresses are Crash 3's).
//
// - The waves: 28 frames of 32 x 32 heights, tiled over the world, in the 14 items of entry Wat1R and the first 14 of
//   Wat2R (one word a point, the height in its top byte). A frame lasts 8 ticks of g_gameTimer, blended into the next.
// - How high they are: one byte a point (& 0x1F), 256 points a row, in an entry of the level's own (two of them side
//   by side in the file; the game reads the first here). Points are 0x400 units apart.
// - The water's own level under Crash: 4 bits per 0x80000 of x and z, in the fifth item of the level's third entry.
//
// The game sets the pointers in world_render_mode_from_zone (80021E94) and the frame in the water's draw routine
// (80043FFC), under zone render flag 0x1000000. `surface.ts` draws it; this keeps the values both leave
// in the world drawing block (800676B0). The flag is not tested: only levels with this water have the entries.
import type { Ram } from "../ram.ts";
import { entryEid } from "../nsf.ts";

const BLOCK = 0x800676b0 | 0;
/** The walls the jet ski meets (the second map), and its wake: the newest piece's offset, and 8 pieces of 64 bytes. */
const WALLS = BLOCK + 0xb0, WAKE_AT = BLOCK + 0x138, WAKE = BLOCK + 0x140;
const FRACTION = BLOCK + 0xa0, NOW = BLOCK + 0xa4, NEXT = BLOCK + 0xa8, SIZES = BLOCK + 0xac, FRAMES = BLOCK + 0xb8;
/** g[164]: the water's level under Crash, x.8, zero or below. */
const LEVEL = 0x80069188 | 0;

/** The level's own entries by its id (level header +8): wave sizes, a second map, and the rest. */
const MAPS: Record<number, [string, string, string]> = {
  0x0d: ["Wat3R", "Wat4R", "Wat5R"],
  0x19: ["Wat6R", "Wat7R", "Wat8R"],
  0x21: ["Wat9R", "WatAR", "WatBR"],
  0x27: ["WatCR", "WatDR", "WatER"],
};

export class Waves {
  private readonly ram: Ram;
  private readonly present: boolean;
  private readonly levels: number = 0;
  private readonly player: number;

  constructor(ram: Ram, level: number, player: number) {
    this.ram = ram;
    this.player = player;
    const item = (name: string, i: number) => {
      const e = ram.entry(entryEid(name));
      return e ? ram.r32(e + 0x10 + 4 * i) : 0;
    };
    this.present = item("Wat1R", 0) !== 0 && item("Wat2R", 0) !== 0;
    if (!this.present) return;
    for (let i = 0; i < 28; i++) ram.w32(FRAMES + 4 * i, item(i < 14 ? "Wat1R" : "Wat2R", i % 14));
    ram.w32(FRAMES + 4 * 28, ram.r32(FRAMES)); // round to the first again
    const maps = MAPS[level];
    ram.w32(SIZES, maps ? item(maps[0], 0) : 0); // the surfing levels (render flag 0x8000000) have none
    ram.w32(SIZES + 4, maps ? item(maps[1], 0) : 0);
    if (maps) this.levels = item(maps[2], 4);
  }

  /** The frame of the waves for this tick (80043FFC), and the water's level under Crash (the end of 80021E94's part). */
  step(timer: number): void {
    if (!this.present) return;
    const ram = this.ram;
    const t = (timer >>> 0) % 224;
    ram.w32(FRACTION, t & 7);
    ram.w32(NOW, ram.r32(FRAMES + 4 * (t >> 3)));
    ram.w32(NEXT, ram.r32(FRAMES + 4 * (t >> 3) + 4));
    const crash = ram.r32(this.player);
    if (!this.levels || !crash) return;
    const x = ram.r32(crash + 0x60), z = ram.r32(crash + 0x68);
    const pair = ram.u8at(this.levels + (z >> 19) * 0x40 + (x >> 20));
    ram.w32(LEVEL, ((x >> 19) & 1 ? pair >> 4 : pair & 0xf) * -0x100);
  }

  /** One point of the grid (80044F74), x and z in points: the height of the wave there, x.8. */
  private point(x: number, z: number): number {
    const ram = this.ram;
    const at = 4 * (((z & 0x1f) << 5) | (x & 0x1f));
    const now = ram.r32(ram.r32(NOW) + at) >> 24, next = ram.r32(ram.r32(NEXT) + at) >> 24;
    const height = now * 8 + (next - now) * ram.r32(FRACTION); // GPL
    // the map has 255 rows: the row before the first is read as the first
    const row = (z & 0xff) === 0xff ? 0 : z & 0xff;
    return Math.imul(height, (ram.u8at(ram.r32(SIZES) + ((row << 8) | (x & 0xff))) & 0x1f) << 4);
  }

  /** The height of the waves (x.8) at a place, and how much it rises over one square in x and in z (80045118, 8005D898). */
  private at(px: number, pz: number): [height: number, dx: number, dz: number] {
    const fx = (px >> 8) & 0x3ff, fz = (pz >> 8) & 0x3ff, x = px >> 18, z = pz >> 18;
    if (fx + fz - 0x400 < 0) {
      const s0 = this.point(x, z), dx = (this.point(x + 1, z) - s0) | 0, dz = (this.point(x, z + 1) - s0) | 0;
      return [((Math.imul(dx, fx) >> 10) + s0 + (Math.imul(dz, fz) >> 10)) | 0, dx, dz];
    }
    const s0 = this.point(x + 1, z + 1), dx = (s0 - this.point(x, z + 1)) | 0, dz = (s0 - this.point(x + 1, z)) | 0;
    return [((Math.imul(-dx, 0x400 - fx) >> 10) + s0 + (Math.imul(-dz, 0x400 - fz) >> 10)) | 0, dx, dz];
  }

  /**
   * waves_height_at (800450D4): the height of the waves (x.8) at the position at `pos`; with `slope`, also writes the
   * unit vector (x.12) that stands on the water there. Each square of the grid is two triangles.
   */
  heightAt(slope: number, pos: number, sqrt: (v: number) => number): number {
    const ram = this.ram;
    if (!this.present || !ram.r32(SIZES) || !ram.r32(NOW)) return 0; // the game would read from address 0
    const [height, dx, dz] = this.at(ram.r32(pos), ram.r32(pos + 8));
    if (slope) {
      const nx = -dx >> 5, nz = -dz >> 5;
      const len = sqrt((Math.imul(nx, nx) + 0x1000000 + Math.imul(nz, nz)) >>> 0);
      ram.w32(slope, Math.trunc((nx << 12) / len));
      ram.w32(slope + 4, Math.trunc(0x1000000 / len));
      ram.w32(slope + 8, Math.trunc((nz << 12) / len));
    }
    return height;
  }

  /**
   * The first part of 80044CA0: moves the jet ski by `step`, and keeps it out of the shores. The map (Wat4R...) has a
   * byte for every 1024 x 1024 units: bits 7, 5, 3 and 1 are walls on the low z, low x, high z and high x side, which
   * stop it 1 unit outside; 6, 4, 2 and 0 cut off a corner, and throw it back at 30 times how far it was put back.
   */
  move(obj: number, step: readonly number[]): void {
    const ram = this.ram, map = ram.r32(WALLS), SIZE = 0x40000;
    const x0 = ram.r32(obj + 0x60), z0 = ram.r32(obj + 0x68);
    let x = (x0 + step[0]) | 0, z = (z0 + step[2]) | 0;
    // (the game goes round until nothing is in the way; the limit is ours)
    for (let round = 0; map && round < 64; round++) {
      const row = (z >> 18) & 0xff;
      const kind = ram.u8at(map + (row === 0xff ? 0 : row << 8) + ((x >> 18) & 0xff));
      if (!kind) break;
      const left = x & -SIZE, low = z & -SIZE, right = left + SIZE, high = low + SIZE;
      // over a wall: on one side before the step, on the other after it
      const over = (before: number, after: number) => (before ^ after) < 0 && after >= 0;
      const under = (before: number, after: number) => (before ^ after) < 0 && after < 0;
      const corner = (dx: number, dz: number): boolean => {
        const along = (px: number, pz: number) => ((dx < 0 ? px - left : right - px) + (dz < 0 ? pz - low : high - pz) - SIZE) | 0;
        const now = along(x, z);
        if (!over(along(x0, z0), now)) return false;
        const back = (now >> 1) + 256;
        x += dx * back;
        z += dz * back;
        return true;
      };
      let thrown = false;
      if (kind & 0x80 && over(z0 - low, z - low)) {
        z = low - 256;
        ram.w32(obj + 0x8c, 0);
      } else if (kind & 0x40 && corner(-1, -1)) thrown = true;
      else if (kind & 0x20 && over(x0 - left, x - left)) {
        x = left - 256;
        ram.w32(obj + 0x84, 0);
      } else if (kind & 0x10 && corner(-1, 1)) thrown = true;
      else if (kind & 8 && under(z0 - high, z - high)) {
        z = high + 256;
        ram.w32(obj + 0x8c, 0);
      } else if (kind & 4 && corner(1, 1)) thrown = true;
      else if (kind & 2 && under(x0 - right, x - right)) {
        x = right + 256;
        ram.w32(obj + 0x84, 0);
      } else if (kind & 1 && corner(1, -1)) thrown = true;
      else break;
      if (thrown) {
        ram.w32(obj + 0x84, Math.imul(30, x - x0));
        ram.w32(obj + 0x8c, Math.imul(30, z - z0));
      }
    }
    ram.w32(obj + 0x60, x);
    ram.w32(obj + 0x64, ram.r32(obj + 0x64) + step[1]);
    ram.w32(obj + 0x68, z);
  }

  /**
   * 8005D968: a new piece of the jet ski's wake, and the 8 there are drift apart. A piece is four points across, each
   * with x, z and its drift in x and z: the inner and outer edge on one side, then the inner and outer on the other.
   */
  addWake(sin: (a: number) => number, cos: (a: number) => number): void {
    const ram = this.ram, crash = ram.r32(this.player);
    if (!this.present || !crash) return;
    const [x, y, z] = [0x60, 0x64, 0x68].map((o) => ram.r32(crash + o));
    const c = cos(ram.r32(crash + 0x70)), s = sin(ram.r32(crash + 0x70));
    const last = ram.r32(WAKE_AT), at = (last + 64) & 0x1ff;
    ram.w32(WAKE_AT, at);
    const p = WAKE + at;
    const w = (i: number, v: number) => ram.w32(p + 4 * i, v);
    const r = (i: number) => ram.r32(p + 4 * i);
    const part = (k: number, v: number) => Math.imul(k, v) >> 12;
    const speed = Math.imul(ram.r32(crash + 0x104), 0x88) >> 13;
    const [vs, vc] = [part(speed, s), part(speed, c)];
    for (const i of [0, 4]) {
      w(i, part(-0x315c, c) + part(0xd3e1, s) + x);
      w(i + 1, part(0x315c, s) + part(0xd3e1, c) + z);
      w(i + 8, part(0x315c, c) + part(0xd3e1, s) + x);
      w(i + 9, part(-0x315c, s) + part(0xd3e1, c) + z);
    }
    w(2, -vc >> 5);
    w(3, -(-vs >> 5));
    w(6, -vc);
    w(7, vs);
    w(10, -(-vc >> 5));
    w(11, -vs >> 5);
    w(14, vc);
    w(15, -vs);
    const above = (y - this.at(r(0), r(1))[0]) >> 8;
    if (above <= 100 && above >= -500) {
      // on the water: more on the side it leans to
      const lean = (ram.r32(crash + 0x74) << 20) >> 18;
      for (const i of [2, 3, 6, 7]) w(i, part(r(i), 4096 + lean));
      for (const i of [10, 11, 14, 15]) w(i, part(r(i), 4096 - lean));
    } else {
      // in the air: half of the piece before
      for (const i of [2, 3, 6, 7, 10, 11, 14, 15]) {
        const half = ram.r32(WAKE + last + 4 * i) >> 1;
        w(i, half === -1 ? 0 : half);
      }
    }
    for (let q = WAKE; q < WAKE + 0x200; q += 16) for (const o of [0, 4]) ram.w32(q + o, ram.r32(q + o) + ram.r32(q + o + 8));
  }

  /** The wake for 8005D370 to draw, the newest piece first: its four points on the waves, and how strong each side is. */
  wake(): WakePiece[] {
    const ram = this.ram;
    return Array.from({ length: 8 }, (_, i) => {
      const p = WAKE + ((ram.r32(WAKE_AT) - 64 * i) & 0x1ff);
      const strength = (o: number) => {
        const a = Math.abs(ram.r32(p + o)), b = Math.abs(ram.r32(p + o + 4));
        return Math.min(4096, (Math.max(a, b) + (Math.min(a, b) >> 2)) >> 2);
      };
      const points = [0, 16, 32, 48].map((o) => {
        const x = ram.r32(p + o), z = ram.r32(p + o + 4);
        return [x / 256, this.at(x, z)[0] / 256, z / 256] as [number, number, number];
      });
      return { points, strength: [strength(24), strength(56)] };
    });
  }
}

/** One piece across the jet ski's wake: `points` on one side from the inside out, then on the other. */
export interface WakePiece { points: [number, number, number][]; strength: number[] }
