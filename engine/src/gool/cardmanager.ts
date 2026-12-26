// Crash 3's memory card manager. Its code is not in the program but in the overlay WARPSCUS.BIN (8006F9B8-80072094),
// loaded with the warp room (2) and the title (3C): warp_overlay_load 80016234 creates the manager (800716A0) and
// nsf_close's 80016544 frees it (8007170C). Its 0x1D74-byte struct lives in RAM ([80060908]), because the scripts read
// and write its four game slots there (g[94] = struct + 0x6F4). frame_end steps it (8006F9B8) while g_updateMask has
// 0x200000, and the GOOL misc 15 commands (80017CA8) drive it. The addresses in this file are Crash 3's.
// See CRASH3_RE_NOTES.md, "Memory card".
//
// +0 state, +4 flags, +8 slot count, +0xC target slot, +0x10 / +0x14 try limit / tries, +0x18 "start a card operation",
// +0x1C directory retries, +0x20 directory size, +0x24 next file to read, +0x28 + 0x4C·i slot records {+0 the game's
// file, +4 icon frames, +8 directory index, +0xC title}, +0x49C directory (0x28-byte DIRENTRYs).
// Then +0x6F4: what the game's file holds after its title and icon frames, 45 frames (0x1680 bytes): four game slots of
// 0x58C bytes {+0 version 6, +4 1 while empty, +0xC name ("EMPTY"), +0x20 99, +0x2C 5, +0x70 / +0x74 0xFF, the rest up to
// +0x78 CardC's (lives, crystals, ...), +0x78 the 0x200 bytes of progress at 8006C2D8, +0x2BC 20 levels' best times},
// slot 0's +0x24 the checksum and +0x278 a random key when the file is written. The best times belong to the file, not to
// a slot: slot 0 has levels 0-19 and slot 1 levels 20-39, and emptying a slot keeps them.

import type { Ram } from "../ram.ts";
import type { Nsf } from "../nsf.ts";
import { CARD_ERROR, CARD_IOE, CARD_NEWCARD, CARD_NONE, CARD_TIMEOUT, type CardPort, shiftJis, titleText } from "../memcard.ts";

const MGR = 0x80060908 | 0; // the struct, 0 outside levels 2 and 3C
const KEPT_NEW_CARD = 0x8006090c | 0; // the new-card flag kept from one visit to the next; 1 in the program file
const SEED = 0x800609d8 | 0; // rand's seed (gp + 352)
// the overlay's own words, as its file has them each time it is loaded
const LAST_FLAGS = 0x800721e8 | 0, LAST_STATE = 0x800721ec | 0; // -1
const CREATED = 0x80072218 | 0, WRITING = 0x8007221c | 0, SAVE_NUMBER = 0x80072220 | 0; // 0
const G23 = 0x80068f54 | 0; // the name in use (8005C014)
const G59 = 0x80068fe4 | 0; // the flags, as the scripts see them
const G61 = 0x80068fec | 0; // the slot count
const G80 = 0x80069038 | 0; // the text record whose strings 0-3 are the game slots' names
const G81 = 0x8006903c | 0; // the sprite record whose frames 0 and 1 are the save's icon
const G94 = 0x80069070 | 0; // the game slots (struct + 0x6F4)
const G95 = 0x80069074 | 0;
const LOADED_KEY = 0x80069174 | 0; // g[159]: the +0x28 of the game being played, 0 for none
const NAME = 0x8005c014 | 0;
const PROGRESS = 0x8006c2d8 | 0;
/** The best times: 40 levels of 4 records of 9 bytes {time (3 bytes), 6 bytes: whose}. */
const TIMES = 0x8006b0e8 | 0, TIME_LEVELS = 0x28, TIME = 9;
const SIZE = 0x1d74;
const STATE = 0, FLAGS = 4, SLOTS = 8, TARGET = 0xc, LIMIT = 0x10, TRIES = 0x14, PROBE = 0x18, DIR_RETRIES = 0x1c;
const DIR_SIZE = 0x20, NEXT_FILE = 0x24, SLOT = 0x28, SLOT_SIZE = 0x4c, DIR = 0x49c, DIRENTRY = 0x28;
const GAMES = 0x6f4, GAME_SIZE = 0x58c, GAME_FRAMES = 0x2d, VERSION = 6;
const GAME_PROGRESS = 0x78, GAME_TIMES = 0x2bc, KEY = 0x278;
const FRAME = 0x80;
/** The game's files: "BASCUS-94244" + 2-digit number + 6-digit random number (800713DC tests the prefix). */
const PREFIX = "BASCUS-94244";
/** The developers' own key, a file on the card: the title then sets g[95] to 0x2A. */
const DONGLE = "BESCES-00000DONGLE";

