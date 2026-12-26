// Crash 2's picture streams: the VIDO entries (type 21) and GOOL opcodes 0x4A-0x4D (gool_op_stream_* 80039A14 /
// 80039AA4 / 80039B14 / 80039C08). A VIDO entry is a bank of small pictures: item 0 the header (top bits 0: flags,
// u16 width, 13-bit height and 3-bit depth, big-endian), then palettes (top bits 1) and frames (top bits 2), each
// packed raw, run-length or LZSS, a frame either whole or a masked change to the last one. Only the warp room (02:
// the save slots' level pictures wdr0D, ic12D, ic22D) and the title (3C: bwrnD, a 512 x 256 picture shown full
// screen) open streams; the pool is made only for those two levels (FUN_80027A38).
//
// The stream records (0x54 bytes) and the pool's globals live in the runtime's RAM as in the game, and so do the
// decode buffers. The game writes the pictures into VRAM: the engine has no VRAM, so a draw writes into the texture
// page (TPAG) the sprite record names, at the frame's page-relative place, and the 3D view uploads the page again
// (`takeChangedPages`); the full-screen picture goes into `vram`, a 1024 x 512 halfword copy of the parts written.
import { crash2 } from "../addr.ts";
import type { Ram } from "../ram.ts";
import type { Nsf } from "../nsf.ts";

// the pool (80069334..80069358)
const COUNT = crash2(0x80069334), SLOTS = crash2(0x80069338), RAW = crash2(0x8006933c), FREE = crash2(0x80069340),
  NEXT = crash2(0x80069344), BUF_A = crash2(0x80069348), BUF_B = crash2(0x8006934c), WINDOW = crash2(0x80069350),
  WORK = crash2(0x80069354), SCREEN = crash2(0x80069358);
const RECORD = 0x54;
// a stream record
const S = {
  frame: 0x0, // the frame decoded last << 8 (−1 << 8: none yet), kept with the fraction the seek was given
  count: 0x4, // frames << 8
  used: 0x8, closed: 0xc, size: 0x10,
  item: 0x14, // the next item to decode
  width: 0x18, height: 0x1c, depth: 0x20,
  screen: 0x24, // header flag 1: every frame decoded into VRAM at open (FUN_80026EF4)
  row: 0x28, frameBytes: 0x2c, clutBytes: 0x30,
  pixels: 0x34, clut: 0x38, bufA: 0x3c, bufB: 0x40, window: 0x44, work: 0x48,
  ref: 0x4c, entry: 0x50,
};

export class StreamPool {
  /** The parts of VRAM the full-screen pictures were written to (16-bit PS1 colours, 1024 x 512). */
  readonly vram = new Uint16Array(1024 * 512);
  /** Counts the writes into `vram`. */
  vramVersion = 0;
  private readonly changed = new Set<number>();
  /** Each texture page as the level loaded it, kept the first time a draw writes into it (put back by `free`). */
  private readonly originals = new Map<number, Uint8Array>();

  private readonly ram: Ram;
  private readonly nsf: Nsf;
  private readonly resolve: (word: number) => number;

  constructor(ram: Ram, nsf: Nsf, resolve: (word: number) => number) {
    this.ram = ram;
    this.nsf = nsf;
    this.resolve = resolve;
  }

