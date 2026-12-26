// The moving water of Crash 3's water levels, as the object scripts see it (all addresses are Crash 3's).
//
// - The waves: 28 frames of 32 x 32 heights, tiled over the world, in the 14 items of entry Wat1R and the first 14 of
//   Wat2R (one word a point, the height in its top byte). A frame lasts 8 ticks of g_gameTimer, blended into the next.
// - How high they are: one byte a point (& 0x1F), 256 points a row, in an entry of the level's own (two of them side
//   by side in the file; the game reads the first here). Points are 0x400 units apart.
// - The water's own level under Crash: 4 bits per 0x80000 of x and z, in the fifth item of the level's third entry.
//
// The game sets the pointers in world_render_mode_from_zone (80021E94) and the frame in the water's draw routine
// (80043FFC), under zone render flag 0x1000000. The drawing itself is not ported yet; this keeps the values both leave
// in the world drawing block (800676B0). The flag is not tested: only levels with this water have the entries.
import type { Ram } from "../ram.ts";
import { entryEid } from "../nsf.ts";

const BLOCK = 0x800676b0 | 0;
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

  /**
   * waves_height_at (800450D4): the height of the waves (x.8) at the position at `pos`; with `slope`, also writes the
   * unit vector (x.12) that stands on the water there. Each square of the grid is two triangles.
   */
  heightAt(slope: number, pos: number, sqrt: (v: number) => number): number {
    const ram = this.ram;
    if (!this.present || !ram.r32(SIZES) || !ram.r32(NOW)) return 0; // the game would read from address 0
    const px = ram.r32(pos) >> 8, pz = ram.r32(pos + 8) >> 8;
    const fx = px & 0x3ff, fz = pz & 0x3ff, x = px >> 10, z = pz >> 10;
    let height: number, dx: number, dz: number;
    const near = fx + fz - 0x400 < 0;
    const s0 = near ? this.point(x, z) : this.point(x + 1, z + 1);
    const s1 = near ? this.point(x + 1, z) : this.point(x, z + 1);
    const s2 = near ? this.point(x, z + 1) : this.point(x + 1, z);
    if (near) {
      dx = (s1 - s0) | 0;
      dz = (s2 - s0) | 0;
      height = ((Math.imul(dx, fx) >> 10) + s0 + (Math.imul(dz, fz) >> 10)) | 0;
    } else {
      height = ((Math.imul(s1 - s0, 0x400 - fx) >> 10) + s0 + (Math.imul(s2 - s0, 0x400 - fz) >> 10)) | 0;
      dx = (s0 - s1) | 0;
      dz = (s0 - s2) | 0;
    }
    if (slope) {
      const nx = -dx >> 5, nz = -dz >> 5;
      const len = sqrt((Math.imul(nx, nx) + 0x1000000 + Math.imul(nz, nz)) >>> 0);
      ram.w32(slope, Math.trunc((nx << 12) / len));
      ram.w32(slope + 4, Math.trunc(0x1000000 / len));
      ram.w32(slope + 8, Math.trunc((nz << 12) / len));
    }
    return height;
  }
}
