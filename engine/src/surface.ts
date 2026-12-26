// The surfaces main_loop draws around the camera in the levels without scenery (WGEO) of their own:
// - the sea (FUN_80043FFC, zone flag 0x1000000: levels 0D 19 21 27, and 0E and 1C, where it is a ceiling), 48 x 48 cells
//   of 1024 units. Each corner has a height and texture place from 28 frames of 32 x 32 waves (entries Wat1R, Wat2R), 8
//   steps from one to the next; a map of 256 x 255 cells (Wat3R, Wat6R, Wat9R, WatCR) says how high the waves are
//   (bits 0-4), and in bits 5-7 whether the cell is water, none, or half of it;
// - the lines of buoys on it (FUN_800452A0), not in 0E and 1C;
// - the wake of the jet ski (FUN_8005D370);
// - the ground under the flying levels (FUN_800435DC, flag 0x10000000: 05 13 17 1F), 48 x 48 cells of 4096 units from a
//   map of 64 x 64 heights and colours that repeats (entries Ter1R-Ter4R).
// The game draws only the cells in front of the camera (tables 8005D2E8 and 8005D31C) in one of four orders by its
// yaw; here every cell is made, and the depth buffer sorts them.
import type { WakePiece } from "./gool/waves.ts";
import { entryName, type Nsf } from "./nsf.ts";

/** Bytes to a corner: x y z (floats, world units), r g b a, then u, v, CLUT word, texture page word (16 bits each). */
export const SURFACE_STRIDE = 24;

/**
 * One draw. `pass`: "opaque"; "darken" = untextured, taken away from the picture; else the blend mode (0-3) of the
 * texels that have the top bit, the others being opaque. `nearer`: how much nearer the depth test sees it.
 */
export interface SurfaceDraw { pass: "opaque" | "darken" | 0 | 1 | 2 | 3; tpag: number; data: ArrayBuffer; nearer: number }

type Point = [number, number, number];
interface Corner { at: Point; grey: number; color: [number, number, number]; uv: number }

class Mesh {
  private bytes = new ArrayBuffer(SURFACE_STRIDE * 6 * 256);
  private view = new DataView(this.bytes);
  private used = 0;
  corner(at: Point, r: number, g: number, b: number, uv: number, clut: number, page: number): void {
    if (this.used + SURFACE_STRIDE > this.bytes.byteLength) {
      const more = new ArrayBuffer(this.bytes.byteLength * 2);
      new Uint8Array(more).set(new Uint8Array(this.bytes));
      this.bytes = more;
      this.view = new DataView(more);
    }
    const v = this.view, o = this.used;
    v.setFloat32(o, at[0], true);
    v.setFloat32(o + 4, at[1], true);
    v.setFloat32(o + 8, at[2], true);
    v.setUint32(o + 12, (r | (g << 8) | (b << 16) | 0xff000000) >>> 0, true);
    v.setUint16(o + 16, uv & 0xff, true);
    v.setUint16(o + 18, (uv >> 8) & 0xff, true);
    v.setUint16(o + 20, clut, true);
    v.setUint16(o + 22, page, true);
    this.used += SURFACE_STRIDE;
  }
  get empty(): boolean { return !this.used; }
  get data(): ArrayBuffer { return this.bytes.slice(0, this.used); }
}

/** The two triangles the GPU makes of a four-sided polygon. */
const QUAD = [0, 1, 2, 1, 3, 2];
/** The distance the fades go by: the longer of |x| and |z| and a quarter of the other, in quarters of a world unit. */
function distance(x: number, z: number): number {
  const a = Math.abs(x) >> 2, b = Math.abs(z) >> 2;
  return a > b ? a + (b >> 2) : b + (a >> 2);
}
/** The GTE's DPCS (0x780010) for one colour byte toward another. */
const mix = (from: number, to: number, ir0: number) => ((from * 65536 + (to - from) * 16 * ir0) >> 12) >> 4;

