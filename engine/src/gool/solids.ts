// Crash 2's solid objects, ported from SCUS_941.54 (see CRASH2_RE_NOTES.md, "Solid objects and touches").
//
// Each frame, objects with +0xAC & 0x10 near the player put the collision boxes of their animation frame into a list
// (FUN_8002C324, from gool_object_physics; the list is reset by gool_frame_reset? 8002CA98 at the start of
// gool_update_all). Moving objects then stand on them (collide_object_floors 8002A554), are stopped by them
// (collide_object_walls 8002D6E4) and bump them from below (collide_ceiling_scan 8002B57C): those live in collision.ts
// and use the tests here. Event selectors 1-5 (FUN_8001CEDC) and misc sub-op 14 register an object for a moment to
// test its box and take it off the list again (FUN_8002CA1C), as the game does.
//
// The list is kept where the game keeps it, so its quirks carry over: 0x60 entries at most (a 97th replaces the last
// one; 0x48 in Crash 3), and a selector test that finds no box for the sender still takes two entries off the list.
//
// Box entries (8 words for kind 0, 0x11 for kind 1): +0 kind, +4 object, +8..+0x1C the box x0, y0, z0, x1, y1, z1. Kind 1
// (a box turned with the object's matrix; only 11 boxes on the disc, in 5 platform animations) keeps its local box
// there, the position at +0x20 and the world-aligned box around it at +0x2C.
import type { GoolRuntime } from "./runtime.ts";
import type { ObjectPhysics } from "./physics.ts";

export const NONE = -999999999; // the game's "nothing found" (0xC4653601)

/** A box's six faces as corner numbers (8005BBB8), each in order around the face. */
export const BOX_FACES = [5, 6, 7, 4, 6, 2, 3, 7, 2, 1, 0, 3, 1, 5, 4, 0, 1, 2, 6, 5, 4, 7, 3, 0];
/** The box edge from each face corner to the next (8005BC98): edges 0-11 are the face edges of faces 0-3 in order. */
export const BOX_EDGES = [0, 1, 2, 10, 3, 4, 5, 1, 6, 7, 8, 4, 9, 10, 11, 7, 6, 3, 0, 9, 2, 5, 8, 11];

/** C division (rounds toward zero). */
const cdiv = (a: number, b: number) => (a / b) | 0;

const S = {
  next: 0x80068ef0 | 0, // where the next entry goes
  count: 0x80068ef4 | 0,
  list: 0x80069228 | 0, // pointers to the entries, in the order they were added
  buffer: 0x80069348 | 0, // the entries themselves (0x900 bytes)
  player: 0x80060a90 | 0,
};
/** Crash 3 (solid_register 8002D0E8): 72 entries, and 0x240 words of them. */
const MAX = 0x48, WORDS = 0x240;

/** A box as six numbers: x0, y0, z0, x1, y1, z1. */
export type Box = number[];

/** FUN_80030EC0: boxes `a` and `b` overlap (the edges as the game compares them). */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a[1] <= b[4] && b[1] < a[4] && b[0] < a[3] && b[2] < a[5] && a[0] <= b[3] && a[2] <= b[5];
}

/** FUN_80030D98: point `p` is inside box `b` (min edges in, max edges out). */
export function pointInBox(p: number[], b: Box): boolean {
  return b[0] <= p[0] && b[1] <= p[1] && b[2] <= p[2] && p[0] < b[3] && p[1] < b[4] && p[2] < b[5];
}

export class SolidObjects {
  private readonly rt: GoolRuntime;
  private readonly physics: ObjectPhysics;

  constructor(rt: GoolRuntime, physics: ObjectPhysics) {
    this.rt = rt;
    this.physics = physics;
    this.reset();
  }

  /** gool_frame_reset? (8002CA98): an empty list. */
  reset(): void {
    this.rt.ram.w32(S.next, S.buffer);
    this.rt.ram.w32(S.count, 0);
  }

  get count(): number {
    return this.rt.ram.r32(S.count);
  }

  /** The i-th entry's address. */
  entry(i: number): number {
    return this.rt.ram.r32(S.list + 4 * i);
  }

