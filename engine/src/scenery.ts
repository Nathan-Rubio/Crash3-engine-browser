// Crash 2 world geometry (WGEO, entry type 3), as the game reads it: the zone world records are filled by FUN_80018290,
// the polygons drawn by world_render (80041E5C) with the default handlers set by FUN_80011E24 (triangles 80042420 /
// 80042548, quads 800426A0 / 80042818), and the texture records patched to VRAM by the WGEO page handler
// (80017198 -> FUN_80016F44 -> FUN_80018474). See CRASH2_RE_NOTES.md, "World geometry".
//
// Items: 0 header (0x4C bytes), 1 vertices, 2 triangles, 3 quads, 4 texture records, 5 vertex colours, 6 texture
// animations.
import { view } from "./nsf.ts";

export interface Scenery {
  /** Header +0, +4, +8: where vertex (0, 0, 0) is, in world units (positions x.8 >> 8). */
  origin: [number, number, number];
  /** Header +0xC = 1: a sky dome, drawn around the camera: 80018EBC takes its origin as it is, in camera space (Crash 2: 0). */
  sky: boolean;
  /**
   * x, y, z per vertex, relative to the origin (the low 4 bits of each are masked off, as the renderer does). Unsigned:
   * Crash 3's world_render (80040ED8) shifts them right by 2 without their sign (80041140-80041170) and works in
   * quarters of a world unit's scale, origins too (80018EBC), so a world can be 65,536 units wide; Crash 2 added them as
   * they are, held to 16 bits.
   */
  positions: Uint16Array;
  /** Index into `colors` per vertex: y bits 0-1 << 8 | x bits 0-3 << 4 | z bits 0-3. */
  colorIndex: Uint16Array;
  /** Bits 2-3 of each vertex's y (not used by the default renderer). */
  vertexFlags: Uint8Array;
  /** r, g, b, and the fourth byte, per colour (item 5). */
  colors: Uint8Array;
  /** Triangles then quads: vertex indices (3 or 4) and the polygon's 12-bit texture word. */
  polys: SceneryPoly[];
  /** Item 4: 12-byte texture records as 6 halfwords: uv A, CLUT, uv B, texture page, uv C, uv D (GPU format). */
  textures: Uint16Array;
  /** Item 6: texture animation words. */
  animations: Uint32Array;
  /** Header +0x28 / +0x2C: TPAG EIDs, indexed by bits 10-12 of a texture record's page halfword. */
  texturePages: number[];
}

export interface SceneryPoly {
  /** A, B, C for a triangle; A, B, C, D for a quad (drawn as the triangles A B C and B C D). */
  verts: number[];
  /**
   * The texture word: 0 = untextured (vertex colours only); bit 11 clear = texture record (bits 0-10) - 1; bit 11 set
   * = animation word (bits 0-10).
   */
  texture: number;
}

export const HEADER_SIZE = 0x4c;

export function decodeScenery(items: Uint8Array[]): Scenery {
  const h = view(items[0]);
  const u32 = (o: number) => h.getUint32(o, true);
  const [vertCount, triCount, quadCount, texCount, colorCount, animCount, pageCount] = [0x10, 0x14, 0x18, 0x1c, 0x20, 0x24, 0x28].map(u32);

  // item 1: vertCount words (x | y << 16), stored backwards, then vertCount halfwords (z), forwards; the renderer
  // keeps a pointer between them (world record word 4) and reads word -(i + 1) and halfword i
  const v = view(items[1]);
  const positions = new Uint16Array(vertCount * 3);
  const colorIndex = new Uint16Array(vertCount);
  const vertexFlags = new Uint8Array(vertCount);
  const zBase = vertCount * 4;
  for (let i = 0; i < vertCount; i++) {
    const xy = v.getUint32(zBase - 4 * (i + 1), true);
    const z = v.getUint16(zBase + 2 * i, true);
    positions[3 * i] = xy & 0xfff0;
    positions[3 * i + 1] = (xy >>> 16) & 0xfff0;
    positions[3 * i + 2] = z & 0xfff0;
    colorIndex[i] = (((xy >>> 16) & 3) << 8) | ((xy & 15) << 4) | (z & 15);
    vertexFlags[i] = (xy >>> 18) & 3;
  }

  const polys: SceneryPoly[] = [];
  // item 2: the same split layout, triCount words backwards then triCount halfwords: A = w >> 20, B = w >> 8,
  // C = h >> 4, texture word = (w & 0xFF) << 4 | (h & 0xF)
  const t = view(items[2]);
  const hBase = triCount * 4;
  for (let i = 0; i < triCount; i++) {
    const w = t.getUint32(hBase - 4 * (i + 1), true);
    const half = t.getUint16(hBase + 2 * i, true);
    polys.push({ verts: [w >>> 20, (w >>> 8) & 0xfff, half >>> 4], texture: ((w & 0xff) << 4) | (half & 15) });
  }
  // item 3: 8 bytes each: A = w0 >> 20, B = w0 >> 8, C = w1 >> 20, D = w1 >> 8, texture = (w0 & 0xFF) << 4 | (w1 & 0xF)
  const q = view(items[3]);
  for (let i = 0; i < quadCount; i++) {
    const w0 = q.getUint32(8 * i, true);
    const w1 = q.getUint32(8 * i + 4, true);
    polys.push({
      verts: [w0 >>> 20, (w0 >>> 8) & 0xfff, w1 >>> 20, (w1 >>> 8) & 0xfff],
      texture: ((w0 & 0xff) << 4) | (w1 & 15),
    });
  }

  const tex = view(items[4]);
  const textures = new Uint16Array(texCount * 6);
  for (let i = 0; i < texCount * 6; i++) textures[i] = tex.getUint16(2 * i, true);
  const colors = new Uint8Array(items[5].subarray(0, colorCount * 4));
  const a = view(items[6]);
  const animations = Uint32Array.from({ length: animCount }, (_, i) => a.getUint32(4 * i, true));

  return {
    origin: [h.getInt32(0, true), h.getInt32(4, true), h.getInt32(8, true)],
    sky: u32(0x0c) === 1,
    positions,
    colorIndex,
    vertexFlags,
    colors,
    polys,
    textures,
    animations,
    texturePages: Array.from({ length: pageCount }, (_, i) => u32(0x2c + 4 * i)),
  };
}