interface SpriteFrame { uv: [number, number, number, number]; clut: number; page: number }
/** Texture frames (16 bytes each, after an 8-byte head with the page's entry ID at 4). */
interface SpriteSheet { tpag: number; frames: SpriteFrame[] }
function spriteSheet(item: Uint8Array): SpriteSheet {
  const v = new DataView(item.buffer, item.byteOffset, item.byteLength);
  const frames: SpriteFrame[] = [];
  for (let o = 8; o + 16 <= item.byteLength; o += 16) {
    const h = (at: number) => v.getUint16(o + at, true);
    frames.push({ uv: [h(4), h(8), h(12), h(14)], clut: h(6), page: h(10) });
  }
  return { tpag: v.getUint32(4, true), frames };
}
const words = (item: Uint8Array) => {
  const v = new DataView(item.buffer, item.byteOffset, item.byteLength);
  return Int32Array.from({ length: item.byteLength >> 2 }, (_, i) => v.getInt32(4 * i, true));
};

// world_render_mode_from_zone (80021E94) picks the entries by level
const GROUND: Record<number, string> = { 0x05: "Ter4R", 0x13: "Ter1R", 0x17: "Ter2R", 0x1f: "Ter3R" };
const SEA: Record<number, [string, string]> = {
  0x0d: ["Wat3R", "Wat5R"], 0x19: ["Wat6R", "Wat8R"], 0x21: ["Wat9R", "WatBR"], 0x27: ["WatCR", "WatER"],
};
const CEILING = -4800; // 8006774C in levels 0E and 1C

const SEA_CELL = 1024, GROUND_CELL = 4096, CELLS = 48;

/**
 * FUN_8005D370: the wake, 7 strips on each side of the jet ski between its 8 pieces. The colour is the piece's strength
 * at the outer edge, less for the older ones, and black at the inner one; 8 textures take turns.
 */
function wakeDraws(pieces: WakePiece[], sheet: SpriteSheet, timer: number): SurfaceDraw[] {
  const meshes = new Map<number, Mesh>();
  for (let i = 0; i < 7; i++) {
    for (const side of [0, 1]) {
      const frame = sheet.frames[(i - timer + 4 * side) & 7];
      const mode = (frame.page >> 5) & 3;
      let mesh = meshes.get(mode);
      if (!mesh) meshes.set(mode, (mesh = new Mesh()));
      const [near, far] = [pieces[i], pieces[i + 1]];
      const corners = [near.points[2 * side], near.points[2 * side + 1], far.points[2 * side], far.points[2 * side + 1]];
      const shade = (strength: number) => mix(0, 128, Math.max(0, strength));
      const greys = [0, shade(near.strength[side] - 512 * i), 0, shade(far.strength[side] - 512 * (i + 1))];
      for (const k of QUAD) mesh.corner(corners[k], greys[k], greys[k], greys[k], frame.uv[k], frame.clut, frame.page);
    }
  }
  return [...meshes].map(([pass, m]) => ({ pass: pass as 0 | 1 | 2 | 3, tpag: sheet.tpag, data: m.data, nearer: 0 }));
}

/** The level's sea or ground, made anew for every frame; null in a level that has neither. */
export class Surface {
  private ground: { sheet: SpriteSheet; map: Int32Array } | null = null;
  private sea: {
    frames: Int32Array[];
    sheet: SpriteSheet;
    /** Wat3R...; null: water everywhere, with waves of 16. */
    map: Uint8Array | null;
    /** Rows of (column, kind) pairs, and the frames of the buoys. */
    buoys: { rows: DataView; sheet: SpriteSheet } | null;
    wake: SpriteSheet | null;
    level: number;
  } | null = null;