  /**
   * FUN_80027A38 (the handler record at 8005B42C, slot 0, at level open): in levels 2 and 0x3C, five stream records
   * (0x1A4 bytes) and one block of 5 × 0x1600 + 0x4210 bytes, 16-aligned: +0 the LZSS window (4 KB), +0x1000 and
   * +0x2000 the unpack buffers, +0x2200 the colour work buffer, +0x4200 the streams' own buffers.
   */
  create(level: number): void {
    const ram = this.ram;
    ram.w32(COUNT, 0);
    ram.w32(RAW, 0);
    ram.w32(SLOTS, 0);
    ram.w32(SCREEN, 0);
    if (level !== 2 && level !== 0x3c) return;
    ram.w32(COUNT, 5);
    ram.w32(SLOTS, ram.alloc(5 * RECORD));
    const size = 5 * 0x1600 + 0x4210;
    const raw = ram.alloc(size);
    ram.w32(RAW, raw);
    const pad = raw & 0xf ? 0x10 - (raw & 0xf) : 0;
    const base = raw + pad;
    ram.w32(BUF_A, base + 0x1000);
    ram.w32(BUF_B, base + 0x2000);
    ram.w32(WINDOW, base);
    ram.w32(WORK, base + 0x2200);
    ram.w32(NEXT, base + 0x4200);
    ram.w32(FREE, size - pad - 0x4200);
  }

  /** FUN_80027B9C (slot 4, at level close): no streams; the texture pages the draws changed are put back. */
  free(): void {
    this.ram.w32(COUNT, 0);
    this.ram.w32(SCREEN, 0);
    for (const [eid, page] of this.originals) {
      this.nsf.textures.get(eid)?.set(page);
      this.changed.add(eid);
    }
    this.originals.clear();
  }

  /** The texture pages written since the last call (for the 3D view to upload again). */
  takeChangedPages(): number[] {
    const eids = [...this.changed];
    this.changed.clear();
    return eids;
  }

  /** The stream whose frames are in VRAM for the full-screen copy (80069358), or 0. */
  get screen(): number {
    return this.ram.r32(SCREEN);
  }

  /** The full-screen stream's width (its record's +0x18): the copy's width in halfwords. */
  get screenWidth(): number {
    const s = this.screen;
    return s ? this.ram.r32(s + S.width) : 0;
  }

  /**
   * FUN_80027664 (opcode 0x4A): the entry behind the reference word; with a header item and at least one frame, a
   * stream record (FUN_800277A8) at "no frame yet", or 0. A header with flag 1 makes it the full-screen stream and
   * decodes every frame into VRAM now (FUN_80026EF4).
   */
  open(refWord: number): number {
    const ram = this.ram;
    const entry = this.resolve(refWord);
    if (!entry || entry === -10) return 0;
    const items = ram.r32(entry + 0xc);
    let header = 0, frames = 0;
    for (let i = 0; i < items; i++) {
      const item = ram.r32(entry + 0x10 + 4 * i);
      const kind = ram.u8at(item) >>> 6;
      if (kind === 0) header = item;
      else if (kind === 2) frames++;
    }
    if (!header || !frames) return 0;
    const flags = ram.u8at(header);
    const width = (ram.u8at(header + 1) << 8) | ram.u8at(header + 2);
    const height = ((ram.u8at(header + 3) & 0x1f) << 8) | ram.u8at(header + 4);
    const s = this.allocate(width, height, (ram.u8at(header + 3) & 0xe0) >>> 3, flags & 1);
    if (!s) return 0;
    ram.w32(s + S.frame, 0xffffff00 | 0);
    ram.w32(s + S.item, 0);
    ram.w32(s + S.count, frames << 8);
    ram.w32(s + S.entry, entry);
    ram.w32(s + S.ref, ram.r32(refWord));
    if (flags & 1) {
      ram.w32(SCREEN, s);
      this.decodeToVram(s);
    }
    return s;
  }

