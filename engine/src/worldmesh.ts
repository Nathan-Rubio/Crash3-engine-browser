// Crash 2 worlds (src/scenery.ts) as one GPU vertex buffer plus a table the vertex shader reads, so that animated and
// distance-picked textures (80042548 / 80042818) are chosen on the GPU every frame from the game timer and depth.
import { twinPolygons } from "./twins.ts";
import { oddPolygon, reachableRecords, type Scenery } from "./scenery.ts";

/**
 * Bytes per vertex: f32 x3 position, u8 x3 colour + the vertex flags (bits 0-1: y bits 2-3; bits 2-3: the same bits
 * of all the polygon's vertices or'd; bits 4-5: and'd; bits 6-7: the polygon's first vertex's), f32 x3 depth point, u32 texture, f32 x3 the polygon's first vertex (the one
 * the 0x800004 renderer picks its lights by, 80044BB4).
 */
export const WORLD_STRIDE = 44;

/** Words before a world's animation words in the table: [animation count, record count, page layer + 1 (8 slots)]. */
export const TABLE_HEAD = 10;

export interface WorldMesh {
  data: ArrayBuffer;
  /**
   * [first vertex, vertex count] per group: 0, 1, 2 = polygons whose textures are all semi-transparent in that mode
   * (half and half, add, subtract), 3 = opaque (untextured, or blend bits 3), 4 = more than one mode among the
   * textures they can show.
   */
  groups: [number, number][];
  /** Per world: animation words and texture records, at the base each vertex names (1024 words per row). */
  table: Uint32Array;
  polygons: number;
  /** End markers left out (scenery.ts, oddPolygon), and textures whose page is not in the level. */
  skipped: number;
  missingPages: number;
  /** Worlds: the first vertex of each polygon's triangles A B C and B C D (quads), −1 for none, in polygon order. */
  pieces?: Int32Array;
  /** Worlds: how many of the polygons are triangles (they come first). */
  triangles?: number;
  /** Worlds: 1 for each polygon with a vertex the 0x200 renderer's waves move (y bit 2). */
  waved?: Uint8Array;
  /** Worlds: the polygons in the same place as others (twins.ts). */
  twins?: Map<number, number[]>;
  /** Object meshes: each of the game's polygons, in the order its emitters add them (see PrimitiveList). */
  primitives?: PrimitiveList;
}

/** An object's polygons for drawing in the game's own order (worldview.ts drawOrdered). */
export interface PrimitiveList {
  /** First vertex and vertex count (a triangle 3, a sprite's or glyph's quad 6) of each. */
  first: Uint32Array;
  count: Uint8Array;
  /** The three vertices whose depths pick the ordering-table slot, x y z each. */
  points: Float32Array;
  /** 1: its texels may subtract from the picture (blend mode 2). */
  subtracts: Uint8Array;
}

/**
 * `layers`: TPAG EID -> layer of the page texture. Positions are origin + vertex, in world units (positions x.8 >> 8);
 * a sky dome's are around the camera, its origin putting the camera at its middle (80018EBC; Crash 2 gave it origin 0).
 */
