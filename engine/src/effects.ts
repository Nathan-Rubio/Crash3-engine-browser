// The two particle fields (Crash 3 addresses here), drawn by main_loop after the world and before the objects while
// g_updateMask has 1 or 0x20000000:
// - streaks (80043050 effect_draw_rain, zone flag 0x10): the stars flying past in the title sequence, and the rain and the snow of the
//   levels: semi-transparent lines from where each point was last frame to where it is now, in a box of points that
//   repeats around the camera;
// - dots (80043310, zone flag 0x400000): 1×1 grey points on a sphere around the camera, a starry sky.
// Both take their places from the same random numbers, started again every frame. 80021E94 fills their settings
// (stepEffects, from properties 0x1B5, 0x1B6 and 0x2AA of the camera's settings item).
//
// They come out in the game's screen pixels (512 across, 216 down) with the ordering-table slot they go in, for the
// view to place among the rest.
import type { Ram } from "./ram.ts";
import { cameraMatrix, gteDivide, gteRotate, type Trig12 } from "./gool/gte.ts";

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

/** The effects' part of 80021E94: 80067714-80067748. `flags` is 80067A28. */
export function stepEffects(ram: Ram, flags: number, set: EffectSettings, paused: boolean, updateMask: number): void {
  if (!(flags & 0x400000)) ram.w32(0x80067748 | 0, 0);
  else if (set.dots) {
    [0x80067748, 0x8006773c, 0x80067744, 0x80067740].forEach((at, i) => ram.w32(at | 0, set.dots![i] | 0));
  }
  if (!(flags & 0x10)) {
    ram.w32(0x80067738 | 0, 0);
    return;
  }
  const p = set.streaks;
  if (p) {
    // g_updateMask 0x10000000: the scripts give the step and the count (8006904C-80069058)
    const own = (updateMask & 0x10000000) !== 0;
    if (!paused) {
      const now = ram.r32(0x8006771c | 0), z = ram.r32(0x80067720 | 0) | 0;
      ram.w32(0x80067714 | 0, now);
      ram.w32(0x80067718 | 0, z);
      const step = own ? [0, 1, 2].map((i) => ram.r32((0x8006904c + 4 * i) | 0) | 0) : p;
      ram.w32(0x8006771c | 0, (((now >> 16) - step[1]) << 16) | ((s16(now) - step[0]) & 0xffff));
      ram.w32(0x80067720 | 0, (z - step[2]) | 0);
    }
    if (!own) ram.w32(0x80069058 | 0, p[3] | 0);
    ram.w32(0x80067730 | 0, p[4] | 0);
    ram.w32(0x80067734 | 0, p[5] | 0);
    ram.w32(0x80067738 | 0, ram.r32(0x80069058 | 0));
  }
  const c = set.colors;
  if (c) [0x80067724, 0x80067728, 0x8006772c].forEach((at, i) => ram.w32(at | 0, c[i] | 0));
}

/** The random numbers of both routines: eight new bits a time, in the top byte. */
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

/** A line an object draws with opcode 0x51 (gool/runtime.ts): two world points, their colours, and obj+0x118. */
export interface ObjectLine {
  a: number[];
  b: number[];
  colors: [number, number];
  slot: number;
}

/**
 * The lines of the objects' opcode 0x51 (Crash 3 80039C78), through the camera at 80065CB0. Drawn additively (draw
 * mode 0xE1000A20), in the slot of the first point's depth; none when either end is at depth 0.
 */
export function objectLines(ram: Ram, trig: Trig12, lines: ObjectLine[]): ParticleField[] {
  const h = ram.r32(0x80065d54 | 0) & 0xffff;
  const m = cameraMatrix(ram, trig);
  const cam = [0, 1, 2].map((i) => ram.r32((0x80065cf0 + 4 * i) | 0) >> 8);
  const out: ParticleField[] = [];
  for (const l of lines) {
    const va = l.a.map((v, i) => s16(v - cam[i])), vb = l.b.map((v, i) => s16(v - cam[i]));
    const p = project(m, va, h), q = project(m, vb, h);
    const depth = gteRotate(m, va)[2];
    if (!p || !q || depth === 0 || gteRotate(m, vb)[2] === 0) continue;
    const slot = Math.max(0, Math.min(0x7ff, l.slot + 0x770 - (depth >> 6)));
    out.push({ lines: Int32Array.from([p[0], p[1], l.colors[0], q[0], q[1], l.colors[1]]), slot, blend: 1 });
  }
  return out;
}

