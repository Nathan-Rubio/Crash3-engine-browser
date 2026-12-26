// Crash 2 objects for the 3D view: what each object the GOOL runtime queued for drawing (runtime.drawn, the objects
// gool_object_update hands to gool_object_render 8001ABF8) shows, read from its data block as the game's model draw
// record does (data +0..+0x10 the matrix gool_object_transform 8001AA80 built, +0x20 / +0x24 the frame and the next
// one, +0x28 the model), and its frame as a mesh in the world's vertex format (worldmesh.ts), so the world shader
// picks textures, animated textures and blend modes the same way.
//
// Drawn as the default render mode (1: 8003E360 / 8003F410) with the plain emitter (kind 0: 8003EBC4): vertex colours,
// the object's flash colour mixed in (DPCT by obj+0x26 toward obj+0x3A/3C/3E, not on polygons with command bit 24),
// one-sided polygons (bit 28) culled by their winding (bit 29 flips it, and so does a mirrored object, scale x < 0).
// Emitter kind 2 (8003FB84) is the plain one with every polygon additive (ADDITIVE_KIND).
// Not ported yet: the bounding-box screen test (80041D14). Sprites and text (animation kinds 2, 4, 5) come from
// sprites.ts as flat quads with their own texture records (`quads`).
import { crash2 } from "./addr.ts";
import { entryName, type Nsf } from "./nsf.ts";
import type { Ram } from "./ram.ts";
import { commandTexture, decodeModelFrame, modelHeader, type ModelTriangle } from "./objmodel.ts";
import { reachableRecords, type Scenery } from "./scenery.ts";
import { TABLE_HEAD, WORLD_STRIDE, type WorldMesh } from "./worldmesh.ts";
import { isqrt } from "./trig.ts";
import { flatDraws, flatMesh, type FlatQuad } from "./sprites.ts";
import { renderMode, waterLevel } from "./gool/water.ts";

/** aTexture bits the world shader reads only for models (uModel): bit 30 no flash colour, bit 31 one-sided. */
export const NO_FLASH = 0x40000000;
export const ONE_SIDED = 0x80000000;

/** One object to draw this frame. */
export interface ObjectDraw {
  obj: number;
  /** Cache key of the mesh: SVTX EID, frame item, next frame item, model EID. */
  key: string;
  model: Uint8Array[];
  frame: Uint8Array;
  next: Uint8Array | null;
  /** Column-major 4x4: world units (positions x.8 >> 8) from model units. */
  matrix: Float32Array;
  /** The flash colour (0-255 each) and how far vertex colours go toward it (obj+0x26 / 4096). */
  flash: [number, number, number, number];
  /**
   * More flash by depth, in zones whose world fades to black in the distance (zone flag 0x20; depthFade). Null: none.
   */
  fade?: DepthFade | null;
  /** scale x < 0: the game swaps which winding is the front (gool_object_render sets bit 31 of the record word). */
  mirrored: boolean;
  /** Render mode (obj+0x121, else the zone default) and emitter kind (obj+0x122). */
  mode: number;
  kind: number;
  /**
   * Modes 19 and 8 (and the prep 80043310 they share): a cut at a model-space height. level = (record[0x15] −
   * obj.y·16) / scale y (800437D8), side = record[0x16]; the mesh is built already cut (cutTriangles). Null for the
   * other modes.
   */
  clip: [level: number, side: number] | null;
  /**
   * Render mode 6, objects in water (8003FF14 / 80040FC4): where (level − y) >= 0 the vertex colours are
   * (colour >> shift) & mask before the emitter (8003FB24 / 80041784); the game splits each triangle at the level
   * (8003F59C / 80041218) and draws both parts. space 1: y is the model's own height (obj+0x6C = 0, the 8003DEDC
   * path, level in model units); 2: the height after the object's matrix, in world units (8003FD14).
   */
  water: [space: number, level: number, shift: number, mask: number] | null;
  /**
   * Drawn in screen space (draw kinds 6, 11, 13, 14: 80044558 / 800446F0): `matrix` is then in camera space (x
   * right, y up, z forward, as the view's projection takes it), less the projection distance H the view adds to z.
   */
  screen: boolean;
  /**
   * obj+0x118: the object's ordering-table offset. The emitters put a polygon in slot (obj+0x118 + 1904) − (SZ1 + SZ2
   * + SZ3) / 32, held to 0-2047 (8003DC88, 8003EBEC), so a larger offset sorts it nearer. In modes 6 and 12 the
   * zone's 80062AD0 is added (record word 0x12, 8001B488, through 8004379C).
   */
  order: number;
  /**
   * Modes 6 and 12: the offset (record word 0x13) of the part under the water, or of the reflection: obj+0x118 +
   * 80062AD4 (8001B4A0), and for mode 12 on another object than Crash obj+0x118 − 200 (8001B64C). Else like `order`.
   */
  under?: number;
  /** Emitter kinds 4 and 5 (gems, crystals, ...): the two light rows in model space, for the shader. */
  light: ModelLight | null;
  /**
   * Render mode 12 (80040168 / 800417B0): each polygon is also drawn mirrored in model space, y → H − y (prep
   * 800434EC: H = record[0x14] & 0xFFFE), with its facing test turned over (238(v1) ^ 0x8000) and in a deeper
   * depth slot (248(v1) rather than 244(v1)), before the polygon itself: a reflection on the floor. Null otherwise.
   */
  mirror: number | null;
  /** Sprites and text (sprites.ts): flat quads in the object's units, textured from `tpag`; null for models. */
  quads?: FlatQuad[] | null;
  tpag?: number;
  /**
   * The rotation is in the view's camera axes (x right, y up, z forward) and the translation a world position, which
   * the view turns into the camera's: sprites whose transform (80043090 on the object's matrix, then 80043110) leaves
   * the camera's rotation out, so they face the screen, and text away from the HUD.
   */
  facing?: boolean;
  /**
   * Text (animation kind 4): put in the ordering table at once, while the objects update, so before every queued
   * object, and by a slot of its own: obj+0x118 + 0x800 − H / 2 − ΣSZ / 32 (FUN_800186D8).
   */
  text?: boolean;
}

