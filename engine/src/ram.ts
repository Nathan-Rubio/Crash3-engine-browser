// A flat memory for the GOOL interpreter. Game scripts store and follow raw pointers (object links, animation
// records, code addresses), so entries and objects live at PS1-style addresses (0x80000000 and up) like in the game.
import { NULL_EID, type Nsf } from "./nsf.ts";

export const BASE = 0x80000000 | 0;
const SIZE = 16 << 20;
/** The PS1 scratchpad (1 KB at 1F800000): Crash 2's interpreter keeps its tables there and native GOOL code
 *  reaches it through fp (gool_interpret 8003A014). Stored after main memory in the same buffer. */
export const SCRATCHPAD = 0x1f800000;
const SCRATCH_SIZE = 0x400;

export class Ram {
  private readonly i32 = new Int32Array((SIZE + SCRATCH_SIZE) / 4);
  private readonly u8 = new Uint8Array(this.i32.buffer);
  private readonly dv = new DataView(this.i32.buffer);
  private top: number;
  /** RAM address of every entry copied in so far, by EID. */
  private readonly entries = new Map<number, number>();
  private readonly nsf: Nsf;

  /** `heapStart`: offset of the first allocation (Crash 2 keeps 0x80010000-0x801FFFFF for the program image,
   *  its globals and the emulated C stack, so its runtime allocates above that). */
  constructor(nsf: Nsf, heapStart = 0x1000) {
    this.nsf = nsf;
    this.top = heapStart;
  }

  /** Copies bytes into main memory at `a`. */
  load(a: number, data: Uint8Array): void {
    const o = a & 0x7fffffff;
    if ((a | 0) >= 0 || o + data.length > SIZE) throw new Error(`load out of range at ${(a >>> 0).toString(16)}`);
    this.u8.set(data, o);
  }

  /** Zero-filled block of `bytes`, word aligned. */
  alloc(bytes: number): number {
    const at = this.top;
    this.top = (this.top + bytes + 3) & ~3;
    if (this.top > SIZE) throw new Error("GOOL memory is full");
    return (BASE + at) | 0;
  }

  /** Offset into the buffer, or -1 for null, unmapped or misaligned addresses (reads give 0, writes are dropped). */
  private at(a: number, size: number): number {
    a |= 0; // an address written as 0x8006CD90 is a positive number in JavaScript
    if (a >= 0) {
      const s = a - SCRATCHPAD;
      return s >= 0 && s + size <= SCRATCH_SIZE && (s & (size - 1)) === 0 ? SIZE + s : -1;
    }
    const o = a & 0x7fffffff;
    return o + size <= SIZE && (o & (size - 1)) === 0 ? o : -1;
  }

  /** The bytes at `a` (main memory only), for reading a structure in place; empty when out of range. */
  bytes(a: number, length: number): Uint8Array {
    const o = a & 0x7fffffff;
    return (a | 0) < 0 && o + length <= SIZE ? this.u8.subarray(o, o + length) : new Uint8Array(0);
  }

  r32(a: number): number {
    const o = this.at(a, 4);
    return o < 0 ? 0 : this.i32[o >> 2];
  }
  w32(a: number, v: number): void {
    const o = this.at(a, 4);
    if (o >= 0) this.i32[o >> 2] = v;
  }
  u16(a: number): number {
    const o = this.at(a, 2);
    return o < 0 ? 0 : this.dv.getUint16(o, true);
  }
  s16(a: number): number {
    const o = this.at(a, 2);
    return o < 0 ? 0 : this.dv.getInt16(o, true);
  }
  w16(a: number, v: number): void {
    const o = this.at(a, 2);
    if (o >= 0) this.dv.setInt16(o, v, true);
  }
  u8at(a: number): number {
    const o = this.at(a, 1);
    return o < 0 ? 0 : this.u8[o];
  }
  w8(a: number, v: number): void {
    const o = this.at(a, 1);
    if (o >= 0) this.u8[o] = v;
  }

  /**
   * Copies an entry in with the layout the game uses once an entry is loaded: magic, EID, type, item count, then a
   * pointer to each item (+0x10, +0x14, ...). Texture pages get a header only. Returns 0 for unknown EIDs.
   */
  entry(eid: number): number {
    const known = this.entries.get(eid);
    if (known !== undefined) return known;
    const e = this.nsf.entries.get(eid);
    const items = e?.items ?? [];
    if (!e && !this.nsf.textures.has(eid)) return 0;
    let size = 0x14 + 4 * items.length;
    for (const item of items) size += (item.length + 3) & ~3;
    const a = this.alloc(size);
    this.w32(a, 0x0100ffff);
    this.w32(a + 4, eid);
    this.w32(a + 8, e ? e.type : 5);
    this.w32(a + 12, items.length);
    let data = a + 0x14 + 4 * items.length;
    items.forEach((item, i) => {
      this.w32(a + 0x10 + 4 * i, data);
      this.u8.set(item, data & 0x7fffffff);
      data += (item.length + 3) & ~3;
    });
    this.entries.set(eid, a);
    return a;
  }

  /** entry_ref_resolve_word: a word holding an EID is replaced by the entry's address, which is returned. */
  resolve(wordAddress: number): number {
    const w = this.r32(wordAddress);
    if (w === 0 || w === NULL_EID) return 0;
    if (!(w & 1)) return w; // already a pointer
    const a = this.entry(w >>> 0);
    if (a) this.w32(wordAddress, a);
    return a;
  }

  /** EID behind a word that holds either an EID or a resolved entry pointer. */
  eidAt(wordAddress: number): number {
    const w = this.r32(wordAddress);
    return (w & 1 ? w : this.r32(w + 4)) >>> 0;
  }
}
