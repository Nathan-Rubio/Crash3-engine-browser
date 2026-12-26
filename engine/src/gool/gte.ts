// The parts of the PlayStation's geometry coprocessor (GTE) the GOOL runtime needs, and the camera matrix the game
// gives it (camera_setup_matrices 80017BC4). Exact to the hardware where it matters for the results: 16-bit
// saturation of IR, the unsigned Newton-Raphson division of RTPS and its screen-coordinate limits.
//
// camera_setup_matrices builds 80060754 = Rz(−roll) · Rx(−pitch) · Ry(−yaw) (MulMatrix 8004ECB8, each product >> 12
// and saturated to 16 bits) from g_cameraRot (80060800 pitch, 80060804 yaw, 80060808 roll), then 80060774 =
// that matrix with row 1 × −5 >> 3 and row 2 negated (FUN_80017AF8): the camera matrix the projections use, with a zero
// translation (80060130 +0x14, cleared by FUN_8001798C). The projection distance H is 80060884 (SetGeomScreen,
// camera_set_path's property 0x130, 0x120 at a reset), the screen offset (SetGeomOffset) 0x100 + 8006CC20 across and
// 0x6C + 8006CC24 + (8006CB78 >> 8) down.
import type { Ram } from "../ram.ts";

const sat16 = (v: number) => (v < -0x8000 ? -0x8000 : v > 0x7fff ? 0x7fff : v);
const s16 = (v: number) => (v << 16) >> 16;

/** The GTE's reciprocal table (UNR), 257 entries. */
const UNR = Array.from({ length: 0x101 }, (_, i) => Math.max(0, Math.floor((Math.floor(0x40000 / (i + 0x100)) + 1) / 2) - 0x101));

/** RTPS's division H / SZ3 (unsigned Newton-Raphson), 0x1FFFF when it overflows. */
export function gteDivide(h: number, sz: number): number {
  if (h >= sz * 2) return 0x1ffff;
  const z = Math.clz32(sz) - 16;
  const n = h * 2 ** z;
  let d = sz << z;
  const u = UNR[(d - 0x7fc0) >> 7] + 0x101;
  d = Math.floor((0x2000080 - d * u) / 256);
  d = Math.floor((0x0000080 + d * u) / 256);
  return Math.min(0x1ffff, Math.floor((n * d + 0x8000) / 65536));
}

/** A rotation matrix (rows of three 16-bit numbers) times a vector, >> 12 (MVMVA sf = 1), as 32-bit results. */
export function gteRotate(m: number[][], v: number[]): number[] {
  return m.map((row) => Math.floor((row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) / 4096));
}

/** MulMatrix (8004ECB8): a × b column by column, each element >> 12 and saturated to 16 bits. */
export function gteMulMatrix(a: number[][], b: number[][]): number[][] {
  const out = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let j = 0; j < 3; j++) {
    const col = gteRotate(a, [b[0][j], b[1][j], b[2][j]]);
    for (let i = 0; i < 3; i++) out[i][j] = sat16(col[i]);
  }
  return out;
}

export interface Projection {
  /** screen x and y (SXY2, limited to −0x400..0x3FF) */
  sx: number;
  sy: number;
  /** depth (SZ3, 0..0xFFFF) */
  sz: number;
}

/** RTPS: rotate (translation 0), then project with distance h and offsets ofx / ofy (pixels). */
export function gteRtps(m: number[][], v: number[], h: number, ofx: number, ofy: number): Projection {
  const mac = gteRotate(m, v);
  const ir = mac.map(sat16);
  const sz = Math.max(0, Math.min(0xffff, mac[2]));
  const div = gteDivide(h & 0xffff, sz);
  const lim = (x: number) => (x < -0x400 ? -0x400 : x > 0x3ff ? 0x3ff : x);
  return {
    sx: lim(Math.floor((ofx * 65536 + ir[0] * div) / 65536)),
    sy: lim(Math.floor((ofy * 65536 + ir[1] * div) / 65536)),
    sz,
  };
}

/** sin and cos of the game's 12-bit angles. */
export interface Trig12 {
  sin(a: number): number;
  cos(a: number): number;
}

/** The camera matrix 80060774 from the camera angles in RAM (camera_setup_matrices 80017BC4, FUN_80017AF8). */
export function cameraMatrix(ram: Ram, t: Trig12): number[][] {
  const pitch = ram.r32(0x80065cfc | 0), yaw = ram.r32(0x80065d00 | 0), roll = ram.r32(0x80065d04 | 0);
  const sr = s16(t.sin(-roll)), cr = s16(t.cos(-roll));
  const sp = s16(t.sin(-pitch)), cp = s16(t.cos(-pitch));
  const sy = s16(t.sin(-yaw)), cy = s16(t.cos(-yaw));
  let m = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 0x1000]].map((r) => r.map(s16));
  m = gteMulMatrix(m, [[0x1000, 0, 0], [0, cp, s16(-sp)], [0, sp, cp]]);
  m = gteMulMatrix(m, [[cy, 0, sy], [0, 0x1000, 0], [s16(-sy), 0, cy]]);
  m = [m[0], m[1].map((v) => s16(Math.floor((v * -5) / 8))), m[2].map((v) => s16(-v))];
  // Crash 3's main_loop (80011B00) clears the low two bits of every element before it draws the world, and the scripts
  // and objects that run after it read the matrix that way
  const zone = ram.r32(0x80065d5c | 0);
  if (!(ram.r32(0x80068f1c | 0) & 1) || !zone || !ram.r32(ram.r32(zone + 0x10))) return m;
  return m.map((row) => row.map((v) => v & ~3));
}

/** A world position (x.8, as obj+0x60) relative to g_cameraPos (800607F4), as the 16-bit vector the GTE gets. */
export function cameraRelative(ram: Ram, p: number[]): number[] {
  return [0, 1, 2].map((i) => s16((p[i] - ram.r32((0x80065cf0 | 0) + 4 * i)) >> 8));
}

/** The projection distance (80060884) and the screen offsets the game sets with them. */
export function screenSetup(ram: Ram, shake: number): { h: number; ofx: number; ofy: number } {
  return {
    h: ram.r32(0x80065d54 | 0),
    ofx: 0x100 + ram.r32(0x80068fa8 | 0),
    // the shake as camera_setup_matrices found it (8006CB78 >> 8), before it stepped it on
    ofy: 0x6c + ram.r32(0x80068fac | 0) + shake,
  };
}
