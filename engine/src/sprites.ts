// Crash 2 sprites and text for the 3D view: the objects whose animation record (obj+0xE8) is kind 2 (one sprite), 5
// (a sprite of several pieces) or 4 (a printf string), as gool_object_render (8001ABF8) draws them. Each becomes flat
// quads in the object's own units, built into the world's vertex format (worldmesh.ts) with the quads' texture records
// as the mesh's own table, so the world shader textures and blends them as it does models.
//
// Animation records (in the object's animation entry, item 5):
// - kind 2: u8 2, u8 0, u16 frames, TPAG EID, then 16 bytes a frame: the quad's colour and command byte, its texture
//   record (12 bytes, as the models' item 4: uvA, CLUT, uvB, tpage, uvC, uvD).
// - kind 5: u8 5, u8 0, u16 frames, TPAG EID, u32 pieces, then frames × pieces × 0x18 bytes: colour and command byte,
//   texture record, s16 x0, y0, x1, y1.
// - kind 4: u8 4, u8 0, u16 strings, u32 ?, u32 the default font (a word offset in the entry's item 5), then the
//   NUL-terminated printf strings. Font record: u8 3, u8 0, u16 glyphs, TPAG EID, then 0x14 bytes a character from
//   the space: colour and command byte (0: nothing drawn), texture record, s16 advance, s16 offset up. The space's
//   offset is the line height; the '&' glyph (font+0x80) is the box drawn behind a text whose obj+0xAC has 0x4000000.
import type { Ram } from "./ram.ts";
import { TABLE_HEAD, WORLD_STRIDE, type WorldMesh } from "./worldmesh.ts";
import { NO_FLASH, cameraAxes, cosSin, depthFade, objectGteMatrix, type ObjectDraw } from "./objmesh.ts";

/** One textured quad of a sprite, a sprite piece or a glyph. */
export interface FlatQuad {
  /**
   * Corners A, B, C, D (x, y in the object's units, y up): the vertices the game's quad takes uvA, uvB, uvC, uvD
   * at, top left, top right, bottom left, bottom right.
   */
  corners: number[];
  /** RGB per corner. */
  colors: number[];
  /** The command byte: bit 1 semi-transparent (else the texture's blend bits are not used), bit 0 raw texture. */
  code: number;
  /** The texture record: uvA, CLUT, uvB, tpage, uvC, uvD. */
  texture: number[];
  /** Mixed toward the object's flash colour (sprites: DPCS in 80044830); glyphs never are. */
  flash: boolean;
}

/**
 * Quads as a mesh in the world's vertex format with its own table: no animation words, one texture record per quad,
 * the TPAG's page layer in every page slot. A quad whose command has no semi-transparency bit is opaque whatever its
 * texture's blend bits say (the GPU blends only with the bit), so its record copy gets blend bits 3.
 */
