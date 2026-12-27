// Polygons of one world that lie in the same place: Crash 3 has a coarse and a fine version of much far ground (0B's
// path: one quad a row, or five and a triangle). A draw list (slst.ts) changes from one to the other along the camera's
// path, and names both at the points between. The game draws them in the list's order; a depth buffer cannot tell them
// apart and shows patches of both.
import { oddPolygon, type Scenery } from "./scenery.ts";

/** How far off a triangle's plane a corner may be, in world units, to count as in it. */
const FLAT = 16;

/** For each polygon that has any, the polygons lying on it or under it in the same plane. */
export function twinPolygons(s: Scenery): Map<number, number[]> {
  type Tri = { poly: number; p: number[][]; n: number[]; min: number[]; max: number[]; mid: number[]; size: number };
  const tris: Tri[] = [];
  s.polys.forEach((q, poly) => {
    if (oddPolygon(s, q)) return;
    for (const t of q.verts.length === 4 ? [[0, 1, 2], [1, 2, 3]] : [[0, 1, 2]]) {
      const p = t.map((i) => [0, 1, 2].map((a) => s.positions[3 * q.verts[i] + a]));
      const [u, v] = [1, 2].map((i) => p[i].map((x, a) => x - p[0][a]));
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const size = Math.hypot(...n);
      if (!size) continue;
      const over = (f: (...v: number[]) => number) => [0, 1, 2].map((a) => f(p[0][a], p[1][a], p[2][a]));
      tris.push({
        poly, p, n: n.map((x) => x / size), size, min: over(Math.min), max: over(Math.max), mid: over((a, b, c) => (a + b + c) / 3),
      });
    }
  });
  tris.sort((a, b) => a.min[0] - b.min[0]);
  const out = new Map<number, number[]>();
  const add = (a: number, b: number) => {
    const list = out.get(a);
    if (!list) out.set(a, [b]);
    else if (!list.includes(b)) list.push(b);
  };
  for (let i = 0; i < tris.length; i++) {
    for (let j = i + 1; j < tris.length && tris[j].min[0] < tris[i].max[0]; j++) {
      const [small, big] = tris[i].size < tris[j].size ? [tris[i], tris[j]] : [tris[j], tris[i]];
      if (small.poly === big.poly || !holds(small, big)) continue;
      add(small.poly, big.poly);
      add(big.poly, small.poly);
    }
  }
  return out;

  /** The middle of `small` is inside `big`, and all of it in its plane. */
  function holds(small: Tri, big: Tri): boolean {
    for (let a = 0; a < 3; a++) if (small.mid[a] < big.min[a] - FLAT || small.mid[a] > big.max[a] + FLAT) return false;
    const dot = (v: number[]) => v[0] * big.n[0] + v[1] * big.n[1] + v[2] * big.n[2];
    const plane = dot(big.p[0]);
    if (Math.abs(dot(small.n)) < 0.99 || small.p.some((q) => Math.abs(dot(q) - plane) > FLAT)) return false;
    // seen along the axis the plane faces most
    const face = big.n.map(Math.abs);
    const [a, b] = face[0] >= face[1] && face[0] >= face[2] ? [1, 2] : face[1] >= face[2] ? [0, 2] : [0, 1];
    const side = (i: number) => {
      const [p, q] = [big.p[i], big.p[(i + 1) % 3]];
      return (q[a] - p[a]) * (small.mid[b] - p[b]) - (q[b] - p[b]) * (small.mid[a] - p[a]);
    };
    const [x, y, z] = [side(0), side(1), side(2)];
    return (x > 0 && y > 0 && z > 0) || (x < 0 && y < 0 && z < 0);
  }
}

/**
 * The listed polygons of a world that the list covers with another in the same place. world_render (80040ED8) walks the
 * list from its end, and by default (80041550) links each polygon to be drawn just before the last: of two in one
 * place, the one later in the list shows. `world`: its place in the zone's world records.
 */
export function coveredIds(list: Uint16Array, world: number, triangles: number, twins: Map<number, number[]>): Uint16Array {
  if (!twins.size) return new Uint16Array(0);
  const place = new Map<number, number>();
  const poly = (id: number) => (id & 0x7ff) + (id & 0x1800 ? triangles : 0);
  list.forEach((id, i) => id >> 13 === world && place.set(poly(id), i));
  return list.filter((id, i) => id >> 13 === world && !!twins.get(poly(id))?.some((t) => (place.get(t) ?? -1) > i));
}
