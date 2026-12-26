// The ground Crash digs through (levels 15 and 24): the world renderer FUN_80020A24 puts in while g_updateMask has
// 0x1000000 (80021710-800217E4), which his digging states set (WilnC state 116) and clear (119). World polygons with a
// marked vertex near him are drawn as they are, and once more cut into 8 x 8 steps, raised by a 16 x 16 map of heights
// and shaded by a second one: the mound that travels with him. The entry DirnD holds the maps, two items to a frame;
// g[144] (8006CDB0) picks the frame.
import { gteDivide } from "./gool/gte.ts";
import { oddPolygon, type Scenery } from "./scenery.ts";
import { WORLD_STRIDE } from "./worldmesh.ts";

/** The maps' cells along a side, 64 world units each; Crash is at the middle. */
const CELLS = 16;
/** A height of 255 is a hole: nothing is drawn there. */
const HOLE = 255;

export interface GroundMaps {
  heights: Uint8Array;
  /** 128 leaves the colour as it is. */
  shades: Uint8Array;
  /** Crash's x and z, in world units. */
  x: number;
  z: number;
}

/**
 * FUN_8002FC78 for the frame g[144] >> 8: DirnD's items 1 + 2·frame (heights) and 2 + 2·frame (shades), 256 bytes after
 * a 3-byte header. Null for a frame the entry does not have.
 */
export function groundMaps(items: Uint8Array[], g144: number, x: number, z: number): GroundMaps | null {
  const frame = g144 >>> 8;
  const [heights, shades] = [items[1 + 2 * frame], items[2 + 2 * frame]].map((i) => i?.subarray(3, 3 + CELLS * CELLS));
  return heights?.length === 256 && shades?.length === 256 ? { heights, shades, x, z } : null;
}

/** 80045D88 / 80045F40: is a vertex marked (y bit 2), and are any of the first three within the maps on each axis? */
export function raises(s: Scenery, verts: number[], maps: GroundMaps): boolean {
  if (!verts.some((v) => s.vertexFlags[v] & 1)) return false;
  const within = (axis: number, at: number) =>
    verts.slice(0, 3).some((v) => ((at + 512 - s.positions[3 * v + axis] - s.origin[axis]) & ~0x3ff) === 0);
  return within(2, maps.z) && within(0, maps.x);
}

/**
 * IR0 as RTPS leaves it at a screen depth: libgte's InitGeom values (DQA −4194, DQB 0x1400000: 8004EC84), which nothing
 * changes. With H = 288, the levels' own, it is 0 up to a depth of 3775.
 */
export function depthCueAt(depth: number, h: number): number {
  const n = gteDivide(h, Math.max(0, Math.min(0xffff, Math.floor(depth))));
  return Math.max(0, Math.min(4096, (0x1400000 - 4194 * n) >> 12));
}

/** DCPL (sf = 1) with IR1-3 = shade << 5 toward black, the far colour the setup 80045C18 sets. */
function shaded(color: number, shade: number, ir0: number): number {
  const lit = (color * (shade << 5)) << 4;
  return Math.max(0, Math.min(255, ((-lit >> 12) * ir0 + lit) >> 16));
}

export type Depth = (x: number, y: number, z: number) => number;

/**
 * 800461E0's points for one triangle: rows from its first corner toward the third, in each row points toward the second
 * [x, y, z, r, g, b]; null off the maps and in their holes. Each is shaded with the IR0 of the one projected before it
 * (`ir0`: the last vertex's, for the first).
 */