export class CardManager {
  private readonly ram: Ram;
  private readonly nsf: Nsf;
  private readonly port: CardPort;

  constructor(ram: Ram, nsf: Nsf, port: CardPort) {
    this.ram = ram;
    this.nsf = nsf;
    this.port = port;
  }

  private get mgr(): number {
    return this.ram.r32(MGR);
  }

  private r(o: number): number {
    return this.ram.r32(this.mgr + o);
  }

  private w(o: number, v: number): void {
    this.ram.w32(this.mgr + o, v);
  }

  /** 800716A0: the struct (the new-card flag from the last visit), reset to "no card, check", empty game slots. */
  create(): void {
    const ram = this.ram;
    ram.w32(LAST_FLAGS, -1);
    ram.w32(LAST_STATE, -1);
    for (const a of [CREATED, WRITING, SAVE_NUMBER]) ram.w32(a, 0);
    const mgr = ram.alloc(SIZE);
    ram.w32(MGR, mgr);
    ram.w32(G94, mgr + GAMES);
    if (ram.r32(KEPT_NEW_CARD) === 0) this.clear(0x10);
    else this.set(0x10);
    this.reset(4);
    this.initGames();
  }

  /** 8007170C: the new-card flag is kept for the next visit and the struct goes. */
  free(): void {
    if (!this.mgr) return;
    this.ram.w32(KEPT_NEW_CARD, (this.r(FLAGS) >>> 4) & 1);
    this.ram.w32(MGR, 0);
  }

  // ---- the struct's helpers ----

  /** 80071564: flags |= x, also into g[59]. */
  private set(x: number): void {
    const f = this.r(FLAGS) | x;
    this.ram.w32(G59, f);
    this.w(FLAGS, f);
  }

  /** 80071590: flags &= ~x. */
  private clear(x: number): void {
    this.w(FLAGS, this.r(FLAGS) & ~x);
  }

  /** 800715B4: states 0, 1 and 4 start with a card operation; busy (flag 1) unless the state is 0. */
  private setState(s: number): void {
    this.w(STATE, s);
    if (s >= 0) {
      if (s < 2 || s === 4) this.w(PROBE, 1);
      if (s === 0) {
        this.clear(1);
        return;
      }
    }
    this.set(1);
  }

  /** 80070F0C. */
  private timer(limit: number): void {
    this.w(TRIES, 0);
    this.w(LIMIT, limit);
  }

  /** 80070F28: one more try; true when the tries were already used up. */
  private timedOut(): boolean {
    const t = this.r(TRIES);
    this.w(TRIES, t + 1);
    return this.r(LIMIT) <= t;
  }

  /** 80071500: no slots, flags |= x. */
  private noSlots(x: number): void {
    this.w(SLOTS, 0);
    this.w(TRIES, 0);
    this.set(x);
  }

  /** 80071660: state 0 with flags = x (keeping 0x20). */
  private reset(x: number): void {
    this.noSlots(0);
    this.setState(0);
    this.clear(0xdf);
    this.set(x);
  }

  /** 80032160: rand(n), seed = seed · 0x41C64E6D + 12345, (seed / 15) mod (2^27 − 1) mod n. */
  private rand(n: number): number {
    if (n === 0) return 0;
    const seed = (Math.imul(this.ram.r32(SEED), 0x41c64e6d) + 12345) >>> 0;
    this.ram.w32(SEED, seed);
    return (Math.floor(seed / 15) % 0x7ffffff) % n;
  }

