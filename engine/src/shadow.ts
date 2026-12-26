// The real shadows of Crash 3 (FUN_8001CD80, run by main_loop after object_draw_queue_flush): the shadow object ShadC
// is a flat sprite of two pieces on the ground, and the game draws its parent's model into that sprite's texture every
// frame, seen from under the ground: a silhouette of 64 x 64 16-bit pixels, which the sprite reads as 256 x 64 texels of
// 4 bits. The words at 800690C4 and 800691E0 are the shadow objects, one for each of two textures. The model goes through
// the queue again with emitter kind 5 (8003FC18): every triangle flat in 0x204088, which is the pixel 0x1111, so four
// texels of palette entry 1; what the model does not cover is 0, see-through.
import { cosSin } from "./objmesh.ts";
import type { Ram } from "./ram.ts";
import { textureAt, tpagOf } from "./sprites.ts";

const SHADOWS = [0x800690c4 | 0, 0x800691e0 | 0];
const DISTANCE = 0x1eb; // the projection distance (FUN_8004F724)
const SILHOUETTE = 1; // the palette entry of the pixel 0x1111

/** Where a shadow's texture is: its page and the rectangle, x and width in bytes. */
export interface ShadowTexture { tpag: number; x: number; y: number; width: number; height: number }

/** The rectangle FUN_8001832C (mode 1, for 4-bit textures) works out from the first piece of the sprite's record. */
function shadowTexture(ram: Ram, obj: number): ShadowTexture | null {
  const rec = ram.r32(obj + 0xe8);
  const kind = ram.u8at(rec);
  if (kind !== 2 && kind !== 5) return null;
  const [a, , b, page, c] = textureAt(ram, rec + (kind === 5 ? 12 : 8) + 4);
  if ((page >> 7) & 3) return null;
  const us = [a, b, c].map((w) => w & 0xff), vs = [a, b, c].map((w) => w >>> 8);
  const u = Math.min(...us), v = Math.min(...vs);
  return {
    tpag: tpagOf(ram, rec + 4),
    x: (page & 0xf) * 128 + (u >> 2) * 2,
    y: v,
    width: ((Math.max(...us) - u + 1) >> 2) * 2,
    height: Math.max(...vs) - v + 1,
  };
}

/**
 * The shadows to draw this frame: each shadow object with the object it belongs to. (main_loop also wants 800691FC to be
 * -1: the frame counter of the game's loading screen, which our engine does not have.)
 */
export function shadowPairs(ram: Ram): { shadow: number; owner: number }[] {
  const out: { shadow: number; owner: number }[] = [];
  for (const at of SHADOWS) {
    const shadow = ram.r32(at);
    if (!shadow || !ram.r32(shadow + 0xe8) || ram.r32(shadow + 0xac) & 0x100) continue;
    const owner = ram.r32(shadow + 0x44);
    // gool_object_render keeps the owner's draw record only under its flag 0x10000000
    if (!owner || !(ram.r32(owner + 0xac) & 0x10000000)) continue;
    const anim = ram.r32(owner + 0xe8);
    if (anim && ram.u8at(anim) === 1) out.push({ shadow, owner });
  }
  return out;
}

/**
 * The silhouette of `points` (three corners of x, y, z to a triangle, in the model's space, with the object's `matrix`,
 * column-major) as the bytes of its rectangle. The camera is under the shadow object, 6800 below (9600 where the owner's
 * +0x100 has 0x10), looking up, turned with it.
 */
export function drawShadow(ram: Ram, shadow: number, owner: number, points: Float32Array, matrix: Float32Array): { at: ShadowTexture; bytes: Uint8Array } | null {
  const at = shadowTexture(ram, shadow);
  if (!at || at.width <= 0) return null;
  const w = at.width >> 1, h = at.height;
  const [c, s] = cosSin(ram, -ram.r32(shadow + 0x70)).map((v) => v / 4096);
  const below = ram.r32(owner + 0x100) & 0x10 ? 0x258000 : 0x1a9000;
  const eye = [ram.r32(shadow + 0x60) >> 8, (ram.r32(shadow + 0x64) - below) >> 8, ram.r32(shadow + 0x68) >> 8];
  const bytes = new Uint8Array(at.width * h);
  const pixel = SILHOUETTE * 0x11;
  const x = [0, 0, 0], y = [0, 0, 0];
  for (let t = 0; t + 8 < points.length; t += 9) {
    let seen = true;
    for (let k = 0; k < 3; k++) {
      const [px, py, pz] = [points[t + 3 * k], points[t + 3 * k + 1], points[t + 3 * k + 2]];
      const p = [0, 1, 2].map((r) => matrix[r] * px + matrix[4 + r] * py + matrix[8 + r] * pz + matrix[12 + r] - eye[r]);
      // the rows of (a quarter turn about x) times (the turn about y): (c, 0, s), (s, 0, -c), (0, 1, 0)
      const depth = p[1];
      if (depth <= 0) seen = false;
      x[k] = Math.floor((w >> 1) + ((c * p[0] + s * p[2]) * DISTANCE) / depth);
      y[k] = Math.floor((h >> 1) + ((s * p[0] - c * p[2]) * DISTANCE) / depth);
    }
    if (seen) fill(x, y, w, h, (i) => (bytes[2 * i] = bytes[2 * i + 1] = pixel));
  }
  return { at, bytes };
}

/** The pixels of a triangle as the GPU covers them: left and top edges in, right and bottom edges out. */
function fill(x: number[], y: number[], w: number, h: number, put: (index: number) => void): void {
  const area = (x[1] - x[0]) * (y[2] - y[0]) - (y[1] - y[0]) * (x[2] - x[0]);
  if (!area) return;
  const order = area > 0 ? [0, 1, 2] : [0, 2, 1];
  const edges = order.map((a, i) => {
    const b = order[(i + 1) % 3];
    const dx = x[b] - x[a], dy = y[b] - y[a];
    return { x: x[a], y: y[a], dx, dy, least: dy < 0 || (dy === 0 && dx > 0) ? 0 : 1 };
  });
  const [x0, x1] = [Math.max(0, Math.min(...x)), Math.min(w - 1, Math.max(...x))];
  const [y0, y1] = [Math.max(0, Math.min(...y)), Math.min(h - 1, Math.max(...y))];
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      if (edges.every((e) => e.dx * (py - e.y) - e.dy * (px - e.x) >= e.least)) put(py * w + px);
    }
  }
}
