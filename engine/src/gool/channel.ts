// The edges of the way on the paths with zone render flag 0x20000 (property 0x185): Crash 3's collide_path_grid_slide
// 8002F678, called by the walls step (8002EC2C) of world collision. It took the place of Crash 2's channel (8002E884), which
// changed the move itself; here the edges go into the wall map like any other wall.
import { entryEid } from "../nsf.ts";
import type { GoolRuntime } from "./runtime.ts";

const NAME = 0x800609c4 | 0; // "vcm?X"
const ALPHABET = 0x8005bc58 | 0;

const idiv = (a: number, b: number) => (b === 0 ? 0 : Math.trunc((a | 0) / (b | 0)) | 0);
/** The distance `v` in wall map cells (0x800 units), from the map's corner, 16 cells from its middle. */
const cell = (v: number) => idiv(Math.imul(v, 4), 0x2000) + 16;

/** The item of the level's edge table, entry vcm?X (? the level ID's character), in the runtime's memory; 0 for none. */
export function channelTable(rt: GoolRuntime): number {
  const ram = rt.ram;
  const level = ram.r32(ram.r32(0x80061044 | 0) + 8);
  const name = [0, 1, 2, 3, 4].map((i) => String.fromCharCode(ram.u8at(i === 3 ? (ALPHABET + level) | 0 : NAME + i))).join("");
  const entry = ram.entry(entryEid(name));
  return entry ? ram.r32(entry + 0x10) : 0;
}

/**
 * The edges near `cur`, given to `stamp` as wall map cells. The table (on levels 0C, 10, 12, 18, 1E and 24): origin x, y, z,
 * the cell size in units of 256, then from word 7 a row for each cell in z, three lanes to a row. A lane is a word (all
 * ones: none), with one edge in the high half and the other in the low half: the cell in x (13 bits), and how the
 * edge goes on through the row (0x4000 toward -x, 0x8000 straight, neither: toward +x).
 */
export function pathEdges(rt: GoolRuntime, cur: number[], stamp: (x: number, z: number) => void): void {
  const ram = rt.ram;
  const table = channelTable(rt);
  if (!table) return;
  const word = (i: number) => ram.r32(table + 4 * i);
  const [ox, oz, size] = [word(0), word(2), word(3)];
  const row = idiv((cur[2] - oz) >> 8, size);
  const column = idiv((cur[0] - ox) >> 8, size) >>> 0;
  // the lane: the next one when, in any of the three rows, the place is over three cells past the low half's edge
  let lane = 0;
  for (let i = 0; i < 2; i++) {
    for (let r = row - 1; r <= row + 1; r++) {
      if ((word(7 + lane + 3 * r) & 0x1fff) + 3 < column) {
        lane++;
        break;
      }
    }
  }
  for (let r = row - 1; r <= row + 1; r++) {
    const v = word(7 + lane + 3 * r) >>> 0;
    if (v === 0xffffffff) continue;
    const from = cell(r * size * 256 + oz - cur[2]);
    const to = cell((r + 1) * size * 256 + oz - cur[2]);
    const hi = v >>> 16;
    let a = cell((((v >>> 30) & 1) + (hi & 0x1fff)) * size * 256 + ox - cur[0]);
    let b = cell((((v & 0x1fff) - (v & 0xc000 ? 0 : 1)) * size + idiv(size, 2)) * 256 + ox - cur[0]);
    for (let z = from; z <= to; z++) {
      a += hi & 0x4000 ? -1 : hi & 0x8000 ? 0 : 1;
      b += v & 0x4000 ? -1 : v & 0x8000 ? 0 : 1;
      stamp(a, z);
      stamp(b, z);
    }
  }
}