  /**
   * FUN_800277A8: a free record and room for one frame (the row: depth 16 two bytes a pixel, 24 three, 4 half a
   * byte with a 0x20-byte palette, else one byte with a 0x200-byte palette) after the last stream's, or 0.
   */
  private allocate(width: number, height: number, depth: number, screen: number): number {
    const ram = this.ram;
    let row: number, clut: number;
    if (depth === 0x10) [row, clut] = [width << 1, 0];
    else if (depth === 0x18) [row, clut] = [width * 3, 0];
    else if (depth === 4) [row, clut] = [width >> 1, 0x20];
    else [row, clut] = [width, 0x200];
    const n = ram.r32(COUNT);
    let s = ram.r32(SLOTS), i = 0;
    for (; i < n && ram.r32(s + S.used) !== 0; i++) s += RECORD;
    if (i >= n) return 0;
    const frameBytes = (height * row + 15) & ~15;
    const size = frameBytes + clut;
    if (ram.r32(FREE) >>> 0 < size) return 0;
    const at = ram.r32(NEXT);
    ram.w32(s + S.used, 1);
    ram.w32(s + S.size, size);
    ram.w32(s + S.pixels, at);
    ram.w32(s + S.clut, at + frameBytes);
    ram.w32(NEXT, at + size);
    ram.w32(FREE, ram.r32(FREE) - size);
    ram.w32(s + S.bufA, ram.r32(BUF_A));
    ram.w32(s + S.bufB, ram.r32(BUF_B));
    ram.w32(s + S.window, ram.r32(WINDOW));
    ram.w32(s + S.width, width);
    ram.w32(s + S.height, height);
    ram.w32(s + S.depth, depth);
    ram.w32(s + S.screen, screen);
    ram.w32(s + S.row, row);
    ram.w32(s + S.frameBytes, height * row);
    ram.w32(s + S.clutBytes, clut);
    ram.w32(s + S.work, ram.r32(WORK));
    return s;
  }

  /**
   * FUN_800278F8 (opcode 0x4B): unless already closed, the full-screen stream stops being one, and FUN_80027980
   * marks the record closed and gives back the room of every closed record at the end of the pool (the streams'
   * buffers go like a stack). (The entry's release, FUN_800143C0, and the VRAM slots FUN_80013A54 frees are not
   * kept here.)
   */
  close(s: number): void {
    const ram = this.ram;
    if (!s || ram.r32(s + S.closed) === 1) return;
    if (ram.r32(s + S.screen) !== 0) ram.w32(SCREEN, 0);
    if (ram.r32(s + S.used) === 0) return;
    ram.w32(s + S.closed, 1);
    for (let i = ram.r32(COUNT) - 1; i >= 0; i--) {
      const r = ram.r32(SLOTS) + i * RECORD;
      if (ram.r32(r + S.used) !== 1) continue;
      if (ram.r32(r + S.closed) !== 1) return;
      ram.w32(r + S.used, 0);
      ram.w32(r + S.closed, 0);
      ram.w32(NEXT, ram.r32(NEXT) - ram.r32(r + S.size));
      ram.w32(FREE, ram.r32(FREE) + ram.r32(r + S.size));
    }
  }

  /**
   * FUN_800270C4 (opcode 0x4C): decodes up to frame `target` >> 8 (at least 0, at most the last: then target is the
   * last frame's << 8 | 0xFF), from the start again (FUN_8002719C) when it lies behind; keeps `target` and returns
   * what changed: 0x100 the pixels, 0x200 the palette.
   */
  seek(s: number, target: number): number {
    const ram = this.ram;
    if (!s) return 0;
    let flags = 0;
    let cur = ram.r32(s + S.frame) >> 8;
    if (cur < 0) {
      flags = this.rewind(s);
      cur = ram.r32(s + S.frame) >> 8;
    }
    let t = target >> 8;
    if (t < 0) t = 0;
    const n = ram.r32(s + S.count) >> 8;
    let d = t - cur;
    if (n <= t) {
      t = n - 1;
      target = n * 0x100 - 1;
      d = t - cur;
    }
    if (d < 0) {
      flags |= this.rewind(s);
      d = t - (ram.r32(s + S.frame) >> 8);
    }
    if (d !== 0) flags |= this.decode(s, d);
    ram.w32(s + S.frame, target);
    return flags;
  }

  /** FUN_8002719C: back to the first item, decoded up to and with frame 0. */
  private rewind(s: number): number {
    const ram = this.ram;
    ram.w32(s + S.frame, 0xffffff00 | 0);
    ram.w32(s + S.item, 0);
    const flags = this.decode(s, 1);
    ram.w32(s + S.frame, 0);
    return flags;
  }

