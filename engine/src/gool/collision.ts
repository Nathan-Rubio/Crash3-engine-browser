// Crash 3's world collision: object_world_collide 8002AA94 moves an object through the zone octrees in sub-steps
// (collide_substeps 8002AF70), each (collide_move_step 8002CEA8) a floor step (8002C230), the walls (8002EC2C, 8003B874), the
// nearest free cell (8002F0F8), a ceiling (8002CAE4, 8002C604) and the zone check (8002CD8C). It was ported from Crash 2
// first and then compared with Crash 3 function by function; the octree walk, the turned boxes and the probe are the
// same code in both. Function addresses further down are Crash 2's unless they say Crash 3. Of Crash 2:
// (80029884) moves an object through the zone octrees in sub-steps (80029D0C), each one a floor step (8002B164), the
// wall map (8002DE08, 8003C88C) and its nearest free cell (8002E280), a ceiling (8002BC38, 8002B57C) and the zone
// check (8002BF58). It is Crash 1's collision (engine/src/collision.ts, move_with_collision 8002BE8C there) with
// Crash 2's changes. The context record the game keeps at 80067FE4 (leaf cache, query box, results) lives here.
// The solid objects (the list solids.ts keeps, filled by FUN_8002C324) take part in the floor (8002A554), the walls
// (8002D6E4) and the ceiling (8002B57C), and make the contacts (FUN_8001A710) the scripts read in +0x58.
// Turned (kind 1) solids: their faces' heights in solids.ts, their cuts in the wall map here (8002CC50).
// On six levels a table of path edges (entry vcm?X) also goes into the wall map (collide_path_grid_slide 8002F678).
import type { GoolRuntime } from "./runtime.ts";
import { pathEdges } from "./channel.ts";
import { boxesOverlap, sliceBox } from "./solids.ts";

const NONE = -999999999; // the game's "nothing found" (0xC4653601)
const CTX = 0x80067e40 | 0; // the collision context (only +0x1040, the solid floor, is read outside this file)
const C = {
  stepHeight: 0x800609c0 | 0,
  stuck: 0x80060ac8 | 0, // a move that got nowhere last time, kept at 8005F4A0..A8
  stuckMove: 0x8006c2c8 | 0,
  pathFlags: 0x80067a28 | 0, // the camera settings item's property 0x185 (world_render_mode_from_zone? 80020A24)
  updateMask: 0x80068f1c | 0,
  discTable: 0x8005c884 | 0, // 32 rows: the object's footprint stamped into the wall map (copied by 8002CAB8)
  searchTable: 0x8005c074 | 0, // 152 (a, b) pairs: the order free cells are looked for
};
const CELL = 0x800; // wall map cells: 32 x 32 around the object
const FEET = 0x3200; // ground and solid cells are walls from this far above the feet

/** A cached leaf: its value (child & 0x3FFE), corner, size and depth, and its zone's subdivision depths. */
interface Leaf {
  v: number;
  x0: number; y0: number; z0: number;
  x1: number; y1: number; z1: number;
  depth: number;
  maxDepth: number[];
  size: number[];
}

const cls = (v: number) => (v & 0xe) >> 1;
const code = (v: number) => (v & 0x3f0) >> 4;
const idiv = (a: number, b: number) => (b === 0 ? 0 : Math.trunc((a | 0) / (b | 0)) | 0);
/** (v · 4) >> 13: a distance in wall map cells, rounded down (8003C88C). */
const cellFloor = (v: number) => Math.imul(v, 4) >> 13;
/** The same rounded toward zero (C division by 0x2000, 8002DFA8 / 8002C0F0). */
const cellTrunc = (v: number) => {
  const t = Math.imul(v, 4);
  return (t < 0 ? t + 0x1fff : t) >> 13;
};

export class WorldCollision {
  private readonly rt: GoolRuntime;
  private leaves: Leaf[] = [];
  private entries = 0;
  private readonly cacheBox = [0, 0, 0, 0, 0, 0];
  private cached = false;
  private readonly query = [0, 0, 0, 0, 0, 0];
  private readonly wallMap = new Uint32Array(32);
  private readonly visited = new Uint32Array(128);
  private readonly disc: Uint32Array;
  private readonly search: Int8Array;
  private stepHeight = 0xf424;
  /** ctx +0x1040 / +0x1044: the last floor step's solid and ground averages (0 for none). */
  solidFloor = 0;
  groundFloor = 0;
  /** ctx +0x1048: the solid object floor of the last floor step (0 for none). */
  objectFloor = 0;

  constructor(rt: GoolRuntime) {
    this.rt = rt;
    const ram = rt.ram;
    this.disc = Uint32Array.from({ length: 32 }, (_, i) => ram.r32(C.discTable + 4 * i) >>> 0);
    this.search = Int8Array.from({ length: 0x98 * 2 }, (_, i) => (ram.u8at(C.searchTable + i) << 24) >> 24);
  }

  // ---- zones ----

  private header(zone: number): number {
    return this.rt.ram.r32(zone + 0x10);
  }
  /** The zone's neighbours that take part in collision (+0x1D4 flag 4; Crash 2 +0x1B4), in list order. */
  private neighbours(zone: number): number[] {
    const ram = this.rt.ram;
    const h = this.header(zone);
    const out: number[] = [];
    const n = ram.r32(h + 0x190);
    for (let i = 0; i < n; i++) {
      if (!(ram.r32(h + 0x1d4 + 4 * i) & 4)) continue;
      const z = this.rt.resolve(h + 0x194 + 4 * i);
      if (z < -0xff) out.push(z);
    }
    return out;
  }
  /** Zone box (origin, size) in engine units, from item 1. */
  private zoneBox(zone: number): number[] {
    const c = this.rt.ram.r32(zone + 0x14);
    return [0, 4, 8, 12, 16, 20].map((o) => this.rt.ram.r32(c + o) << 8);
  }
  private inZone(zone: number, p: number[]): boolean {
    const b = this.zoneBox(zone);
    return [0, 1, 2].every((a) => b[a] <= p[a] && p[a] < b[a] + b[a + 3]);
  }
  /** FUN_80027DEC(g_currentZone, p): the current zone's neighbour holding p (last first), else 0. */
  zoneAt(p: number[]): number {
    const zone = this.rt.ram.r32(0x80065d5c | 0);
    if (!zone) return 0;
    const n = this.neighbours(zone);
    for (let i = n.length - 1; i >= 0; i--) if (this.inZone(n[i], p)) return n[i];
    return 0;
  }
  private zoneFlags(zone: number): number {
    return zone ? this.rt.ram.r32(this.header(zone) + 0x2dc) : 0;
  }
  private currentZoneFlags(): number {
    return this.zoneFlags(this.rt.ram.r32(0x80065d5c | 0));
  }

  // ---- the object ----

  /** The object's height: the top of its box (data block +0x40). */
  private height(obj: number): number {
    const ram = this.rt.ram;
    return ram.r32(ram.r32(obj + 8) + 0x40);
  }
  /** The kind of state the object is in (+0x100 >> 28). In 2 it swims: no floor, and it is moved to the ceiling. */
  private state(obj: number): number {
    return this.rt.ram.r32(obj + 0x100) >>> 28;
  }

  // ---- the leaf cache (FUN_80029538, octree collection 8003BF90) ----