export function flatMesh(quads: FlatQuad[], layer: number | undefined): WorldMesh {
  const words: number[] = [0, quads.length];
  for (let k = 0; k < 8; k++) words.push(layer === undefined ? 0 : layer + 1);
  const records = quads.map((q) => {
    const t = q.texture.slice(0, 6);
    if (!(q.code & 2)) t[3] |= 0x60;
    words.push((t[0] | (t[1] << 16)) >>> 0, (t[2] | (t[3] << 16)) >>> 0, (t[4] | (t[5] << 16)) >>> 0);
    return t;
  });
  const buckets: number[][] = [[], [], [], [], []];
  records.forEach((t, i) => buckets[(t[3] >> 5) & 3].push(i));
  const count = quads.length * 6;
  const data = new ArrayBuffer(count * WORLD_STRIDE);
  const out = new DataView(data);
  const groups: [number, number][] = [];
  const primitives = {
    first: new Uint32Array(quads.length),
    count: new Uint8Array(quads.length).fill(6),
    // the slot comes from corners A, B and C (80044830, 8004380C, FUN_800186D8)
    points: Float32Array.from(quads.flatMap((q) => [0, 1, 2].flatMap((c) => [q.corners[2 * c], q.corners[2 * c + 1], 0]))),
    subtracts: new Uint8Array(quads.length),
  };
  let v = 0;
  for (const [g, bucket] of buckets.entries()) {
    groups.push([v, bucket.length * 6]);
    for (const i of bucket) {
      const q = quads[i];
      primitives.first[i] = v;
      primitives.subtracts[i] = Number(g === 2);
      // triangles A B C and B D C, as the GPU splits a quad
      for (const corner of [0, 1, 2, 1, 3, 2]) {
        const o = v++ * WORLD_STRIDE;
        const [x, y] = [q.corners[2 * corner], q.corners[2 * corner + 1]];
        for (const at of [0, 16]) {
          out.setFloat32(o + at, x, true);
          out.setFloat32(o + at + 4, y, true);
          out.setFloat32(o + at + 8, 0, true);
        }
        const c = q.code & 1 ? 0x808080 : q.colors[corner];
        out.setUint8(o + 12, c & 0xff);
        out.setUint8(o + 13, (c >>> 8) & 0xff);
        out.setUint8(o + 14, (c >>> 16) & 0xff);
        out.setUint8(o + 15, 255);
        out.setUint32(o + 28, ((i + 1) | (corner << 12) | (q.flash && !(q.code & 1) ? 0 : NO_FLASH)) >>> 0, true);
      }
    }
  }
  const table = new Uint32Array(Math.max(1, Math.ceil(words.length / 1024)) * 1024);
  table.set(words);
  return { data, groups, table, polygons: count / 3, skipped: 0, missingPages: layer === undefined ? 1 : 0, primitives };
}

/** A TPAG word of a record: the EID, or (once entry_ref_resolve 80014260 ran) its NSD record [address, EID]. */
export function tpagOf(ram: Ram, at: number): number {
  const w = ram.r32(at);
  return (w & 1 ? w : w ? ram.r32(w + 4) : 0) >>> 0;
}

export function textureAt(ram: Ram, at: number): number[] {
  return Array.from({ length: 6 }, (_, i) => ram.u16(at + 2 * i));
}

/**
 * The transform setups (table 8005B690 by draw kind obj+0x120, else the zone default 80062AE0) that put a sprite in
 * screen space (80044558: kinds 6, 13; 800446F0: 11, 14) or turn it with the object's matrix alone, through 80043090,
 * at its camera-relative place (80043110), facing the screen (800443EC: kind 2; 800444BC: 4; 80044594: 7; 800444E0:
 * 12, which also fades it to black by depth: depthFade). The others turn it with the camera's matrix times the
 * object's, as a model.
 */
const SCREEN_SETUPS = new Set([0x8003e67c, 0x8003d3ac]);
const FACING_SETUPS = new Set([0x8003d030, 0x8003d078, 0x8003d0c0, 0x8003ebe0]);

/**
 * The flat draws of a sprite, multi-sprite or text object (animation kinds 2, 5, 4), or none. `count` notes what is
 * not drawn as the game does.
 */