  /** FUN_800271D8: decodes items in order until `frames` frame items have been, or the items run out. */
  private decode(s: number, frames: number): number {
    const ram = this.ram;
    const entry = ram.r32(s + S.entry);
    const items = ram.r32(entry + 0xc);
    let flags = 0;
    while (frames > 0) {
      const i = ram.r32(s + S.item);
      if (i >= items) break;
      const item = ram.r32(entry + 0x10 + 4 * i);
      ram.w32(s + S.item, i + 1);
      flags |= this.decodeItem(s, item);
      if (ram.u8at(item) >>> 6 === 2) {
        frames--;
        ram.w32(s + S.frame, ram.r32(s + S.frame) + 0x100);
      }
    }
    return flags;
  }

  /**
   * FUN_800272A4: a palette (top bits 1: packed from +4 into the palette buffer, 0x200) or a frame (top bits 2,
   * 0x100): kind 0 a whole frame packed from +1 (method 0: the frame stays as it was, 0); kind 1 a change: the
   * pixels packed from +4 (method in byte 0) go where the bit mask (packed at the offset in bytes 2-3, method in
   * byte 1) has bits set (FUN_80027500, column by column when byte 1 has 8).
   */
  private decodeItem(s: number, item: number): number {
    const ram = this.ram;
    const b = ram.u8at(item);
    const window = ram.r32(s + S.window);
    if (b >>> 6 === 1) {
      this.unpack(item + 4, ram.r32(s + S.clut), b & 7, false, window);
      return 0x200;
    }
    if (b >>> 6 !== 2) return 0;
    const kind = (b & 0x38) >>> 3;
    if (kind === 0) {
      if ((b & 7) === 0) return 0;
      this.unpack(item + 1, ram.r32(s + S.pixels), b & 7, false, window);
      return 0x100;
    }
    if (kind !== 1) return 0;
    const b1 = ram.u8at(item + 1);
    const mask = this.unpack(item + ((ram.u8at(item + 2) << 8) | ram.u8at(item + 3)), ram.r32(s + S.bufB), b1 & 7, true, window);
    const pixels = this.unpack(item + 4, ram.r32(s + S.bufA), b & 7, true, window);
    this.applyChange(pixels.at, mask.at, ram.r32(s + S.pixels), pixels.n, (b1 & 8) !== 0, ram.r32(s + S.width), ram.r32(s + S.height));
    return 0x100;
  }

  /**
   * FUN_80027420: method 1 raw (u16 big-endian length, the bytes; read in place when `inPlace`), 2 run-length
   * (FUN_80027C00), 3 LZSS (FUN_80027CD0), else nothing. Returns where the bytes are and how many.
   */
  private unpack(src: number, dst: number, method: number, inPlace: boolean, window: number): { at: number; n: number } {
    const ram = this.ram;
    if (method === 1) {
      const n = (ram.u8at(src) << 8) | ram.u8at(src + 1);
      if (inPlace) return { at: src + 2, n };
      for (let k = 0; k < n; k++) ram.w8(dst + k, ram.u8at(src + 2 + k));
      return { at: dst, n };
    }
    if (method === 2) return { at: dst, n: this.runLength(src, dst) };
    if (method === 3) return { at: dst, n: this.lzss(src, dst, window) };
    return { at: dst, n: 0 };
  }