  /** 80070F50: the software card events (a new card sets flag 0x10); it draws a random number first. */
  private poll(): number {
    this.rand(999);
    const r = this.port.poll();
    if (r === CARD_NEWCARD) this.set(0x10);
    return r;
  }

  /** 8007113C after a synchronous card call: its hardware event (80071074 draws a random number too). */
  private now(): number {
    this.rand(999);
    return this.port.now();
  }

  private game(i: number): number {
    return this.mgr + GAMES + i * GAME_SIZE;
  }

  /** 80071ABC(slot, all): an empty game slot. Without `all` the best times after it stay. */
  private clearGame(p: number, all: boolean): void {
    const ram = this.ram;
    for (let k = 0; k < (all ? GAME_SIZE : GAME_TIMES); k += 4) ram.w32(p + k, 0);
    ram.w32(p, VERSION);
    ram.w32(p + 4, 1);
    this.strcpy(p + 0xc, "EMPTY");
    ram.w32(p + 0x20, 99);
    ram.w32(p + 0x2c, 5);
    ram.w32(p + 0x70, 0xff);
    ram.w32(p + 0x74, 0xff);
  }

  /** 80071A64. */
  private initGames(): void {
    for (let i = 0; i < 4; i++) this.clearGame(this.game(i), true);
  }

  /** 800719D8: the game slots' names into strings 0-3 of the text record g[80], 40 characters each. */
  private writeNames(): void {
    const rec = this.ram.r32(G80);
    if (!rec) return; // CardC sets g[80] before it asks for anything that gets here
    for (let i = 0; i < 4; i++) this.text(rec, i, this.cstr(this.game(i) + 0xc), 0x28);
  }

  /**
   * 800185C8: string `index` of a text record (its strings from +0xC, NUL-terminated) overwritten in place by `n`
   * characters of `src` (control characters as spaces, { } as ( ), ~ as {, % as }, & as _), spaces after its end.
   */
  private text(rec: number, index: number, src: string, n: number): void {
    const ram = this.ram;
    let start = 0;
    for (let k = 0, found = 0; index > 0 && k < 0x10000; k++) {
      if (ram.u8at(rec + 0xc + k) === 0) {
        found++;
        start = k + 1;
        if (found >= index) break;
      }
    }
    let i = 0;
    for (; i < n && i < src.length; i++) {
      let c = src.charCodeAt(i) & 0xff;
      if (c < 0x20) c = 0x20;
      if (c === 0x7b) c = 0x28;
      if (c === 0x7d) c = 0x29;
      if (c === 0x7e) c = 0x7b;
      if (c === 0x25) c = 0x7d;
      if (c === 0x26) c = 0x5f;
      ram.w8(rec + 0xc + start + i, c);
    }
    for (; i < n; i++) ram.w8(rec + 0xc + start + i, 0x20);
  }