/**
 * Emitter kinds 4 (8004075C) and 5 (80040948): one colour per polygon from the normal its first corner's colour word
 * holds (signed bytes << 5): IR1 = row 1 · n and IR3 = row 3 · n through the GTE's light matrix (MVMVA sf = 1),
 * brightness ((IR1 + 4096) · 7 + 8192) >> 4 (>> 5 from behind) less the flash amount, DPCS from black toward the
 * flash colour by it, plus a highlight from the table at 8005C650 by |IR3 >> 3| − 384 (>> 3 from behind).
 */
export interface ModelLight {
  /** Light matrix rows 1 and 3 (L11-L13, L31-L33): the record's two vectors turned into model space. */
  row1: [number, number, number];
  row3: [number, number, number];
  /** Record word 0x10 & 0xFFFF (obj+0x26) and the flash colour bytes (record word 0x11, setup 8004351C). */
  amount: number;
  far: [number, number, number];
}

/** 80043270: cos and sin of a 12-bit angle from the game's quarter sine table at 8005BCB0 (1025 halfwords). */
export function cosSin(ram: Ram, angle: number): [number, number] {
  const t = (k: number) => ram.s16((0x8005c91c + 2 * k) | 0);
  const i = angle & 0x3ff;
  const a = t(1024 - i), b = t(i);
  switch ((angle >> 10) & 3) {
    case 0: return [a, b];
    case 1: return [-b, a];
    case 2: return [-a, -b];
    default: return [b, -a];
  }
}

/** The GTE's MVMVA with sf = 1, lm = 0: each row · v >> 12, held to 16 bits. */
function gteApply(m: number[][], v: number[]): number[] {
  const sat = (x: number) => (x < -0x8000 ? -0x8000 : x > 0x7fff ? 0x7fff : x);
  return m.map((r) => sat(Math.floor((r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) / 4096)));
}

/** 80042FD0: the current rotation times another (columns through MVMVA), as the light rotations chain them. */
function gteTimes(a: number[][], b: number[][]): number[][] {
  const cols = [0, 1, 2].map((c) => gteApply(a, [b[0][c], b[1][c], b[2][c]]));
  return [0, 1, 2].map((r) => [cols[0][r], cols[1][r], cols[2][r]]);
}


