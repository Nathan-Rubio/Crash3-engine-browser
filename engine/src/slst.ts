// Crash 2's world draw lists (SLST entries, property 0x103 of a camera path): the polygons the game draws from each
// point of the path. camera_set_path (800200A8, 800203C0-80020530) keeps the list of the point the camera is at in
// g_worldDrawList (8005F390) and world_render (80041E5C) draws those polygons and no others, so what is behind the
// camera, too near it or hidden is simply not listed.
//
// An entry has points + 1 items: item 0 the whole list of the first point, item i the changes from point i − 1 to
// point i, the last item the whole list of the last point. A list is u16 count, u16 type (bit 0: changes), then u16
// ids: bits 13-15 the world (the zone's world records), 11-12 the kind (0 a triangle, 1 a quad's half A B C, 2 its
// half B C D, 3 a whole quad), 0-10 the triangle or quad.
import type { Nsf } from "./nsf.ts";

const NONE = 0xffff;
const u16 = (b: Uint8Array, i: number) => (2 * i + 1 < b.length ? b[2 * i] | (b[2 * i + 1] << 8) : NONE);

/** A whole list (80029828: the ids are copied as they are). */
export function wholeList(item: Uint8Array): Uint16Array {
  return Uint16Array.from({ length: u16(item, 0) }, (_, i) => u16(item, 2 + i));
}

/**
 * The changes toward the path's end (8003AE54). Header: u16 length, type, end of the removals, end of the additions
 * (halfword indices less 2). A record is (count − 1) << 12 | place, then `count` ids; then the exchanges.
 * `problems` gets what the game's routine would not survive.
 */
export function applyChanges(old: Uint16Array, item: Uint8Array, problems?: string[]): Uint16Array {
  const removalsEnd = u16(item, 2) + 2, additionsEnd = u16(item, 3) + 2, end = u16(item, 0) + 2;
  const reader = (at: number, stop: number) => {
    const r = { place: 0, left: 0, id: 0, next: () => {}, start: () => {} };
    r.start = () => {
      const w = u16(item, at++);
      r.left = at < stop && w !== NONE ? (w >> 12) + 1 : 0;
      r.place = w & 0xfff;
      if (r.left) r.id = u16(item, at++);
    };
    r.next = () => {
      if (--r.left > 0) r.id = u16(item, at++);
      else r.start();
    };
    r.start();
    return r;
  };
  const removal = reader(4, removalsEnd), addition = reader(removalsEnd, additionsEnd);
  const out: number[] = [];
  let from = 0, removed = 0;
  while (from < old.length || addition.left || removal.left) {
    if (from < old.length && removal.left && removal.place - 1 === from) {
      if (old[from] !== removal.id) problems?.push(`removes ${removal.id.toString(16)} where ${old[from].toString(16)} is`);
      removed++;
      from++;
      removal.next();
    } else if (addition.left && addition.place + removed === from) {
      out.push(addition.id);
      addition.next();
    } else if (from < old.length) out.push(old[from++]);
    else {
      problems?.push("a record that never applies");
      break;
    }
  }
  // the exchanges, up to a FFFF: two places swapped, or (001x) a quad's kind changed
  let a = 0;
  for (let i = additionsEnd; i < end; ) {
    const w = u16(item, i++);
    if (w === NONE) break;
    let apart: number;
    if (w & 0x8000) {
      apart = (w & 0x7800) >> 11;
      a = w & 0x7ff;
    } else if (w & 0x4000) {
      apart = (w & 0x1f) + 16;
      a += (w & 0x3fe0) >> 5;
    } else if (w & 0x2000) {
      out[w & 0x7ff] ^= w & 0x1800;
      continue;
    } else {
      a = w & 0xfff;
      apart = u16(item, i++) & 0xfff;
    }
    const b = a + apart + 1;
    if (b >= out.length) problems?.push(`exchanges ${a} and ${b} of ${out.length}`);
    else [out[a], out[b]] = [out[b], out[a]];
  }
  return Uint16Array.from(out);
}