export function groundPoints(s: Scenery, corners: number[], maps: GroundMaps, depth: Depth, h: number, ir0: number): { points: (number[] | null)[][]; ir0: number } {
  const at = (axis: number) => corners.map((k) => s.positions[3 * k + axis] + s.origin[axis]);
  const [xs, ys, zs] = [at(0), at(1), at(2)];
  const colors = [0, 1, 2].map((c) => corners.map((k) => s.colors[4 * s.colorIndex[k] + c]));
  // the maps' cell at each corner; the steps between them are whole cells, rounded down
  const cells = (middle: number, from: number[]) => {
    const [a, b, c] = from.map((v) => (middle + 512 - v) >> 6);
    return [a, (b - a) >> 3, (c - a) >> 3];
  };
  const columns = cells(maps.z, zs), rows = cells(maps.x, xs);
  const eighths = ([a, b, c]: number[], i: number, j: number) => 8 * a + i * (b - a) + j * (c - a);
  const vertex = (i: number, j: number): number[] | null => {
    const column = columns[0] + i * columns[1] + j * columns[2], row = rows[0] + i * rows[1] + j * rows[2];
    if (column < 0 || column >= CELLS || row < 0 || row >= CELLS) return null;
    const height = maps.heights[CELLS * row + column], shade = maps.shades[CELLS * row + column];
    if (height === HOLE) return null;
    const [r, g, b] = colors.map((c) => shaded(eighths(c, i, j) >> 3, shade, ir0));
    const [x, y, z] = [eighths(xs, i, j) >> 3, ((eighths(ys, i, j) + 8 * height) >> 4) << 1, eighths(zs, i, j) >> 3];
    ir0 = depthCueAt(depth(x, y, z), h);
    return [x, y, z, r, g, b];
  };
  const points = Array.from({ length: 9 }, (_, j) => Array.from({ length: 9 - j }, (_, i) => vertex(i, j)));
  return { points, ir0 };
}

/**
 * The raised triangles of each of a world's polygons (`listed`: its place among them): vertices in the world mesh's layout, whose
 * last three floats are how far each is along the first and second side in eighths, and 0. `depth`: a point's screen
 * depth; `h`: the projection distance.
 */
export function raisedGround(s: Scenery, maps: GroundMaps, listed: Iterable<number>, depth: Depth, h: number): ArrayBuffer {
  const vertices: number[][] = [];
  for (const index of listed) {
    const p = s.polys[index];
    if (!p || oddPolygon(s, p) || !raises(s, p.verts, maps)) continue;
    // the textures' distance goes by the last three vertices (scratch 464), for both halves of a quad
    const last = p.verts.slice(-3);
    const point = [0, 1, 2].map((a) => last.reduce((n, k) => n + s.positions[3 * k + a], 0) / 3 + s.origin[a]);
    const [lx, ly, lz] = [0, 1, 2].map((a) => s.positions[3 * p.verts[p.verts.length - 1] + a] + s.origin[a]);
    let ir0 = depthCueAt(depth(lx, ly, lz), h);
    for (const first of p.verts.length === 4 ? [1, 0] : [0]) {
      const half = groundPoints(s, p.verts.slice(first, first + 3), maps, depth, h, ir0);
      ir0 = half.ir0;
      const points = half.points.map((row, j) => row.map((v, i) => v && [...v, ...point, (p.texture & 0xfff) | (first << 12), i, j]));
      // the strips of the table at 8005C6D0: every triangle with its three corners on the maps
      for (let j = 0; j < 8; j++) {
        for (let i = 0; i < 8 - j; i++) {
          const [a, b, c] = [points[j][i], points[j][i + 1], points[j + 1][i]];
          if (a && b && c) vertices.push(a, b, c);
          const d = i < 7 - j ? points[j + 1][i + 1] : null;
          if (b && c && d) vertices.push(b, d, c);
        }
      }
    }
  }
  const data = new ArrayBuffer(vertices.length * WORLD_STRIDE);
  const out = new DataView(data);
  vertices.forEach((v, n) => {
    const o = n * WORLD_STRIDE;
    for (let a = 0; a < 3; a++) {
      out.setFloat32(o + 4 * a, v[a], true);
      out.setUint8(o + 12 + a, v[3 + a]);
      out.setFloat32(o + 16 + 4 * a, v[6 + a], true);
    }
    out.setUint32(o + 28, v[9], true);
    out.setFloat32(o + 32, v[10], true);
    out.setFloat32(o + 36, v[11], true);
  });
  return data;
}
