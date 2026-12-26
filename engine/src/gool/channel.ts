// The channel an object is held in on the river, boulder and bee-level paths (zone render flag 0x20000, property 0x185;
// levels 15 17 18 19 1B 20 21 24): the pre-pass of object_world_collide's sub-steps (80029D5C-80029F9C) and the slide
// FUN_8002E884. The level's entry vcm?X (type 15; ? is the level ID's character in the name alphabet 8005B198) has one
// item: the origin x, y, z (+0, +4, +8), the cell size (+0xC, 600 units), +0x10, +0x14, the row count (+0x18), then one
// word for each row of cells along z (+0x1C). Its low half is the side toward +x and its high half the side toward
// −x, each a cell number (bits 0-12) with the edge's direction through the row (bits 14-15: 0 x grows with z, 0x4000
// x falls with z, 0x8000 straight); bit 13 marks a row outside the channel.
import { entryEid } from "../nsf.ts";
import type { GoolRuntime } from "./runtime.ts";
import { isqrt } from "./runtime.ts";

const NAME = 0x8005f208 | 0; // "vcm?X"
const ALPHABET = 0x8005b198 | 0;
const OUTSIDE = 0x2000;
const STRAIGHT = 0x8000, FALLS = 0x4000;
const FAR = 0x7fffffff;

const idiv = (a: number, b: number) => (b === 0 ? 0 : Math.trunc((a | 0) / (b | 0)) | 0);
const square = (v: number) => Math.imul(v, v);

/** The channel table's item in the runtime's memory; 0 when the level has none. */
export function channelTable(rt: GoolRuntime): number {
  const ram = rt.ram;
  const level = ram.r32(ram.r32(0x8006759c | 0) + 8);
  const name = [0, 1, 2, 3, 4].map((i) => String.fromCharCode(ram.u8at(i === 3 ? (ALPHABET + level) | 0 : NAME + i))).join("");
  const entry = ram.entry(entryEid(name));
  return entry ? ram.r32(entry + 0x10) : 0;
}

/**
 * FUN_8002E884(position, move, open, margin): when the move's end is outside the channel, or nearer than `margin` units
 * to its side, x and z of the move are changed to end at the nearest allowed point of the three rows around it.
 * `open` (zone flag 0x40000): a row outside the channel next to the object is an end wall; without it, it switches the
 * slide off there.
 */