/**
 * The first vertices of the triangles a list names in one world's mesh (worldmesh.ts `pieces`), in the mesh's order.
 * `world`: its place in the zone's world records.
 */
export function listedTriangles(
  list: Uint16Array, world: number, pieces: Int32Array, triangles: number, without?: Uint8Array,
): number[] {
  const firsts = new Set<number>();
  for (const id of list) {
    if (id >> 13 !== world) continue;
    const kind = (id >> 11) & 3;
    const poly = (id & 0x7ff) + (kind ? triangles : 0);
    if (without?.[poly]) continue;
    if (kind !== 2) firsts.add(pieces[2 * poly] ?? -1);
    if (kind & 2) firsts.add(pieces[2 * poly + 1] ?? -1);
  }
  firsts.delete(-1);
  return [...firsts].sort((a, b) => a - b);
}

/** How many points of the path before and after the camera's `DrawLists.under` looks at. */
const NEAR_POINTS = 6;

/** The lists of the path being followed, worked out point by point as they are asked for. */
export class DrawLists {
  private readonly nsf: Nsf;
  private eid = 0;
  private lists: Uint16Array[] = [];
  private filler: { list: Uint16Array; under: Uint16Array; halves: Uint16Array } | null = null;

  constructor(nsf: Nsf) {
    this.nsf = nsf;
  }

  /** The list of a path's point (camera progress >> 8); null when the level has no such entry. */
  at(eid: number, point: number): Uint16Array | null {
    const items = this.nsf.entries.get(eid)?.items;
    if (!items?.length) return null;
    if (eid !== this.eid) {
      this.eid = eid;
      this.lists = [wholeList(items[0])];
    }
    const last = Math.max(0, Math.min(point, items.length - 2));
    for (let i = this.lists.length; i <= last; i++)
      this.lists.push(items[i][2] & 1 ? applyChanges(this.lists[i - 1], items[i]) : wholeList(items[i]));
    return this.lists[last];
  }

  /**
   * Not in the game: what to put under a point's list where it leaves the picture open. The lists were made for the
   * game's 512 x 240 picture and leave out what shows there as less than a pixel or two, mostly far ground: often one
   * half of a quad, the other half being listed. In a larger picture those are gaps of several lines that come and go
   * from point to point. These are the other halves of the quads listed in part, and the polygons (whole quads) that the
   * lists of the next few points on both sides name and this one does not.
   *
   * `halves`: only the first kind. They lie beside what is listed; the others can lie on it: Crash 3 has a coarse and a
   * fine version of much far ground, and the lists change from one to the other along the path.
   */
  under(eid: number, point: number, halves = false): Uint16Array {
    const list = this.at(eid, point);
    if (!list) return new Uint16Array(0);
    if (this.filler?.list === list) return this.filler[halves ? "halves" : "under"];
    // a bit per half: kinds 1 and 2 are quad halves, 3 both, 0 a triangle
    const polygon = (id: number) => (id & 0xe7ff) | (id & 0x1800 ? 0x10000 : 0);
    const parts = (id: number) => (id >> 11) & 3 || 1;
    const drawn = new Map<number, number>(), near = new Set<number>();
    for (const id of list) drawn.set(polygon(id), (drawn.get(polygon(id)) ?? 0) | parts(id));
    for (let i = point - NEAR_POINTS; i <= point + NEAR_POINTS; i++)
      for (const id of this.at(eid, i)!) near.add(polygon(id));
    const under: number[] = [], beside: number[] = [];
    for (const p of near) {
      const rest = (p & 0x10000 ? 3 : 1) & ~(drawn.get(p) ?? 0);
      if (!rest) continue;
      const id = (p & 0xe7ff) | (p & 0x10000 ? rest << 11 : 0);
      under.push(id);
      if (drawn.has(p)) beside.push(id);
    }
    this.filler = { list, under: Uint16Array.from(under), halves: Uint16Array.from(beside) };
    return this.filler[halves ? "halves" : "under"];
  }
}