/**
 * The light rows of a kind 4 or 5 object this frame. gool_object_render (8001ABF8, 8001B014-8001B47C) puts light
 * obj+0x2E/30/32 in record words 0x14/0x15 and a half vector in 0x16/0x17: the eye direction (toward the camera,
 * normalised to 4096, for draw kinds 10 and 15; else (−0xB50, 0, 0xB50)) plus the light, both turned by the matrix
 * at obj+0x84..0xA4 for kind 5, then normalised. The game adds the light's z to the half vector's y and leaves its z
 * the eye's (8001B384-8001B394); kept. The draw-time transform (table 8005B690 by draw kind obj+0x120) turns both into
 * model space: 800446F0 (draw kinds 11, 14) by Ry(−obj+0x70); 800445B8 (10, and 15 through 800447DC) by
 * Ry(−obj+0x74) · Rx(−obj+0x6C) · Ry(obj+0x74 − obj+0x70). Other draw kinds load no light matrix: null.
 */
function modelLight(ram: Ram, obj: number, kind: number): ModelLight | null {
  const draw = ram.u8at(obj + 0x120);
  const fn = ram.r32((0x8005c1f0 + 4 * draw) | 0) >>> 0;
  if (fn !== 0x8003d3ac && fn !== 0x8003ce70 && fn !== 0x8003ec34) return null;
  const w = (o: number) => ram.r32(obj + o) | 0;
  // kind 5: (x·m90 + y·m94 + z·m98, x·m9C + y·mA0 + z·mA4, x·m84 + y·m88 + z·m8C) >> 18, 32-bit products and sums
  const turn = (v: number[]) => {
    if (kind !== 5) return v;
    const dot = (o: number) => (Math.imul(v[0], w(o)) + Math.imul(v[1], w(o + 4)) + Math.imul(v[2], w(o + 8))) | 0;
    return [dot(0x90) >> 18, dot(0x9c) >> 18, dot(0x84) >> 18];
  };
  const light = turn([ram.s16(obj + 0x2e), ram.s16(obj + 0x30), ram.s16(obj + 0x32)]);
  let eye: number[];
  if (draw === 0x0a || draw === 0x0f) {
    const d = [0, 1, 2].map((a) => ((ram.r32((0x80065cf0 + 4 * a) | 0) - ram.r32(obj + 0x60 + 4 * a)) | 0) >> 8);
    const sq = (Math.imul(d[0], d[0]) + Math.imul(d[1], d[1]) + Math.imul(d[2], d[2])) | 0;
    if (sq === 0) eye = [0, 0, 0];
    else {
      const len = isqrt(sq);
      eye = d.map((x) => Math.trunc((x << 12) / len));
    }
  } else eye = [-0xb50, 0, 0xb50];
  eye = turn(eye);
  const half = [eye[0] + light[0], eye[1] + light[1] + light[2], eye[2]];
  const sq = (Math.imul(half[0], half[0]) + Math.imul(half[1], half[1]) + Math.imul(half[2], half[2])) | 0;
  const len = sq === 0 ? 0 : isqrt(sq);
  const h = len ? half.map((x) => Math.trunc(Math.imul(x, 0x1000) / len)) : [0, 0, 0];
  // record words as the GTE loads them: VXY0 = x | y << 16 (16 bits each), VZ0 = the low half of z
  const s16 = (x: number) => (x << 16) >> 16;
  const v1 = light.map(s16), v2 = h.map(s16);
  const ry = (a: number) => {
    const [c, s] = cosSin(ram, a);
    return [[c, 0, s], [0, 4096, 0], [-s, 0, c]];
  };
  const rx = (a: number) => {
    const [c, s] = cosSin(ram, a);
    return [[4096, 0, 0], [0, c, -s], [0, s, c]];
  };
  let r: number[][];
  if (fn === 0x8003d3ac) r = ry(-w(0x70));
  else {
    r = ry(-w(0x74));
    if (w(0x6c)) r = gteTimes(r, rx(-w(0x6c)));
    if (w(0x74) - w(0x70)) r = gteTimes(r, ry(w(0x74) - w(0x70)));
  }
  const row1 = gteApply(r, v1) as [number, number, number];
  const row3 = gteApply(r, v2) as [number, number, number];
  return {
    row1,
    row3,
    amount: ram.u16(obj + 0x26),
    far: [ram.u8at(obj + 0x3a), ram.u8at(obj + 0x3c), ram.u8at(obj + 0x3e)],
  };
}

/** The object's matrix as gool_object_transform (8001AA80) left it in its data block (GTE layout), as rows. */
export function objectGteMatrix(ram: Ram, data: number): number[][] {
  const w = (o: number) => ram.r32(data + o);
  const lo = (v: number) => (v << 16) >> 16, hi = (v: number) => v >> 16;
  return [
    [lo(w(0)), hi(w(0)), lo(w(4))],
    [hi(w(4)), lo(w(8)), hi(w(8))],
    [lo(w(12)), hi(w(12)), lo(w(16))],
  ];
}