export function flatDraws(ram: Ram, obj: number, count: (what: string) => void): ObjectDraw[] {
  const rec = ram.r32(obj + 0xe8);
  const kind = ram.u8at(rec);
  const frame = ram.r32(obj + 0xec) >> 8;
  // gool_object_transform (8001AA80): the size shift, |scale x| / 0x6A8F; quads are that much larger and the matrix
  // (the scale is in it) that much smaller
  const shift = Math.trunc(Math.abs(ram.r32(obj + 0x78) | 0) / 0x6a8f);
  if (kind === 4) return textDraws(ram, obj, rec, frame, shift, count);
  if (kind !== 2 && kind !== 5) return [];
  const drawKind = ram.u8at(obj + 0x120);
  let setup = ram.r32((0x8005c1f0 + 4 * drawKind) | 0) >>> 0;
  if (!setup) setup = ram.r32((0x8005c1f0 + 4 * ram.r32(0x80067a30 | 0)) | 0) >>> 0;
  const quads: FlatQuad[] = [];
  if (kind === 2) {
    // the render mode picks the draw: obj+0x121, else 3 for draw kinds 6 / 13, else 80062ADC; mode 3 is the sprite
    // draw 80044830 (table 8005B708); in Crash 3 mode 4, 8003D524 (table 8005C270)
    let mode = ram.u8at(obj + 0x121);
    if (!mode) mode = drawKind === 6 || drawKind === 13 ? 4 : ram.r32(0x80067a2c | 0);
    if ((ram.r32((0x8005c270 + 4 * mode) | 0) >>> 0) !== 0x8003d524) {
      count(`sprite: render mode ${mode}`);
      return [];
    }
    if (frame >= ram.u16(rec + 2)) count("sprite: frame past the record's");
    // 80044830: one quad, 200 << shift each side of the object's place, z 0; corners (-s, s), (s, s), (-s, -s),
    // (s, -s) take uvA..uvD; the frame's word is the colour (DPCS toward the flash colour by obj+0x26)
    const at = rec + 8 + frame * 16;
    const s = 200 << shift;
    const word = ram.r32(at);
    quads.push({
      corners: [-s, s, s, s, -s, -s, s, -s],
      colors: [word, word, word, word].map((c) => c & 0xffffff),
      code: word >>> 24,
      texture: textureAt(ram, at + 4),
      flash: true,
    });
  } else {
    // 8004380C: the frame's pieces, each a quad (x0, y1), (x1, y1), (x0, y0), (x1, y0) taking uvA..uvD
    const pieces = ram.r32(rec + 8);
    for (let p = 0, at = rec + 12 + frame * pieces * 0x18; p < pieces; p++, at += 0x18) {
      const word = ram.r32(at);
      const [x0, y0, x1, y1] = [0, 1, 2, 3].map((k) => ram.s16(at + 16 + 2 * k));
      quads.push({
        corners: [x0, y1, x1, y1, x0, y0, x1, y0],
        colors: [word, word, word, word].map((c) => c & 0xffffff),
        code: word >>> 24,
        texture: textureAt(ram, at + 4),
        flash: true,
      });
    }
  }
  if (!quads.length) return [];
  const m = objectGteMatrix(ram, ram.r32(obj + 8));
  const screen = SCREEN_SETUPS.has(setup);
  const facing = !screen && FACING_SETUPS.has(setup);
  const matrix = new Float32Array(16);
  if (screen || facing) cameraAxes(m, matrix);
  else for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) matrix[col * 4 + row] = m[row][col] / 4096;
  const pos = [0, 1, 2].map((a) => ram.r32(obj + 0x60 + 4 * a) >> 8);
  // screen space: (x >> 8, −(y >> 8), H) in GTE terms (80044558); y up in the view is −GTE y × 8 / 5
  matrix.set(screen ? [pos[0], pos[1] * 1.6, 0, 1] : [pos[0], pos[1], pos[2], 1], 12);
  const amount = ram.s16(obj + 0x26);
  const draw = flatDraw(ram, obj, quads, tpagOf(ram, rec + 4), matrix, screen, facing, ram.r32(obj + 0x118) | 0,
    [ram.u8at(obj + 0x3a), ram.u8at(obj + 0x3c), ram.u8at(obj + 0x3e), amount / 4096]);
  return [{ ...draw, fade: depthFade(ram, setup) }];
}

function flatDraw(
  ram: Ram, obj: number, quads: FlatQuad[], tpag: number, matrix: Float32Array, screen: boolean, facing: boolean,
  order: number, flash: [number, number, number, number],
): ObjectDraw {
  return {
    obj,
    key: `flat:${tpag}:${quads.map((q) => [...q.corners, ...q.colors, q.code, ...q.texture, Number(q.flash)].join(",")).join(";")}`,
    model: [],
    frame: new Uint8Array(0),
    next: null,
    matrix,
    flash,
    mirrored: ram.r32(obj + 0x78) < 0,
    mode: 1,
    kind: 0,
    clip: null,
    water: null,
    screen,
    order,
    light: null,
    mirror: null,
    quads,
    tpag,
    facing,
  };
}

/**
 * The game's sprintf for the conversions its strings use (%d %i %u %x %X %c %s, flags - and 0, width); %s reads the
 * NUL-terminated string at its argument with `string` (none: empty).
 */