  private refill(p: number[], obj: number): void {
    const ram = this.rt.ram;
    const box = this.cacheBox;
    const mid = idiv(this.height(obj), 2);
    box[0] = p[0] - 0x12c00;
    box[1] = p[1] + mid - 0x25800;
    box[2] = p[2] - 0x12c00;
    box[3] = p[0] + 0x12c00;
    box[4] = p[1] + mid + 0x25800;
    box[5] = p[2] + 0x12c00;
    this.leaves = [];
    this.entries = 0;
    this.cached = true;
    const zone = ram.r32(0x80065d5c | 0);
    if (!zone) return;
    for (const z of this.neighbours(zone)) {
      const b = this.zoneBox(z);
      // FUN_80030E1C
      if (b[0] < box[3] && b[1] < box[4] && b[2] < box[5] && box[0] <= b[0] + b[3] && box[1] <= b[1] + b[4] && box[2] <= b[2] + b[5]) {
        const c = ram.r32(z + 0x14);
        this.entries += 2; // the zone's sizes and depths
        const maxDepth = [0x1e, 0x20, 0x22].map((o) => ram.s16(c + o));
        this.collect(c, ram.u16(c + 0x1c), 0, b, maxDepth, [b[3], b[4], b[5]]);
      }
    }
  }
  private collect(c: number, child: number, depth: number, b: number[], maxDepth: number[], size: number[]): void {
    const box = this.cacheBox;
    if (!(b[0] <= box[3] && b[1] <= box[4] && b[2] <= box[5] && box[0] <= b[0] + b[3] && box[1] <= b[1] + b[4] && box[2] <= b[2] + b[5])) return;
    if (child === 0) return;
    if (child & 1) {
      // 0x200 eight-byte entries; a corner is kept as its offset from the cache box in steps of 16 in a signed 16-bit
      // field, so it rounds down and wraps more than 0x80000 away; the size comes from the zone and the depth
      if (this.entries < 0x200) {
        this.entries++;
        const [x0, y0, z0] = [0, 1, 2].map((a) => box[a] + ((((b[a] - box[a]) >> 4) << 16) >> 12));
        this.leaves.push({ v: child & 0x3ffe, x0, y0, z0, x1: x0 + b[3], y1: y0 + b[4], z1: z0 + b[5], depth, maxDepth, size });
      }
      return;
    }
    const node = c + child;
    const split = maxDepth.map((m) => depth < m);
    const half = [0, 1, 2].map((a) => (split[a] ? idiv(b[a + 3], 2) : b[a + 3]));
    let i = 0;
    for (let x = 0; x < (split[0] ? 2 : 1); x++)
      for (let y = 0; y < (split[1] ? 2 : 1); y++)
        for (let z = 0; z < (split[2] ? 2 : 1); z++) {
          const cb = [b[0] + x * half[0], b[1] + y * half[1], b[2] + z * half[2], half[0], half[1], half[2]];
          this.collect(c, this.rt.ram.u16(node + 2 * i++), depth + 1, cb, maxDepth, size);
        }
  }
  /** FUN_80030F58: is the query box strictly inside the cache box? */
  private queryInside(): boolean {
    const q = this.query, b = this.cacheBox;
    return this.cached && b[0] <= q[0] && b[1] <= q[1] && b[2] <= q[2] && q[3] < b[3] && q[4] < b[4] && q[5] < b[5];
  }
  private static touches(l: Leaf, q: number[]): boolean {
    return l.x0 <= q[3] && l.y0 <= q[4] && l.z0 <= q[5] && q[0] <= l.x1 && q[1] <= l.y1 && q[2] <= l.z1;
  }

  /** move_with_collision(0, 0, 0) (object_world_collide?(0) clears the stuck move): level start. */
  reset(): void {
    this.rt.ram.w32(C.stuck, 0);
    this.cached = false;
  }

  // ---- the floor (8002B164) ----