/**
 * 80043090 on the object's matrix as the whole rotation (no camera): row 2 × −160 >> 8, row 3 negated. Into `out`
 * (column-major) in the view's camera axes: the game camera's matrix has the same y scale (FUN_80017AF8, × −5 >> 3),
 * which the view's projection takes out, so y up = −GTE y × 8 / 5; z forward = GTE z.
 */
export function cameraAxes(m: number[][], out: Float32Array): void {
  const half = (v: number) => (v << 16) >> 16;
  for (let col = 0; col < 3; col++) {
    out[col * 4] = m[0][col] / 4096;
    out[col * 4 + 1] = (-half(-((160 * m[1][col]) >> 8)) * 1.6) / 4096;
    out[col * 4 + 2] = half(-m[2][col]) / 4096;
  }
}

/**
 * Emitter kind 2 (8003FB84): kind 0, but every polygon is added to the picture: a textured one gets blend bits 1 (its
 * record's word 1 & ~0x600000 | 0x200000, GPU 0x36), an untextured one GPU 0x32 with a texture page word for the same
 * blend mode (0xE1000A20). So a flash toward black makes the object fade away: the crate hologram at a level's end.
 */
export const ADDITIVE_KIND = 2;

/** How the draw kinds 8, 12 and 15 add to an object's flash amount by its depth. */
export interface DepthFade {
  /** The depth (TRZ, the object's place along the view) it starts at, and the shift past it. */
  start: number;
  shift: number;
  /** The colour it goes toward in place of the object's own flash colour (0-255 each); null keeps that (kind 15). */
  color: [number, number, number] | null;
  /** The most the amount comes to (of 4096). */
  most: number;
}

/**
 * The transforms (table 8005B690 by draw kind) 80044468 (kind 8, models), 800444E0 (12, sprites) and 800447DC (15, lit
 * models) end with: d = TRZ − 80062ABC; when d >= 0 the flash amount (record word 0x10, a sprite's 8) becomes
 * itself + (d << 80062AB8), 4096 at most, and, but for kind 15, the flash colour becomes the word at 80062AB8
 * (object_draw_queue_flush 8003DBE4-8003DBEC puts the shift where the colour should go: black either way, as the
 * colour's bits are 4 and up). Kinds 8 and 12 are the zone's defaults where its world fades by depth (FUN_80020A24).
 */
export function depthFade(ram: Ram, setup: number, most = 4096): DepthFade | null {
  if (setup !== 0x8003cfa8 && setup !== 0x8003ebe0 && setup !== 0x8003ec34) return null;
  const word = ram.r32(crash2(0x80062ab8)) >>> 0;
  return {
    start: ram.r32(crash2(0x80062abc)) | 0,
    shift: word & 31,
    color: setup === 0x8003ec34 ? null : [(word >>> 20) & 0xff, (word >>> 12) & 0xff, (word >>> 4) & 0xff],
    most,
  };
}

/** The draw kinds (obj+0x120) whose transform (table 8005B690) puts the object in screen space. */
const SCREEN_KINDS = new Set([6, 11, 13, 14]);

/**
 * Render mode 10's flash amount (prep 80043324, 800433A4; drawn by mode 1's 8003E360 / 8003F410): toward black (the
 * flash colour, record word 0x11, set to 0) by 4096 less the light from the two points 80062A58 / 80062A60 (each 8000
 * less the distance |dz| + |dy| + |dx| from the object, camera-relative in world units, held at 0), held at 0; plus
 * the object's own amount, held to 4096, and to 3072 for g_player.
 */
function darkAmount(ram: Ram, obj: number, own: number): number {
  const rel = [0, 1, 2].map((a) => (ram.r32(obj + 0x60 + 4 * a) >> 8) - (ram.r32((0x80065cf0 + 4 * a) | 0) >> 8));
  const packed = (rel[1] << 16) | (rel[0] & 0xffff);
  let light = 0;
  for (const at of [0x80067700, 0x80067708]) {
    const d = (packed - ram.r32(at | 0)) | 0;
    const v = 8800 - Math.abs((rel[2] - ram.r32((at + 4) | 0)) | 0) - Math.abs(d >> 16) - 800 - Math.abs((d << 16) >> 16);
    light += Math.max(v, 0);
  }
  let a = Math.max(4096 - light, 0) + own;
  if (a > 4096) a = 4096;
  if (obj === (ram.r32(0x80060a90 | 0) | 0) && a > 3072) a = 3072;
  return a;
}