export function printf(format: string, args: number[], string: ((address: number) => string) | null = null): string {
  let next = 0;
  return format.replace(/%([-0]*)(\d*)(?:\.\d+)?([diuxXcs%])/g, (_, flags: string, width: string, conv: string) => {
    if (conv === "%") return "%";
    const v = args[next++] ?? 0;
    let t =
      conv === "x" ? (v >>> 0).toString(16) : conv === "X" ? (v >>> 0).toString(16).toUpperCase()
      : conv === "u" ? String(v >>> 0) : conv === "c" ? String.fromCharCode(v & 0xff) : conv === "s" ? string?.(v) ?? "" : String(v | 0);
    const w = Number(width) || 0;
    if (t.length < w) {
      if (flags.includes("-")) t = t.padEnd(w);
      else if (flags.includes("0") && conv !== "c") t = t.startsWith("-") ? "-" + t.slice(1).padStart(w - 1, "0") : t.padStart(w, "0");
      else t = t.padStart(w);
    }
    return t;
  });
}

/** A NUL-terminated string in RAM (256 characters at most); empty at an address outside it. */
function cString(ram: Ram, a: number): string {
  let s = "";
  try {
    for (let k = 0; k < 256; k++) {
      const c = ram.u8at(a + k);
      if (!c) break;
      s += String.fromCharCode(c);
    }
  } catch {
    return "";
  }
  return s;
}

const GLYPH = 400; // text_layout (Crash 3 8001C3F8): a glyph's quad size unless ~sx / ~sy say otherwise

/**
 * Text (FUN_8001BD84, from gool_object_render for animation kind 4): the frame picks the record's string, sprintf'd
 * with the four words under the object's stack top (obj+0xBC − 8, −0xC, −0x10, −0x14), trailing spaces dropped (not
 * the first character). The font is the entry's item 5 at word obj+0x108 >> 8, else the record's +8. Aligned by
 * obj+0xAC: 0x400 centred, else 0x200000 to the right, else from the left; then laid out (FUN_8001B83C) and placed
 * by FUN_8003D3CC.
 */