  /** The box at +8 of an entry (kind 0's world box; kind 1's local box). */
  box8(e: number): Box {
    const ram = this.rt.ram;
    return [0, 1, 2, 3, 4, 5].map((i) => ram.r32(e + 8 + 4 * i));
  }

  /** An entry's world-aligned box: +8 for kind 0, +0x2C for kind 1. */
  worldBox(e: number): Box {
    const ram = this.rt.ram;
    const at = (ram.r32(e) & 7) === 0 ? e + 8 : e + 0x2c;
    return [0, 1, 2, 3, 4, 5].map((i) => ram.r32(at + 4 * i));
  }

  /** FUN_8002CA1C: takes the last entry off the list. */
  pop(): void {
    const ram = this.rt.ram;
    const n = ram.r32(S.count);
    if (n === 0) return;
    const kind = ram.r32(ram.r32(S.list + 4 * (n - 1))) & 7;
    if (kind === 0) ram.w32(S.next, ram.r32(S.next) - 0x20);
    else if (kind === 1) ram.w32(S.next, ram.r32(S.next) - 0x44);
    ram.w32(S.count, n - 1);
  }

  /**
   * FUN_8002C324: adds the object's box `part` of its current animation frame (data +0x20; the frame's box count at
   * +0x14, 0x28-byte box records from +0x1C (Crash 3): +0 kind, +4..+0xC offset, +0x10..+0x24 min and max, x.8). Part −1 is a
   * box of ±200 scale units around the position; −2 means part 0 when the animation is a model one (+0xE8 kind 1),
   * else the same as −1. Returns the entry, or 0 when the frame has no such box.
   */
  register(obj: number, part: number): number {
    const rt = this.rt;
    const ram = rt.ram;
    const r = (o: number) => ram.r32(obj + o);
    if (part === -2 && r(0xe8) && ram.u8at(r(0xe8)) === 1) part = 0;
    let frame = 0;
    let kind = 0;
    let rec = 0;
    const anim = r(0xe8);
    if (part >= 0 && anim && ram.u8at(anim) === 1) {
      frame = ram.r32(r(8) + 0x20);
      if (ram.r32(frame + 0x14) >>> 0 <= part) return 0;
      rec = frame + 0x1c + part * 0x28;
      kind = ram.r32(rec) & 7;
    }
    if (ram.r32(S.count) > MAX - 1 || (ram.r32(S.next) - S.buffer) >> 2 > WORDS - 1) this.pop();
    if (kind !== 1) kind = 0;
    const e = ram.r32(S.next);
    if (e + (kind === 1 ? 0x44 : 0x20) >= S.buffer + 4 * WORDS) return 0;
    const n = ram.r32(S.count);
    ram.w32(S.list + 4 * n, e);
    ram.w32(S.next, e + (kind === 1 ? 0x44 : 0x20));
    ram.w32(S.count, n + 1);
    ram.w32(e + 4, obj);
    ram.w32(e, kind);
    const put = (at: number, v: number[]) => v.forEach((x, i) => ram.w32(e + at + 4 * i, x));
    const pos = [r(0x60), r(0x64), r(0x68)];
    const sx = Math.abs(r(0x78)), sy = r(0x7c), sz = r(0x80);
    if (!frame) {
      const ext = (s: number) => Math.imul(s, 200) >> 4;
      put(8, [pos[0] - ext(sx), pos[1] - ext(sy), pos[2] - ext(sz), pos[0] + ext(sx), pos[1] + ext(sy), pos[2] + ext(sz)]);
      return e;
    }
    if (kind === 1) {
      // FUN_800309A8: the box's centre through the object's matrix (data +0, 3x3 shorts), its half-extents through
      // the matrix's absolute values
      const local = [0, 1, 2, 3, 4, 5].map((i) => ram.r32(rec + 0x10 + 4 * i));
      put(8, local);
      put(0x20, pos);
      const m = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ram.s16(r(8) + 2 * i));
      const c = [0, 1, 2].map((a) => {
        const v = (local[a] + local[a + 3]) >> 1;
        return (v < 0 ? v + 0xf : v) >> 4;
      });
      const mid = [0, 1, 2].map((i) => ((Math.imul(m[3 * i], c[0]) + Math.imul(m[3 * i + 1], c[1]) + Math.imul(m[3 * i + 2], c[2])) | 0) >> 12);
      const half = [0, 1, 2].map((a) => (local[a + 3] - local[a]) >> 2);
      // column j of the matrix scaled by the box's half-size on axis j, summed per row as absolute values
      const ext = [0, 1, 2].map((i) =>
        [0, 1, 2].reduce((s, j) => s + Math.abs(Math.imul(half[j], m[3 * i + j]) >> 12), 0),
      );
      const ctr = [0, 1, 2].map((a) => Math.imul(mid[a], 16) + pos[a]);
      put(0x2c, [ctr[0] - ext[0] * 2, ctr[1] - ext[1] * 2, ctr[2] - ext[2] * 2, ctr[0] + ext[0] * 2, ctr[1] + ext[1] * 2, ctr[2] + ext[2] * 2]);
      return e;
    }
    // kind 0: the offset turned with the object (transform_local_point 8001E8E4) unless it is unturned and unscaled
    const off = [ram.r32(rec + 4), ram.r32(rec + 8), ram.r32(rec + 0xc)];
    const p =
      r(0x70) === 0 && r(0x6c) === 0 && r(0x78) === 0x1000
        ? [pos[0] + off[0], pos[1] + off[1], pos[2] + off[2]]
        : this.physics.localPoint(off, pos, [r(0x6c), r(0x70), r(0x74)], [r(0x78), r(0x7c), r(0x80)]);
    const b = (o: number, s: number) => Math.imul(ram.r32(rec + o) >> 8, s) >> 4;
    const x0 = b(0x10, sx), y0 = b(0x14, sy), z0 = b(0x18, sz);
    const x1 = b(0x1c, sx), y1 = b(0x20, sy), z1 = b(0x24, sz);
    // the box turned to the nearest quarter of the yaw (as the game has it: at a half turn only z is mirrored)
    const yaw = r(0x70) & 0xfff;
    let box: number[];
    if ((yaw - 0x200) >>> 0 < 0xc01) {
      if (yaw < 0x600) box = [p[0] + z0, p[1] + y0, p[2] - x1, p[0] + z1, p[1] + y1, p[2] - x0];
      else if (yaw < 0xa00) box = [p[0] + x0, p[1] + y0, p[2] - z1, p[0] + x1, p[1] + y1, p[2] - z0];
      else box = [p[0] - z1, p[1] + y0, p[2] + x0, p[0] - z0, p[1] + y1, p[2] + x1];
    } else box = [p[0] + x0, p[1] + y0, p[2] + z0, p[0] + x1, p[1] + y1, p[2] + z1];
    // (Crash 3) the boxes are wider for a player in states 9, 11 and 14
    const state = ram.r32(ram.r32(S.player) + 0x100) >>> 28;
    const wider = state === 9 || state === 0xb ? 30000 : state === 0xe ? 100000 : 0;
    if (wider) {
      box[0] -= wider;
      box[2] -= wider;
      box[3] += wider;
      box[5] += wider;
    }
    put(8, box);
    return e;
  }

  /**
   * FUN_8001A710: objects a and b touch; each becomes the other's +0x58, unless a already touches a nearer object
   * (or b is one that only takes a: +0x100 & 0x800). With both boxes given, an object with an inset (+0x128) whose
   * shrunk box still overlaps the other gets +0xA8 |= 0x1000.
   */
  contact(a: number, aBox: Box | null, b: number, bBox: Box | null): void {
    const ram = this.rt.ram;
    const c = ram.r32(a + 0x58);
    if (c !== 0 && c !== b) {
      if (ram.r32(b + 0x100) & 0x200) {
        ram.w32(b + 0x58, a);
        return;
      }
      const d1 = this.distance(a + 0x60, c + 0x60);
      const d2 = this.distance(a + 0x60, b + 0x60);
      if (d1 <= d2 && !(ram.r32(c + 0x100) & 0x200)) return;
    }
    ram.w32(a + 0x58, b);
    ram.w32(b + 0x58, a);
    if (!aBox || !bBox) return;
    const shrink = (box: Box, d: number) => [box[0] + d, box[1], box[2] + d, box[3] - d, box[4], box[5] - d];
    const ia = ram.r32(a + 0x128);
    if (ia !== 0 && boxesOverlap(shrink(aBox, ia), bBox)) ram.w32(a + 0xa8, ram.r32(a + 0xa8) | 0x1000);
    const ib = ram.r32(b + 0x128);
    if (ib !== 0 && boxesOverlap(shrink(bBox, ib), aBox)) ram.w32(b + 0xa8, ram.r32(b + 0xa8) | 0x1000);
  }

  /** Crash 3 8002B838: every solid whose box (+8) meets the object's own makes a contact with it (riding states 10 and 14). */
  touchAll(obj: number): void {
    const ram = this.rt.ram;
    const data = ram.r32(obj + 8);
    const at = (o: number) => ram.r32(obj + 0x60 + o), d = (o: number) => ram.r32(data + o);
    const own = [at(0) + d(0x30), at(4), at(8) + d(0x38), at(0) + d(0x3c), at(4) + d(0x40), at(8) + d(0x44)];
    for (let i = 0; i < this.count; i++) {
      const e = this.entry(i), box = this.box8(e);
      if (boxesOverlap(own, box)) this.contact(obj, own, ram.r32(e + 4), (ram.r32(e) & 7) === 0 ? box : null);
    }
  }

  /** vec_distance_xz (Crash 3 80031CF0). */
  distanceXZ(p: number[], q: number[]): number {
    const dx = (p[0] - q[0]) >> 8, dz = (p[2] - q[2]) >> 8;
    return this.rt.sqrt((Math.imul(dx, dx) + Math.imul(dz, dz)) >>> 0) << 8;
  }

  /** vec_distance_approx (80030FEC). */
  private distance(p: number, q: number): number {
    const ram = this.rt.ram;
    const d = (o: number) => Math.abs(ram.r32(p + o) - ram.r32(q + o)) | 0;
    const x = d(0), y = d(4), z = d(8);
    const q4 = (v: number) => (v < 0 ? v + 3 : v) >> 2;
    if (x >= y && x >= z) return x + q4(y + z);
    if (y >= x && y >= z) return y + q4(x + z);
    return z + q4(y + x);
  }

  /**
   * solid_box_height (FUN_8002A8D0): the top (`top`) or bottom of entry `e` when it is under (over) query box `q` in
   * x and z, overlaps it in y (`vertical`), and lies between `lo` and `hi` (NONE = no limit). For kind 0 the x/z test
   * is narrowed by the box object's inset (+0x128) while the player stood on something last frame (player data +0x4C
   * & 1). Kind 1 boxes take the height of the turned face over the query's centre; a top found there also writes the
   * face's slope to `slope` (the floor test gives the solid's +0x9C when it has +0xAC & 0x200, else 0).
   */
  boxHeight(e: number, q: Box, top: boolean, vertical: boolean, lo: number, hi: number, slope = 0): number {
    const rt = this.rt;
    const ram = rt.ram;
    const kind = ram.r32(e) & 7;
    if (kind === 1) return this.turnedHeight(e, q, top, vertical, lo, hi, slope);
    if (kind !== 0) return NONE;
    const b = this.box8(e);
    const player = ram.r32(S.player);
    const inset = ram.r32(ram.r32(player + 8) + 0x4c) & 1 ? ram.r32(ram.r32(e + 4) + 0x128) : 0;
    if (vertical && (b[4] < q[1] || q[4] < b[1])) return NONE;
    if (!top) {
      if (lo !== NONE && lo < b[1]) return NONE;
      if (hi !== NONE && b[1] < hi) return NONE;
    } else {
      if (lo !== NONE && b[4] < lo) return NONE;
      if (hi !== NONE && hi < b[4]) return NONE;
    }
    if (q[3] - inset < b[0] || b[3] < q[0] + inset || q[5] - inset < b[2] || b[5] < q[2] + inset) return NONE;
    return top ? b[4] : b[1];
  }

  /**
   * FUN_8003EAD4 on a kind 1 entry: the 8 corners of its local box (+8) turned by the object's matrix (data +0, 3x3
   * shorts, through the GTE's MVMVA with `shift` bits less, which Crash 3 8003F520 takes as an argument, each result held to 16 bits) and moved to its position (+0x20).
   * Corner order as the game builds them: (x0 y0 z0) (x0 y1 z0) (x1 y1 z0) (x1 y0 z0) (x0 y0 z1) (x0 y1 z1) (x1 y1 z1)
   * (x1 y0 z1).
   */
  turnedCorners(e: number, shift = 7): number[][] {
    const ram = this.rt.ram;
    const b = this.box8(e);
    const pos = [0, 1, 2].map((i) => ram.r32(e + 0x20 + 4 * i));
    const data = ram.r32(ram.r32(e + 4) + 8);
    const m = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ram.s16(data + 2 * i));
    const local = [
      [b[0], b[1], b[2]], [b[0], b[4], b[2]], [b[3], b[4], b[2]], [b[3], b[1], b[2]],
      [b[0], b[1], b[5]], [b[0], b[4], b[5]], [b[3], b[4], b[5]], [b[3], b[1], b[5]],
    ];
    const s16 = (v: number) => (v << 16) >> 16;
    return local.map((c) => {
      const v = [s16(c[0] >> shift), s16(c[1] >> shift), s16(c[2] >> shift)];
      return [0, 1, 2].map((i) => {
        const mac = Math.floor((m[3 * i] * v[0] + m[3 * i + 1] * v[1] + m[3 * i + 2] * v[2]) / 4096);
        const ir = Math.max(-0x8000, Math.min(0x7fff, mac));
        return ((ir << shift) + pos[i]) | 0;
      });
    });
  }

  /** FUN_8002A8D0's kind 1 half (see boxHeight). */
  private turnedHeight(e: number, q: Box, top: boolean, vertical: boolean, lo: number, hi: number, slope: number): number {
    const ram = this.rt.ram;
    const w = this.worldBox(e);
    if (vertical && (w[4] < q[1] || q[4] < w[1])) return NONE;
    if (!top) {
      if (lo !== NONE && lo < w[1]) return NONE;
      if (hi !== NONE && w[4] < hi) return NONE;
    } else {
      if (lo !== NONE && w[4] < lo) return NONE;
      if (hi !== NONE && hi < w[1]) return NONE;
    }
    if (!(w[0] <= q[3] && q[0] <= w[3] && w[2] <= q[5] && q[2] <= w[5])) return NONE;
    const c = this.turnedCorners(e);
    for (let f = 0; f < 6; f++) {
      const b = [0, 1, 2, 3].map((i) => c[BOX_FACES[4 * f + i]]);
      // the face's normal in y (its x/z winding): tops face up (< 0), bottoms down (> 0)
      const n =
        (Math.imul((b[1][2] - b[0][2]) >> 7, (b[2][0] - b[0][0]) >> 7) -
          Math.imul((b[1][0] - b[0][0]) >> 7, (b[2][2] - b[0][2]) >> 7)) | 0;
      if (top ? !(n < 0) : !(n > 0)) continue;
      const cx = ((b[0][0] + b[1][0] + b[2][0] + b[3][0]) | 0) >> 2;
      const cz = ((b[0][2] + b[1][2] + b[2][2] + b[3][2]) | 0) >> 2;
      const quad = b.map((p) => [(p[0] - cx) >> 7, (p[2] - cz) >> 7]);
      const px = (((q[0] + q[3]) >> 1) - cx) >> 7;
      const pz = (((q[2] + q[5]) >> 1) - cz) >> 7;
      if (!pointInQuad(px, pz, quad)) continue;
      const cy = ((b[0][1] + b[1][1] + b[2][1] + b[3][1]) | 0) >> 2;
      const pts = b.map((p, i) => [quad[i][0], (p[1] - cy) >> 7, quad[i][1]]);
      const h = planeHeight(px, pz, pts);
      if (h === NONE) continue;
      const y = (Math.imul(h, 0x80) + cy) | 0;
      if (vertical && (q[4] < y || y < q[1])) return NONE;
      if (!top) {
        if (lo !== NONE && lo < y) return NONE;
        if (hi !== NONE && y < hi) return NONE;
        return y;
      }
      if (lo !== NONE && y < lo) return NONE;
      if (hi !== NONE && hi < y) return NONE;
      if (slope) {
        // the face's lowest corner (or the middle of its lowest edge) from the face's centre
        let k = 0;
        let low = b[0][1];
        for (let i = 1; i < 4; i++) {
          if (b[i][1] < low) {
            low = b[i][1];
            k = i;
          }
        }
        ram.w32(slope + 4, low - cy);
        const cur = b[k], next = b[(k + 1) & 3], prev = b[(k - 1) & 3];
        let sz: number;
        if (next[1] === low) {
          if (prev[1] === low) {
            ram.w32(slope, 0);
            ram.w32(slope + 8, 0);
            return y;
          }
          ram.w32(slope, (((cur[0] + next[0]) | 0) >> 1) - cx);
          sz = ((cur[2] + next[2]) | 0) >> 1;
        } else if (prev[1] === low) {
          ram.w32(slope, (((cur[0] + prev[0]) | 0) >> 1) - cx);
          sz = ((cur[2] + prev[2]) | 0) >> 1;
        } else {
          ram.w32(slope, cur[0] - cx);
          sz = cur[2];
        }
        ram.w32(slope + 8, sz - cz);
      }
      return y;
    }
    return NONE;
  }

  /** The object's GOOL category (header item word 1: 0x300 enemies, 0x400 ...). */
  category(obj: number): number {
    const ram = this.rt.ram;
    return ram.r32(ram.r32(ram.r32(obj + 0xc) + 0x10) + 4);
  }

  /** The object's GOOL header word 0 (its kind). */
  headerKind(obj: number): number {
    const ram = this.rt.ram;
    return ram.r32(ram.r32(ram.r32(obj + 0xc) + 0x10));
  }
}