export function buildWorldMesh(worlds: Scenery[], layers: Map<number, number>): WorldMesh {
  type Item = { world: number; base: number; poly: number; tri: number[] };
  const buckets: Item[][] = [[], [], [], [], []];
  const words: number[] = [];
  let skipped = 0, missingPages = 0, polygons = 0;

  worlds.forEach((s, world) => {
    const base = words.length;
    const records = s.textures.length / 6;
    words.push(s.animations.length, records);
    for (let k = 0; k < 8; k++) {
      const layer = k < s.texturePages.length ? layers.get(s.texturePages[k]) : undefined;
      if (k < s.texturePages.length && layer === undefined) missingPages++;
      words.push(layer === undefined ? 0 : layer + 1);
    }
    for (const w of s.animations) words.push(w);
    for (let r = 0; r < records; r++) {
      const t = s.textures.subarray(6 * r, 6 * r + 6);
      words.push(t[0] | (t[1] << 16), t[2] | (t[3] << 16), t[4] | (t[5] << 16));
    }
    // the blend modes a texture word can show, over every animation frame and distance
    const modes = new Map<number, number>();
    const groupOf = (texture: number): number => {
      let g = modes.get(texture);
      if (g === undefined) {
        const set = new Set(reachableRecords(s, texture).map((r) => (s.textures[6 * r + 3] >> 5) & 3));
        g = set.size === 0 ? 3 : set.size === 1 ? [...set][0] : 4;
        modes.set(texture, g);
      }
      return g;
    };
    s.polys.forEach((p, poly) => {
      if (oddPolygon(s, p)) {
        skipped++;
        return;
      }
      polygons++;
      const group = groupOf(p.texture);
      // a quad A B C D is the GPU's strip: triangles A B C and B C D
      const tris = p.verts.length === 4 ? [[0, 1, 2], [1, 2, 3]] : [[0, 1, 2]];
      for (const tri of tris) buckets[group].push({ world, base, poly, tri });
    });
  });

  const data = new ArrayBuffer(buckets.reduce((n, b) => n + b.length * 3, 0) * WORLD_STRIDE);
  const out = new DataView(data);
  const groups: [number, number][] = [];
  // for the game's draw lists (slst.ts), which name the polygons of one world
  const pieces = new Int32Array(2 * (worlds[0]?.polys.length ?? 0)).fill(-1);
  let v = 0;
  for (const bucket of buckets) {
    groups.push([v, bucket.length * 3]);
    for (const { world, base, poly, tri } of bucket) {
      const s = worlds[world];
      const p = s.polys[poly];
      if (!world) pieces[2 * poly + Number(tri[0] === 1)] = v;
      const origin = s.origin;
      // the depth the game picks the distance from: the three vertices it projected last (A B C for a triangle,
      // B C D for a quad), averaged (its table index is the sum of their screen depths >> 11)
      const last = p.verts.length === 4 ? p.verts.slice(1) : p.verts;
      const point = [0, 1, 2].map((a) => last.reduce((n, k) => n + s.positions[3 * k + a], 0) / 3 + origin[a]);
      const polyFlags = p.verts.reduce((n, k) => n | s.vertexFlags[k], 0) & 3;
      const allFlags = p.verts.reduce((n, k) => n & s.vertexFlags[k], 3) & 3;
      const firstFlags = s.vertexFlags[p.verts[0]] & 3;
      for (const corner of tri) {
        const k = p.verts[corner];
        const o = v++ * WORLD_STRIDE;
        for (let a = 0; a < 3; a++) out.setFloat32(o + 4 * a, s.positions[3 * k + a] + origin[a], true);
        const c = 4 * s.colorIndex[k];
        for (let a = 0; a < 3; a++) out.setUint8(o + 12 + a, s.colors[c + a]);
        // bit 0: the water renderer moves the vertex (y bit 2), bit 1: it may take the water colour (y bit 3);
        // bits 2-3: those bits of any of the polygon's vertices (80044D68 and 80043D84 test them or'd), bits 4-5 of
        // all of them (80043C2C / 80043D34), bits 6-7 of its first vertex (80043D84 / 80043EA0)
        out.setUint8(o + 15, (s.vertexFlags[k] & 3) | (polyFlags << 2) | (allFlags << 4) | (firstFlags << 6));
        for (let a = 0; a < 3; a++) out.setFloat32(o + 16 + 4 * a, point[a], true);
        out.setUint32(o + 28, (p.texture & 0xfff) | (corner << 12) | (base << 14), true);
        for (let a = 0; a < 3; a++) out.setFloat32(o + 32 + 4 * a, s.positions[3 * p.verts[0] + a] + origin[a], true);
      }
    }
  }
  if (words.length >= 1 << 18) throw new Error(`world table of ${words.length} words is past the 18 bits a vertex holds`);
  const table = new Uint32Array(Math.max(1, Math.ceil(words.length / 1024)) * 1024);
  table.set(words);
  const triangles = worlds[0]?.polys.filter((p) => p.verts.length === 3).length ?? 0;
  const first = worlds[0];
  const waved = Uint8Array.from(first?.polys ?? [], (p) => Number(p.verts.some((k) => first.vertexFlags[k] & 1)));
  return { data, groups, table, polygons, skipped, missingPages, pieces, triangles, waved, twins: first && !first.sky ? twinPolygons(first) : new Map() };
}