/**
 * The objects in `drawn` (runtime.drawn) as the draw records have them: models, and sprites and text (sprites.ts).
 * Objects with nothing to draw this frame (an entry not in the level) are left out; `count` notes what is not drawn
 * as the game does.
 */
export function objectDraws(ram: Ram, nsf: Nsf, drawn: number[], count: (what: string) => void = () => {}): ObjectDraw[] {
  const out: ObjectDraw[] = [];
  for (const obj of drawn) {
    const anim = ram.r32(obj + 0xe8);
    if (!anim) continue;
    if (ram.u8at(anim) !== 1) {
      out.push(...flatDraws(ram, obj, count));
      continue;
    }
    const data = ram.r32(obj + 8);
    const frameAt = ram.r32(data + 0x20), nextAt = ram.r32(data + 0x24), modelAt = ram.r32(data + 0x28);
    // the animation's entry word holds the entry's NSD record once resolved (entry_ref_resolve 80014260)
    const ref = ram.r32(anim + 4);
    const svtxAt = ref && !(ref & 1) ? ram.r32(ref) : 0;
    if (!frameAt || modelAt >= -0xff || !svtxAt || svtxAt & 1) continue;
    const svtx = nsf.entries.get(ram.r32(svtxAt + 4) >>> 0);
    const model = nsf.entries.get(ram.r32(modelAt + 4) >>> 0);
    if (!svtx || !model || model.type !== 2) continue;
    const index = (at: number) => {
      for (let i = 0; i < svtx.items.length; i++) if (ram.r32(svtxAt + 0x10 + 4 * i) === at) return i;
      return -1;
    };
    const fi = index(frameAt), ni = nextAt === frameAt ? fi : index(nextAt);
    if (fi < 0 || ni < 0) continue;
    // the matrix (GTE layout) and the translation (80043110: position >> 8)
    const m = objectGteMatrix(ram, data);
    const matrix = new Float32Array(16);
    for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) matrix[col * 4 + row] = m[row][col] / 4096;
    matrix.set([ram.r32(obj + 0x60) >> 8, ram.r32(obj + 0x64) >> 8, ram.r32(obj + 0x68) >> 8, 1], 12);
    // draw kinds 6 / 13 (80044558) and 11 / 14 (800446F0, which also turns the light vectors): the object's matrix
    // through 80043090 (row 1 × −160 >> 8, row 2 negated) as the whole rotation, no camera, and the translation
    // (x >> 8, −(y >> 8), H): in front of the camera at the projection plane, x and y in screen pixels from the
    // centre. The game camera's matrix has the same y scale (FUN_80017AF8, × −5 >> 3), which the view's projection
    // takes out: y up = −GTE y × 8 / 5
    const screen = SCREEN_KINDS.has(ram.u8at(obj + 0x120));
    if (screen) {
      cameraAxes(m, matrix);
      matrix.set([ram.r32(obj + 0x60) >> 8, (ram.r32(obj + 0x64) >> 8) * 1.6, 0, 1], 12);
    }
    const amount = ram.s16(obj + 0x26);
    let flash: [number, number, number, number] = [ram.u8at(obj + 0x3a), ram.u8at(obj + 0x3c), ram.u8at(obj + 0x3e), amount / 4096];
    const kind = ram.u8at(obj + 0x122);
    const mode = renderMode(ram, obj);
    if (mode === 10) flash = [0, 0, 0, darkAmount(ram, obj, amount) / 4096];
    // the transform: the object's draw kind's, or the zone's default for models (gool_object_transform 8001AB6C)
    let setup = ram.r32((0x8005c1f0 + 4 * ram.u8at(obj + 0x120)) | 0) >>> 0;
    if (!setup) setup = ram.r32((0x8005c1f0 + 4 * ram.r32(0x80067a34 | 0)) | 0) >>> 0;
    const fade = depthFade(ram, setup, mode === 10 && obj === (ram.r32(0x80060a90 | 0) | 0) ? 3072 : 4096);
    const light = kind === 4 || kind === 5 ? modelLight(ram, obj, kind) : null;
    // gool_object_render 8001B5A4-8001B6C4: mode 12's record[0x14] = (floor − y) · 32 / the model's scale y (TGEO
    // header +4, not the object's): for Crash the zone's ice height 8006CCE4 (zone flag 0x1000, not when the
    // zone's +0x29C has 0x800, and only within 0x3200 of both his y and obj+0x13C; else he is drawn in mode 1), for
    // the others the floor under them, obj+0xFC
    let mirror: number | null = null;
    let drawMode = mode;
    const offset = ram.r32(obj + 0x118) | 0;
    let under = offset + (ram.r32(0x80067a24 | 0) | 0);
    if (mode === 12) {
      const scaleY = modelHeader(model.items[0]).scale[1];
      const y = ram.r32(obj + 0x64) | 0;
      let floor: number | null = ram.r32(obj + 0xfc) | 0;
      if (obj === (ram.r32(0x80060a90 | 0) | 0)) { // g_player
        const ice = ram.r32(0x8006906c | 0) | 0;
        const zone = ram.r32(0x80065d5c | 0);
        const ok = (ram.r32(0x80067a28 | 0) & 0x1000) !== 0 && !(ram.r32((ram.r32(zone + 0x10) + 0x2dc) | 0) & 0x800);
        floor = ok && ice - 0x3200 <= y && ice - 0x3200 <= (ram.r32(obj + 0x13c) | 0) ? ice : null;
      } else under = offset - 200;
      if (floor === null) drawMode = 1;
      else if (scaleY) mirror = ((Math.trunc(Math.imul((floor - y) | 0, 0x20) / scaleY) & 0xfffe) << 16) >> 16;
    }
    // gool_object_render 8001ABF8 (8001B5F0-8001B6C4): for modes 6, 8 and 19 the record's [0x15] / [0x16] come from
    // the object when obj+0xAC bit 31 is set (obj+0x9C << 4, obj+0xA0), else from the zone (80062A3C / 80062A40,
    // property 0x186 under zone flag 1)
    let clip: [number, number] | null = null;
    if (mode === 19 || mode === 8) {
      const own = ram.r32(obj + 0xac) < 0;
      const height = own ? ram.r32(obj + 0x9c) << 4 : ram.r32(0x800676e4 | 0) | 0;
      const side = own ? ram.r32(obj + 0xa0) | 0 : ram.r32(0x800676e8 | 0) | 0;
      const scaleY = ram.r32(data + 0x18) | 0;
      if (scaleY) clip = [Math.trunc(((height - (ram.r32(obj + 0x64) << 4)) | 0) / scaleY), side];
    }
    // mode 6 (8003FF14): the same record words, [0x17] the colour mask (obj+0xA4, else 80062A44)
    let water: [number, number, number, number] | null = null;
    if (mode === 6) {
      const own = ram.r32(obj + 0xac) < 0;
      const shift = (own ? ram.r32(obj + 0xa0) : ram.r32(0x800676e8 | 0)) & 31;
      const mask = own ? ram.r32(obj + 0xa4) : ram.r32(0x800676ec | 0);
      const cut = waterLevel(ram, obj);
      if (cut) water = [cut[0], cut[1], shift, mask];
    }
    const zoned = drawMode === 6 || drawMode === 12;
    out.push({
      obj,
      key: `${entryName(svtx.eid)}:${fi}:${ni}:${entryName(model.eid)}${light ? ":lit" : ""}${kind === ADDITIVE_KIND ? ":add" : ""}${clip ? `:cut${mode}:${clip}` : ""}`,
      model: model.items,
      frame: svtx.items[fi],
      next: ni === fi ? null : svtx.items[ni],
      matrix,
      flash,
      fade,
      mirrored: ram.r32(obj + 0x78) < 0,
      mode: drawMode,
      kind,
      clip,
      water,
      screen,
      order: zoned ? offset + (ram.r32(0x80067a20 | 0) | 0) : offset,
      under: zoned ? under : offset,
      light,
      mirror,
    });
  }
  return out;
}