function slide(rt: GoolRuntime, table: number, pos: number[], move: number[], open: boolean, margin: number): void {
  const ram = rt.ram;
  const ox = ram.r32(table), oz = ram.r32(table + 8), cell = ram.r32(table + 0xc);
  const row = (i: number) => ram.r32(table + 0x1c + 4 * i);
  const z = (pos[2] + move[2] - oz) >> 8, x = (pos[0] + move[0] - ox) >> 8;
  const center = idiv(z, cell);
  const from = center - 1, to = center + 1;
  // the run of rows inside the channel around the object: its first and last (further away than the three: no end)
  let first = center - 2, last = center + 2, inside = false;
  for (let i = from; i <= to; i++) {
    if (!(row(i) & OUTSIDE)) {
      inside = true;
      if (row(i - 1) & OUTSIDE) first = i;
    } else if (!open) return;
  }
  if (!inside) return;
  for (let i = to; i >= from; i--) if (!(row(i) & OUTSIDE) && row(i + 1) & OUTSIDE) last = i;

  // already within the sides of its row and away from the ends: nothing to do (8002EA80-8002EB3C)
  if (z >= first * cell + margin && z <= last * cell + cell - margin) {
    const zIn = z - center * cell;
    const past = (half: number, side: number) => {
      const kind = half & 0xc000;
      const at = kind === 0 ? x - zIn : kind === FALLS ? x + zIn - cell : side ? x : x - cell;
      return at - (half & 0x1fff) * cell;
    };
    const w = row(center);
    if (past(w, 0) <= -margin && past(w >> 16, 1) >= margin) return;
  }

  let best = FAR, bestX = 0, bestZ = 0;
  const take = (px: number, pz: number, zRow: number, rowStart: number) => {
    const d = (square(x - px) + square(zRow - pz)) | 0;
    if (d < best) {
      best = d;
      bestX = px;
      bestZ = pz + rowStart;
    }
  };
  for (let i = from; i <= to; i++) {
    const w = row(i);
    if (w & OUTSIDE) continue;
    const start = i * cell, zRow = z - start;
    const kinds = [w & 0xc000, (w >> 16) & 0xc000];
    // the two sides' x where the row starts, `margin` inside them
    const sides = [
      (w & 0x1fff) * cell - margin + (kinds[0] ? cell : 0),
      ((w >> 16) & 0x1fff) * cell + margin + (kinds[1] === FALLS ? cell : 0),
    ];
    let a = 0, length = cell;
    if (i === first || i === last) {
      // an end of the channel: the wall across it, and the sides start or stop there
      const end = i === last ? cell - margin : margin;
      const across = sides.map((s, k) => (kinds[k] === 0 ? s + end : kinds[k] === FALLS ? s - end : s));
      take(across[0] < x ? across[0] : x < across[1] ? across[1] : x, end, zRow, start);
      if (i === last) length = end;
      else {
        sides[0] = across[0];
        sides[1] = across[1];
        a = end;
        length = cell - end;
      }
    }
    for (let k = 0; k < 2; k++) {
      // the nearest point of the side, from its start to its length
      const kind = kinds[k];
      let px = sides[k], pz = a;
      const along = Math.min(length, kind === STRAIGHT ? zRow - pz : kind === 0 ? (zRow + x - (pz + px)) >> 1 : (zRow - x - (pz - px)) >> 1);
      if (along > 0) {
        pz += along;
        if (kind === FALLS) px -= along;
        else if (kind === 0) px += along;
      }
      take(px, pz, zRow, start);
    }
  }
  if (best === FAR) return;
  move[0] = ((bestX << 8) - (pos[0] - ox)) | 0;
  move[2] = ((bestZ << 8) - (pos[2] - oz)) | 0;
}

/**
 * The pre-pass at 80029D5C: runs while g_updateMask has 0x4000000 and the zone flags have 0x20000; under 0x40000 only
 * for objects with +0x100 & 0x20000000 (levels 15 and 24). The margin to the sides is 0x40 units, 0x200
 * under flag 0x40000, 0x1C2 under flag 0x200 while the player's +0x100 has 0x20000000. Under flag 0x80000 what the
 * slide took off the move is spent along the move's own direction, and slid once more. Changes `move`'s x and z.
 */
export function holdInChannel(rt: GoolRuntime, obj: number, pos: number[], move: number[]): void {
  const ram = rt.ram;
  const flags = ram.r32(0x80062ad8 | 0);
  if (!(ram.r32(0x8006cb94 | 0) & 0x4000000) || !(flags & 0x20000)) return;
  const open = (flags & 0x40000) !== 0;
  if (open && !(ram.r32(obj + 0x100) & 0x20000000)) return;
  const table = channelTable(rt);
  if (!table) return;
  const player = ram.r32(0x8005f38c | 0);
  const margin = flags & 0x200 && player && ram.r32(player + 0x100) & 0x20000000 ? 0x1c2 : open ? 0x200 : 0x40;
  const again = (flags & 0x80000) !== 0;
  const length = again ? isqrt((square(move[0] >> 8) + square(move[2] >> 8)) | 0) || 1 : 1;
  const dx = idiv(move[0], length), dz = idiv(move[2], length);
  slide(rt, table, pos, move, open, margin);
  if (!again) return;
  const done = Math.max(0, (Math.imul(move[0] >> 8, dx) + Math.imul(move[2] >> 8, dz)) >> 8);
  if (done >= length) return;
  const rest = length - done;
  const at = [pos[0] + move[0], pos[1], pos[2] + move[2]];
  const more = [Math.imul(dx, rest), 0, Math.imul(dz, rest)];
  slide(rt, table, at, more, open, margin);
  move[0] = (at[0] + more[0] - pos[0]) | 0;
  move[2] = (at[2] + more[2] - pos[2]) | 0;
}