  /**
   * FUN_80027C00: a signed count byte c: c < 0 copies −c bytes (−128: a u16 big-endian count follows); c > 0 repeats
   * the next byte c + 1 times; 0 a u16 big-endian count follows (0 ends) and then the byte to repeat.
   */
  private runLength(src: number, dst: number): number {
    const ram = this.ram;
    let p = src, out = dst;
    for (let guard = 0; guard < 0x100000; guard++) {
      const c = (ram.u8at(p++) << 24) >> 24;
      if (c < 0) {
        let n = -c;
        if (c === -128) {
          n = (ram.u8at(p) << 8) | ram.u8at(p + 1);
          p += 2;
        }
        for (; n > 0; n--) ram.w8(out++, ram.u8at(p++));
        continue;
      }
      let n = c + 1;
      if (c < 1) {
        n = (ram.u8at(p) << 8) | ram.u8at(p + 1);
        p += 2;
        if (n === 0) break;
      }
      const v = ram.u8at(p++);
      for (; n > 0; n--) ram.w8(out++, v);
    }
    return out - dst;
  }

  /**
   * FUN_80027CD0: LZSS with a 4 KB window (80069350, kept between calls, written from position 1). A u32 big-endian
   * length of the flag bytes, the flag bytes, then the data: flag bits, high first, 1 copy one byte, 0 a reference
   * of two bytes, (high nibble) + 2 bytes from window offset (the other 12 bits); offset 0 ends.
   */
  private lzss(src: number, dst: number, window: number): number {
    const ram = this.ram;
    let flags = src + 4;
    let data = flags + ((ram.u8at(src) << 24) | (ram.u8at(src + 1) << 16) | (ram.u8at(src + 2) << 8) | ram.u8at(src + 3));
    let out = dst, pos = 1;
    for (let guard = 0; guard < 0x100000; guard++) {
      const f = ram.u8at(flags++);
      for (let bit = 0x80; bit; bit >>= 1) {
        if (f & bit) {
          const v = ram.u8at(data++);
          ram.w8(out++, v);
          ram.w8(window + pos, v);
          pos = (pos + 1) & 0xfff;
          continue;
        }
        const hi = ram.u8at(data++), lo = ram.u8at(data++);
        let from = lo | ((hi & 0xf) << 8);
        if (from === 0) return out - dst;
        for (let n = (hi >> 4) + 2; n > 0; n--) {
          const v = ram.u8at(window + from);
          from = (from + 1) & 0xfff;
          ram.w8(out++, v);
          ram.w8(window + pos, v);
          pos = (pos + 1) & 0xfff;
        }
      }
    }
    return out - dst;
  }

  /**
   * FUN_80027500: `n` new pixel bytes written where the mask's bits are set, high bit first, a mask byte for eight
   * pixels in a row (0: all eight kept). Row by row in mask order; `byColumns`: the mask holds each row's bytes
   * `height` apart (the next row starts one byte on).
   */
  private applyChange(pixels: number, mask: number, out: number, n: number, byColumns: boolean, width: number, height: number): void {
    const ram = this.ram;
    if (n <= 0) return;
    if (!byColumns) {
      for (let guard = 0; guard < 0x100000; guard++) {
        const m = ram.u8at(mask++);
        if (m === 0) {
          out += 8;
          continue;
        }
        for (let bit = 0x80; bit; bit >>= 1) {
          if (m & bit) {
            ram.w8(out, ram.u8at(pixels++));
            if (--n === 0) return;
          }
          out++;
        }
      }
      return;
    }
    for (let row = 0; row < height; row++) {
      let m = mask + row;
      for (let c = 0; c < width >> 3; c++) {
        const bits = ram.u8at(m);
        if (bits === 0) out += 8;
        else {
          for (let bit = 0x80; bit; bit >>= 1) {
            if (bits & bit) {
              ram.w8(out, ram.u8at(pixels++));
              if (--n === 0) return;
            }
            out++;
          }
        }
        m += height;
      }
    }
  }