  static of(nsf: Nsf, level: number): Surface | null {
    const named = (name: string) => [...nsf.entries.values()].find((e) => entryName(e.eid) === name)?.items ?? null;
    const s = new Surface();
    const ground = GROUND[level] ? named(GROUND[level]) : null;
    if (ground) s.ground = { sheet: spriteSheet(ground[0]), map: words(ground[1]) };
    const first = named("Wat1R"), second = named("Wat2R");
    if (first && second) {
      const frames = [...first.slice(0, 14), ...second.slice(0, 14)].map(words);
      const own = SEA[level]?.map(named);
      if (own?.[0] && own[1]) {
        const [map, more] = own as Uint8Array[][];
        const rows = new DataView(more[0].buffer, more[0].byteOffset, more[0].byteLength);
        s.sea = { frames, sheet: spriteSheet(more[3]), map: map[0], buoys: { rows, sheet: spriteSheet(more[1]) }, wake: spriteSheet(more[2]), level: 0 };
      } else if (second[14]) s.sea = { frames, sheet: spriteSheet(second[14]), map: null, buoys: null, wake: null, level: CEILING };
    }
    return s.ground || s.sea ? s : null;
  }

  /**
   * This frame's draws, in order, for the zone flags (80067A28) and g_gameTimer. `eye`: the camera; `right` and `up`: its
   * axes, for the buoys, which face the screen; `h`: the projection distance; `wake`: Waves.wake, when Crash is on the
   * jet ski.
   */
  draws(flags: number, timer: number, eye: number[], right: number[], up: number[], h: number, wake: WakePiece[] | null = null): SurfaceDraw[] {
    const at = eye.map(Math.floor);
    const out: SurfaceDraw[] = [];
    if (flags & 0x1000000 && this.sea) {
      out.push(...this.seaDraws(timer, at, right, up, h));
      if (wake && this.sea.wake) out.push(...wakeDraws(wake, this.sea.wake, timer));
    }
    if (flags & 0x10000000 && this.ground) out.push(...this.groundDraws(at));
    return out;
  }

  /** The place in the cell map: the row past the last goes by the first one's (80044700). */
  private cell(column: number, row: number): number {
    const map = this.sea!.map;
    if (!map) return 0x30;
    column &= 0xff;
    row &= 0xff;
    return map[row === 0xff ? column : (row << 8) | column];
  }

  /** The height of the waves at a corner, in eighths of a world unit >> 5 (8004478C): times 8 is world units. */
  private wave(column: number, row: number, timer: number): number {
    const { frames } = this.sea!;
    const step = timer % 224, n = ((row & 31) << 5) | (column & 31);
    const a = frames[step >> 3][n] >> 24, b = frames[((step >> 3) + 1) % 28][n] >> 24;
    const amp = this.sea!.map ? this.cell(column, row) & 0x1f : 16;
    return ((a * 8 + (step & 7) * (b - a)) * amp) >> 7;
  }