/**
 * FUN_80030680: is point (px, pz) inside the quad (4 x/z corners in order)? The quad's crossings of the row pz are
 * sorted and taken in pairs, with the game's handling of corners that lie on the row.
 */
export function pointInQuad(px: number, pz: number, quad: number[][]): boolean {
  let minX = quad[0][0], maxX = minX, minZ = quad[0][1], maxZ = minZ;
  for (let i = 1; i < 4; i++) {
    minX = Math.min(minX, quad[i][0]);
    maxX = Math.max(maxX, quad[i][0]);
    minZ = Math.min(minZ, quad[i][1]);
    maxZ = Math.max(maxZ, quad[i][1]);
  }
  if (px < minX || maxX < px || pz < minZ || maxZ < pz) return false;
  if (minX === maxX || minZ === maxZ) return true;
  const xs: number[] = [];
  let ax = quad[0][0], az = quad[0][1];
  for (let i = 0; i < 4; i++) {
    const bx = quad[(i + 1) & 3][0], bz = quad[(i + 1) & 3][1];
    if (az === pz) {
      if (bz === az) xs.push(bx);
      xs.push(ax);
    } else if (bz === pz) xs.push(bx);
    else if (az < bz) {
      if (pz <= bz && az <= pz) xs.push(((Math.imul(cdiv((pz - az) * 0x1000, bz - az), bx - ax) >> 12) + ax) | 0);
    } else if (bz <= pz && pz <= az) {
      xs.push(((Math.imul(cdiv((pz - bz) * 0x1000, az - bz), ax - bx) >> 12) + bx) | 0);
    }
    ax = bx;
    az = bz;
  }
  xs.sort((a, b) => a - b);
  // leading copies of the smallest crossing and trailing copies of the largest count once
  let at = 0, n = xs.length;
  while (n > 1 && xs[at + 1] === xs[0]) {
    at++;
    n--;
  }
  const last = xs[at + n - 1];
  for (let k = at + n - 2; n > 2 && xs[k] === last; k--) n--;
  if (n === 1) return px === xs[at];
  do {
    if (xs[at] <= px && px <= xs[at + 1]) return true;
    n -= 2;
    at += 2;
  } while (n > 0);
  return false;
}