  private cstr(a: number, max = 64): string {
    let s = "";
    for (let k = 0; k < max; k++) {
      const c = this.ram.u8at(a + k);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  private strcpy(a: number, s: string): void {
    for (let k = 0; k < s.length; k++) this.ram.w8(a + k, s.charCodeAt(k) & 0xff);
    this.ram.w8(a + s.length, 0);
  }

  private copy(from: number, to: number, bytes: number): void {
    for (let k = 0; k < bytes; k += 4) this.ram.w32(to + k, this.ram.r32(from + k));
  }

  /**
   * 80071E14: the best times of memory and of the file become one: every level's first three records in memory go into
   * the file's three where they are faster (an equal record is not entered twice), and the three go back to memory. The
   * fourth record is memory's own.
   */
  private mergeTimes(): void {
    const ram = this.ram;
    const get = (a: number) => Array.from({ length: TIME }, (_, k) => ram.u8at(a + k));
    const put = (a: number, rec: number[]) => rec.forEach((v, k) => ram.w8(a + k, v));
    const time = (rec: number[]) => rec[0] | (rec[1] << 8) | (rec[2] << 16);
    for (let level = 0; level < TIME_LEVELS; level++) {
      const mine = TIMES + level * 4 * TIME;
      const file = this.game(level < 20 ? 0 : 1) + GAME_TIMES + (level % 20) * 4 * TIME;
      put(file + 3 * TIME, get(mine + 3 * TIME));
      const best = [0, 1, 2].map((k) => get(file + k * TIME));
      for (let k = 0; k < 3; k++) {
        const rec = get(mine + k * TIME);
        if (time(rec) === 0) continue;
        for (let at = 0; at < 3; at++) {
          if (time(best[at]) === 0 || time(rec) < time(best[at])) {
            best.splice(at, 0, rec);
            best.length = 3;
            break;
          }
          if (rec.every((v, o) => v === best[at][o])) break;
        }
      }
      best.forEach((rec, k) => {
        put(file + k * TIME, rec);
        put(mine + k * TIME, rec);
      });
    }
  }

  private slot(i: number): number {
    return this.mgr + SLOT + i * SLOT_SIZE;
  }

  private dirName(i: number): string {
    return this.cstr(this.mgr + DIR + i * DIRENTRY, 20);
  }

  // ---- the commands (80017CA8) ----

  /**
   * GOOL misc 15 (80017CA8): command `kind` with the operand's value; the result goes to obj+0xD4. Kinds 0x13 and 0x14
   * (best times) are the runtime's. Crash 2's kinds 7 and 8 are gone.
   */
  command(kind: number, arg: number): number {
    // the console's own code would run without the overlay; no script of another level asks
    if (!this.mgr) return kind === 18 ? 0 : 1;
    switch (kind) {
      case 2: // 80071590(0x80): forget "the file was damaged"
        this.clear(0x80);
        return 1;
      case 3: {
        // 800717D8: save the game slots over the game's file (or as a new file)
        if ((this.r(FLAGS) & 0xd) !== 0) {
          this.set(2);
          return 1;
        }
        const n = this.r(SLOTS);
        let target = 0;
        for (let i = 0; ; ) {
          target = i;
          if (this.ram.r32(this.slot(i)) !== 0) break;
          target = n;
          if (++i >= n) break;
        }
        this.setState(6);
        this.timer(0x20);
        this.w(TARGET, target);
        return 0;
      }
      case 5: // 800718D0: format, from states 0 and 4 only
        if (this.r(STATE) !== 0 && this.r(STATE) !== 4) {
          this.set(2);
          return 1;
        }
        this.setState(3);
        this.timer(6);
        return 0;
      case 10: // 80071930: check the card again (keeping the new-card flag)
        this.reset((this.r(FLAGS) & 0x10) | 4);
        return 0;
      case 12: {
        // 80071974: sector 0 written as FF FF and zeros (the card reads as unformatted afterwards)
        const sector = new Uint8Array(FRAME);
        sector[0] = 0xff;
        sector[1] = 0xff;
        if (this.now() !== CARD_IOE) return -1;
        this.port.card.writeSector(0, sector);
        return 0;
      }
      case 13: {
        // 80071C8C: the progress (0x200 bytes at 8006C2D8) into game slot arg, and the best times
        const p = this.game(arg);
        this.ram.w32(p + 4, 0);
        this.copy(PROGRESS, p + GAME_PROGRESS, 0x200);
        this.mergeTimes();
        this.writeNames();
        return 0;
      }
      case 14: {
        // 80072094: game slot arg's progress into 8006C2D8 (unless it is the game being played: same key +0x28 and same
        // name), its name into the name in use, and the best times
        const p = this.game(arg), key = this.ram.r32(LOADED_KEY);
        const same = key !== 0 && key === this.ram.r32(p + 0x28) && this.cstr(NAME) === this.cstr(p + 0xc);
        if (!same) this.copy(p + GAME_PROGRESS, PROGRESS, 0x200);
        this.strcpy(NAME, this.cstr(p + 0xc));
        this.ram.w32(G23, NAME);
        this.mergeTimes();
        return 0;
      }
      case 15: // 80071ABC(slot, 0) + 800719D8: game slot arg emptied
        this.clearGame(this.game(arg), false);
        this.writeNames();
        return 0;
      case 16: // 80071D38: game slot arg's name becomes the name in use
        this.strcpy(NAME, this.cstr(this.game(arg) + 0xc));
        this.ram.w32(G23, NAME);
        return 0;
      case 17: // 80071DA8: the name in use into game slot arg
        this.strcpy(this.game(arg) + 0xc, this.cstr(NAME));
        this.writeNames();
        return 0;
      case 18: // 80071880: 1 when game slot arg has the name in use
        return this.cstr(NAME) === this.cstr(this.game(arg) + 0xc) ? 1 : 0;
    }
    return 1;
  }

  // ---- the per-frame step (8006F9B8, from frame_end) ----

  update(): void {
    if (!this.mgr) return;
    const ram = this.ram;
    // 80070EFC / 80070F04, called when the flags or the state change, do nothing
    if (ram.r32(LAST_FLAGS) !== this.r(FLAGS)) ram.w32(LAST_FLAGS, this.r(FLAGS));
    if (ram.r32(LAST_STATE) !== this.r(STATE)) ram.w32(LAST_STATE, this.r(STATE));
    const state = this.r(STATE);
    switch (state) {
      case 0: this.idle(); break;
      case 1: this.directory(); break;
      case 3: this.format(); break;
      case 4: this.verify(); break;
      case 5: this.readFile(); break;
      case 6: case 7: case 8: this.save(state); break;
    }
    ram.w32(G59, this.r(FLAGS));
    ram.w32(G61, this.r(SLOTS));
  }

  /** State 0 (8006FAE0): card_info over and over; a card that turns up (or a new one) is opened and checked. */
  private idle(): void {
    if (this.r(PROBE)) {
      this.w(PROBE, 0);
      this.port.start();
    }
    const r = this.poll();
    if (r === CARD_NONE) return;
    if (r === CARD_ERROR) {
      this.setState(0);
      this.set(2);
      return;
    }
    if (r === CARD_IOE && !(this.r(FLAGS) & 4)) {
      this.setState(0);
      return;
    }
    if (r !== CARD_TIMEOUT && this.now() === CARD_IOE) {
      // _card_load answered
      this.clear(6);
      this.set(0x18);
      this.setState(4);
      this.timer(0x96);
      this.noSlots(0);
      return;
    }
    this.setState(0);
    this.set(4);
    this.clear(8);
    this.noSlots(0);
  }

  /** State 4 (8006FC20, 80071758): sector 0 must start with "MC", else the card is unformatted (150 tries). */
  private verify(): void {
    this.w(PROBE, 0);
    const r = this.now() !== CARD_IOE ? -1 : this.port.card.formatted() ? 1 : 0;
    if (r === 1) {
      this.clear(10);
      this.setState(0);
      this.readDirectory();
    } else if (this.timedOut()) {
      this.noSlots(0);
      this.clear(6);
      this.set(8);
      this.setState(0);
    }
  }

  /** 800714AC: unless busy, without a card or unformatted: empty game slots, then read the directory (state 1). */
  private readDirectory(): boolean {
    if (this.r(FLAGS) & 0xd) return true;
    this.initGames();
    this.setState(1);
    this.timer(0x40);
    this.w(DIR_RETRIES, 0);
    return false;
  }

  /**
   * State 1 (8006FCAC): _card_async_load_directory, then firstfile / nextfile "bu00:*" (80071194, 15 at
   * most) and the sort (8007121C, the game's files last, by name). An empty directory is asked for 11 times.
   */
  private directory(): void {
    if (this.r(PROBE)) {
      this.w(PROBE, 0);
      this.port.start();
    }
    const r = this.poll();
    if (r === CARD_NONE) return;
    if (r === CARD_IOE) {
      const names = this.port.card.files().slice(0, 15).map((f) => f.name);
      sortDirectory(names);
      const ram = this.ram;
      // the DIRENTRY names: 20 bytes, NUL-terminated when shorter (the game's files fill all 20)
      names.forEach((name, i) => {
        const at = this.mgr + DIR + i * DIRENTRY;
        for (let k = 0; k < 20; k++) ram.w8(at + k, k < name.length ? name.charCodeAt(k) & 0xff : 0);
      });
      if (names.length > 0 || this.r(DIR_RETRIES) + 1 > 10) {
        if (names.length === 0) this.w(DIR_RETRIES, this.r(DIR_RETRIES) + 1);
        this.clear(2);
        for (let i = 0; i < 15; i++) ram.w8(this.slot(i) + 0xc, 0); // 8007152C
        this.writeNames();
        this.setState(5);
        this.timer(0x20);
        this.w(SLOTS, 0);
        this.w(DIR_SIZE, names.length);
        this.w(NEXT_FILE, 0);
        return;
      }
      this.w(DIR_RETRIES, this.r(DIR_RETRIES) + 1);
      this.setState(1);
      return;
    }
    if (r !== CARD_NEWCARD && !this.timedOut()) {
      this.setState(1);
      return;
    }
    this.noSlots(2);
    this.setState(0);
  }

  /**
   * State 5 (8006FFF0): one file a frame. Its slot record gets the title ("Damaged slot" when the title frame is
   * not one; upper case), its icon frame count and directory index; a file of n blocks fills n slot records. The
   * directory's last file, when it is the game's, is the save: its 45 frames after the icons become the game slots
   * if their checksum holds (80071BD0), else the slots are emptied and flag 0x80 says the file was damaged.
   */
  private readFile(): void {
    const ram = this.ram;
    const n = this.r(SLOTS);
    const i = this.r(NEXT_FILE);
    if (i >= this.r(DIR_SIZE)) {
      this.clear(2);
      this.cardFull();
      this.setState(0);
      return;
    }
    const name = this.dirName(i);
    const slot = this.slot(n);
    const crash = i === this.r(DIR_SIZE) - 1 && name.startsWith(PREFIX);
    ram.w32(slot, crash ? 1 : 0);
    const data = this.port.present ? this.port.card.read(name) : null;
    if (!data) {
      this.readFailed(n);
      return;
    }
    const icon = data[2];
    ram.w32(slot + 4, icon - 0x10);
    let damaged = false;
    if (((icon - 0x11) >>> 0) > 2) {
      damaged = true;
      if (icon === 3 && name === DONGLE) ram.w32(G95, 0x2a);
      ram.w32(slot + 4, 1);
      if (crash && this.r(TRIES) < this.r(LIMIT)) {
        this.readFailed(n);
        return;
      }
    }
    const blocks = damaged ? 1 : data[3];
    ram.w32(slot + 8, i);
    const title = damaged ? "Damaged slot" : data[4] > 0x7f ? titleText(data.subarray(4, 4 + 64)) : asciiTitle(data.subarray(4, 4 + 31));
    this.strcpy(slot + 0xc, title.toUpperCase()); // 80071470
    if (crash && !damaged) {
      const at = (1 + ram.r32(slot + 4)) * FRAME;
      if (data.length < at + GAME_FRAMES * FRAME) {
        this.readFailed(n);
        return;
      }
      this.ram.load(this.mgr + GAMES, data.subarray(at, at + GAME_FRAMES * FRAME));
      if (this.verifyGames() === 0) this.writeNames();
      else {
        damaged = true;
        if (this.r(TRIES) < this.r(LIMIT)) {
          this.readFailed(n);
          return;
        }
      }
    }
    if (damaged) {
      if (crash) {
        this.set(0x80);
        this.initGames();
        this.writeNames();
      }
    } else {
      for (let k = 1; k < blocks; k++) this.copy(slot, this.slot(n + k), SLOT_SIZE);
    }
    this.w(NEXT_FILE, i + 1);
    this.w(SLOTS, n + blocks);
  }

  /** 8006FE5C: a read that failed is tried again next frame until the tries run out. */
  private readFailed(slotIndex: number): void {
    if (!this.timedOut()) return;
    this.w(SLOTS, 0);
    this.set(2);
    this.setState(0);
    if (this.ram.r32(this.slot(slotIndex))) {
      this.set(0x80);
      this.initGames();
      this.writeNames();
    }
  }

  /** 8007134C: flag 0x40 when 15 slots are used and none holds a file of the game. */
  private cardFull(): void {
    if (this.r(SLOTS) <= 14) return;
    for (let i = 0; i < this.r(DIR_SIZE); i++) if (this.dirName(i).startsWith(PREFIX)) return;
    this.set(0x40);
  }

  /** 80071C5C: 0x12345678 + the sum of `words` words. */
  private sum(at: number, words: number): number {
    let s = 0x12345678;
    for (let k = 0; k < words; k++) s = (s + this.ram.r32(at + 4 * k)) | 0;
    return s;
  }

  /**
   * 80071BD0: the game slots' checksum (slot 0's +0x24, zeroed while summing 0x58C words) and version (6): 0
   * when good, else the slots are emptied (2 for a wrong version, 1 for a wrong sum). 80071C54, which would decode
   * them with the key at +0x96C, does nothing.
   */
  private verifyGames(): number {
    const g = this.mgr + GAMES;
    const stored = this.ram.r32(g + 0x24);
    this.ram.w32(g + 0x24, 0);
    let r: number;
    if (stored === this.sum(g, GAME_SIZE)) {
      if (this.ram.r32(g) === VERSION) return 0;
      r = 2;
    } else r = 1;
    this.initGames();
    return r;
  }

  /** 80071B5C: version 6, a new key and the checksum, before the slots are written. */
  private sealGames(): void {
    const g = this.mgr + GAMES;
    this.ram.w32(g, VERSION);
    this.ram.w32(g + KEY, this.rand(999999));
    this.ram.w32(g + 0x24, 0);
    this.ram.w32(g + 0x24, this.sum(g, GAME_SIZE));
  }

  /** State 3 (80070E80): FormatDevice, then the card is checked again (flag 4). */
  private format(): void {
    if (this.port.present) {
      this.port.card.format();
      this.clear(2);
      this.set(4);
      this.setState(0);
    } else if (this.timedOut()) {
      this.set(2);
      this.setState(0);
    }
  }

  /**
   * States 6-8 (800708C0). 6: a random number for a new file's name; a target slot holding another game's file has
   * it deleted. 7: a new one-block file "BASCUS-94244" + (the last of the game's numbers + 1) + the random number,
   * unless the target is the game's own file. 8: the title frame ("Crash Bandicoot 3", the icon from frames 0, 0 and
   * 1 of g[81]), the icon frames and the 45 frames of game slots; then the directory is read again.
   */
  private save(state: number): void {
    const ram = this.ram;
    const n = this.r(SLOTS);
    const slot = n >= 1 && this.r(TARGET) < n ? this.slot(this.r(TARGET)) : 0;
    const ours = slot !== 0 && ram.r32(slot) !== 0;
    if (state === 6) {
      ram.w32(SAVE_NUMBER, this.rand(999999));
      ram.w32(CREATED, 0);
      ram.w32(WRITING, 0);
    }
    if (!slot || ours) {
      if (state === 6) {
        this.setState(7);
        state = 7;
      }
    } else if (state === 6) {
      const foreign = this.dirName(ram.r32(slot + 8));
      if (this.port.present && this.port.card.remove(foreign)) this.setState(7);
      else this.saveFailed("");
      return;
    }
    let name: string;
    if (ours) name = this.dirName(ram.r32(slot + 8));
    else {
      let number = 0;
      const size = this.r(DIR_SIZE);
      if (size > 0) {
        const last = this.dirName(size - 1);
        if (last.startsWith(PREFIX)) number = (last.charCodeAt(12) - 0x30) * 10 + last.charCodeAt(13) - 0x2f;
      }
      if (number >= 100) number = 99;
      name = `${PREFIX}${String(number).padStart(2, "0")}${String(ram.r32(SAVE_NUMBER)).padStart(6, "0")}`;
    }
    if (!ours) {
      if (state === 7) {
        if (this.port.present && this.port.card.create(name, 1)) {
          ram.w32(CREATED, 1);
          this.setState(8);
        } else this.saveFailed(name);
        return;
      }
    } else if (state === 7) this.setState(8);
    if (!this.port.present) {
      this.saveFailed(name);
      return;
    }
    const out = new Uint8Array((4 + GAME_FRAMES) * FRAME);
    out.set([0x53, 0x43, 0x13, 1]);
    out.set(shiftJis("Crash Bandicoot 3", 32), 4);
    const a = this.icon(0), c = this.icon(1);
    out.set(a.palette, 0x60);
    out.set(a.pixels, FRAME);
    out.set(a.pixels, 2 * FRAME);
    out.set(c.pixels, 3 * FRAME);
    this.sealGames();
    ram.w32(WRITING, 1);
    out.set(ram.bytes(this.mgr + GAMES, GAME_FRAMES * FRAME), 4 * FRAME);
    if (!this.port.card.write(name, out)) {
      this.saveFailed(name);
      return;
    }
    this.verifyGames();
    ram.w32(WRITING, 0);
    this.clear(2);
    this.setState(0);
    this.readDirectory();
    this.clear(0x10);
  }

  /** 8006FF00: a failed save step is tried again until the tries run out; a file made for it is deleted. */
  private saveFailed(name: string): void {
    const ram = this.ram;
    if (ram.r32(WRITING)) {
      ram.w32(WRITING, 0);
      this.verifyGames();
    }
    if (this.timedOut()) {
      this.set(2);
      this.setState(0);
    }
    if (ram.r32(CREATED) && name) {
      if (this.port.card.remove(name)) ram.w32(CREATED, 0);
    }
  }

  /**
   * 80018820 mode 2 (8001832C's rectangles, StoreImage): frame `frame` of the sprite record g[81] read back,
   * its palette (16 colours) and its 16 x 16 4-bit pixels, from the texture page (TPAG) the record names. The page's
   * place in VRAM does not matter here: the rectangles are taken within the page.
   */
  private icon(frame: number): { palette: Uint8Array; pixels: Uint8Array } {
    const ram = this.ram;
    const palette = new Uint8Array(32), pixels = new Uint8Array(FRAME);
    const rec = ram.r32(G81);
    if (!rec || ram.u8at(rec) !== 2) return { palette, pixels };
    const page = this.nsf.textures.get(ram.r32(rec + 4));
    if (!page) return { palette, pixels };
    const t = rec + 8 + frame * 16 + 4; // the frame's texture record: uvA, CLUT, uvB, tpage, uvC, uvD
    const us = [ram.u8at(t), ram.u8at(t + 4), ram.u8at(t + 8)], vs = [ram.u8at(t + 1), ram.u8at(t + 5), ram.u8at(t + 9)];
    const clut = ram.u16(t + 2), tpage = ram.u16(t + 6);
    const x0 = Math.min(...us), y0 = Math.min(...vs) & 0x7f;
    const x = (tpage & 3) * 64 + (x0 >> 2);
    for (let row = 0; row < 16; row++) {
      for (let k = 0; k < 8; k++) pixels[row * 8 + k] = page[((y0 + row) & 0x7f) * 512 + x * 2 + k] ?? 0;
    }
    const cx = (clut & 0x3f) << 4, cy = (clut >> 6) & 0x7f;
    for (let k = 0; k < 32; k++) palette[k] = page[cy * 512 + cx * 2 + k] ?? 0;
    return { palette, pixels };
  }
}

/** The title frame's ASCII title, 31 characters at most. */
function asciiTitle(b: Uint8Array): string {
  let s = "";
  for (let k = 0; k < b.length && b[k]; k++) s += String.fromCharCode(b[k]);
  return s;
}

/**
 * 8007121C: for each entry in turn, a file of the game is swapped with the first later one that is not the
 * game's or comes before it by name, and that entry is looked at again; so the game's files end up last, by name.
 */
export function sortDirectory(names: string[]): void {
  const ours = (s: string) => s.startsWith(PREFIX);
  for (let i = 0; i < names.length; i++) {
    const mine = ours(names[i]);
    for (let j = i + 1; j < names.length; j++) {
      if (mine && (!ours(names[j]) || names[i] > names[j])) {
        [names[i], names[j]] = [names[j], names[i]];
        i--;
        break;
      }
    }
  }
}