function textDraws(ram: Ram, obj: number, rec: number, frame: number, shift: number, count: (what: string) => void): ObjectDraw[] {
  const flags = ram.r32(obj + 0xac);
  const align = flags & 0x400 ? 0 : flags & 0x200000 ? -1 : 1;
  let p = rec + 12;
  for (let n = 0; n < frame; ) if (!ram.u8at(p++)) n++;
  let format = "";
  for (let c; (c = ram.u8at(p++)); ) format += String.fromCharCode(c);
  const sp = ram.r32(obj + 0xbc);
  let s = printf(format, [8, 12, 16, 20].map((o) => ram.r32(sp - o) | 0), (a) => cString(ram, a));
  let end = s.length;
  if (end) {
    do end--;
    while (end > 0 && s[end] === " ");
    s = s.slice(0, end + 1);
  }
  const fontWord = (ram.r32(obj + 0x108) >>> 8) || ram.r32(rec + 8);
  const font = (ram.r32(ram.r32(obj + 0xc) + 0x24) + 4 * fontWord) | 0;
  if (ram.u8at(font) !== 3) {
    count("text: no font record");
    return [];
  }
  const glyphs = ram.u16(font + 2);
  const lineHeight = ram.s16(font + 0x1a);
  const up = (v: number) => v * 2 ** shift;
  // per-corner colours (FUN_800186D8): the glyph's RGB × obj+0x28.. (four s16 RGB) >> 7, kept to a byte; after ~c0
  // the glyph's own colour on every corner
  const tints = Array.from({ length: 12 }, (_, i) => ram.s16(obj + 0x28 + 2 * i));
  const boxed = (flags & 0x4000000) !== 0;

  /**
   * text_layout (Crash 3 8001C3F8): lays the string out from x = x0; with `quads`, adds the glyphs; returns the right
   * edge. New in Crash 3: the pen moves on by the glyph's advance times its width / 400.
   */
  const layout = (x0: number, quads: FlatQuad[] | null, box: number[] | null): number => {
    let x = x0, y = 0, right = 0, tinted = true, i = 0;
    const at = (k: number) => (k < s.length ? s.charCodeAt(k) : 0);
    const number = (from: number): [number, number] => {
      let j = from;
      while (at(j) && at(j) !== 0x7e) j++;
      return [parseInt(s.slice(from, j), 10) || 0, j + 1];
    };
    // ~sx and ~sy last until the next one (Crash 2: for one glyph)
    let [w, h] = [GLYPH, GLYPH];
    while (at(i)) {
      let done = false;
      while (at(i) === 0x7e) {
        const k = at(i + 1);
        if (k === 0x70) { // ~pN: the next character only when value N is not 1
          const v = ram.r32(sp - (at(i + 2) - 0x2e) * 4);
          i += v === 1 ? 4 : 3;
          if (!at(i)) done = true;
        } else if (k === 0x73) { // ~sxN~ / ~syN~: the glyphs' size (any letter but x is y)
          const [n, next] = number(i + 3);
          if (at(i + 2) === 0x78) w = n;
          else h = n;
          i = next;
        } else if (k === 0x78 || k === 0x79) { // ~xN~ / ~yN~: move the pen
          const [n, next] = number(i + 2);
          if (k === 0x78) x += n;
          else y += n;
          i = next;
        } else if (k === 0x6c) { // ~l: down a line
          i += 2;
          if (!at(i)) done = true;
          y -= up(lineHeight);
        } else if (k === 0x6e || k === 0x25) { // ~n, ~%: a new line
          i += 2;
          if (!at(i)) done = true;
          x = x0;
          y -= up(lineHeight);
        } else if (k === 0x63) { // ~c0 / ~c1
          tinted = at(i + 2) === 0x31;
          i += 3;
        } else {
          i += 2; // anything else: both characters skipped
          break;
        }
        if (done) break;
      }
      if (done) break;
      const c = at(i);
      if (!c) break;
      if (c === 10) {
        x = x0;
        y -= up(lineHeight);
      } else if (c === 0x26) break;
      else {
        const x1 = x + up(w);
        const g = font + 8 + (c - 0x20) * 0x14;
        const top = y + up(ram.s16(g + 0x12));
        const bottom = top - up(h);
        right = Math.max(right, x1);
        if (c < 0x20 || c - 0x20 >= glyphs) count("text: character outside the font");
        else {
          const word = ram.r32(g);
          if (quads && word) {
            if (box) {
              box[0] = Math.min(box[0], x);
              box[1] = Math.min(box[1], bottom);
              box[2] = Math.max(box[2], x1);
              box[3] = Math.max(box[3], top);
            }
            const colors = tinted
              ? [0, 1, 2, 3].map((k) => [0, 1, 2].reduce((rgb, b) =>
                rgb | ((((((word >>> (8 * b)) & 0xff) * tints[3 * k + b]) >> 7) & 0xff) << (8 * b)), 0))
              : [word, word, word, word].map((v) => v & 0xffffff);
            quads.push({ corners: [x, top, x1, top, x, bottom, x1, bottom], colors, code: (word >>> 24) | 0x3c, texture: textureAt(ram, g + 4), flash: false });
          }
          x += Math.trunc((up(ram.s16(g + 0x10)) * w) / GLYPH);
        }
      }
      i++;
    }
    return right;
  };

  let x0 = 0;
  if (align < 1) {
    const width = layout(0, null, null);
    x0 = align === 0 ? Math.trunc(-width / 2) : -width;
  }
  const quads: FlatQuad[] = [];
  const box = boxed ? [999999, 999999, -999999, -999999] : null;
  layout(x0, quads, box);

  // FUN_8003D3CC: in screen space for draw kinds 6 and 7 (at (x >> 8, −y >> 8, H)), else at the object's place
  // relative to the camera, turned by its angles less the camera's (x and y held to ±2000); a matrix of its own
  // either way, rows 1 and 2 only (the text is flat at the place's depth), y × −5/8 as the camera's
  const drawKind = ram.u8at(obj + 0x120);
  const screen = drawKind === 6 || drawKind === 7;
  const angle = [0, 1, 2].map((a) => ram.r32(obj + 0x6c + 4 * a));
  if (!screen) {
    const cam = [0, 1, 2].map((a) => ram.r32((0x80065cfc + 4 * a) | 0));
    const hold = (v: number) => Math.max(-2000, Math.min(2000, -v));
    angle[0] += hold((cam[0] << 21) >> 21);
    angle[1] += hold((cam[1] << 21) >> 21);
    angle[2] -= (cam[2] << 20) >> 20;
    count("text: in world space (camera angles from g_cameraRot, not checked)");
  }
  const g = textGteMatrix(ram, angle, [0, 1, 2].map((a) => ram.r32(obj + 0x78 + 4 * a) >> shift));
  const matrix = new Float32Array(16);
  for (let col = 0; col < 3; col++) {
    matrix[col * 4] = g[0][col] / 4096;
    matrix[col * 4 + 1] = (-g[1][col] * 1.6) / 4096;
  }
  const pos = [0, 1, 2].map((a) => ram.r32(obj + 0x60 + 4 * a));
  matrix.set(screen ? [pos[0] >> 8, -((-pos[1]) >> 8) * 1.6, 0, 1] : [pos[0] >> 8, pos[1] >> 8, pos[2] >> 8, 1], 12);
  const tpag = tpagOf(ram, font + 4);
  const order = ram.r32(obj + 0x118) | 0;
  const none: [number, number, number, number] = [0, 0, 0, 0];
  const out: ObjectDraw[] = [];
  // FUN_8001856C: the box, the '&' glyph's quad and colour over the glyphs drawn, 100 wider each side, 10 slots behind
  if (box && box[0] <= box[2] && ram.r32(font + 0x80)) {
    const word = ram.r32(font + 0x80);
    const [l, b, r, t] = [box[0] - 100, box[1], box[2] + 100, box[3]];
    out.push({ text: true, ...flatDraw(ram, obj, [{ corners: [l, t, r, t, l, b, r, b], colors: [word, word, word, word].map((v) => v & 0xffffff),
      code: word >>> 24, texture: textureAt(ram, font + 0x84), flash: false }], tpag, matrix, screen, !screen, order - 10, none) });
  }
  if (quads.length) out.push({ text: true, ...flatDraw(ram, obj, quads, tpag, matrix, screen, !screen, order, none) });
  return out;
}

