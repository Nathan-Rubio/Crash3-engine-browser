// Crash 2's two particle fields, drawn by main_loop (80011CDC-80011D78) after the world and before the objects while
// g_updateMask has 1 or 0x20000000:
// - streaks (80044F54, zone flag 0x10): the stars flying past in the title sequence, and the rain and the snow of the
//   levels: semi-transparent lines from where each point was last frame to where it is now, in a box of points that
//   repeats around the camera;
// - dots (80045218, zone flag 0x400000): 1×1 grey points in fixed directions, a starry sky.
// Both take their places from the same random numbers, started again every frame. FUN_80020A24 fills their settings
// (stepEffects, from properties 0x1B5, 0x1B6 and 0x2AA of the camera's settings item).
//
// They come out in the game's screen pixels (512 across, 216 down) with the ordering-table slot they go in, for the
// view to place among the rest.
import type { Ram } from "./ram.ts";
import { cameraMatrix, gteDivide, gteMulMatrix, gteRotate, type Trig12 } from "./gool/gte.ts";

/** Properties 0x1B5 (s16: x, y, z step, count, y offset, slot), 0x1B6 (colours, draw mode) and 0x2AA (dots). */
export interface EffectSettings {
  streaks: number[] | null;
  colors: number[] | null;
  dots: number[] | null;
}

/** Lines of one pixel's width: x0, y0, colour 0, x1, y1, colour 1 for each (a dot has both ends the same). */
export interface ParticleField {
  lines: Int32Array;
  slot: number;
  /** The GPU's blend mode (0 average, 1 add, 2 subtract, 3 add a quarter), or null for opaque. */
  blend: number | null;
}

const s16 = (v: number) => (v << 16) >> 16;

/** The effects' part of FUN_80020A24: 80062A6C-80062AA0. `flags` is 80062AD8. */
export function stepEffects(ram: Ram, flags: number, set: EffectSettings, paused: boolean, updateMask: number): void {
  if (!(flags & 0x400000)) ram.w32(0x80062aa0 | 0, 0);
  else if (set.dots) {
    [0x80062aa0, 0x80062a94, 0x80062a9c, 0x80062a98].forEach((at, i) => ram.w32(at | 0, set.dots![i] | 0));
  }
  if (!(flags & 0x10)) {
    ram.w32(0x80062a90 | 0, 0);
    return;
  }
  const p = set.streaks;
  if (p) {
    // g_updateMask 0x10000000: the scripts give the step and the count (g[85]-g[88], 8006CCC4-8006CCD0)
    const own = (updateMask & 0x10000000) !== 0;
    if (!paused) {
      const now = ram.r32(0x80062a74 | 0), z = ram.r32(0x80062a78 | 0) | 0;
      ram.w32(0x80062a6c | 0, now);
      ram.w32(0x80062a70 | 0, z);
      const step = own ? [0, 1, 2].map((i) => ram.r32((0x8006ccc4 + 4 * i) | 0) | 0) : p;
      ram.w32(0x80062a74 | 0, (((now >> 16) - step[1]) << 16) | ((s16(now) - step[0]) & 0xffff));
      ram.w32(0x80062a78 | 0, (z - step[2]) | 0);
    }
    if (!own) ram.w32(0x8006ccd0 | 0, p[3] | 0);
    ram.w32(0x80062a88 | 0, p[4] | 0);
    ram.w32(0x80062a8c | 0, p[5] | 0);
    ram.w32(0x80062a90 | 0, ram.r32(0x8006ccd0 | 0));
  }
  const c = set.colors;
  if (c) [0x80062a7c, 0x80062a80, 0x80062a84].forEach((at, i) => ram.w32(at | 0, c[i] | 0));
}

/** The random numbers of both routines (80045060): eight new bits a time, in the top byte. */
function randomBytes(): () => number {
  let a = 0x30125400, b = 0x493583fe;
  return () => {
    const low = b << 24;
    b >>>= 8;
    let r = a + b;
    a = (a >>> 8) | low;
    r = (r + (a >>> 8)) << 24;
    b |= r;
    return r;
  };
}

/** A point in front of the camera on the game's screen (RTPS, translation 0); null when its depth is out of range. */
function project(m: number[][], v: number[], h: number): [number, number] | null {
  const mac = gteRotate(m, v);
  if (mac[2] < 0 || mac[2] > 0xffff) return null; // FLAG bit 18
  const div = gteDivide(h, mac[2]);
  const at = (i: number, middle: number) => {
    const ir = Math.max(-0x8000, Math.min(0x7fff, mac[i]));
    return Math.max(-0x400, Math.min(0x3ff, Math.floor((middle * 65536 + ir * div) / 65536)));
  };
  return [at(0, 0x100), at(1, 0x6c)];
}