/** A corner made by a cut: on the edge from corner `from` to corner `to`, `t` / 65536 of the way (texture coordinates). */
interface CutCorner { from: number; to: number; t: number }
/** A triangle, or a piece of one; `corners` when it was cut, `shifted` when mode 8 moves it 3 pixels to the right. */
interface Piece extends ModelTriangle { corners?: CutCorner[]; shifted?: boolean }

/**
 * Render modes 19 (800454A4) and 8 (8003E4FC): every triangle that crosses the height is split into three at it. d =
 * level − y sorts the corners by sign; the two new corners are at y = level with x, z and the texture coordinates
 * between the edge's ends (8003E940, 16.16), and their colour is white (8003EA08-8003EA18), which makes the cut glow.
 * Each piece goes by the d of one of its old corners, xor the side: mode 19 draws it only when that is >= 0
 * (80045878); mode 8 draws them all, those with >= 0 at 3/4 of their colours and 3 pixels to the right (8003EA1C).
 */
export function cutTriangles(triangles: ModelTriangle[], mode: number, level: number, side: number): Piece[] {
  const out: Piece[] = [];
  for (const t of triangles) {
    const d = [0, 1, 2].map((c) => level - t.positions[3 * c + 1]);
    const send = (corners: CutCorner[], colors: number[], positions: number[], by: number) => {
      const marked = d[by] < 0 === side < 0;
      if (mode === 19) {
        if (marked) out.push({ positions, colors, command: t.command, corners });
        return;
      }
      const dim = (c: number) => ((c >>> 1) & 0x7f7f7f) + ((c >>> 2) & 0x3f3f3f);
      out.push({ positions, colors: marked ? colors.map(dim) : colors, command: t.command, corners, shifted: marked });
    };
    const old = (c: number) => ({ at: { from: c, to: c, t: 0 }, color: t.colors[c], p: t.positions.slice(3 * c, 3 * c + 3) });
    const between = (from: number, to: number) => {
      const p = old(from).p, q = old(to).p;
      const f = Math.trunc(((level - p[1]) * 65536) / (q[1] - p[1]));
      const mix = (a: number) => p[a] + Math.floor(((q[a] - p[a]) * f) / 65536);
      return { at: { from, to, t: f }, color: 0xffffff, p: [mix(0), level, mix(2)] };
    };
    type Corner = ReturnType<typeof old>;
    const piece = (a: Corner, b: Corner, c: Corner, by: number, third = c.color) =>
      send([a.at, b.at, c.at], [a.color, b.color, third], [...a.p, ...b.p, ...c.p], by);
    const [A, B, C] = [old(0), old(1), old(2)];
    const [a, b, c] = d.map((v) => v < 0);
    if (a === b && b === c) piece(A, B, C, 0);
    else if (b === c) {
      const ab = between(0, 1), ac = between(0, 2);
      // mode 19 does not load the new corner's colour for this piece (8004555C-80045578): it keeps C's
      piece(B, C, ab, 1, mode === 19 ? C.color : ab.color);
      piece(C, ac, ab, 2);
      piece(ac, A, ab, 0);
    } else if (a === c) {
      const ab = between(0, 1), cb = between(2, 1);
      piece(C, A, ab, 0);
      piece(cb, C, ab, 2);
      piece(B, cb, ab, 1);
    } else {
      const ac = between(0, 2), bc = between(1, 2);
      piece(A, B, ac, 0);
      piece(B, bc, ac, 1);
      piece(bc, C, ac, 2);
    }
  }
  return out;
}