/**
 * FUN_8003D3CC's rotation for text, as its GTE steps compute it (each product >> 12): from the angles x, y, z (obj+0x6C,
 * +0x70, +0x74) and the scale (obj+0x78.. >> the size shift), rows 1 and 2 of the matrix it leaves in the GTE, row 2
 * already × −5/8; row 3 is zero.
 */
function textGteMatrix(ram: Ram, angle: number[], scale: number[]): number[][] {
  const [cx, sx] = cosSin(ram, angle[0]);
  const [cy, sy] = cosSin(ram, angle[1]);
  const [cz, sz] = cosSin(ram, angle[2]);
  const m = (a: number, b: number) => Math.imul(a, b) >> 12;
  const s16 = (v: number) => (v << 16) >> 16;
  const sat = (v: number) => Math.max(-0x8000, Math.min(0x7fff, v));
  const sxsy = m(sx, sy), sxcy = m(sx, cy), cxcz = m(cx, cz);
  const czsy = m(cz, sy), czcy = m(cz, cy), sxsycz = m(sxsy, cz);
  const szsy = m(sz, sy), szcy = m(sz, cy), sxcycz = m(sxcy, cz);
  // diag(scale), each word as the GTE takes it: R11 | R12 << 16, R22 | R23 << 16, R33
  const r = [[s16(scale[0]), scale[0] >> 16, 0], [0, s16(scale[1]), scale[1] >> 16], [0, 0, s16(scale[2])]];
  const apply = (v: number[]) => r.map((row) => sat((row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) >> 12));
  const a = apply([szcy + sxsycz, cxcz, szsy - sxcycz]);
  const b = apply([czcy - m(sz, sxsy), -m(sz, cx), czsy + m(sz, sxcy)]);
  const down = (v: number) => s16(-((v * 5) >> 3));
  return [[s16(b[0]), s16(b[1]), s16(b[2])], [down(a[0]), down(a[1]), down(a[2])]];
}