/**
 * The fields to draw this frame, through the camera's matrix (80065CB0), which main_loop loads whether or not it draws
 * the world (Crash 2 did only with it).
 */
export function particleFields(ram: Ram, trig: Trig12, updateMask: number): ParticleField[] {
  const out: ParticleField[] = [];
  if (!(updateMask & 0x20000001)) return out;
  const flags = ram.r32(0x80067a28 | 0);
  const streaks = flags & 0x10 ? ram.r32(0x80067738 | 0) | 0 : 0;
  const dots = flags & 0x400000 ? ram.r32(0x80067748 | 0) | 0 : 0;
  if (!streaks && !dots) return out;
  const h = ram.r32(0x80065d54 | 0) & 0xffff;
  const m = cameraMatrix(ram, trig);

  if (streaks) {
    const MASK = ~0x10000; // bit 16 cleared, so x's borrow does not reach y
    const cam = [0, 1, 2].map((a) => ram.r32((0x80065cf0 + 4 * a) | 0) >> 8);
    const at = ((cam[1] << 16) | (cam[0] & 0xffff)) & MASK;
    const was = ((ram.r32(0x80067714 | 0) & MASK) - at) & MASK, wasZ = (ram.r32(0x80067718 | 0) - cam[2]) | 0;
    const now = ((ram.r32(0x8006771c | 0) & MASK) - at) & MASK, nowZ = (ram.r32(0x80067720 | 0) - cam[2]) | 0;
    const moved = (was - now) | 0, movedZ = (wasZ - nowZ) | 0;
    // the box is 32768 wide and deep and 16384 high, around the camera (Crash 2: 8192 and 4096, and a y offset)
    const middle = 0x20004000;
    const colors = [ram.r32(0x80067724 | 0) & 0xffffff, ram.r32(0x80067728 | 0) & 0xffffff];
    const next = randomBytes();
    const lines: number[] = [];
    for (let i = 0; i <= streaks; i++) {
      const r1 = next(), r2 = next(), r3 = next();
      const base = (r1 >>> 17) | (r2 >>> 2);
      let a = (base + was) & 0x3fff7fff, b = (base + now) & 0x3fff7fff;
      if (((a - b) | 0) !== moved) continue; // it came round the box this frame
      a = (a - middle) & MASK;
      b = (b - middle) & MASK;
      const za = ((r3 >>> 17) + wasZ) & 0x7fff, zb = ((r3 >>> 17) + nowZ) & 0x7fff;
      if (za - zb !== movedZ) continue;
      const p = project(m, [s16(a), a >> 16, za - 0x4000], h), q = project(m, [s16(b), b >> 16, zb - 0x4000], h);
      if (!p || !q) continue;
      if ((p[1] < 0 && q[1] < 0) || (p[1] > 216 && q[1] > 216) || (p[0] < 0 && q[0] < 0) || (p[0] > 511 && q[0] > 511)) continue;
      lines.push(p[0], p[1], colors[0], q[0], q[1], colors[1]);
    }
    out.push({ lines: Int32Array.from(lines), slot: ram.r32(0x80067734 | 0) | 0, blend: (ram.r32(0x8006772c | 0) >> 5) & 3 });
  }

  if (dots) {
    const offset = ram.r32(0x8006773c | 0) | 0, shift = ram.r32(0x80067740 | 0) & 31;
    const next = randomBytes();
    const lines: number[] = [];
    for (let i = 0; i <= dots; i++) {
      const r1 = next(), r2 = next(), r3 = next();
      // a direction with y upward only, brought to about 4096 long: the largest side plus a quarter of the others
      const x = r1 >> 20, y = Math.abs((r2 >> 20) >> shift), z = r3 >> 20;
      const sides = [Math.abs(x), y, Math.abs(z)];
      const far = Math.max(...sides), low = Math.min(sides[0], y), mid = Math.min(Math.max(sides[0], y), sides[2]);
      const long = far + (low >> 2) + (mid >> 2);
      const k = long ? Math.trunc(0x1000000 / long) : -1; // the MIPS divide by 0
      const grey = (next() >>> 24) | 0x40;
      const p = project(m, [s16((x * k) >> 12), s16(((y * k) >> 12) + offset), s16((z * k) >> 12)], h);
      if (!p || p[0] < 0 || p[0] > 511 || p[1] < 0 || p[1] > 216) continue;
      const c = grey * 0x10101;
      lines.push(p[0], p[1], c, p[0], p[1], c);
    }
    out.push({ lines: Int32Array.from(lines), slot: ram.r32(0x80067744 | 0) | 0, blend: null });
  }
  return out;
}