  /** The cell callback (Crash 3 8002B1CC): trigger codes and special classes become events; returns 1 when not a floor. */
  private cellEvent(obj: number, v: number): number {
    const ram = this.rt.ram;
    const flags = (f: number) => ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | f);
    const event = (e: number, f = 0x400) => {
      ram.w32(obj + 0x11c, e);
      flags(f);
    };
    const k = v ? cls(v) + 1 : 0;
    const c = code(v);
    switch (c) {
      case 1: event(0x700); break;
      case 2: event(0xc00); break;
      case 3: event(0x2100); break;
      case 4:
        event(0x1f00);
        break;
      case 5: event(0x1e00); break;
      case 6: event(0xd00); break;
      case 7: case 8: case 9: case 10: event(0x1200, 0x2000); break;
      case 11: event(0x900); return 1;
      case 12: event(0x2300); break;
      case 13: event(0x3300); break;
      case 14: event(0x3500, this.state(obj) === 14 ? 0x400 : 0x2000400); break;
      case 15: flags(0x4000000); break;
      case 18: event(0x2100); break;
      case 27: event(0x3000); break;
      case 28: event(0x3100); break;
      default:
        if (c >= 29 && c <= 38) event(0x40000 + c);
    }
    if (k === 4) {
      // class 3: a pit
      event(0x900);
      return 1;
    }
    if (k === 6) {
      // class 5
      event(0x4000);
      return 0;
    }
    return k === 5 || k === 3 ? 1 : 0; // classes 4 and 2 are no floor
  }

  /** FUN_8003CD0C with FUN_8002A3B0's box: the average top of the ground cells and of the other cells under q. */
  private scanFloor(obj: number, limit: number): [number, number] {
    let groundN = 0, groundSum = 0, solidN = 0, solidSum = 0;
    const q = this.query;
    for (const l of this.leaves) {
      if (!WorldCollision.touches(l, q)) continue;
      const k = cls(l.v), c = code(l.v);
      if (!(k < 2 && (c === 0 || c >= 0x30)) && this.cellEvent(obj, l.v | 1)) continue;
      if (limit < l.y1) continue;
      if (k === 0) {
        groundN++;
        groundSum += l.y1;
      } else {
        solidN++;
        solidSum += l.y1;
      }
    }
    return [groundN ? idiv(groundSum, groundN) : NONE, solidN ? idiv(solidSum, solidN) : NONE];
  }

  /** FUN_8002B164: puts cand on the floor and sets the ground flags; returns the step's top height or NONE. */
  private floorStep(obj: number, cur: number[], cand: number[]): number {
    const rt = this.rt;
    const ram = rt.ram;
    const q = this.query;
    const h = this.height(obj);
    q.splice(0, 6, cand[0] - 0x9600, cand[1], cand[2] - 0x9600, cand[0] + 0x9600, cand[1] + h, cand[2] + 0x9600);
    if (!this.queryInside()) this.refill(cand, obj);
    // FUN_8002A3B0: x and z +-0x640, from 0x4B00 below the feet to the top of the object
    let limit = cand[1] + this.stepHeight;
    if (cur[1] - cand[1] > 0) limit += cur[1] - cand[1];
    q.splice(0, 6, cand[0] - 0x640, cand[1] - 0x4b00, cand[2] - 0x640, cand[0] + 0x640, cand[1] + h, cand[2] + 0x640);
    let [ground, solid] = this.scanFloor(obj, limit);
    if (this.state(obj) === 2) ground = solid = NONE;
    this.solidFloor = solid === NONE ? 0 : solid;
    this.groundFloor = ground === NONE ? 0 : ground;
    let status = 0x40001;
    // solid objects (collide_object_floors 8002A554): the highest top reached counts as a solid floor, one higher
    let lift = 0;
    const top = this.objectFloors(obj, cur, cand);
    this.objectFloor = top === NONE ? 0 : top;
    if (top !== NONE && (solid === NONE || solid <= top)) {
      status = 1;
      const on = ram.r32(obj + 0x58);
      if (on) {
        // a platform with +0xAC & 0x400000 lifts what lands on it further; +0x4000 after 3 frames off the ground
        if (ram.r32(on + 0xac) & 0x400000) lift = 0x19000;
        if ((ram.r32(obj + 0xdc) - ram.r32(obj + 0x110)) >>> 0 > 3) status = 0x4001;
      }
      status |= 0x200000;
      solid = top;
    }
    const vy = ram.r32(obj + 0x88);
    if ((solid === NONE && ground === NONE) || vy > 0) {
      if (vy > 0) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) & 0xffdbbffe);
      return NONE;
    }
    let floor = solid;
    if (solid === NONE) {
      status = 1;
      floor = ground;
    }
    const objY = ram.r32(obj + 0x64);
    // ground cells (class 0) never lift the object; the others lift it by up to the step height
    const highest = solid === NONE ? objY : objY + this.stepHeight + lift;
    let y: number;
    if (highest < floor + 1) y = cur[1];
    else if (cand[1] <= floor + 1) {
      y = floor + 1;
      // lifted onto a solid object: it is told it is stood on (+0xA8 |= 0x4000)
      const under = ram.r32(ram.r32(obj + 8) + 0x48);
      if (status & 0x200000 && under) ram.w32(under + 0xa8, ram.r32(under + 0xa8) | 0x4000);
    } else y = cand[1];
    cand[1] = y;
    q[1] = y;
    q[4] = y + h;
    if (!this.queryInside()) this.refill(cand, obj);
    if (vy < 0 && status & 1) {
      ram.w32(obj + 0x114, vy);
      ram.w32(obj + 0x88, 0);
    }
    ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | status);
    ram.w32(obj + 0x110, ram.r32(0x80068eec | 0));
    return highest;
  }

  // ---- solid objects (solids.ts has the list and its box tests) ----

  /**
   * The mover's own rules for a solid object `s` (collide_object_floors 8002A554 and collide_object_walls 8002D6E4
   * share them): enemies (category 0x300) without state flags 0x412, and objects with +0x100 & 0x20, are not solid
   * while the mover attacks (+0x100 & 0x10 or effect 5); a mover with +0x100 & 0x4000 passes through everything,
   * unless the object has +0x100 & 0x4000 too (Crash 3's bits).
   */
  private passesThrough(mover: number, s: number): boolean {
    const ram = this.rt.ram;
    const attacking = (ram.r32(mover + 0x100) & 0x10) !== 0 || ram.r32(mover + 0x108) === 5;
    const soft =
      (this.rt.solids.category(s) === 0x300 && (ram.r32(s + 0xb0) & 0x412) === 0) || (ram.r32(s + 0x100) & 0x20) !== 0;
    return ((attacking && soft) || (ram.r32(mover + 0x100) & 0x4000) !== 0) && (ram.r32(s + 0x100) & 0x4000) === 0;
  }

  /**
   * collide_object_floors (8002A554): the highest solid object top under the mover at `cand` (x/z ±0x4B00), at most
   * 0xF424 above its feet (more when it is falling); returns that top + 1, or NONE. The last box reached, solid or
   * not, becomes a contact (FUN_8001A710); the one stood on is recorded in data +0x48 and gets +0xA8 |= 0x4000.
   */
  private objectFloors(obj: number, cur: number[], cand: number[]): number {
    const rt = this.rt;
    const ram = rt.ram;
    const solids = rt.solids;
    const n = solids.count;
    if (n === 0) return NONE;
    let result = NONE;
    let best = NONE;
    let limit = cand[1] + 0xf424;
    if (cur[1] - cand[1] > 0) limit += cur[1] - cand[1];
    const q = this.query;
    q.splice(0, 6, cand[0] - 0x4b00, cand[1], cand[2] - 0x4b00, cand[0] + 0x4b00, cand[1] + this.height(obj), cand[2] + 0x4b00);
    const data = ram.r32(obj + 8);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const e = solids.entry(i);
      const s = ram.r32(e + 4);
      // (the game's test of +0xAC & 0x400000 against 1 here never passes, so the limit always applies)
      // (a solid with +0xAC & 0x200 gets the slope of a turned face it is stood on at +0x9C)
      const top = solids.boxHeight(e, q, true, true, best, limit, ram.r32(s + 0xac) & 0x200 ? s + 0x9c : 0);
      if (top === NONE) continue;
      last = e;
      if (!(ram.r32(s + 0xac) & 0x20000) || this.passesThrough(obj, s)) continue;
      const m = ram.r32(obj + 0x100);
      if ((m & 0x280000) === 0x80000 && !(ram.r32(s + 0xb0) & 0x80000)) {
        // a mover with +0x100 & 0x80000 only stands on objects with +0x100 & 0x80 (& 8: with 0x4000000)
        if (!(ram.r32(s + 0x100) & (m & 8 ? 0x4000000 : 0x80))) continue;
      }
      ram.w32(s + 0xa8, ram.r32(s + 0xa8) | 0x4000);
      result = top + 1;
      ram.w32(data + 0x48, s);
      best = top;
    }
    if (last) {
      const kind0 = (ram.r32(last) & 7) === 0;
      solids.contact(obj, [...q], ram.r32(last + 4), kind0 ? solids.box8(last) : null);
    }
    return result;
  }

  /**
   * collide_object_walls (8002D6E4): solid objects (+0xAC & 0x10000) near the mover go into the wall map as boxes
   * (shrunk by their inset +0x128), with the footprint outline every 8 cells when `contacts`; every object whose box
   * then covers the wanted cell, or (kind 0) overlaps the mover's own box (data +0x30..+0x44), becomes a contact.
   * The retry after being stuck (wall_map_resolve 8002E280) calls it with the target at the centre and no contacts.
   */
  private objectWalls(cur: number[], cand: number[], obj: number, contacts: boolean): void {
    const rt = this.rt;
    const ram = rt.ram;
    const solids = rt.solids;
    const n = solids.count;
    if (n === 0) return;
    const wallsOn = !this.wallsOff();
    const on = ram.r32(obj + 0x58);
    const tz = cellTrunc(cand[2] - cur[2]) + 16;
    const tx = cellTrunc(cand[0] - cur[0]) + 16;
    let row = 0, bit = 0, kept = 0;
    if (tx >>> 0 < 32 && tz >>> 0 < 32) {
      row = tz;
      bit = 0x80000000 >>> tx;
      kept = this.wallMap[row] & bit;
    }
    const data = ram.r32(obj + 8);
    const d = (o: number) => ram.r32(data + o);
    const own = [cur[0] + d(0x30), cur[1] + d(0x34), cur[2] + d(0x38), cur[0] + d(0x3c), cur[1] + d(0x40), cur[2] + d(0x44)];
    // the region searched; its x max is taken from the box's z max (as the game has it)
    const region = [
      Math.min(own[0], cur[0] - 0x7fbc) - 0x6400,
      own[1],
      Math.min(own[2], cur[2] - 0x7fbc) - 0x6400,
      Math.max(own[5], cur[0] + 0x7fbc) + 0x6400,
      own[4],
      Math.max(own[5], cur[2] + 0x7fbc) + 0x6400,
    ];
    for (let i = 0; i < n; i++) {
      const e = solids.entry(i);
      const s = ram.r32(e + 4);
      const kind = ram.r32(e) & 7;
      const box = solids.worldBox(e);
      if (!(s !== on || !contacts || region[1] < box[4]) || !boxesOverlap(region, box)) continue;
      const solid =
        wallsOn &&
        (ram.r32(s + 0xac) & 0x10000) !== 0 &&
        !this.passesThrough(obj, s) &&
        !(ram.r32(s + 0xa8) & 0x4000) &&
        (ram.s16(s + 0xb6) !== 0xe || region[1] < box[1]);
      if (solid) {
        this.wallMap[row] &= ~bit;
        if (kind === 0) {
          const inset = ram.r32(s + 0x128);
          const xa = cellTrunc(box[0] + inset - cur[0]), za = cellTrunc(box[2] + inset - cur[2]);
          const xb = cellTrunc(box[3] - inset - cur[0]), zb = cellTrunc(box[5] - inset - cur[2]);
          this.stampBox(xa, za, xb, zb, true);
          if (!contacts) continue;
          for (let x = xa; x < xb; x += 8) this.outline(x, za);
          for (let z = za; z < zb; z += 8) this.outline(xb, z);
          for (let x = xb; xa < x; x -= 8) this.outline(x, zb);
          for (let z = zb; za < z; z -= 8) this.outline(xa, z);
        } else {
          this.turnedWalls(e, region, cur, contacts);
        }
        const hit = this.wallMap[row] & bit;
        if (contacts && hit) {
          kept |= hit;
          solids.contact(obj, own, s, kind === 0 ? box : null);
        }
      }
      if (kind === 0 && contacts && boxesOverlap(own, box)) solids.contact(obj, own, s, box);
    }
    this.wallMap[row] |= kept;
  }

  /** wall_map_stamp_outline (8002CB1C): the footprint at cell (x, z) when it is within 32 cells of the centre. */
  private outline(x: number, z: number): void {
    if (Math.abs(x) < 32 && Math.abs(z) < 32) this.stamp(x, z);
  }

  /**
   * collide_object_walls_turned (8002CC50): a turned (kind 1) solid in the wall map. When its world box (+0x2C)
   * meets the region searched (FUN_80030EC0), the box is cut at the region's bottom, middle and top (each held to the
   * box's own height range; FUN_8002FFFC) and every cut with 3 or more sides goes into the map as filled rows.
   */
  private turnedWalls(e: number, region: number[], cur: number[], contacts: boolean): void {
    const solids = this.rt.solids;
    const w = solids.worldBox(e);
    if (!(region[1] <= w[4] && w[1] < region[4] && w[0] < region[3] && w[2] < region[5] && region[0] <= w[3] && region[2] <= w[5])) return;
    const corners = solids.turnedCorners(e);
    let top = region[4];
    let y = region[1];
    let mid = (top + y) >> 1;
    if (w[4] < top) top = w[4];
    if (y < w[1]) y = w[1];
    if (w[4] < mid) mid = w[4];
    if (mid < w[1]) mid = w[1];
    for (;;) {
      this.turnedSlice(sliceBox(y, corners), cur, contacts);
      if (y === top) break;
      y = y === mid ? top : mid;
    }
  }

  /**
   * One cut of 8002CC50: each side is walked across the 32 map rows (Bresenham, in 0x800 cells around `cur`), each
   * row keeping the leftmost and rightmost cell it touches, then the rows are filled between the two. With contacts
   * on, the footprint outline is stamped every 8 cells along the sides (over 16 cells more on each edge of the map).
   */
  private turnedSlice(segs: number[][], cur: number[], contacts: boolean): void {
    if (segs.length <= 2) return;
    let maxX = segs[0][0], minX = maxX, maxZ = segs[0][2], minZ = maxZ;
    for (const sg of segs) {
      for (const k of [0, 3]) {
        minX = Math.min(minX, sg[k]);
        maxX = Math.max(maxX, sg[k]);
        minZ = Math.min(minZ, sg[k + 2]);
        maxZ = Math.max(maxZ, sg[k + 2]);
      }
    }
    const hx = cellTrunc(maxX - cur[0]), hz = cellTrunc(maxZ - cur[2]);
    const lx = cellTrunc(minX - cur[0]), lz = cellTrunc(minZ - cur[2]);
    let xLo: number, zLo: number, xHi: number, zHi: number;
    if (!contacts) {
      if (!(hx + 16 >= 0 && hz + 16 >= 0 && lx + 16 < 32 && lz + 16 < 32)) return;
      xLo = zLo = 0;
      xHi = zHi = 31;
    } else {
      if (!(hx + 32 >= 0 && hz + 32 >= 0 && lx < 32 && lz < 32)) return;
      xLo = zLo = -16;
      xHi = zHi = 47;
    }
    const lo = new Int8Array(32).fill(33);
    const hi = new Int8Array(32).fill(-2);
    const rec = (row: number, x: number) => {
      const v = Math.max(-1, Math.min(32, x));
      if (v < lo[row]) lo[row] = v;
      if (hi[row] < v) hi[row] = v;
    };
    const NOTHING = 0x3039;
    for (const sg of segs) {
      let x0 = cellTrunc(sg[0] - cur[0]) + 16, z0 = cellTrunc(sg[2] - cur[2]) + 16;
      let x1 = cellTrunc(sg[3] - cur[0]) + 16, z1 = cellTrunc(sg[5] - cur[2]) + 16;
      if (z1 < z0) [x0, z0, x1, z1] = [x1, z1, x0, z0];
      if (!(z0 <= zHi && zLo <= z1)) continue;
      const dz = z1 - z0;
      if (dz === 0) {
        if (z0 >>> 0 < 32) {
          rec(z0, x0);
          rec(z0, x1);
        }
        if (contacts) {
          let a = Math.min(x0, x1), b = Math.max(x0, x1);
          if (a <= xHi && xLo <= b) {
            if (a < xLo) a = xLo;
            if (xHi < b) b = xHi;
            let x = a;
            do {
              this.outline(x - 16, z0 - 16);
              x += 8;
            } while (x <= b);
            if (x !== b) this.outline(b - 16, z0 - 16);
          }
        }
        continue;
      }
      const sx = x1 < x0 ? -1 : 1;
      const adx = Math.abs(x1 - x0);
      const zEnd = Math.min(z1, zHi);
      let x = x0, z = z0;
      let pending = NOTHING, pendingZ = 0, countdown = 0;
      const touch = () => {
        if (!contacts || x < xLo || xHi < x) return;
        if (--countdown < 1) {
          countdown = 8;
          this.outline(x - 16, z - 16);
          pending = NOTHING;
        } else {
          pending = x;
          pendingZ = z;
        }
      };
      if (dz < adx) {
        // mostly across: a row's first and last cells are recorded as the walk enters and leaves it
        const step = dz * 2, both = (dz - adx) * 2;
        let err = step - adx;
        while (z < zLo) {
          if (err > 0) {
            z++;
            err += both;
          } else err += step;
          x += sx;
        }
        if (z >>> 0 < 32) rec(z, x);
        const stop = x1 + sx;
        walk: do {
          for (;;) {
            touch();
            if (err < 1) break;
            err += both;
            if (z >>> 0 < 32) rec(z, x);
            x += sx;
            if (x === stop) break walk;
            z++;
            if (zEnd < z) break walk;
            if (z >>> 0 < 32) rec(z, x);
          }
          x += sx;
          err += step;
        } while (x !== stop);
      } else {
        const step = adx * 2, both = (adx - dz) * 2;
        let err = step - dz;
        while (z < zLo) {
          if (err > 0) {
            x += sx;
            err += both;
          } else err += step;
          z++;
        }
        do {
          if (z >>> 0 < 32) rec(z, x);
          touch();
          if (err > 0) {
            x += sx;
            err += both;
          } else err += step;
          z++;
        } while (z <= zEnd);
      }
      if (contacts && pending !== NOTHING) this.outline(pending - 16, pendingZ - 16);
    }
    for (let r = 0; r < 32; r++) {
      let a = lo[r], b = hi[r];
      if (b < -1) continue;
      if (a < 0 && b >= 0) a = 0;
      if (b > 31 && a < 32) b = 31;
      if (a >>> 0 < 32 && b >>> 0 < 32) this.wallMap[r] |= (0xffffffff >>> a) & (-1 << (31 - b));
    }
  }

  // ---- walls (8002DE08) ----

  /** FUN_8003CBF0: the footprint disc centred on cell (x, z) into the wall map, once per cell. */
  private stamp(x: number, z: number): void {
    const word = (z + 32) * 2 + (x < 0 ? 0 : 1);
    const bit = 1 << (x < 0 ? x + 32 : x);
    if (this.visited[word] & bit) return;
    this.visited[word] |= bit;
    for (let i = Math.max(0, -z); i < Math.min(32, 32 - z); i++) {
      this.wallMap[z + i] |= x < 0 ? this.disc[i] << -x : this.disc[i] >>> x;
    }
  }

  /** FUN_8003C88C: every wall cell's outline, widened by the footprint. */
  private buildWallMap(invincible: boolean, yStep: number, yFeet: number, yTop: number, cx: number, cz: number): void {
    for (const l of this.leaves) {
      const k = cls(l.v), c = code(l.v);
      if (k === 3 || k === 4) continue;
      // class 6 (Crash 3) stops an object only when it begins below the height that can be stepped on
      const wall = k === 6 ? l.y0 < yStep && yFeet < l.y1 : k === 1 || k === 5 ? yStep < l.y1 && l.y0 < yTop : (c === 0 || c > 0x1a || invincible) && yFeet < l.y1 && l.y0 < yTop;
      if (!wall) continue;
      const xa = cellFloor(l.x0 - cx), xb = cellFloor(l.x1 - cx);
      const za = cellFloor(l.z0 - cz), zb = cellFloor(l.z1 - cz);
      // the outline 8 cells at a time: the disc is 32 cells wide, so the stamps overlap
      if (-32 < za && za < 32) for (let x = xa; ; x += 8) if (x > -32) { if (x >= 32 || x >= xb) break; this.stamp(x, za); }
      if (-32 < xb && xb < 32) for (let z = za; ; z += 8) if (z > -32) { if (z >= 32 || z >= zb) break; this.stamp(xb, z); }
      if (-32 < zb && zb < 32) for (let x = xb; ; x -= 8) if (x < 32) { if (x <= -32 || x <= xa) break; this.stamp(x, zb); }
      if (-32 < xa && xa < 32) for (let z = zb; ; z -= 8) if (z < 32) { if (z <= -32 || z <= za) break; this.stamp(xa, z); }
    }
  }

  private wallsOff(): boolean {
    return (this.currentZoneFlags() & 0x100000) !== 0;
  }

  private wallsStep(cur: number[], cand: number[], obj: number): void {
    const ram = this.rt.ram;
    if (!this.wallsOff()) {
      this.wallMap.fill(0);
      this.visited.fill(0);
      const effect = ram.r32(obj + 0x108);
      const invincible = (effect - 3) >>> 0 < 2 || effect === 2 || (ram.r32(obj + 0xb0) & 2) !== 0;
      const y = ram.r32(obj + 0x64);
      this.buildWallMap(invincible, y + this.stepHeight, y + FEET, cur[1] + this.height(obj), cur[0], cur[2]);
      const path = ram.r32(C.pathFlags);
      if (ram.r32(C.updateMask) & 0x4000000 && path & 0x20000 && (!(path & 0x40000) || ram.r32(obj + 0x100) & 0x2000000)) {
        pathEdges(this.rt, cur, (x, z) => this.outline(x, z));
      }
    }
    // solid objects as walls, and the contacts they make
    this.objectWalls(cur, cand, obj, true);
  }

  /** FUN_8002DF68 */
  private free(x: number, z: number): boolean {
    return x >>> 0 < 32 && z >>> 0 < 32 && !(this.wallMap[z] & (0x80000000 >>> x));
  }

  /** FUN_8002CB68: sets or clears a box of cells (relative to the object) in the wall map. */
  private stampBox(x0: number, z0: number, x1: number, z1: number, set: boolean): void {
    let mask = 0xffffffff;
    if (x1 + 16 < 32) {
      if (x1 + 16 < 1) return;
      mask = (-1 << (32 - (x1 + 16))) >>> 0;
    }
    const left = x0 + 15;
    if (left >= 32) return;
    if (left >= 0) mask = (mask & ~(-0x80000000 >> left)) >>> 0;
    if (!mask) return;
    for (let row = Math.max(0, z0 + 16); row < Math.min(32, z1 + 16); row++) {
      this.wallMap[row] = set ? this.wallMap[row] | mask : this.wallMap[row] & ~mask;
    }
  }

  /**
   * FUN_8002DFA8: pass 0 removes the plain boxes of the step cells (classes 1, 5) near the feet, pass 1 adds those of
   * the others above the feet. The game sizes a cell's height with the depth of the cell before it (a register it has
   * not set yet for this one); that is kept. For the first cell it still holds a row wall_map_resolve tried last, `before`.
   */
  private wallMapAdd(set: boolean, pass: number, p: number[], before: number): number {
    let count = 0;
    let prevDepth = before & 0xffff;
    for (const l of this.leaves) {
      const k = cls(l.v) + 1;
      if (k === 5) continue;
      const step = k === 2 || k === 6;
      if (pass === 0 ? !step : step) continue;
      const bottom = l.y0 - p[1];
      const top = bottom + ((l.size[1] << 0) >> Math.min(prevDepth, l.maxDepth[1]));
      if (pass === 0 ? !(bottom < 0x6401 && top > -0x19001) : top < 0) continue;
      prevDepth = l.depth;
      count++;
      this.stampBox(cellTrunc(l.x0 - p[0]), cellTrunc(l.z0 - p[2]), cellTrunc(l.x1 - p[0]), cellTrunc(l.z1 - p[2]), set);
    }
    return count;
  }

  /** FUN_8002E280: the free cell nearest to the wanted one, or null (and +0xA8 |= 0x100000) when stuck. */
  private resolveWalls(cur: number[], tx: number, tz: number, obj: number, depth: number): [number, number] | null {
    const ram = this.rt.ram;
    const on = ram.r32(obj + 0x58);
    const riding = on !== 0 && ram.s16(on + 0xb6) === 0x22;
    const s = this.search;
    for (;;) {
      if (this.free(tx, tz) || this.wallsOff()) return [tx, tz];
      for (let i = 0; i < s.length; i += 2) {
        const a = s[i], b = s[i + 1];
        const tries = [[a, b], [a, -b], [-a, b], [-a, -b]];
        if (a !== b) tries.push([b, a], [b, -a], [-b, a], [-b, -a]);
        for (const [dx, dz] of tries) if (this.free(tx + dx, tz + dz)) return [tx + dx, tz + dz];
      }
      if ((tx === 16 && tz === 16) || riding || this.wallMap.every((w) => w === 0xffffffff)) break;
      tx = tz = 16;
      depth++;
    }
    if (depth > 0xff || riding) {
      ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x100000);
      return null;
    }
    ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x8000);
    if (this.wallMapAdd(false, 0, cur, tz - 16)) {
      this.wallMapAdd(true, 1, cur, tz - 16);
      // solid objects again, with the wanted cell at the centre and no contacts
      this.objectWalls(cur, cur, obj, false);
    }
    return this.resolveWalls(cur, tx, tz, obj, 0x100);
  }

  // ---- the ceiling (8002BC38, 8002B57C) ----

  /** The lowest bottom of the class 6 cells the last ceiling scan met (Crash 3), 0x7fffffff for none. */
  private lowBar = 0x7fffffff;

  private ceilingScan(obj: number, cand: number[], stuck: boolean): number {
    const ram = this.rt.ram;
    const swim = this.state(obj) === 2;
    const h = this.height(obj);
    const q = this.query;
    if (!swim) {
      const top = cand[1] + h;
      let y0: number;
      if (stuck) y0 = top - idiv(h, 8);
      else y0 = top - Math.max(idiv(h, 4), Math.min(idiv(h, 2), 0x19000));
      q.splice(0, 6, cand[0] - 0x4b00, y0, cand[2] - 0x4b00, cand[0] + 0x4b00, top, cand[2] + 0x4b00);
    } else {
      q.splice(0, 6, cand[0] - 0x4b00, cand[1] - idiv(h, 4), cand[2] - 0x4b00, cand[0] + 0x4b00, cand[1] + h * 2, cand[2] + 0x4b00);
    }
    // solid objects with +0xAC & 0x8000000 (crates broken from below) not stood on this frame: the lowest bottom
    let objLow = NONE, hitObj = 0;
    const solids = this.rt.solids;
    for (let i = 0; i < solids.count; i++) {
      const e = solids.entry(i);
      const s = ram.r32(e + 4);
      if (!(ram.r32(s + 0xac) & 0x8000000) || ram.r32(s + 0xa8) & 0x4000) continue;
      const b = solids.boxHeight(e, q, false, true, objLow, NONE);
      if (b !== NONE) {
        objLow = b;
        hitObj = s;
      }
    }
    q[0] = cand[0] - 0x2580;
    q[2] = cand[2] - 0x2580;
    q[3] = cand[0] + 0x2580;
    q[5] = cand[2] + 0x2580;
    q[4] = cand[1] + idiv(h * 5, 4);
    // octree_cells_lowest_bottom (Crash 3 8003C04C): the lowest bottom of the class 0, 1, 5 and 6 cells
    let n = 0, low = 0x7fffffff;
    this.lowBar = 0x7fffffff;
    for (const l of this.leaves) {
      const k = cls(l.v);
      if ((k === 0 || k === 1 || k === 5 || k === 6) && WorldCollision.touches(l, q)) {
        n++;
        if (l.y0 < low) {
          low = l.y0;
          if (k === 6 && low < this.lowBar) this.lowBar = low;
        }
      }
    }
    let world = n ? low : NONE;
    const zone = ram.r32(obj + 0x18);
    if (zone && this.zoneFlags(zone) & 0x20000 && !this.zoneAt([cand[0], q[4], cand[2]])) {
      const b = this.zoneBox(zone);
      if (b[1] + b[4] < q[4]) world = b[1] + b[4];
    }
    if (world !== NONE) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x80);
    if (objLow !== NONE && (world === NONE || objLow < world)) {
      // bumped from below: both get +0xA8 |= 0x80, and the object gets event 0x1700 unless the mover is falling
      // away from it
      ram.w32(hitObj + 0xa8, ram.r32(hitObj + 0xa8) | 0x80);
      ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x80);
      solids.contact(obj, null, hitObj, null); // (Crash 3)
      if (ram.r32(obj + 0x88) >= 0 || ram.r32(hitObj + 0x88) < 0) {
        const argv = this.rt.scratch(1);
        ram.w32(argv, 0x6400);
        this.rt.sendEvent(obj, hitObj, 0x1700, 1, argv);
        this.rt.releaseScratch(1);
      }
      if (!(ram.r32(obj + 0x100) & 0x80000)) return objLow;
    }
    if (!swim && world > cand[1] + h) world = NONE;
    return world;
  }

  // ---- opcode 0x43's probes (gool_op_collision 80038700 sub-ops 1, 3 and 6) ----

  /** FUN_80030CD8 (through FUN_80030D74): is p inside the zone's octree box (item 1: origin, size, in units of 256)? */
  private inOctree(zone: number, p: number[]): boolean {
    const ram = this.rt.ram;
    const c = ram.r32(zone + 0x14);
    const o = (i: number) => ram.r32(c + 4 * i);
    return (o(0) << 8) <= p[0] && (o(1) << 8) <= p[1] && (o(2) << 8) <= p[2] &&
      p[0] < (o(0) + o(3)) * 0x100 && p[1] < (o(1) + o(4)) * 0x100 && p[2] < (o(2) + o(5)) * 0x100;
  }

  /**
   * FUN_8003DA00 (asm): the octree leaf holding p. Mode bit 0: on a solid leaf p.y becomes its top, on an empty one
   * its bottom − 1 (else the same with p.z and the leaf's near side − 1); bit 3 lets leaves of class 6 and 8 count as
   * empty. Returns the leaf value, or 0 for empty.
   */
  private probe(c: number, p: number[], mode: number): number {
    const ram = this.rt.ram;
    let x = (ram.r32(c) << 8) - p[0], y = (ram.r32(c + 4) << 8) - p[1], z = (ram.r32(c + 8) << 8) - p[2];
    let sx = ram.r32(c + 0xc) << 8, sy = ram.r32(c + 0x10) << 8, sz = ram.r32(c + 0x14) << 8;
    const dx = ram.u16(c + 0x1e), dy = ram.u16(c + 0x20), dz = ram.u16(c + 0x22);
    let v = ram.u16(c + 0x1c);
    for (let depth = 0; ; depth++) {
      const empty = () => {
        if (mode & 1) p[1] = (y - 1 + p[1]) | 0;
        else p[2] = (z - 1 + p[2]) | 0;
        return 0;
      };
      if (v === 0) return empty();
      if (v & 1) {
        if (mode & 8 && ((v & 0xe) === 6 || (v & 0xe) === 8)) return empty();
        if (mode & 1) p[1] = (y + sy + p[1]) | 0;
        else p[2] = (z - 1 + p[2]) | 0;
        return v;
      }
      const bx = depth < dx ? 1 : 0, by = depth < dy ? 1 : 0, bz = depth < dz ? 1 : 0;
      sx >>>= bx;
      sy >>>= by;
      sz >>>= bz;
      const ix = (x + sx) | 0, iy = (y + sy) | 0, iz = (z + sz) | 0;
      const fx = ix < 0 ? 1 : 0, fy = iy < 0 ? 1 : 0, fz = iz < 0 ? 1 : 0;
      if (fx) x = ix;
      if (fy) y = iy;
      if (fz) z = iz;
      v = ram.u16(c + v + (((fx << by) << bz) + (fy << bz) + fz) * 2);
    }
  }

  /** The probe in the first collision neighbour of the current zone holding p, again until it finds a leaf or no zone. */
  private probeZones(p: number[], mode: number): number {
    const ram = this.rt.ram;
    const h = this.header(ram.r32(0x80065d5c | 0));
    for (;;) {
      let found = false, v = 0;
      for (let i = 0; i < ram.r32(h + 0x190); i++) {
        if (!(ram.r32(h + 0x1d4 + 4 * i) & 4)) continue;
        const z = this.rt.resolve(h + 0x194 + 4 * i);
        if (this.inOctree(z, p)) {
          found = true;
          v = this.probe(ram.r32(z + 0x14), p, mode);
          break;
        }
      }
      if (!found) return 0;
      if (v) return v;
    }
  }

  /**
   * Crash 3 80028ED8: the octree leaf of `box` (x, y, z and sizes, x.8) that holds p, moving along v. A solid leaf turns
   * v round on the side p came in by, puts p on that side and is returned; an empty one sends p one step of v past
   * where it leaves the leaf, and gives 0.
   */
  private bounceLeaf(c: number, v: number, box: number[], p: number[], vel: number[], depth: number): number {
    const ram = this.rt.ram;
    if (v && !(v & 1)) {
      const split = [0, 1, 2].map((a) => depth < ram.s16(c + 0x1e + 2 * a));
      const size = split.map((s, a) => (s ? Math.trunc(box[3 + a] / 2) : box[3 + a]));
      let child = c + v;
      for (let i = 0; i < (split[0] ? 2 : 1); i++) for (let j = 0; j < (split[1] ? 2 : 1); j++) for (let k = 0; k < (split[2] ? 2 : 1); k++) {
        const at = [i, j, k].map((n, a) => (box[a] + (n ? size[a] : 0)) | 0);
        if (at.every((o, a) => o < p[a] && p[a] <= ((o + size[a]) | 0))) {
          const r = this.bounceLeaf(c, ram.u16(child), [...at, ...size], p, vel, depth + 1);
          if (r) return r;
        }
        child += 2;
      }
      return 0;
    }
    const time = (side: number, from: number, speed: number) => Math.trunc((((side - from) | 0) << 8) / speed);
    if (!v) {
      let t = 0x7fffffff;
      for (let a = 0; a < 3; a++) if (vel[a]) t = Math.min(t, time(vel[a] < 1 ? box[a] : box[a] + box[3 + a], p[a], vel[a]));
      t = (t + 0x100) | 0;
      for (let a = 0; a < 3; a++) p[a] = (p[a] + (Math.imul(t, vel[a]) >> 8)) | 0;
      return 0;
    }
    const near = [0, 1, 2].map((a) => (vel[a] < 0 ? (box[a] + box[3 + a]) | 0 : box[a]));
    let t = -0x80000000, axis = 0;
    const reach = (a: number) => time(near[a], (p[a] - vel[a]) | 0, vel[a]);
    const faster = (a: number, b: number) => Math.abs(vel[a]) > Math.abs(vel[b]);
    if (vel[0]) t = reach(0);
    if (vel[2]) {
      const at = reach(2);
      if (at > t || faster(2, 0)) [axis, t] = [2, at];
    }
    if (vel[1] && (reach(1) > t || faster(1, axis))) axis = 1;
    vel[axis] = -vel[axis];
    p[axis] = near[axis];
    return v;
  }

  /**
   * Crash 3 800296F8 (sub-op 0): moves p along v, a step at a time, until something is in the way: a solid object (+0xAC
   * & 0x10, not +0x100 & 0x800000) within 20000 of it, which is returned, or a solid octree leaf, off which it bounces
   * (bounceLeaf). 5 after 41 steps outside every zone (81 with the player in state class 8, behind and above him).
   * In the huge zones of 1F the game's arithmetic can overflow and its loop then never ends; ours gives up with 5.
   */
  bounceTrace(p: number[], vel: number[]): number {
    const rt = this.rt;
    const ram = rt.ram;
    if (!vel[0] && !vel[1] && !vel[2]) return 0;
    const player = ram.r32(0x80060a90 | 0), h = this.header(ram.r32(0x80065d5c | 0)); // g_player, g_currentZone
    const special = ram.r32(player + 0x100) >>> 28 === 8;
    const limit = (ram.r32(player + 0x64) - (special && ram.r32(h + 0x2dc) & 0x800 ? 0x2ee000 : 0)) | 0;
    let steps = 0;
    for (let tries = 0; ; tries++) {
      if (tries > 5000) return 5;
      const from = [...p];
      const q = [p[0] - 20000, p[1] - 20000, p[2] - 20000, p[0] + 20000, p[1] + 20000, p[2] + 20000];
      for (let i = 0; i < rt.solids.count; i++) {
        const e = rt.solids.entry(i), o = ram.r32(e + 4);
        if (ram.r32(e) & 7 || !(ram.r32(o + 0xac) & 0x10) || ram.r32(o + 0x100) & 0x800000) continue;
        const b = [0, 1, 2, 3, 4, 5].map((k) => ram.r32(e + 8 + 4 * k));
        if ([0, 1, 2].every((a) => q[a] <= b[3 + a] && b[a] < q[3 + a])) return o;
      }
      const behind = special && ram.r32(player + 0x68) < p[2] && limit < p[1];
      let found = false, hit = 0;
      for (let i = 0; !behind && i < ram.r32(h + 0x190); i++) {
        if (!(ram.r32(h + 0x1d4 + 4 * i) & 4)) continue;
        const z = rt.resolve(h + 0x194 + 4 * i);
        if (!this.inOctree(z, p)) continue;
        const c = ram.r32(z + 0x14);
        hit = this.bounceLeaf(c, ram.u16(c + 0x1c), [0, 1, 2, 3, 4, 5].map((k) => ram.r32(c + 4 * k) << 8), p, vel, 0);
        if (p.every((v, a) => v === from[a])) return 0;
        found = true;
        steps = 0;
        break;
      }
      if (hit) return hit;
      if (found) continue;
      if (++steps >= (behind ? 81 : 41)) return 5;
      for (let a = 0; a < 3; a++) p[a] = (p[a] + vel[a]) | 0;
    }
  }

  /**
   * FUN_80028A28 (sub-op 1): the floor under p: the octree leaf (mode 9) or the highest solid object top (+0xAC &
   * 0x20000) at most p's height within 20000 across, whichever is higher. p.y becomes the floor; returns the leaf value
   * or the object.
   */
  groundFollow(p: number[]): number {
    const rt = this.rt;
    const ram = rt.ram;
    const [x, y, z] = p;
    const cell = this.probeZones(p, 9);
    const solids = rt.solids;
    if (solids.count <= 0) return cell;
    let best = NONE, obj = 0;
    const q = [x - 20000, y, z - 20000, x + 20000, y, z + 20000];
    for (let i = 0; i < solids.count; i++) {
      const e = solids.entry(i);
      const o = ram.r32(e + 4);
      if (!(ram.r32(o + 0xac) & 0x20000)) continue;
      const h = solids.boxHeight(e, q, true, false, best, y);
      if (h !== NONE) {
        best = h;
        obj = o;
      }
    }
    if (!obj) return cell;
    if (cell && best < p[1]) return cell;
    p[1] = best;
    return obj;
  }

  /** A solid entry's box as the probes read it: +0x2C for kind 1 entries, else +8. */
  private solidBox(e: number): number[] {
    const ram = this.rt.ram;
    const at = (ram.r32(e) & 7) === 1 ? e + 0x2c : e + 8;
    return [0, 1, 2, 3, 4, 5].map((i) => ram.r32(at + 4 * i));
  }

  /** FUN_800289C4: the object's light (+0x22) from a light code 0x30-0x3F (FUN_80028968, bytes at 8005BBA8), or 0. */
  private setLight(obj: number, code: number, ease: boolean): void {
    const ram = this.rt.ram;
    const v = (code - 0x30) >>> 0 < 0x10 ? 0x1000 - ram.u8at((0x8005c7e4 | 0) + code) * 0x14 : 0;
    ram.w16(obj + 0x22, ease ? WorldCollision.approach(ram.s16(obj + 0x22), v, 0x100) : v);
  }

  /**
   * FUN_80028C48 (sub-op 1 for the player and its children): the floor under p (mode 1) or a solid object top within
   * 35000 across (objects with +0xAC & 0x40020000 = 0x20000), and from it the shade (+0x118) of the object's parent
   * (the table at Crash 3 8005C7D4 by the leaf's bits 10-13, or the object's own +0x118; + 0x20).
   */
  playerGround(obj: number, p: number[]): number {
    const rt = this.rt;
    const ram = rt.ram;
    if (!(ram.r32(obj + 0xac) & 0x4000000)) return 0;
    const [x, y, z] = p;
    let found = this.probeZones(p, 1);
    let onObject = false;
    const solids = rt.solids;
    if (solids.count > 0) {
      let best = NONE, cand = 0, hit = 0;
      for (let i = 0; i < solids.count && !hit; i++) {
        const e = solids.entry(i);
        const o = ram.r32(e + 4);
        if ((ram.r32(o + 0xac) & 0x40020000) !== 0x20000) continue;
        const b = this.solidBox(e);
        if (!(b[0] - 35000 <= x && x <= b[3] + 35000 && b[2] - 35000 <= z && z <= b[5] + 35000)) continue;
        const under = idiv(b[4] + b[1], 2) <= y; // (Crash 3: its middle, not its top, is below the starting point)
        if (p[1] <= b[4] && b[1] <= p[1] && under) {
          p[1] = b[4];
          hit = o;
        } else if (best < b[4] && under) {
          best = b[4];
          cand = o;
        }
      }
      if (hit) {
        onObject = true;
        found = hit;
      } else if (cand && (found === 0 || p[1] <= best)) {
        p[1] = best;
        onObject = true;
        found = cand;
      }
    }
    const parent = ram.r32(obj + 0x44);
    // object_set_shade (Crash 3 80029B10): over nothing, the parent's zone may say (header +0x2CC)
    let value: number;
    const row = (i: number) => ram.r32((0x8005c7d4 | 0) + i * 4);
    if (!found) value = ram.r32(this.header(ram.r32(parent + 0x18)) + 0x2cc) || row(0);
    else if (onObject) value = ram.r32(found + 0x118);
    else value = row((found & 0x3c00) >> 10);
    if (ram.r32(parent + 0xac) & 0x4000000) ram.w32(parent + 0x118, value + 0x20);
    return found;
  }

  /**
   * FUN_80028FE0 (sub-ops 2-5; the disc uses 3): the leaf or solid object under (mode bit 0) or behind (bit 1) the
   * point 25000 above the object, and from it the object's light (+0x22, eased when `ease`), and its parent's with
   * mode bit 2. The found leaf / object is not kept by the opcode.
   */
  groundLight(obj: number, pos: number[], mode: number, ease: boolean): number {
    const rt = this.rt;
    const ram = rt.ram;
    if (!(ram.r32(obj + 0xac) & 0x4000000) || (mode & 4 && !(ram.r32(ram.r32(obj + 0x44) + 0xac) & 0x4000000))) return 0;
    const x = pos[0], y = (pos[1] + 25000) | 0, z = pos[2];
    const q = [x, y, z];
    let found = this.probeZones(q, mode & 3);
    let best = NONE, cand = 0, onObject = false;
    const solids = rt.solids;
    if (solids.count > 0) {
      let hit = 0;
      for (let i = 0; i < solids.count && !hit; i++) {
        const e = solids.entry(i);
        const o = ram.r32(e + 4);
        if (o === obj || ram.r32(o + 0x138) === 0xffff) continue;
        const b = this.solidBox(e);
        let top: number, below: boolean;
        if (!(mode & 1)) {
          if (!(mode & 2 && b[0] <= x && x <= b[3] && b[1] <= y && y <= b[4])) continue;
          top = b[5];
          if (!(b[5] < q[2] || q[2] < b[2])) {
            q[2] = b[2];
            hit = o;
            continue;
          }
          below = z < b[5];
        } else {
          if (!(b[0] <= x && x <= b[3] && b[2] <= z && z <= b[5])) continue;
          top = b[4];
          if (q[1] <= b[4] && b[1] <= q[1]) {
            q[1] = b[1];
            hit = o;
            continue;
          }
          below = y < b[4];
        }
        if (best < top && !below) {
          best = top;
          cand = o;
        }
      }
      if (hit) {
        found = hit;
        onObject = true;
      } else if (cand) {
        let take: boolean;
        if (!(mode & 1)) take = (mode & 2) !== 0 && !(found !== 0 && best < q[2]);
        else take = !(found !== 0 && best < q[1]);
        if (take) {
          found = cand;
          onObject = true;
        }
      }
    }
    let code = -1;
    if (found) {
      if (!onObject) {
        code = (found & 0x3f0) >> 4;
        if ((code - 0x30) >>> 0 > 0xf) code = -1;
      } else {
        code = ram.r32(found + 0x138);
        if (code < 0) {
          code = -code;
          ease = false;
        }
      }
    }
    this.setLight(obj, code, ease);
    if (mode & 4) this.setLight(ram.r32(obj + 0x44), code, ease);
    return found;
  }

  /** FUN_800294B4 (sub-op 6): the object's light from its entity's property 0xF2 (bits 4-9 a light code). */
  entityLight(obj: number): void {
    const ram = this.rt.ram;
    const entity = ram.r32(obj + 0xf0);
    if (!entity) return;
    const v = this.rt.propInt(entity, 0xf2);
    if ((v & 0xffff) === 0xffff) return;
    let code = (v & 0x3f0) >> 4;
    if ((code - 0x30) >>> 0 > 0xf) code = -1;
    this.setLight(obj, code, false);
  }

  /** FUN_8001E5FC: a moved toward b by step, landing on b once within it. */
  private static approach(a: number, b: number, step: number): number {
    const d = b - a;
    if (step > 0 && Math.abs(d) < step) return b;
    return a + (d < 1 ? -step : step);
  }

  private ceilingStep(obj: number, cur: number[], cand: number[]): void {
    const ram = this.rt.ram;
    const data = ram.r32(obj + 8);
    let stuck = (ram.r32(obj + 0xa8) & 0x100000) !== 0;
    for (let i = 0; i < 8 && stuck; i++) stuck = (ram.r32(data + 0x4c + 4 * i) & 0x100000) !== 0;
    const c = this.ceilingScan(obj, cand, stuck);
    const swim = this.state(obj) === 2;
    const h = this.height(obj);
    if (c !== NONE && Math.min(c, this.lowBar) - 1 < cand[1] + h && !(ram.r32(obj + 0xa8) & 1)) {
      let y = c - h - 1;
      if (!swim) {
        y = Math.max(y, Math.min(cur[1], cand[1]));
        if (this.lowBar < y + h) y = this.lowBar - h - 1; // a class 6 cell pushes the object all the way down
        cand[1] = y;
      } else {
        if (cand[1] < y) y = cand[1];
        cand[1] = WorldCollision.approach(cur[1], y, 20000);
      }
      ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x80);
      if (ram.r32(obj + 0x88) > 0) ram.w32(obj + 0x88, 0);
      return;
    }
    if (swim) {
      if (c === NONE) cand[1] = cur[1];
      else {
        cand[1] = WorldCollision.approach(cur[1], c - h - 1, 20000);
        const argv = this.rt.scratch(1);
        this.rt.sendEvent(0, obj, 0x3300, 1, argv);
        this.rt.releaseScratch(1);
      }
    }
  }

  // ---- the zone (8002BF58) ----

  private zoneCheck(obj: number, cand: number[]): void {
    const rt = this.rt;
    const ram = rt.ram;
    const found = this.zoneAt(cand);
    if (found) {
      ram.w32(obj + 0x18, found);
      return;
    }
    const zone = ram.r32(obj + 0x18);
    if (!zone) return;
    const bottom = this.zoneBox(zone)[1] - ram.r32(ram.r32(obj + 8) + 0x34);
    if (cand[1] >= bottom) return;
    if (this.zoneFlags(zone) & 2 && ram.r32(obj + 0x108) !== 2) {
      const argv = rt.scratch(1);
      ram.w32(argv, 0x6400);
      rt.sendEvent(0, obj, 0x900, 1, argv);
      rt.releaseScratch(1);
      return;
    }
    cand[1] = bottom;
    ram.w32(obj + 0x114, ram.r32(obj + 0x88));
    ram.w32(obj + 0x88, 0);
    ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 1);
    ram.w32(obj + 0x110, ram.r32(0x80068eec | 0));
  }

  // ---- a sub-step (8002C0F0) and the move (80029D0C, 80029884) ----

  private moveStep(obj: number, cur: number[], s: number[]): number[] {
    const ram = this.rt.ram;
    const cand = [cur[0] + s[0], cur[1] + s[1], cur[2] + s[2]];
    this.floorStep(obj, cur, cand);
    this.wallsStep(cur, cand, obj);
    const tx = cellTrunc(cand[0] - cur[0]) + 16;
    const tz = cellTrunc(cand[2] - cur[2]) + 16;
    const r = this.resolveWalls(cur, tx, tz, obj, 0);
    // sideways moves snap to the wall map's cells
    cand[0] = r ? (r[0] - 16) * CELL + cur[0] : cur[0];
    cand[2] = r ? (r[1] - 16) * CELL + cur[2] : cur[2];
    // +0xA8 0x100: a wall turned the move aside or stopped it
    if ((tx !== 16 || tz !== 16) && ((r ? r[0] : 16) !== tx || (r ? r[1] : 16) !== tz)) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x100);
    this.ceilingStep(obj, cur, cand);
    this.zoneCheck(obj, cand);
    return cand;
  }

  /** object_world_collide? (80029884): moves the object by `move` (this frame's step) through the world. */
  collide(obj: number, move: number[]): void {
    const rt = this.rt;
    const ram = rt.ram;
    ram.w32(ram.r32(obj + 8) + 0x48, 0);
    const level = ram.r32(ram.r32(0x80061044 | 0) + 8);
    const tallSteps = level === 10 || level === 0x11;
    this.stepHeight = tallSteps && ram.r32(obj + 0x100) & 0x2000000 ? 0x27ac4 : 0xf424;
    ram.w32(C.stepHeight, this.stepHeight);
    const pos = [0x60, 0x64, 0x68].map((o) => ram.r32(obj + o));
    const d = [...move];
    if (ram.r32(C.stuck) && [0, 1, 2].every((a) => Math.abs(ram.r32(C.stuckMove + 4 * a) - move[a]) < 10)) d[0] = d[2] = 0;
    // collide_substeps
    const n = Math.max(idiv(Math.abs(d[0]), 0x6400), idiv(Math.abs(d[1]), 0x25800), idiv(Math.abs(d[2]), 0x6400)) + 1;
    let cur = pos;
    const done = [0, 0, 0];
    for (let i = 1; i <= n; i++) {
      const f = idiv(i << 8, n);
      const s = [0, 1, 2].map((a) => {
        const t = Math.imul(d[a], f) >> 8;
        const step = t - done[a];
        done[a] = t;
        return step;
      });
      if (s[0] | s[1] | s[2]) cur = this.moveStep(obj, cur, s);
    }
    const still = [0, 1, 2].every((a) => Math.abs(pos[a] - cur[a]) < 2);
    if (!ram.r32(C.stuck) && (move[0] || move[2]) && still) {
      for (let a = 0; a < 3; a++) ram.w32(C.stuckMove + 4 * a, move[a]);
      ram.w32(C.stuck, 1);
    } else ram.w32(C.stuck, 0);
    if ((d[0] || d[2]) && ram.r32(obj + 0xa8) & 0x100) {
      // (Crash 3) along a wall the speed becomes that of the move left, none when it is over 89 degrees off the wanted one
      const want = rt.atan2(move[0], move[2]) & 0xfff;
      const went = rt.atan2(cur[0] - pos[0], cur[2] - pos[2]) & 0xfff;
      const off = Math.abs(((want - went) << 20) >> 20);
      const speed = off > 0x3f4 ? 0 : Math.imul(rt.solids.distanceXZ(pos, cur), 0x1e);
      ram.w32(obj + 0x84, Math.imul(rt.sin(went) >> 4, speed) >> 8);
      ram.w32(obj + 0x8c, Math.imul(rt.cos(went) >> 4, speed) >> 8);
    }
    for (let a = 0; a < 3; a++) ram.w32(obj + 0x60 + 4 * a, cur[a]);
    if (!(ram.r32(obj + 0xa8) & 0x400)) return;
    // the event a cell left at +0x11C
    const event = ram.r32(obj + 0x11c) >>> 0;
    if (event > 0x3ffff) {
      // 80029B94: trigger codes 29-38 are camera messages (FUN_80025FDC, run by the next camera_update):
      // - 29-36 (0x4001D-0x40024): message 0, the current path's gates with bit 1 << (code − 29); the game shifts
      //   0x100 by (event − 0x4001D) with sllv, which keeps the low 5 bits
      // - 37, 38: message 0x100, the camera settings item (code − 36)
      if (event > 0x40024) rt.cameraMessage?.(0x100, [(event - 0x40024) << 8]);
      else rt.cameraMessage?.(0, [(0x100 << ((event - 0x4001d) & 31)) | 0]);
      return;
    }
    if (event === 0x3000 || event === 0x3100) {
      rt.broadcast(0, event, 0, 0, 0);
      return;
    }
    if (event === 0x900 && ram.r32(obj + 0xa8) & 1) return;
    const argv = rt.scratch(1);
    ram.w32(argv, 0x6400);
    rt.sendEvent(0, obj, ram.r32(obj + 0x11c), 1, argv);
    rt.releaseScratch(1);
  }
}

export { CTX as COLLISION_CONTEXT };