/** A frame's triangles in the world's vertex format, with its own table (animation words and texture records). */
export function buildModelMesh(model: Uint8Array[], decoded: { triangles: Piece[] }, layers: Map<number, number>, lit = false, additive = false): WorldMesh {
  const header = modelHeader(model[0]);
  const texItem = model[3] ?? new Uint8Array(0);
  const records = Math.min(header.textureCount, Math.floor(texItem.length / 12));
  const textures = new Uint16Array(records * 6);
  for (let i = 0; i < records * 6; i++) textures[i] = texItem[2 * i] | (texItem[2 * i + 1] << 8);
  const animItem = model[4] ?? new Uint8Array(0);
  const animations = Uint32Array.from({ length: animItem.length >> 2 }, (_, i) =>
    (animItem[4 * i] | (animItem[4 * i + 1] << 8) | (animItem[4 * i + 2] << 16) | (animItem[4 * i + 3] << 24)) >>> 0);

  const words: number[] = [animations.length, records];
  let missingPages = 0;
  for (let k = 0; k < 8; k++) {
    const layer = k < header.texturePages.length ? layers.get(header.texturePages[k]) : undefined;
    if (k < header.texturePages.length && layer === undefined) missingPages++;
    words.push(layer === undefined ? 0 : layer + 1);
  }
  for (const w of animations) words.push(w);
  for (let r = 0; r < records; r++) {
    const t = textures.subarray(6 * r, 6 * r + 6);
    words.push(t[0] | (t[1] << 16), t[2] | (t[3] << 16), t[4] | (t[5] << 16));
  }

  // group by the blend modes a texture word can show (as buildWorldMesh): 0-2 semi-transparent, 3 opaque, 4 mixed
  const lookup = { textures, animations } as unknown as Scenery;
  const modes = new Map<number, number>();
  const groupOf = (texture: number): number => {
    let g = modes.get(texture);
    if (g === undefined) {
      const set = new Set(reachableRecords(lookup, texture).filter((r) => r >= 0).map((r) => (textures[6 * r + 3] >> 5) & 3));
      g = set.size === 0 ? 3 : set.size === 1 ? [...set][0] : 4;
      modes.set(texture, g);
    }
    return g;
  };
  let skipped = 0;
  const buckets: number[][] = [[], [], [], [], []];
  decoded.triangles.forEach((t, i) => {
    const texture = commandTexture(t.command);
    if (texture && reachableRecords(lookup, texture).includes(-2)) {
      skipped++;
      return;
    }
    // lit kinds (4, 5) pick their blending by the side that faces the camera: drawn in every pass (group 4)
    buckets[lit ? 4 : additive ? 1 : groupOf(texture)].push(i);
  });

  const count = buckets.reduce((n, b) => n + b.length * 3, 0);
  const data = new ArrayBuffer(count * WORLD_STRIDE);
  const out = new DataView(data);
  const groups: [number, number][] = [];
  const firsts = new Int32Array(decoded.triangles.length).fill(-1);
  const mayTakeAway = new Uint8Array(decoded.triangles.length);
  let v = 0;
  for (const [g, bucket] of buckets.entries()) {
    groups.push([v, bucket.length * 3]);
    for (const i of bucket) {
      const t = decoded.triangles[i];
      firsts[i] = v;
      mayTakeAway[i] = Number(g === 2 || g === 4);
      const texture = commandTexture(t.command);
      const flags = (t.command & 0x01000000 ? NO_FLASH : 0) | (t.command & 0x10000000 ? ONE_SIDED : 0);
      // bit 29 swaps the winding; the side the emitter keeps (NCLIP) then comes out clockwise in GL (worldview.ts)
      const order = t.command & 0x20000000 ? [0, 2, 1] : [0, 1, 2];
      for (const corner of order) {
        const o = v++ * WORLD_STRIDE;
        for (let a = 0; a < 3; a++) {
          out.setFloat32(o + 4 * a, t.positions[3 * corner + a], true);
          out.setFloat32(o + 16 + 4 * a, t.positions[3 * corner + a], true);
        }
        // lit kinds: every corner gets the first corner's colour word, the polygon's normal (t5 in the emitters)
        const c = t.colors[lit ? 0 : corner];
        out.setUint8(o + 12, c & 0xff);
        out.setUint8(o + 13, (c >>> 8) & 0xff);
        out.setUint8(o + 14, (c >>> 16) & 0xff);
        out.setUint8(o + 15, 255);
        const cut = t.corners?.[corner];
        out.setUint32(o + 28, ((texture & 0xfff) | ((cut ? cut.from : corner) << 12) | flags) >>> 0, true);
        // aFirst for models: the other end of a cut edge and how far toward it, and mode 8's pieces that are moved
        if (cut) {
          out.setFloat32(o + 32, cut.to, true);
          out.setFloat32(o + 36, cut.t / 65536, true);
          out.setFloat32(o + 40, Number(!!t.shifted), true);
        }
      }
    }
  }
  const table = new Uint32Array(Math.max(1, Math.ceil(words.length / 1024)) * 1024);
  table.set(words);
  const kept = [...firsts.keys()].filter((i) => firsts[i] >= 0);
  const primitives = {
    first: Uint32Array.from(kept, (i) => firsts[i]),
    count: new Uint8Array(kept.length).fill(3),
    points: Float32Array.from(kept.flatMap((i) => [...decoded.triangles[i].positions])),
    subtracts: Uint8Array.from(kept, (i) => mayTakeAway[i]),
  };
  return { data, groups, table, polygons: count / 3, skipped, missingPages, primitives };
}

/** A frame decoded and built (or a sprite's or text's quads), for the view's mesh cache. */
export function objectMesh(d: ObjectDraw, layers: Map<number, number>): WorldMesh {
  if (d.quads) return flatMesh(d.quads, layers.get(d.tpag ?? 0));
  const decoded = decodeModelFrame(d.model, d.frame, d.next);
  return buildModelMesh(d.model, d.clip ? { triangles: cutTriangles(decoded.triangles, d.mode, ...d.clip) } : decoded, layers, d.light !== null, d.kind === ADDITIVE_KIND);
}