/**
 * The texture record (index into `textures` / 6) a polygon shows, or -1 for an untextured one, following
 * 80042548 / 80042818: `timer` = g_gameTimer, `lodShift` = the byte of the distance table (8005C724) for the polygon's
 * depth; -2 when an index is out of range.
 */
export function textureRecord(s: Scenery, texture: number, timer: number, lodShift: number): number {
  if ((texture & 0xfff) === 0) return -1;
  let index = texture & 0x7ff;
  if (texture & 0x800) {
    // level of detail: 2 bits of the word picked by the distance shift, added to its index
    const lod = (w: number) => (w & 0x7ff) + ((w >>> lodShift) & 3);
    if (index >= s.animations.length) return -2;
    const w = s.animations[index];
    if (w & 0x80000000) index = lod(w);
    else {
      // animated: frame = ((timer >> bits 26-30) + bits 19-25) & bits 12-18, added to the word's own index; with
      // bit 11 set the result is another word (a level-of-detail one), else a texture index
      const frame = ((timer >>> ((w >>> 26) & 31)) + (w >>> 19)) & ((w >>> 12) & 0x7f);
      index = (w + frame) & 0x7ff;
      if (w & 0x800) {
        if (index >= s.animations.length) return -2;
        index = lod(s.animations[index]);
      }
    }
  }
  return index > 0 && index - 1 < s.textures.length / 6 ? index - 1 : -2;
}

/**
 * Every texture record a texture word can show, over all animation frames and distances (-2 for one out of range):
 * a frame is `n & mask` for some n, so every value of `n & mask` is reachable.
 */
export function reachableRecords(s: Scenery, texture: number): number[] {
  if ((texture & 0xfff) === 0) return [];
  if (!(texture & 0x800)) return [textureRecord(s, texture, 0, LOD_SHIFTS[0])];
  const shifts = [...new Set(LOD_SHIFTS)];
  const index = texture & 0x7ff;
  if (index >= s.animations.length) return [-2];
  const w = s.animations[index];
  const out = new Set<number>();
  const record = (i: number) => (i > 0 && i - 1 < s.textures.length / 6 ? i - 1 : -2);
  const lod = (i: number) => {
    if (i >= s.animations.length) return void out.add(-2);
    for (const shift of shifts) out.add(record((s.animations[i] & 0x7ff) + ((s.animations[i] >>> shift) & 3)));
  };
  if (w & 0x80000000) lod(index);
  else {
    const mask = (w >>> 12) & 0x7f;
    for (let n = 0; n <= 0x7f; n++) {
      const i = (w + (n & mask)) & 0x7ff;
      if (w & 0x800) lod(i);
      else out.add(record(i));
    }
  }
  return [...out];
}

/**
 * A polygon that cannot be drawn: a vertex past the vertex count, or a texture word that can lead out of range. Only the last triangle and the last quad of a world are ever like this (67 polygons in all
 * 696 worlds; `test/scenery.ts`): end markers or padding, presumably never named by the game's draw lists.
 */
export function oddPolygon(s: Scenery, p: SceneryPoly): boolean {
  const n = s.positions.length / 3;
  if (p.verts.some((v) => v >= n)) return true;
  if (!p.texture) return false;
  return reachableRecords(s, p.texture).includes(-2);
}

/**
 * The distance table world_render copies to the scratchpad (Crash 3 8005D350, 32 bytes at 1F8000D0; Crash 2's bytes):
 * the shift for a polygon is byte (its mean screen depth in world units >> 5) >> n (800417B0-800417DC; the depths are
 * quarters there, times 1365 >> 15), where n is property 0x307 of the camera path, 6 without it (800676E0, 80021E94).
 */
export const LOD_SHIFTS = [
  0x1d, 0x1d, 0x1d, 0x1d, 0x1b, 0x1b, 0x19, 0x19, 0x17, 0x17, 0x15, 0x15, 0x13, 0x13, 0x13, 0x13, 0x11, 0x11, 0x11, 0x11,
  0x11, 0x11, 0x11, 0x11, 0x0f, 0x0f, 0x0f, 0x0f, 0x0f, 0x0f, 0x0f, 0x0f,
];