  private seaDraws(timer: number, eye: number[], right: number[], up: number[], h: number): SurfaceDraw[] {
    const { frames, sheet, level, buoys, map } = this.sea!;
    const texture = sheet.frames[0];
    const step = timer % 224, ir0 = (step & 7) << 9;
    const now = frames[step >> 3], next = frames[((step >> 3) + 1) % 28];
    // the columns are counted from 25600 left of the camera but drawn from 24576 (800440D4, 800440E8): so the sea is a
    // cell to the right of the heights the objects float at (800450D4), and its cells stand on their map's places
    const x0 = (eye[0] - 25600) >> 10, z0 = (eye[2] - 24576) >> 10;
    const corners: Corner[] = [];
    for (let r = 0; r <= CELLS; r++) {
      for (let c = 0; c <= CELLS; c++) {
        const n = (((z0 + r) & 31) << 5) | ((x0 + c) & 31);
        const a = now[n], b = next[n];
        const byte = (s: number) => mix((a >>> s) & 0xff, (b >>> s) & 0xff, ir0);
        const at: Point = [(x0 + c + 1) * SEA_CELL, level + 8 * this.wave(x0 + c, z0 + r, timer), (z0 + r) * SEA_CELL];
        // red and green are the place in the texture, blue the brightness; gone at 6144 quarters
        const past = distance(at[0] - eye[0], at[2] - eye[2]) - 2048;
        const bright = byte(16) << 4;
        const grey = past < 0 ? bright >> 5 : past < 4096 ? ((4096 - past) * bright) >> 17 : 0;
        corners.push({ at, grey, color: [grey, grey, grey], uv: (texture.uv[0] + (byte(0) | (byte(8) << 8))) & 0xffff });
      }
    }
    const mesh = new Mesh();
    for (let r = 0; r < CELLS; r++) {
      for (let c = 1; c <= CELLS; c++) {
        const i = r * (CELLS + 1) + c;
        const four = [corners[i - 1], corners[i + CELLS], corners[i], corners[i + CELLS + 1]];
        const kind = map ? this.cell(x0 + c, z0 + r) : 0x20;
        let parts = QUAD;
        // half cells (80044A68): bits 5 and 6 are the corner left out
        if (kind & 0x80) parts = [[1, 2, 3], [0, 1, 3], [0, 1, 2], [0, 2, 3]][(kind >> 5) & 3];
        else if (!(kind >> 5)) continue;
        if (!parts.some((p) => four[p].grey)) continue;
        for (const p of parts) mesh.corner(four[p].at, ...four[p].color, four[p].uv, texture.clut, texture.page);
      }
    }
    // the page word's blend bits are set to 1, added (800440A4)
    const out: SurfaceDraw[] = mesh.empty ? [] : [{ pass: 1, tpag: sheet.tpag, data: mesh.data, nearer: 0 }];
    if (buoys) out.push(...this.buoyDraws(timer, eye, right, up, h));
    return out;
  }

  /** FUN_800452A0: rows of buoys, red or yellow, a sprite on every corner of the grid that a run covers. */
  private buoyDraws(timer: number, eye: number[], right: number[], up: number[], h: number): SurfaceDraw[] {
    const { rows, sheet } = this.sea!.buoys!;
    const x0 = (eye[0] - 0xc000) >> 10, z0 = (eye[2] - 0xc000) >> 10;
    const [left, last] = [Math.max(0, x0), Math.min(256, x0 + 96)];
    const [top, bottom] = [Math.max(0, z0), Math.min(254, z0 + 96)];
    const meshes = new Map<number, Mesh>();
    const put = (column: number, row: number, kind: number) => {
      const at: Point = [column * SEA_CELL, 8 * this.wave(column, row, timer), row * SEA_CELL];
      const past = distance(at[0] - eye[0], at[2] - eye[2]) - 4096;
      if (past >= 8192) return;
      const ir0 = past < 0 ? 0 : past >> 1;
      const frame = sheet.frames[past < 0 ? (2 * row + column + (timer >> 1)) & 15 : 16];
      const size = past < 0 ? 21600 : (21600 * (8192 - ir0)) >> 13;
      const half = (4 * size) / h;
      const [r, g, b] = (kind === 1 ? [0x80, 0x80, 0x28] : [0x80, 0x28, 0x28]).map((v) => mix(v, 0, ir0));
      const mode = (frame.page >> 5) & 3;
      let mesh = meshes.get(mode);
      if (!mesh) meshes.set(mode, (mesh = new Mesh()));
      const corner = (k: number): Point => {
        const [sx, sy] = [k & 1 ? half : -half, k & 2 ? -half : half];
        return [0, 1, 2].map((a) => at[a] + sx * right[a] + sy * up[a]) as Point;
      };
      for (const k of QUAD) mesh.corner(corner(k), r, g, b, frame.uv[k], frame.clut, frame.page);
    };
    for (let row = top; row <= bottom; row++) {
      const end = rows.getUint16(2 * row + 2, true);
      let o = rows.getUint16(2 * row, true);
      if (o === end) continue;
      let from = rows.getUint8(o), kind = rows.getUint8(o + 1);
      while (o !== end) {
        o += 2;
        const to = o < rows.byteLength ? rows.getUint8(o) : 0; // the last run ends at the next row's first column, as in the game
        if (from > last) break;
        if (kind && (from >= left || to >= left)) {
          let c = from;
          do put(c++, row, kind);
          while (c <= last && c < to);
        }
        from = to;
        if (o !== end) kind = rows.getUint8(o + 1);
      }
    }
    // their slots start 36 nearer than the world's (1940 for 1904)
    return [...meshes].map(([pass, m]) => ({ pass: pass as 0 | 1 | 2 | 3, tpag: sheet.tpag, data: m.data, nearer: 36 * 32 }));
  }