  /**
   * FUN_80026EF4: every frame decoded in turn and its 8-bit pixels turned into colours through its palette
   * (in the work buffer), each frame put in VRAM at x 0, y 256 + frame × height, `width` halfwords wide. (It also
   * holds VRAM slots 8, 9, 12, 13 for the picture, FUN_80013A54, which the engine has no need of.)
   */
  private decodeToVram(s: number): void {
    const ram = this.ram;
    const width = ram.r32(s + S.width), height = ram.r32(s + S.height);
    const frames = ram.r32(s + S.count);
    let y = 0x100;
    for (let f = 0; f < frames; f += 0x100) {
      this.seek(s, f);
      const pixels = ram.r32(s + S.pixels), clut = ram.r32(s + S.clut);
      for (let k = 0; k < width * height; k++) {
        const colour = ram.u16(clut + 2 * ram.u8at(pixels + k));
        const x = k % width, row = y + Math.floor(k / width);
        if (x < 1024 && row < 512) this.vram[row * 1024 + x] = colour;
      }
      y += height;
    }
    this.vramVersion++;
  }

  /**
   * FUN_80027600 (opcode 0x4D): with `flags` 0x200 the palette, with 0x100 the pixels, put where frame `frame` >> 8
   * of the sprite record `rec` keeps them (FUN_800176DC mode 1: FUN_80017380's rectangles, LoadImage).
   */
  draw(s: number, rec: number, frame: number, flags: number): void {
    const ram = this.ram;
    if (!s) return;
    const clut = flags & 0x200 ? ram.r32(s + S.clut) : 0;
    const pixels = flags & 0x100 ? ram.r32(s + S.pixels) : 0;
    if (clut) this.upload(rec, frame, 2, clut);
    if (pixels) this.upload(rec, frame, 1, pixels);
  }

  /**
   * FUN_80017380's rectangle of the frame's texture record (kind 2: rec + 8 + 16 × frame, kind 5: rec + 0xC + 0x18
   * × frame, then +4): mode 1 the texels (the texture page's x + the lowest u in halfwords for its colour depth, the
   * lowest v; the u and v spans), mode 2 the palette (the CLUT word's x and y, 16 or 256 halfwords by depth, one
   * row). Written with the record's coordinates taken within its texture page, as the engine keeps pages.
   */
  private upload(rec: number, frame: number, mode: 1 | 2, from: number): void {
    const ram = this.ram;
    const kind = ram.u8at(rec);
    const t = kind === 2 ? rec + 8 + (frame >> 8) * 0x10 : kind === 5 ? rec + 0xc + (frame >> 8) * 0x18 : 0;
    if (!t) return;
    const eid = ram.eidAt(rec + 4);
    const page = this.nsf.textures.get(eid);
    if (!page) return;
    const us = [ram.u8at(t + 4), ram.u8at(t + 8), ram.u8at(t + 12)], vs = [ram.u8at(t + 5), ram.u8at(t + 9), ram.u8at(t + 13)];
    const clutWord = ram.u16(t + 6), tpage = ram.u16(t + 10);
    const depth = (tpage >> 7) & 3;
    let x: number, y: number, w: number, h: number;
    if (mode === 2) {
      x = (clutWord & 0x3f) << 4;
      y = (clutWord >> 6) & 0x1ff;
      w = depth === 0 ? 0x10 : 0x100;
      h = 1;
    } else {
      const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
      x = (tpage & 3) << 6; // the tpage's place within the page (its VRAM x is (tpage & 0xF) << 6)
      y = v0;
      h = v1 - v0 + 1;
      const span = u1 - u0 + 1;
      if (depth === 1) [w, x] = [Math.trunc(span / 2), x + (u0 >> 1)];
      else if (depth === 0) [w, x] = [(span < 0 ? span + 3 : span) >> 2, x + (u0 >> 2)];
      else if (depth === 2) [w, x] = [span, x + u0];
      else return;
    }
    if (!this.originals.has(eid)) this.originals.set(eid, page.slice(0, 0x10000));
    let k = 0;
    for (let row = 0; row < h; row++) {
      const base = ((y + row) & 0x7f) * 512;
      for (let b = 0; b < w * 2; b++, k++) {
        const at = x * 2 + b;
        if (at < 512) page[base + at] = ram.u8at(from + k);
      }
    }
    this.changed.add(eid);
  }
}
