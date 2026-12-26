// Crash 3 object models: an animation frame (SVTX item, entry type 1) drawn with its model (TGEO, type 2), as the
// game's model renderer does it (see CRASH2_RE_NOTES.md, "Object models and drawing"):
//   (addresses here are Crash 2's; Crash 3 has the same polygon commands: walker 8003CC88, vertex decoders 8003D0FC
//   and, for an in-between frame, 8003E0FC, emitter 80040AB8, transform 8001B630 / 80042060)
//   gool_object_render (8001ABF8) queues a draw record; object_draw_queue_flush (8003DB94) runs it: the object matrix
//   (data block +0..+0x10, built by gool_object_transform 8001AA80) times the camera matrix, the translation
//   (80043110), the per-kind setup (80043554: the flash colour), the visibility test (80041D14), then the polygon
//   walker of the render mode (mode 1: 8003E360, or 8003F410 for an in-between frame) with its vertex decoder
//   (8003DD14 / 8003ED14) and polygon emitter (8003EBC4).
//
// TGEO items: 0 header, 1 polygon commands, 2 colours, 3 texture records (12 bytes, as the world's), 4 texture
// animation words, 5 (optional) the per-vertex bit widths and deltas of compressed frames.
// SVTX frame in Crash 3: s16 x, y and int z vertex offset (+0, +2, +4), an offset of the whole frame (s16 +8, s16 +0xA,
// int +0xC; gool/water.ts modelPlace), vertex count (+0x10), collision box count (+0x14), header size (+0x18; the vertex
// data starts there), the collision boxes (0x28 bytes each from +0x1C). The model is named by the animation record
// (+0xC), no longer by the frame. A vertex byte is 32 model units (4 in Crash 2).

/** Little-endian reads straight from a byte array (any alignment). */
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const s16 = (b: Uint8Array, o: number) => ((b[o] | (b[o + 1] << 8)) << 16) >> 16;

export interface ModelHeader {
  /** Model scale (0x1000 = 1), multiplied into the object's scale by the object matrix builders (8004408C). */
  scale: [number, number, number];
  /** TPAG EIDs, indexed by bits 10-12 of a texture record's page halfword (count at +0x40; FUN_800171E8). */
  texturePages: number[];
  commandWords: number;
  textureCount: number;
  vertexCount: number;
  colorCount: number;
  animationCount: number;
}

export function modelHeader(h: Uint8Array): ModelHeader {
  const w = (o: number) => u32(h, o);
  const pages = Math.min(8, w(0x40));
  return {
    scale: [w(0), w(4), w(8)].map((v) => v | 0) as [number, number, number],
    texturePages: Array.from({ length: pages }, (_, i) => w(0x0c + 4 * i)),
    commandWords: w(0x2c),
    textureCount: w(0x34),
    vertexCount: w(0x38),
    colorCount: w(0x3c),
    animationCount: w(0x48),
  };
}

/** One triangle as the emitter (8003EBC4) gets it. */
export interface ModelTriangle {
  /** The three vertices in model units (x, y, z each), in the order the GTE holds them (SXY0, SXY1, SXY2). */
  positions: number[];
  /** The three colour words (r | g << 8 | b << 16 | code << 24). */
  colors: number[];
  /**
   * The command word of the vertex that completed the triangle (the first one for a strip's first triangle):
   * bits 0-7 texture (record index + 1; 0 = untextured), bit 8 = an animation word index instead, bit 24 = no flash
   * colour, bit 28 = one-sided, bit 29 = the other winding is the front.
   */
  command: number;
}

export interface DecodedFrame {
  triangles: ModelTriangle[];
  /** Vertices read from the frame's data (the rest came from the vertex cache). */
  decoded: number;
  /** Bytes of vertex data read past the frame header (compressed frames: whole words). */
  dataBytes: number;
  /** Commands the walker did not expect (a reference past a table); the triangle is still built. */
  problems: string[];
}

/** The texture word for an emitter command: 0 untextured, else record index + 1, with 0x800 for an animation word. */
export function commandTexture(command: number): number {
  if (!(command & 0x1ff)) return 0;
  return command & 0x100 ? 0x800 | (command & 0xff) : command & 0xff;
}