  private groundDraws(eye: number[]): SurfaceDraw[] {
    const { sheet, map } = this.ground!;
    const x0 = (eye[0] - 0x39000) >> 12, z0 = (eye[2] - 0x38000) >> 12;
    const corners: Corner[] = [];
    for (let r = 0; r <= CELLS; r++) {
      for (let c = 0; c <= CELLS; c++) {
        const word = map[(((z0 + r) & 63) << 6) | ((x0 + c) & 63)];
        const at: Point = [(x0 + c + 33) * GROUND_CELL, 32 * (word >>> 24), (z0 + r + 32) * GROUND_CELL];
        // fades out between 16384 and 20480 quarters: `grey` of the picture behind it is taken away, 128 for all
        const past = distance(at[0] - eye[0], at[2] - eye[2]) - 0x4000;
        const ir0 = Math.min(Math.max(past, 0), 4096);
        const color = [0, 8, 16].map((s) => (ir0 === 4096 ? 0 : mix((word >>> s) & 0xff, 0, ir0))) as Corner["color"];
        corners.push({ at, grey: (4096 - ir0) >> 5, color, uv: past });
      }
    }
    const solid = new Mesh();
    // the fading ring in steps of a cell, to go from the farthest to the nearest: each cell first darkens what is
    // behind it, then is added to it
    const rings = Array.from({ length: 8 }, () => ({ dark: new Mesh(), light: new Mesh() }));
    for (let r = 0; r < CELLS; r++) {
      for (let c = 1; c <= CELLS; c++) {
        const i = r * (CELLS + 1) + c;
        const four = [corners[i - 1], corners[i + CELLS], corners[i], corners[i + CELLS + 1]];
        const texture = sheet.frames[(((z0 + r) & 7) << 3) | ((x0 + c) & 7)];
        const full = four.every((k) => k.grey === 128);
        if (!full && four.every((k) => k.color.every((v) => !v))) continue;
        const ring = full ? null : rings[Math.min(7, (Math.max(0, Math.min(...four.map((k) => k.uv)) + 2048)) >> 10)];
        // half see-through turns the page's blend bits over: 3 (none) into 1, added (80043F14)
        const page = full ? texture.page : texture.page ^ 0x40;
        for (const p of QUAD) {
          (ring?.light ?? solid).corner(four[p].at, ...four[p].color, texture.uv[p], texture.clut, page);
          ring?.dark.corner(four[p].at, four[p].grey, four[p].grey, four[p].grey, 0, 0, 0);
        }
      }
    }
    const out: SurfaceDraw[] = [];
    if (!solid.empty) out.push({ pass: "opaque", tpag: sheet.tpag, data: solid.data, nearer: 0 });
    for (const { dark, light } of rings.reverse()) {
      if (dark.empty) continue;
      out.push({ pass: "darken", tpag: sheet.tpag, data: dark.data, nearer: 0 }, { pass: 1, tpag: sheet.tpag, data: light.data, nearer: 0 });
    }
    return out;
  }
}