/**
 * FUN_80030498: the height at (px, pz) of the plane through 4 points (x, y, z): the first two edges that span the
 * row pz give a point each, and the height is interpolated between them in x. NONE when fewer than two edges span it.
 */
export function planeHeight(px: number, pz: number, pts: number[][]): number {
  let first: [number, number, number[], number[]] | null = null;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) & 3];
    const t = pz - a[2], u = b[2] - pz;
    if (!((t >= 0 && u >= 0) || (t <= 0 && u <= 0))) continue;
    if (!first) {
      first = [t, u, a, b];
      continue;
    }
    const [t1, u1, a1, b1] = first;
    const f1 = cdiv(t1 << 12, t1 + u1 || 1);
    const x1 = ((Math.imul(f1, b1[0] - a1[0]) >> 12) + a1[0]) | 0;
    const y1 = ((Math.imul(f1, b1[1] - a1[1]) >> 12) + a1[1]) | 0;
    const f2 = cdiv(t << 12, t + u || 1);
    const x2 = ((Math.imul(f2, b[0] - a[0]) >> 12) + a[0]) | 0;
    const y2 = ((Math.imul(f2, b[1] - a[1]) >> 12) + a[1]) | 0;
    const f = cdiv((px - x1) << 12, (x2 - x1) || 1);
    return ((Math.imul(f, y2 - y1) >> 12) + y1) | 0;
  }
  return NONE;
}