/** A vertex source: the frame's vertex data, read as the decoder 8003DD14 does. */
class VertexStream {
  private at: number;
  private bits = 0; // t3: the unread bits, highest first
  private count = 0; // t4: bits used of the current word, minus 32
  private pos = 0; // gp: the next bit-width word of item 5
  private prev = [0, 0, 0]; // bytes 272 (x), 274 (y), 273 (z)
  private readonly frame: Uint8Array;
  private readonly widths: Uint8Array | null;
  constructor(frame: Uint8Array, widths: Uint8Array | null) {
    this.frame = frame;
    this.widths = widths;
    this.at = u32(frame, 0x18);
  }
  get offset(): number {
    return this.at;
  }

  /** The next vertex as the byte word 272(v1): x | z << 8 | y << 16. */
  next(problems: string[]): number {
    if (!this.widths) {
      // uncompressed: 3 bytes, x z y
      const f = this.frame;
      const o = this.at;
      this.at += 3;
      if (o + 3 > f.length) problems.push("vertex data past the frame");
      return (f[o] ?? 0) | ((f[o + 1] ?? 0) << 8) | ((f[o + 2] ?? 0) << 16);
    }
    if (this.pos + 4 > this.widths.length) problems.push("bit-width table too short");
    const w = this.widths.length >= this.pos + 4 ? u32(this.widths, this.pos) : 0;
    this.pos += 4;
    // per component: bits (1-8), and a delta added unless all 8 bits are read (then the value stands alone)
    const comps: [number, number][] = [
      [((w >>> 6) & 7) + 1, (w >> 25) << 1], // x
      [((w >>> 3) & 7) + 1, (w << 7) >> 24], // y
      [(w & 7) + 1, (w << 15) >> 24], // z
    ];
    comps.forEach(([n, delta], a) => {
      let v = this.read(n);
      if (n !== 8) v = v + delta + this.prev[a];
      this.prev[a] = (v << 24) >> 24; // stored as a byte, read back signed (lb)
    });
    const [x, y, z] = this.prev;
    return (x & 0xff) | ((z & 0xff) << 8) | ((y & 0xff) << 16);
  }

  /** `n` bits, sign-extended, from the top of the bit buffer, refilled a little-endian word at a time. */
  private read(n: number): number {
    const shift = 32 - n;
    this.count += n;
    if (this.count <= 0) {
      const v = this.bits >> shift;
      this.bits <<= n;
      return v;
    }
    // the buffer ran out: the rest comes from the top of the next word
    const f = this.frame;
    const word = this.at + 4 <= f.length ? u32(f, this.at) | 0 : 0;
    this.at += 4;
    const v = (this.bits | (word >>> (n - this.count))) >> shift;
    this.bits = word << this.count;
    this.count -= 32;
    return v;
  }
}

/** Model units from the byte word (x | z << 8 | y << 16) and a frame's offsets, with the renderer's packed adds. */
function placeVertex(word: number, xy: number, z: number): number[] {
  const t8 = word << 5;
  const t9 = (((t8 & 0x1fe01fe0) + xy) & 0xfffeffff) | 0;
  return [(t9 << 16) >> 16, t9 >> 16, ((((t8 >>> 8) & 0x1fe0) + z) << 16) >> 16];
}

/** The same for an in-between frame (Crash 3 8003E0FC): the two frames' bytes added, their offsets averaged. */
function placeBetween(a: number, b: number, xy: number, z: number): number[] {
  const t9 = (((((a & 0xff00ff) + (b & 0xff00ff)) << 4) + xy) & 0xfffeffff) | 0;
  const zz = ((((a & 0xff00) + (b & 0xff00)) >>> 4) + z) | 0;
  return [(t9 << 16) >> 16, t9 >> 16, (zz << 16) >> 16];
}

/**
 * The triangles of an animation frame (and, for an in-between frame, the next one), walking the model's polygon
 * commands as 8003E360 / 8003F410 do:
 * - item 1 word 0 = n: colours 0..n are copied to the cache (v1+320) first; then commands follow.
 * - A command with bit 31 starts a strip: it and the next two make the first triangle (textured by the first).
 *   0xFFFFFFFF ends the list.
 * - A command whose top 16 bits are 0 sets colours: bit 0/1 pick the cache or the colour list for colour
 *   (bits 9-15) -> the middle corner and (bits 2-8) -> the last corner, and the first corner takes the middle one.
 * - Any other command adds a vertex: the next triangle is the last two and it (bit 30: the strip's first vertex and
 *   the last one, a fan).
 * A vertex command: bits 16-23 cache slot, bit 26 = the vertex is in the cache (else the next one is read from the
 * frame and stored there), bits 9-15 its colour (bit 27: from the cache, else the colour list).
 */