/**
 * The fields to draw this frame. `world`: the world is drawn, so the GTE holds the camera's matrix (80060774, set at
 * 80011BB4); without it, what camera_setup_matrices left there: roll and pitch (80060754 before the yaw product),
 * without FUN_80017AF8's y scale and turned z.
 */
export function particleFields(ram: Ram, trig: Trig12, updateMask: number): ParticleField[] {
  const out: ParticleField[] = [];
  if (!(updateMask & 0x20000001)) return out;
  const flags = ram.r32(0x80062ad8 | 0);
  const streaks = flags & 0x10 ? ram.r32(0x80062a90 | 0) | 0 : 0;
  const dots = flags & 0x400000 ? ram.r32(0x80062aa0 | 0) | 0 : 0;
  if (!streaks && !dots) return out;
  const h = ram.r32(0x80060884 | 0) & 0xffff;
  let m: number[][];
  if (updateMask & 1) m = cameraMatrix(ram, trig);
  else {
    const pitch = ram.r32(0x80060800 | 0), roll = ram.r32(0x80060808 | 0);
    const [sr, cr, sp, cp] = [trig.sin(-roll), trig.cos(-roll), trig.sin(-pitch), trig.cos(-pitch)].map(s16);
    m = gteMulMatrix([[cr, s16(-sr), 0], [sr, cr, 0], [0, 0, 0x1000]], [[0x1000, 0, 0], [0, cp, s16(-sp)], [0, sp, cp]]);
  }

  if (streaks) {
    const MASK = ~0x10000; // bit 16 cleared, so x's borrow does not reach y
    const cam = [0, 1, 2].map((a) => ram.r32((0x800607f4 + 4 * a) | 0) >> 8);
    const at = ((cam[1] << 16) | (cam[0] & 0xffff)) & MASK;
    const was = ((ram.r32(0x80062a6c | 0) & MASK) - at) & MASK, wasZ = (ram.r32(0x80062a70 | 0) - cam[2]) | 0;
    const now = ((ram.r32(0x80062a74 | 0) & MASK) - at) & MASK, nowZ = (ram.r32(0x80062a78 | 0) - cam[2]) | 0;
    const moved = (was - now) | 0, movedZ = (wasZ - nowZ) | 0;
    const middle = ((((ram.r32(0x80062a88 | 0) + 2048) | 0) << 16) | 0x1000) | 0;
    const colors = [ram.r32(0x80062a7c | 0) & 0xffffff, ram.r32(0x80062a80 | 0) & 0xffffff];
    const next = randomBytes();
    const lines: number[] = [];
    for (let i = 0; i <= streaks; i++) {
      const r1 = next(), r2 = next(), r3 = next();
      const base = (r1 >>> 19) | (r2 >>> 4);
      let a = (base + was) & 0x0fff1fff, b = (base + now) & 0x0fff1fff;
      if (((a - b) | 0) !== moved) continue; // it came round the box this frame
      a = (a - middle) & MASK;
      b = (b - middle) & MASK;
      const za = ((r3 >>> 18) + wasZ) & 0x1fff, zb = ((r3 >>> 18) + nowZ) & 0x1fff;
      if (za - zb !== movedZ) continue;
      const p = project(m, [s16(a), a >> 16, za - 7168], h), q = project(m, [s16(b), b >> 16, zb - 7168], h);
      if (!p || !q) continue;
      if ((p[1] < 0 && q[1] < 0) || (p[1] > 216 && q[1] > 216) || (p[0] < 0 && q[0] < 0) || (p[0] > 511 && q[0] > 511)) continue;
      lines.push(p[0], p[1], colors[0], q[0], q[1], colors[1]);
    }
    out.push({ lines: Int32Array.from(lines), slot: ram.r32(0x80062a8c | 0) | 0, blend: (ram.r32(0x80062a84 | 0) >> 5) & 3 });
  }

  if (dots) {
    const offset = ram.r32(0x80062a94 | 0) | 0, shift = ram.r32(0x80062a98 | 0) & 31;
    const next = randomBytes();
    const lines: number[] = [];
    for (let i = 0; i <= dots; i++) {
      const r1 = next(), r2 = next(), r3 = next();
      // kept 112 away from the camera's axis; x only from the right: the game tests it after cutting it to 16 bits
      let x = (r1 >> 20) & 0xffff, z = r3 >> 20;
      if (x <= 112) x += 112;
      if (z < 0 ? z >= -112 : z <= 112) z += z < 0 ? -112 : 112;
      const grey = (next() >>> 24) | 0x40;
      const p = project(m, [s16(x), s16(((r2 >> 20) + offset) >> shift), z], h);
      if (!p || p[0] < 0 || p[0] > 511 || p[1] < 0 || p[1] > 216) continue;
      const c = grey * 0x10101;
      lines.push(p[0], p[1], c, p[0], p[1], c);
    }
    out.push({ lines: Int32Array.from(lines), slot: ram.r32(0x80062a9c | 0) | 0, blend: null });
  }
  return out;
}