/**
 * FUN_8002FFFC: a turned box (its 8 corners, see turnedCorners) cut by the plane at height y, as line segments
 * [x0, y, z0, x1, y, z1]. Each of the 12 edges that strictly crosses y gives a point; each face then joins its two
 * points (crossings or corners lying on the plane; an edge lying in the plane is taken once). A face touching the
 * plane at one corner only ends the search with that point alone (the game returns 1 then).
 */
export function sliceBox(y: number, c: number[][]): number[][] {
  const cross: (number[] | null)[] = [];
  for (let f = 0; f < 4; f++) {
    for (let j = 0; j < 3; j++) {
      const a = c[BOX_FACES[4 * f + j]], b = c[BOX_FACES[4 * f + j + 1]];
      let p: number[] | null = null;
      if (b[1] < a[1]) {
        if (b[1] < y && y < a[1]) {
          const t = cdiv(Math.imul(y - b[1], 0x100), a[1] - b[1]);
          p = [((Math.imul(a[0] - b[0], t) >> 8) + b[0]) | 0, ((Math.imul(a[2] - b[2], t) >> 8) + b[2]) | 0];
        }
      } else if (a[1] < y && y < b[1]) {
        const t = cdiv(Math.imul(y - a[1], 0x100), b[1] - a[1]);
        p = [((Math.imul(b[0] - a[0], t) >> 8) + a[0]) | 0, ((Math.imul(b[2] - a[2], t) >> 8) + a[2]) | 0];
      }
      cross.push(p);
    }
  }
  const segs: number[][] = [];
  const used = new Array<boolean>(12).fill(false);
  for (let f = 0; f < 6; f++) {
    const cs = [0, 1, 2, 3].map((i) => c[BOX_FACES[4 * f + i]]);
    let p4: number[] | null = null; // a crossing (x, z)
    let p7: number[] | null = null; // a corner on the plane
    let done = false;
    for (let i = 0; i < 4 && !done; i++) {
      const at = cross[BOX_EDGES[4 * f + i]];
      if (at) {
        if (p4) {
          segs.push([p4[0], y, p4[1], at[0], y, at[1]]);
          done = true;
        } else p4 = at;
      } else if (cs[i][1] === y) {
        if (p7) {
          done = true;
          const pe = (i - 1) & 3;
          if (cs[pe][1] === y) {
            const edge = BOX_EDGES[4 * f + pe];
            if (used[edge]) break;
            used[edge] = true;
          }
          segs.push([...p7, ...cs[i]]);
        } else p7 = cs[i];
      }
    }
    if (done) continue;
    if (!p4) {
      if (p7) return [[...p7, ...p7]];
    } else {
      const q = p7 ?? [p4[0], y, p4[1]]; // (the game reads address 0 here; a convex face always has the corner)
      segs.push([p4[0], y, p4[1], ...q]);
    }
  }
  return segs;
}