export function decodeModelFrame(model: Uint8Array[], frame: Uint8Array, next: Uint8Array | null = null): DecodedFrame {
  const problems: string[] = [];
  const header = modelHeader(model[0]);
  const commands = model[1];
  const colors = model[2];
  const widths = model.length >= 6 && model[5].length ? model[5] : null;
  const streams = [new VertexStream(frame, widths), ...(next ? [new VertexStream(next, widths)] : [])];
  let xy: number, z: number;
  if (next) {
    // Crash 3 8003F6D4: the offsets of both frames averaged
    const mean = (o: number) => (s16(frame, o) + s16(next, o)) >> 1;
    xy = (mean(2) << 16) | (mean(0) & 0xffff);
    z = ((u32(frame, 4) + u32(next, 4)) | 0) >> 1;
  } else {
    xy = u32(frame, 0) | 0;
    z = u32(frame, 4) | 0;
  }

  // v1+320: 0x200 words, holding the copied colours and, two words per slot, the vertices placed so far
  const cache = new Int32Array(0x200);
  const cacheVertex = (slot: number) => [(cache[2 * slot] << 16) >> 16, cache[2 * slot] >> 16, (cache[2 * slot + 1] << 16) >> 16];
  const colorWord = (index: number) => (4 * index + 4 <= colors.length ? u32(colors, 4 * index) : (problems.push(`colour ${index} past the list`), 0));
  const words = commands.length >> 2;
  const word = (i: number) => (i < words ? u32(commands, 4 * i) : 0xffffffff);
  const copy = word(0);
  for (let i = 0; i <= copy && i < 0x200; i++) cache[i] = 4 * i + 4 <= colors.length ? u32(colors, 4 * i) | 0 : 0;

  let decoded = 0;
  const vertex = (cmd: number): { p: number[]; c: number } => {
    const slot = (cmd >>> 16) & 0xff;
    let p: number[];
    if (cmd & 0x04000000) p = cacheVertex(slot);
    else {
      decoded++;
      p = next ? placeBetween(streams[0].next(problems), streams[1].next(problems), xy, z) : placeVertex(streams[0].next(problems), xy, z);
      cache[2 * slot] = ((p[0] & 0xffff) | (p[1] << 16)) | 0;
      cache[2 * slot + 1] = p[2];
    }
    const ci = (cmd >>> 9) & 0x7f;
    const c = cmd & 0x08000000 ? cache[ci] >>> 0 : colorWord(ci);
    return { p, c };
  };

  const triangles: ModelTriangle[] = [];
  let i = 1;
  let cmd = word(i++);
  // the GTE's three screen points and the colours t5, t6, t7
  let v: number[][] = [];
  let c: number[] = [];
  const emit = (command: number) => triangles.push({ positions: v.flat(), colors: [...c], command });
  for (;;) {
    if (cmd === 0xffffffff) break;
    // a strip's first triangle
    const a = vertex(cmd);
    const b = vertex(word(i));
    const d = vertex(word(i + 1));
    i += 2;
    v = [a.p, b.p, d.p];
    c = [a.c, b.c, d.c];
    emit(cmd);
    for (;;) {
      if (i >= words) {
        problems.push("command list without an end");
        cmd = 0xffffffff;
        break;
      }
      cmd = word(i++);
      if (cmd & 0x80000000) break;
      if (!(cmd >>> 16)) {
        const pick = (bit: number, index: number) => (cmd & bit ? cache[index] >>> 0 : colorWord(index));
        c[1] = pick(1, (cmd >>> 9) & 0x7f);
        c[2] = pick(2, (cmd >>> 2) & 0x7f);
        c[0] = c[1];
        continue;
      }
      if (cmd & 0x40000000) {
        // a fan: the first point is kept
        v[1] = v[0];
        c[1] = c[0];
      }
      const n = vertex(cmd);
      v = [v[1], v[2], n.p];
      c = [c[1], c[2], n.c];
      emit(cmd);
    }
  }
  if (header.vertexCount && decoded !== header.vertexCount) problems.push(`${decoded} vertices read, header says ${header.vertexCount}`);
  return { triangles, decoded, dataBytes: streams[0].offset - u32(frame, 0x18), problems };
}
