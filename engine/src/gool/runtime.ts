// Crash 2's GOOL runtime: the object pool, spawning, events, state changes and the bytecode interpreter, ported
// from SCUS_941.54. Objects, entries and the game's globals live in a flat PS1-style memory (ram.ts) at the
// addresses the game uses: the program image is copied in at 0x80010000, so every table the scripts reach (sine,
// arctangent, pad maps) and every global (object lists, entity flags, GOOL globals) is where the game keeps it.
// Native MIPS blocks inside GOOL code (opcode 0x49) run on the R3000 core in r3000.ts.
//
// Function names and addresses follow CRASH2_RE_NOTES.md ("Game loop", "GOOL format"); each port names its source.
// What needs the world (collision, physics, sound, rendering, pad input) is not ported yet: those calls keep the
// original handler's stack and operand effects, do nothing else, and are counted in `missing`.
import { crash2 } from "../addr.ts";
import { NULL_EID, entryName, type Nsf } from "../nsf.ts";
import { headerOffset, expectedSize, SPAWN_SIZE, SPAWNS } from "../nsd.ts";
import { Ram, SCRATCHPAD } from "../ram.ts";
import { ObjectPhysics, P } from "./physics.ts";
import { SolidObjects, pointInBox, boxesOverlap } from "./solids.ts";
import { R3000, R, NativeFault } from "./r3000.ts";
import { cameraMatrix, cameraRelative, gteRotate, gteRtps, screenSetup } from "./gte.ts";
import { GameSound, SND } from "../audio/gamesound.ts";
import type { AudioMessage } from "../audio/host.ts";
import { CardPort } from "../memcard.ts";
import { CardManager } from "./cardmanager.ts";
import { StreamPool } from "./streams.ts";
import { markInWater } from "./water.ts";
import { Waves } from "./waves.ts";
import type { ObjectLine } from "../effects.ts";

// ---- addresses in SCUS_941.54 ----
const EXE_BASE = 0x80010000 | 0;
export const G = {
  levelHeader: 0x80061044 | 0, // g_nsfState[5]: the NSD level header
  objectLists: 0x80068ea0 | 0, // g_objectLists: 8 list headers {2, head}
  freeList: 0x80068ee0 | 0, // free objects {2, head}
  playerObject: 0x80068e98 | 0, // g_playerObject (the dedicated 0x33C-byte object)
  pool: 0x80068e9c | 0, // the 0x60 x 0x23C object pool
  player: 0x80060a90 | 0, // g_player
  currentObject: 0x80068ee8 | 0, // g_goolCurrentObject
  frameCount: 0x80068eec | 0, // g_frameCount
  globals: 0x80068ef8 | 0, // GOOL globals (opcodes 0x1F / 0x20)
  updateMask: 0x80068f1c | 0, // g_updateMask
  updateMaskNext: 0x80068f08 | 0, // g_updateMaskNext (GOOL g[4]): frame_end copies it to g_updateMask
  entityFlags: 0x8006b688 | 0, // g_entityFlags, by entity ID
  pageCount: 0x80061058 | 0, // nsf_open's page buffers: count, then 0x2C-byte records (+4 u16 state, 1 = free; +0xF refs)
  pageCount2: 0x800613f8 | 0, // its 37 virtual pages, same records
  entityRecords: 0x8006aee8 | 0, // g_entityRecords: u16 level << 9 | entity, 0-terminated, holes 1 (kept across levels)
  currentZone: 0x80065d5c | 0, // g_currentZone
  nextLevelId: 0x80060ac0 | 0, // g_nextLevelId
  levelId: 0x80060abc | 0, // g_levelId
  spawnIndex: 0x80069104 | 0, // g_spawnIndex
  gameTimer: 0x80069034 | 0, // g_gameTimer: +1 per frame in frame_end (800164AC); 8005F180 is g_paused
  paused: 0x8006087c | 0, // g_paused (gp+4): main_loop's pause
  pauseObject: 0x80068f28 | 0, // g_pauseObject (GOOL g[12]): the pause screen, DispC subtype 4
  rand: 0x80060a2c | 0, // opcode 0x10's two seed words
  refToggle: 0x80060a20 | 0, // gool_operand_ref_c's scratch slot toggle (slots 1F800040 / 1F800044)
  refToggle2: 0x80060a28 | 0, // FUN_80036E30's toggle; its slot pointer is at 8005F294
  sinTable: 0x8005c91c | 0, // quarter-wave sine, 0x401 halfwords (8003A9B8, 8003D2EC, 8003D360)
  atanTable: 0x8005f6b8 | 0, // atan2 8004F078
  padState: 0x80065bf0 | 0, // pad records, 0x4C bytes each (FUN_80036FAC)
  padDirections: 0x8005bf00 | 0,
  opcodeTable: 0x8005d120 | 0, // g_goolOpcodeTable, 0x4F handlers
};
/** entity_spawn's box stacking state (cleared by entity_spawn_queue_run 8001A23C). */
const BOX = {
  lastObject: 0x80069210 | 0,
  missing: 0x80069214 | 0,
  lastEntity: 0x80069218 | 0,
};
/**
 * The checkpoint records and the state around them (checkpoint_save 8002F34C, level_restore_checkpoint 8002F6C8).
 * A record is 0xC6C bytes in Crash 3 (checkpoint_save 8002FF3C): +0 the player's position, angles and scale (9 words; angles 0), +0x24 the zone's EID,
 * +0x28 the camera path's index (its property 0x173), +0x2C the camera progress, +0x30 the level ID, +0x34 1 for a
 * level start, +0x38 the checkpoint's number (its entity's property 0x288, −1 for none), +0x3C g[170]
 * (Crash 3 800691A0), +0x48 the 0x300 entity flags, +0xC48 g[62] (Crash 3 80068FF0), +0xC4C the bitmap of the pages in
 * use. Record 1 (Crash 3 80066A44) is the bonus-round record.
 */
const CK = {
  records: 0x80065dd8 | 0,
  size: 0xc6c,
  kept: 0x3c, flags: 0x48, since: 0xc48, pages: 0xc4c, // offsets in a record
  flagCount: 0x300, // words of g_entityFlags
  keptGlobal: 0x800691a0 | 0,
  noDeath: 0x800691ac | 0, // not 0: the next restore does not count a death (Crash 3 800302AC)
  bonus: 0x80066a44 | 0,
  deaths: 0x8006c2d8 | 0, // per level two words of 4-bit death counts, one per checkpoint number (kept across levels)
  override: 0x8006900c | 0, // GOOL g[69]: > 0 places the record at 8006CD08 and marks that entity done on a restore
  overridePos: 0x80069090 | 0,
  checkpointDeaths: 0x80069140 | 0, // GOOL g[146]: the death count at the last checkpoint << 8
  checkpointNumber: 0x8006913c | 0, // GOOL g[145]
  sinceCheckpoint: 0x80068ff0 | 0,
  deathsInRow: 0x80068f88 | 0,
  restores: 0x80068f0c | 0,
  restoresHere: 0x800690a8 | 0,
  fade: 0x800690a0 | 0, // GOOL g[106], the screen fade (frame_end 8001645C)
  fadeStep: 0x800690a4 | 0,
  fadeShades: 0x8005c000 | 0, // 17 bytes: the fade's subtract (or add) level by fade >> 4
};
/** What the checkpoint save and restore need from the game camera (gamecamera.ts, through player.ts). */
export interface CheckpointCamera {
  /** g_currentZone's EID, g_cameraPath's index in it and g_cameraProgress; null with no path */
  where(): { zone: number; path: number; progress: number } | null;
  /** spawn_queue_kill_all (8001A014), then entity_spawn_queue_run(g_currentZone, −1) */
  killQueued(): void;
  /** the camera reset FUN_800241A8, then camera_set_path(zone, its path `path`, progress, flags) */
  place(zone: number, path: number, progress: number, flags: number): void;
}
/** g_updateMask at a level start and after a restore (zdat_level_start 8001F9C4, level_restore_checkpoint). */
const PLAY_MASK = 0x0c01ffff;
/** The memory a level switch keeps: the program image, its globals and the C stack (0x80010000 to the heap). */
const KEEP_START = EXE_BASE, KEEP_END = 0x80200000 | 0;

/**
 * What a level switch carries to the next level (main_loop 80011800, 80011A6C): the program's memory as the old
 * level left it, and whether the switch reloads the last checkpoint's level (g_nextLevelId −2).
 */
export interface LevelCarry {
  memory: Uint8Array;
  reload: boolean;
  /** The camera's two look states (GameCamera.looks), which the game never resets. */
  looks?: Look[];
  /** The frame clock, which runs on from level to level: what a new level's objects are stamped with (obj+0xE0). */
  clock?: number;
}
/** One look state (Crash 3 8005C6BC and 8005C6D4). */
export interface Look { on: number; next: number; wait: number; blend: number[] }
/** Demo playback: 8006CD14 0 none, 2 playing, 3 waiting (the pad reads nothing), 4 ending. */
const DEMO = {
  // the PBAK item after its checkpoint record: clock, box (6 words), the first dt, the records
  clock: 0x10 + 0xc6c, box: 0x14 + 0xc6c, dt: 0x2c + 0xc6c, records: 0x30 + 0xc6c,
  mode: 0x8006909c | 0, // GOOL g[105]
  pending: 0x80060a64 | 0, // g_pendingDemo: the PBAK entry to start
  data: 0x80060a88 | 0, // its item
  at: 0x80060a60 | 0, // the next record
  caption: 0x80069028 | 0, // GOOL g[76]: the caption object
};
const NO_ENTRY = 0x6396347f;
/**
 * The clock's step over a level load, in ticks (0x22 a frame): the time the console takes to read the level. How long
 * varies with the disc; what matters is that it is more than the few frames scripts wait as they start (the HUD
 * counters' 5: the intro 1C stops their updates two frames in, and they have to have hidden themselves by then).
 */
const LOAD_STEP = 2000;
const SP = {
  flags: 0x1f800048, // gool_op_event_result leaves the interpreter flags here
  timer: 0x1f800050,
  dt: 0x1f800054,
  globals: 0x1f800058,
  table: 0x1f80005c,
  tableCopy: 0x1f800060,
};
const POOL_SIZE = 0x60;
const OBJ_SIZE = 0x23c;
const PLAYER_SIZE = 0x33c;
/** The C stack the runtime gives handlers for their local buffers (the game's stack is near the top of RAM). */
const C_STACK_TOP = 0x801ff000 | 0;
const HEAP_START = 0x200000; // ram.ts allocations start at 0x80200000, above the 2 MB the game uses

/** isqrt 80041A78: the integer square root of an unsigned 32-bit number, two bits a step. */
export function isqrt(n: number): number {
  let root = 0, rem = 0;
  for (let i = 0; i < 16; i++) {
    rem = (rem | (n >>> 30)) | 0;
    const t = (rem - ((root << 2) + 1)) | 0;
    root <<= 1;
    if (t >= 0) {
      root++;
      rem = t;
    }
    n <<= 2;
    rem <<= 2;
  }
  return root;
}

// return codes (signed): -0xFF = go on, -0x19 = done (kill), -0x1A = event not handled, -0xE = refused
const OK = -0xff;
const DONE = -0x19;

export class GoolFault extends Error {}

/** Objects kill themselves with -0x19; anything greater than -0xFF stops the caller (gool_object_update). */
const stops = (code: number) => code > OK;

/** Three zero words in the program (Crash 3 8005C1A4): the world's origin, for distances and headings. */
const ORIGIN = 0x8005c1a4 | 0;

export class GoolRuntime {
  readonly ram: Ram;
  readonly cpu = new R3000();
  /** World-dependent calls that are not ported yet, by name: each keeps its handler's stack effect and does nothing. */
  readonly missing = new Map<string, number>();
  /** Script faults (unported opcodes, runaway loops, bad addresses), with the object's GOOL entry and pc. */
  readonly faults: string[] = [];
  /** Instructions run, for the test. */
  steps = 0;
  /** gool_object_effect, gool_object_physics and the pad (physics.ts). */
  readonly physics: ObjectPhysics;
  /** The solid object list (FUN_8002C324 and its readers). */
  readonly solids: SolidObjects;
  /**
   * The objects gool_object_update handed to gool_object_render (8001ABF8) this frame, in update order: the
   * renderer draws them from their data blocks (matrix, frame, model) as the game's draw records do.
   */
  drawn: number[] = [];
  /** Where opcode 0x48's camera messages go (the game camera's queue, FUN_80025FDC); none without a camera. */
  cameraMessage: ((kind: number, args: number[]) => void) | null = null;
  /** The game camera, for the checkpoints: where it is, and putting it back (see CheckpointCamera). */
  checkpointCamera: CheckpointCamera | null = null;
  /** The level's sound (audio/gamesound.ts): sound effects and music. */
  readonly sound: GameSound;
  /** The memory card manager (gool/cardmanager.ts): the game makes it in the warp room (level 2) only. */
  readonly card: CardManager;
  /** The picture streams (VIDO entries, opcodes 0x4A-0x4D): levels 02 and 3C. */
  readonly streams: StreamPool;
  readonly waves: Waves;
  /** The lines the objects drew this frame (opcode 0x51), for effects.ts. */
  readonly lines: ObjectLine[] = [];
  readonly nsf: Nsf;
  private cstack = C_STACK_TOP;
  // the interpreter's registers (gool_interpret 8003A014): s0 object, s1 flags, s2 result, s3/s4 constants, s5 pc,
  // s6 stack pointer, s7 frame pointer
  private s0 = 0; private s1 = 0; private s2 = 0; private s3 = 0; private s4 = 0;
  private s5 = 0; private s6 = 0; private s7 = 0;

  /**
   * A level opened: nsf_open (80014C68) and level_preload_common_gool (8002EE48). Without `carry` the game boots
   * first (the program image, then main_loop's game_globals_init 8002EFE4); with it, the memory the previous level
   * left (a level switch: the program's globals stay as they were, the level's own memory is new).
   */
  constructor(nsf: Nsf, nsd: Uint8Array, exe: Uint8Array, carry?: LevelCarry,
    audio: ((m: AudioMessage) => void) | null = null, cardPort: CardPort | null = null) {
    this.nsf = nsf;
    this.ram = new Ram(nsf, HEAP_START);
    const ram = this.ram;
    if (carry) {
      ram.load(KEEP_START, carry.memory);
      this.clock = carry.clock ?? this.clock;
      this.prevClock = (this.clock - 0x22) | 0;
    } else {
      // PS-X EXE: text/data size at 0x1C, loaded at 0x80010000 from file offset 0x800
      const size = new DataView(exe.buffer, exe.byteOffset).getUint32(0x1c, true);
      ram.load(EXE_BASE, exe.subarray(0x800, 0x800 + size));
      // the system init at boot (80015770): every voice's pitch scale 8006CD2C, 0x1000 (0x1016 on the consoles
      // whose FUN_8004BF2C answers 3 or more)
      ram.w32(SND.pitchScale, 0x1000);
      this.gameGlobalsInit();
    }
    // the NSD level header (from +headerOffset to the end of the spawn records), as nsf_open keeps it
    const h = headerOffset(nsd);
    const header = ram.alloc(expectedSize(nsd) - h);
    ram.load(header, nsd.subarray(h, expectedSize(nsd)));
    ram.w32(G.levelHeader, header);
    // nsf_open 80014C68's page tables: 21 page buffers of 64 KB (800675B0, 0x2C-byte records from 800675B4) and 37
    // virtual pages (80067950, records from 80067954), all free (+4 = 1). Entries are not kept in pages here, so they
    // stay free; FUN_8001456C (opcode 0x40 kind 4) reads them as the game does.
    ram.w32(G.pageCount, 0x15);
    for (let i = 0; i < 0x15; i++) ram.w16(G.pageCount + 4 + 0x2c * i + 4, 1);
    ram.w32(G.pageCount2, 0x25);
    for (let i = 0; i < 0x25; i++) ram.w16(G.pageCount2 + 4 + 0x2c * i + 4, 1);
    this.initObjects();
    // warp_overlay_load (Crash 3 80016234): the memory card manager in the warp room and the title (800716A0); without a card port from the
    // page, slot 1 is empty
    this.card = new CardManager(ram, nsf, cardPort ?? new CardPort(null));
    if (ram.r32(header + 8) === 2 || ram.r32(header + 8) === 0x3c) this.card.create();
    // the VIDO entry type's handler slot 0 (8005B42C: FUN_80027A38): the stream pool, in levels 2 and 0x3C
    this.streams = new StreamPool(ram, nsf, (word) => this.resolve(word));
    this.streams.create(ram.r32(header + 8));
    // the ADIO and MIDI entry types' handler slot 0 (sound_system_init 8003315C, music_init 80034B8C)
    this.sound = new GameSound(this, ram.r32(header + 8), audio);
    // zdat_level_start (8001F9C4): g_updateMask and g_updateMaskNext 0x0C01FFFF; then level_preload_common_gool's
    // FUN_8002F228(1) (the per-attempt state, below)
    ram.w32(G.updateMask, PLAY_MASK);
    ram.w32(G.updateMaskNext, PLAY_MASK);
    // nsf_open: no level change pending (main_loop switches levels while g_nextLevelId ≠ −1), no player yet, and
    // g_levelId (8005F3EC) the level opened
    ram.w32(G.nextLevelId, -1);
    ram.w32(G.levelId, ram.r32(header + 8));
    // the GOOL entry type's handler slot 1 (8001F018, which nsf_open runs after ZDAT's zdat_level_start): GOOL g[0]
    // (8006CB70) = the level ID << 8, which the scripts test for their level's own behaviour (WillC's start in the
    // intro 1C, the warp room's, ...)
    ram.w32(G.globals, ram.r32(header + 8) << 8);
    // the zone render defaults FUN_80020A24 sets (draw kinds 3 for models and 4 for sprites, render mode 6; the
    // other zone setups, FUN_800214D0 and the like, are not ported)
    ram.w32(0x80067a34 | 0, 3);
    ram.w32(0x80067a30 | 0, 4);
    ram.w32(0x80067a1c | 0, 6);
    ram.w32(0x80067a2c | 0, 4);
    this.waves = new Waves(ram, ram.r32(header + 8), G.player);
    this.physics = new ObjectPhysics(this);
    this.solids = new SolidObjects(this, this.physics);
    // zdat_level_start's demo part comes before level_preload_common_gool, whose fade in depends on g_gameMode
    this.demoPick();
    this.preloadCommon();
  }

  /**
   * level_preload_common_gool (8002EE48), after nsf_open: g_pauseObject (8006CBA0, GOOL g[12]) = 0; outside levels
   * 0x28, 0x29, 0x3B and 0x3C, four display objects (DispC, GOOL type 4) in object list 1 (8006CB20): subtypes 0, 1,
   * 5 and 0x16, kept at 8006CB8C, 8006CB88, 8006CBA8 and 8006CBE4 (the HUD's counters), and the common types' map
   * slots resolved (0 WillC, 5 DoctC, 0x1D ShadC, 0x22 BoxsC, 3 FruiC, 4 DispC, 9 PartC; entry_ref_resolve with load,
   * which here only turns the EID into its record); then FUN_8002F228(1). Its pad read (FUN_800158E0) is the page's.
   */
  private preloadCommon(): void {
    const ram = this.ram;
    ram.w32(0x80068f28 | 0, 0);
    const level = ram.r32(G.levelId);
    if (level < 0x28 || (level > 0x29 && (level > 0x3c || level < 0x3b))) {
      const list = G.objectLists + 8;
      for (const [at, subtype] of [[0x80068f14, 0], [0x80068f10, 1], [0x80068f30, 5], [0x80068f6c, 0x16]]) {
        ram.w32(at | 0, this.spawn(list, 4, subtype, 0, 0, false));
      }
      const header = ram.r32(G.levelHeader);
      for (const slot of [0, 5, 0x1d, 0x22, 3, 4, 9]) this.resolve(header + 0x10 + 4 * slot);
    }
    this.attemptReset(true);
  }

  count(name: string, n = 1): void {
    this.missing.set(name, (this.missing.get(name) ?? 0) + n);
  }

  // ---- object pool (FUN_8001EE64) ----
  private initObjects(): void {
    const ram = this.ram;
    ram.w32(G.player, 0);
    const pool = ram.alloc(POOL_SIZE * OBJ_SIZE);
    const player = ram.alloc(PLAYER_SIZE);
    ram.w32(G.pool, pool);
    ram.w32(G.playerObject, player);
    ram.w32(G.currentObject, 0);
    ram.w32(G.frameCount, 0);
    ram.w32(player + 8, 0x80069c48);
    ram.w32(G.freeList, 2);
    ram.w32(G.freeList + 4, pool);
    for (let i = 0; i < POOL_SIZE; i++) {
      const o = pool + i * OBJ_SIZE;
      ram.w32(o + 8, 0x80069cb4 + i * 0x30);
      ram.w32(o, 0);
      ram.w32(o + 0x44, G.freeList);
      ram.w32(o + 0x4c, 0);
      ram.w32(o + 0x48, i < POOL_SIZE - 1 ? o + OBJ_SIZE : 0);
    }
    for (let i = 0; i < 8; i++) {
      ram.w32(G.objectLists + 8 * i, 2);
      ram.w32(G.objectLists + 8 * i + 4, 0);
    }
    ram.w32(player, 0);
    ram.w32(player + 0x44, 0);
    ram.w32(player + 0x4c, 0);
    ram.w32(player + 0x48, 0);
  }

  /** First object of a list header ({2, head}) or of an object's children. */
  private head(list: number): number {
    return this.ram.r32(list) === 2 ? this.ram.r32(list + 4) : this.ram.r32(list + 0x4c);
  }

  /** FUN_800189CC: moves an object from its current list (obj+0x44) to the front of `list`. */
  link(obj: number, list: number): void {
    const ram = this.ram;
    const parent = ram.r32(obj + 0x44);
    if (parent) {
      const first = this.head(parent);
      if (first === obj) {
        ram.w32(ram.r32(parent) === 2 ? parent + 4 : parent + 0x4c, ram.r32(obj + 0x48));
      } else {
        let o = first;
        while (o && ram.r32(o + 0x48) !== obj) o = ram.r32(o + 0x48);
        if (!o) return; // -0x18: not found, nothing moves
        ram.w32(o + 0x48, ram.r32(obj + 0x48));
      }
    }
    ram.w32(obj + 0x44, list);
    ram.w32(obj + 0x48, this.head(list));
    ram.w32(ram.r32(list) === 2 ? list + 4 : list + 0x4c, obj);
  }

  /** All live objects, list by list, parents before children (for the test and the developer page). */
  objects(): number[] {
    const out: number[] = [];
    const walk = (o: number) => {
      for (; o; o = this.ram.r32(o + 0x48)) {
        out.push(o);
        walk(this.ram.r32(o + 0x4c));
      }
    };
    for (let i = 0; i < 8; i++) walk(this.ram.r32(G.objectLists + 8 * i + 4));
    return out;
  }

  /** The EID of an object's GOOL entry (obj+0x0C). */
  entryOf(obj: number): number {
    const e = this.ram.r32(obj + 0x0c);
    return e ? this.ram.r32(e + 4) >>> 0 : 0;
  }

  // ---- C stack for handler locals ----
  private local(words: number): number {
    this.cstack -= words * 4;
    for (let i = 0; i < words; i++) this.ram.w32(this.cstack + 4 * i, 0);
    return this.cstack;
  }
  private release(words: number): void {
    this.cstack += words * 4;
  }
  /** A zeroed buffer of `words` words on the C stack, for code outside the runtime (release it in reverse order). */
  scratch(words: number): number {
    return this.local(words);
  }
  releaseScratch(words: number): void {
    this.release(words);
  }

  // ---- entries ----
  // An entry reference word holds an EID until it is first resolved, then a pointer to the entry's 8-byte NSD
  // record {location, EID}; the record's first word is the entry's address once its page is resident (bit 0 clear)
  // or a page reference (bit 0 set). Every entry of the level counts as resident here (the page streaming of
  // FUN_80013FD8 is not ported), so a record always holds its entry's address.
  private readonly records = new Map<number, number>();
  /** nsd_find_entry: the record of an EID of this level, or 0. */
  record(eid: number): number {
    let r = this.records.get(eid);
    if (r === undefined) {
      const entry = this.ram.entry(eid);
      r = entry ? this.ram.alloc(8) : 0;
      if (r) {
        this.ram.w32(r, entry);
        this.ram.w32(r + 4, eid);
      }
      this.records.set(eid, r);
    }
    return r;
  }
  /** entry_ref_resolve(word, 1, 0) 80014260: the entry's address; -10 for the null EID, 0 for EIDs not in the level. */
  resolve(wordAddress: number): number {
    const ram = this.ram;
    let w = ram.r32(wordAddress);
    if (w >>> 0 === NULL_EID) return -10;
    if (w & 1) {
      w = this.record(w >>> 0);
      ram.w32(wordAddress, w);
    }
    if (!w) return 0;
    const at = ram.r32(w);
    return at & 1 ? 0 : at;
  }
  /** FUN_800143C0(word, request) -> FUN_8001434C: whether the entry is resident (the record, or 1 when asked to load). */
  private resident(wordAddress: number, request: boolean): number {
    const ram = this.ram;
    let w = ram.r32(wordAddress);
    if (w & 1) {
      w = this.record(w >>> 0);
      ram.w32(wordAddress, w);
    }
    if (!w || ram.r32(w) & 1) return 0;
    // resident: without a request the record itself; with one, FUN_80014148 finds no page buffer holding the entry
    // (entries are not kept in pages here), which returns 1
    return request ? 1 : w;
  }

  // ---- spawning (gool_object_spawn 80019800, gool_object_init 80019988, entity_spawn 80019098) ----
  private takeFree(): number {
    return this.ram.r32(G.freeList) === 2 ? this.ram.r32(G.freeList + 4) : 0;
  }

  /** gool_object_spawn(parent, type, subtype, argc, argv, reclaim): the new object, or an error code (> -0xFF). */
  spawn(parent: number, type: number, subtype: number, argc: number, argv: number, reclaim: boolean): number {
    const ram = this.ram;
    let obj: number;
    if (type === 0 && subtype === 0) {
      obj = ram.r32(G.playerObject);
      ram.w32(G.player, obj);
    } else {
      // with no free object, a spawn that may reclaim kills the first object (lists 0-7, parents first) with
      // +0x100 & 0x20000 (Crash 3; gool_tree_find 80019844 with the test at 80019CC0, then FUN_80019E08 = kill with the event)
      for (;;) {
        obj = this.takeFree();
        if (obj || !reclaim) break;
        let victim = 0;
        for (let i = 0; i < 8 && !victim; i++) victim = this.treeFind(G.objectLists + 8 * i, (o) => (ram.r32(o + 0x100) & 0x20000) !== 0);
        if (!victim) break;
        this.kill(victim, true);
      }
      if (!obj) return -0x16;
    }
    this.link(obj, parent);
    ram.w32(obj + 4, 3);
    const r = this.init(obj, type, subtype, argc, argv);
    for (let i = 0; i < 8; i++) ram.w32(obj + 0x20 + 4 * i, 0);
    return r < -0xfe ? obj : r;
  }

  /**
   * gool_object_init (Crash 3 8001A5C8). `entity`: the object comes from a level entity, whose fields are set already;
   * its property 0x47 is the object's draw kind (+0x120).
   */
  init(obj: number, type: number, subtype: number, argc: number, argv: number, entity = false): number {
    const ram = this.ram;
    ram.w32(obj + 0x138, 0xffff);
    if (entity) ram.w32(obj + 0x120, this.propInt(ram.r32(obj + 0xf0), 0x47));
    else for (const f of [0xb8, 0xf0, 0xf8, 0x120]) ram.w32(obj + f, 0);
    ram.w32(obj + 0xf4, 0);
    ram.w32(obj, 1);
    for (let f = 0x84; f <= 0xa4; f += 4) ram.w32(obj + f, 0);
    for (const f of [0x104, 0xec, 0xd8, 0xa8, 0xb0, 0xac, 0x108, 0x118, 0x110, 0x128]) ram.w32(obj + f, 0);
    ram.w32(obj + 0x12c, -2);
    const parent = ram.r32(obj + 0x44);
    if (ram.r32(parent) === 1) {
      // a child starts with its parent's zone (+0x18) and position / rotation / scale (+0x60 .. +0x80)
      ram.w32(obj + 0x18, ram.r32(parent + 0x18));
      for (let f = 0x60; f <= 0x80; f += 4) ram.w32(obj + f, ram.r32(parent + f));
    } else {
      ram.w32(obj + 0x18, 0);
      ram.w32(obj + 0x6c, 0);
      ram.w32(obj + 0x70, 0);
      ram.w32(obj + 0x74, 0);
      ram.w32(obj + 0x78, 0x1000);
      ram.w32(obj + 0x7c, 0x1000);
      ram.w32(obj + 0x80, 0x1000);
    }
    if (type > 3 && (type < 6 || type === 0x1d)) ram.w32(obj + 0x18, 0);
    if (ram.r32(obj + 4) !== 3) return -0xe;
    const map = ram.r32(G.levelHeader) + 0x10 + type * 4;
    if (ram.r32(map) >>> 0 === NULL_EID || type >= 0x80) return -0xe;
    const entry = this.resolve(map);
    ram.w32(obj + 0x0c, entry);
    ram.w32(obj + 0x10, entry);
    if (!(entry < -0xfe)) return -0xe;
    ram.w32(obj + 0x40, obj);
    ram.w32(obj + 0x58, 0);
    ram.w32(obj + 0x50, 0);
    ram.w32(obj + 0x5c, 0);
    ram.w32(obj + 0xb4, (type << 16) | subtype);
    ram.w32(obj + 0xe8, 0);
    ram.w32(obj + 0xd0, 0);
    ram.w32(obj + 0x54, ram.r32(G.playerObject));
    const header = ram.r32(entry + 0x10);
    const state = ram.s16(ram.r32(entry + 0x1c) + (ram.r32(header + 0x10) + subtype) * 2);
    if (state === 0xff) return -0x1b;
    return this.changeState(obj, state, argc, argv) < -0xfe ? OK : -0xe;
  }

  /**
   * entity_spawn(zone, n) (Crash 3 80019CE4): spawns entity n of a zone entry (a RAM address from `zone()`): the player's
   * entity goes to g_playerObject, others to a free object in list 3. Returns the object or an error code.
   */
  spawnEntity(zone: number, n: number): number {
    const ram = this.ram;
    const z0 = ram.r32(zone + 0x10);
    const item = ram.r32(zone + 0x10 + 4 * (n + ram.r32(z0 + 0x184) + ram.r32(z0 + 0x188)));
    const type = this.propInt(item, 0xa9);
    const id = () => this.propInt(item, 0x9f);
    const isPlayer = () => type === 0 || (id() > 0 && id() < 5);
    if (isPlayer() && ram.r32(G.player)) return -0xe;
    // boxes (type 0x22) stack: a box whose first path point is less than 0x28 from the last box's, 400 higher, sits on it
    // (8006CDF0 the last box object, 8006CDF4 the height the stack is short of, 8006CDF8 the last box's entity)
    let below = 0;
    if (type === 0x22) {
      const last = ram.r32(BOX.lastEntity);
      let stacked = false;
      if (last) {
        const a = this.propFind(item, 0x4b, 0, 0), b = this.propFind(last, 0x4b, 0, 0);
        stacked = Math.abs(ram.s16(a) - ram.s16(b)) < 0x28 && Math.abs(ram.s16(a + 4) - ram.s16(b + 4)) < 0x28 &&
          Math.abs(ram.s16(a + 2) - (ram.s16(b + 2) + 400)) < 0x28;
      }
      if (!stacked) {
        ram.w32(BOX.missing, 0x19000);
        ram.w32(BOX.lastObject, 0);
      }
      below = ram.r32(BOX.lastObject);
      ram.w32(BOX.lastEntity, item);
    }
    const flags = G.entityFlags + 4 * id();
    if (ram.r32(flags) & 3) {
      if (type === 0x22) ram.w32(BOX.missing, ram.r32(BOX.missing) + 0x19000); // a box left out of the stack
      return -0xe;
    }
    // new in Crash 3: an entity with bit 0 of property 0x342 never comes; it is marked as done
    if (this.propInt(item, 0x342) & 1) {
      ram.w32(flags, ram.r32(flags) | 2);
      return -0xe;
    }
    let obj: number, list: number;
    if (isPlayer()) {
      obj = ram.r32(G.playerObject);
      ram.w32(G.player, obj);
      list = 6;
    } else {
      list = 3;
      // as gool_object_spawn: with no free object, kill the first one with +0x100 & 0x20000 and try again
      for (;;) {
        obj = this.takeFree();
        if (obj) break;
        let victim = 0;
        for (let i = 0; i < 8 && !victim; i++) victim = this.treeFind(G.objectLists + 8 * i, (o) => (ram.r32(o + 0x100) & 0x20000) !== 0);
        if (!victim) return -0x16;
        this.kill(victim, true);
      }
    }
    this.link(obj, G.objectLists + 8 * list);
    ram.w32(obj + 4, 3);
    // set before the object's first code runs (Crash 2 set them after it)
    ram.w32(obj + 0xb8, id() << 8);
    for (let i = 0; i < 8; i++) ram.w32(obj + 0x20 + 4 * i, 0);
    ram.w32(obj + 0xf0, item);
    ram.w32(obj + 0xf8, this.propCount(item, 0x4b) << 8);
    const args = this.local(1);
    const argv = this.propFind(item, 0xa4, 0, 0, args);
    if (!argv) ram.w32(args, 0);
    const r = this.guard(obj, () => this.init(obj, type, this.propInt(item, 0xaa), ram.r32(args), argv, true));
    this.release(1);
    if (r === DONE && ram.r32(obj) === 0) return -0xe;
    if (r > -0xff) {
      this.link(obj, G.freeList);
      return r;
    }
    ram.w32(flags, ram.r32(flags) | 1);
    ram.w32(obj + 0x18, zone);
    this.pathEval(obj, 0, obj + 0x60);
    if (obj === ram.r32(G.player)) {
      // the spawn record's position (Crash 3 entity_spawn 80019CE4: level header +0x2E8)
      const s = ram.r32(G.levelHeader) + SPAWNS + ram.r32(G.spawnIndex) * SPAWN_SIZE;
      ram.w32(obj + 0x60, ram.r32(s + 0xc));
      ram.w32(obj + 0x64, ram.r32(s + 0x10));
      ram.w32(obj + 0x68, ram.r32(s + 0x14));
      // at a level start (no level change pending) the start is checkpoint record 0 (8001970C)
      if (ram.r32(G.nextLevelId) === -1) {
        ram.w32(CK.override, -1);
        this.checkpointSave(obj, CK.records, 1, 0);
      }
    }
    const header = ram.r32(ram.r32(obj + 0x0c) + 0x10);
    if (ram.r32(header + 4) === 0x300) this.link(obj, G.objectLists + 8 * 4);
    if (ram.u16(obj + 0xb6) === 0x22) {
      // a box links to the one under it (+0x84 down, +0x88 up) and drops by the height of boxes missing from the
      // stack below it, unless its second spawn argument has 0x80000
      if (!argv || !(ram.r32(argv + 4) & 0x80000)) {
        ram.w32(obj + 0x84, below);
        ram.w32(obj + 0x88, 0);
        if (below) ram.w32(below + 0x88, obj);
        ram.w32(obj + 0x64, ram.r32(obj + 0x64) + 0x19000 - ram.r32(BOX.missing));
      }
      ram.w32(BOX.lastObject, obj);
    }
    return obj;
  }

  /** A zone entry in RAM, with each entity's property list pointing back at it (+4, read by entity_path_eval). */
  zone(eid: number): number {
    const ram = this.ram;
    const z = ram.entry(eid);
    if (!z) return 0;
    const z0 = ram.r32(z + 0x10);
    const first = ram.r32(z0 + 0x184) + ram.r32(z0 + 0x188);
    // not traced to the game's loader yet: the raw lists hold 0 at +4, and the game reads the zone from there
    for (let i = first; i < ram.r32(z + 0x0c); i++) ram.w32(ram.r32(z + 0x10 + 4 * i) + 4, z);
    return z;
  }

  /**
   * Crash 3's ldat_level_start (80021084): the spawn record the level starts from (g_spawnIndex, Crash 3 80069104),
   * written there and returned with the camera progress to start at.
   * - In the warp room (level 2): record 2 while g[90] has 1; else the level Crash came from, g[89] or, when that is
   *   99, g[20], shifted down 8 (99, a new game, stays 99), looked up in the byte pairs {level, record} at Crash 3
   *   8005C5E8, which a negative level ends; not in it, record 1.
   * - Elsewhere the index stays as set (scripts set it, g[131], before a level switch).
   * - An index past the last record is 0.
   * - g_entityFlags (Crash 3 8006B688, 0xC00 bytes) cleared and the level's saved records marked (entity_flags_mark_level).
   * - With 8005F1F4 = 1 (cleared), the record takes checkpoint record 0's zone and path (80060958 +0x24 / +0x28) and
   *   the camera its progress (+0x2C).
   */
  levelStart(): { index: number; progress: number } {
    const ram = this.ram;
    const header = ram.r32(G.levelHeader);
    let index = ram.r32(G.spawnIndex);
    if (ram.r32(header + 8) === 2) {
      index = 2;
      if (!(ram.r32(0x80069060 | 0) & 1)) {
        let level = ram.r32(0x8006905c | 0);
        if (level === 99) level = ram.r32(0x80068f48 | 0);
        if (level !== 99) level >>= 8;
        index = 1;
        const s8 = (a: number) => (ram.u8at(a) << 24) >> 24;
        for (let a = 0x8005c5e8 | 0; s8(a) >= 0; a += 2) {
          if (s8(a) !== level) continue;
          index = s8(a + 1);
          break;
        }
      }
    }
    if (ram.r32(header) <= index) index = 0;
    ram.w32(G.spawnIndex, index);
    // g_entityFlags cleared, the level's saved entity records marked (entity_flags_mark_level 8001F858); then
    // FUN_8001798C resets the camera's globals (H 0x120, its matrices), which the game camera here keeps itself
    for (let i = 0; i < CK.flagCount; i++) ram.w32(G.entityFlags + 4 * i, 0);
    this.markLevel(ram.r32(header + 8));
    let progress = 0;
    if (ram.r32(0x80060928 | 0) === 1) {
      const record = header + SPAWNS + index * SPAWN_SIZE;
      ram.w32(record, ram.r32(0x80065dfc | 0));
      ram.w32(0x80060928 | 0, 0);
      ram.w32(record + 4, ram.r32(0x80065e00 | 0));
      progress = ram.r32(0x80065e04 | 0);
    }
    return { index, progress };
  }

  /**
   * Crash 3's game_globals_init (8002FBD0), once when main_loop starts: the game's lasting globals, g_gameMode 0, then
   * a new game. Two values of Crash 2's kept apart (addr.ts) are set here too, as its program file has them.
   */
  private gameGlobalsInit(): void {
    const ram = this.ram;
    ram.w32(0x80068f48 | 0, 99);
    ram.w32(0x80068f40 | 0, 7);
    ram.w32(0x80068f44 | 0, -1);
    ram.w32(0x80069074 | 0, 0x2a);
    ram.w32(0x800691f4 | 0, -1);
    for (const a of [0x80069008, 0x800690ac, 0x80069078, 0x80069170, 0x800691ec, 0x80069154]) ram.w32(a | 0, 0);
    for (let i = 0; i < 0x2d0; i += 4) ram.w32((0x8006b0e8 + i) | 0, 0);
    ram.w32(0x80068f3c | 0, 0); // g_gameMode
    ram.w32(crash2(0x8005f210), 10); // the wave phases' step and size
    ram.w32(crash2(0x8005f214), 0x7f);
    this.newGame();
  }

  /** Crash 3's game_options_reset (8002FC50): volumes, screen and stick settings. */
  private optionsReset(): void {
    const ram = this.ram;
    ram.w32(0x80068f80 | 0, 0x100);
    ram.w32(0x80068f84 | 0, 0xc0);
    ram.w32(0x80068f74 | 0, 0x400);
    ram.w32(0x80069158 | 0, 0x80);
    ram.w32(0x8006915c | 0, 0x80);
    for (const a of [0x80068f78, 0x80068f7c, 0x80068f4c, 0x80069160, 0x80069164]) ram.w32(a | 0, 0);
    ram.w32(0x80069168 | 0, 0xff);
    ram.w32(0x8006916c | 0, 0xff);
  }

  /** Crash 3's game_new (8002FCA0)(1): the options, the progress globals, the deaths and saved entity records cleared. */
  newGame(): void {
    const ram = this.ram;
    this.optionsReset();
    for (const a of [0x80069104, 0x800690a8, 0x80068f0c, 0x80068f88, 0x800690c8, 0x80068f5c, 0x80068f60, 0x80068f64,
      0x80068f68, 0x80068fb0, 0x80068fb4, 0x8006912c, 0x80069130, 0x800691b4, 0x800691b8, 0x800691bc, 0x800691c0,
      0x80069150, 0x80069178, 0x80068fd8, 0x80068fdc, 0x80068fb8, 0x80068fbc, 0x800691c4, 0x800691c8, 0x800691cc,
      0x800691d0, 0x80069060, 0x80068f20, 0x80068ff4, 0x80068ff8, 0x80069010, 0x80069014, 0x80069140, 0x800690dc,
      0x800690e0, 0x800690e4, 0x80068f54]) ram.w32(a | 0, 0);
    ram.w32(0x80068f48 | 0, 99);
    ram.w32(0x8006905c | 0, 99);
    ram.w32(0x8006900c | 0, -1);
    ram.w32(0x8006913c | 0, -1);
    ram.w32(0x80068f58 | 0, ram.r32(0x80068f74 | 0));
    for (let i = 0; i < 0x200; i += 4) {
      ram.w32((0x8006c2d8 + i) | 0, 0);
      ram.w32((0x8006aee8 + i) | 0, 0);
    }
  }

  /**
   * main_loop's level switch (80011800), checked at the start of each frame: the level asked for, or null.
   * - g_nextLevelId (8005F3F0) ≠ −1 asks for that level; −2 reloads the last checkpoint's level (record 0 +0x30,
   *   80060988).
   * - With none asked, outside the warp room (level 2), g_gameMode 0x200 / 0x300 / 0x400 prints "dead" and asks for
   *   level 0x3B with g_spawnIndex 0.
   */
  levelRequest(): { level: number; reload: boolean } | null {
    const ram = this.ram;
    let next = ram.r32(G.nextLevelId);
    if (next === -1) {
      const mode = ram.r32(0x80068f3c | 0);
      if (ram.r32(ram.r32(G.levelHeader) + 8) !== 2 && (mode === 0x200 || mode === 0x300 || mode === 0x400)) {
        next = 0x3b;
        ram.w32(G.nextLevelId, next);
        ram.w32(G.spawnIndex, 0);
      }
    }
    if (next === -1) return null;
    const reload = next === -2;
    return { level: reload ? ram.r32(CK.records + 0x30) : next, reload };
  }

  /**
   * The level switch's steps before nsf_close (80011A6C): event 0x2900 to every object, 8005F1F4 = reload (so
   * zdat_level_start takes the checkpoint's zone), 800675AC = 2, g_paused and 8005F3B8 0, and g[10] (8006CB98) =
   * g_gameMode when the next level is 2, 0x3B or 0x3C. Returns the memory the next level keeps.
   */
  leaveLevel(level: number, reload: boolean): LevelCarry {
    const ram = this.ram;
    this.broadcast(0, 0x2900, 0, 0, 0);
    ram.w32(0x80060928 | 0, reload ? 1 : 0);
    ram.w32(0x80061054 | 0, 2);
    ram.w32(G.paused, 0);
    ram.w32(0x80060a94 | 0, 0);
    // Crash 3: 0x3A too, and the restores counter kept in 800691DC; 800691F4 = -1 unless it is 0x3A
    if (level === 2 || (level - 0x3a) >>> 0 < 3) {
      ram.w32(0x80068f20 | 0, ram.r32(0x80068f3c | 0));
      ram.w32(0x800691dc | 0, ram.r32(CK.restores));
    }
    if (level !== 0x3a) ram.w32(0x800691f4 | 0, -1);
    // nsf_close's 80016544 (Crash 3): the card manager of levels 2 and 3C goes (8007170C), keeping the new-card flag
    if (ram.r32(G.levelId) === 2 || ram.r32(G.levelId) === 0x3c) this.card.free();
    // and the VIDO type's slot 4 (FUN_80027B9C): the streams go (the engine puts back the texture pages they drew in)
    this.streams.free();
    return { memory: ram.bytes(KEEP_START, KEEP_END - KEEP_START).slice(), reload, clock: this.clock };
  }

  /** FUN_80019BBC(obj, event): removes an object and its children (sending event 0x1A00 first when asked). */
  kill(obj: number, event: boolean): void {
    const ram = this.ram;
    if (!obj || obj === ram.r32(G.player)) return;
    if (event) this.sendEvent(0, obj, 0x1a00, 0, 0);
    for (let c = ram.r32(obj + 0x4c); c; ) {
      const next = ram.r32(c + 0x48);
      this.kill(c, event);
      c = next;
    }
    this.sound.release(obj); // FUN_800334D0
    const flags = G.entityFlags + 4 * (ram.r32(obj + 0xb8) >> 8);
    ram.w32(flags, ram.r32(flags) & ~1);
    ram.w32(obj, 0);
    this.link(obj, G.freeList);
  }

  // ---- entity property lists (entity_property_find 80031AE8, mode 2: row and index) ----
  /** Address of element `index` of row `row` of property `id`, or 0; `countOut` gets the row's element count. */
  propFind(list: number, id: number, row: number, index: number, countOut = 0): number {
    const ram = this.ram;
    for (; list; list = ram.r32(list + 8)) {
      let hi = ram.s16(list + 0x0c) - 1, lo = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const h = list + 0x10 + mid * 8;
        const key = ram.s16(h);
        if (key === id) {
          const rows = ram.u16(h + 6);
          const kind = ram.u8at(h + 4);
          let data = list + 0x0c + ram.u16(h + 2);
          let counts = 0, count = 0;
          if (kind & 0x40) {
            counts = data;
            data += 2 * rows;
          } else {
            count = ram.u16(data);
            data += 2;
          }
          if (kind & 0x20) data += 2 * rows; // keys
          data = (data + 3) & ~3;
          if (row >= rows) return 0;
          if (counts) count = ram.u16(counts + 2 * row);
          if (count <= index) return 0;
          if (countOut) ram.w32(countOut, count);
          let skip = index;
          if (row > 0) {
            if (!counts) skip += count * row;
            else for (let r = 0; r < row; r++) skip += ram.u16(counts + 2 * r);
          }
          return data + skip * ram.u8at(h + 5);
        }
        if (key < id) lo = mid + 1;
        else hi = mid - 1;
      }
    }
    return 0;
  }
  /** entity_property_get_int 800321D4 (mode 2, row 0, index 0, default 0). */
  propInt(list: number, id: number, none = 0): number {
    const ram = this.ram;
    const a = this.propFind(list, id, 0, 0);
    if (!a) return none;
    const h = this.propHeader(list, id);
    switch (ram.u8at(h + 4) & 0x1f) {
      case 1: return ram.u8at(a);
      case 2: return ram.u16(a);
      case 0x11: return (ram.u8at(a) << 24) >> 24;
      case 0x12: return ram.s16(a);
      default: return ram.r32(a);
    }
  }
  private propHeader(list: number, id: number): number {
    const ram = this.ram;
    for (; list; list = ram.r32(list + 8))
      for (let i = 0; i < ram.s16(list + 0x0c); i++) if (ram.s16(list + 0x10 + i * 8) === id) return list + 0x10 + i * 8;
    return 0;
  }
  /** entity_property_count 800322C0: elements in row 0. */
  propCount(list: number, id: number): number {
    const out = this.local(1);
    const n = this.propFind(list, id, 0, 0, out) ? this.ram.r32(out) : 0;
    this.release(1);
    return n;
  }

  // ---- maths (from the executable) ----
  private div(a: number, b: number): number {
    if (b === 0) return a >= 0 ? -1 : 1;
    if (a === -0x80000000 && b === -1) return a;
    return (a / b) | 0;
  }
  private rem(a: number, b: number): number {
    if (b === 0) return a;
    if (a === -0x80000000 && b === -1) return 0;
    return a % b | 0;
  }
  /** 8003A9B8 / FUN_8003D2EC: sine of a 12-bit angle (0x1000 = 1.0). */
  sin(a: number): number {
    const t = G.sinTable, ram = this.ram;
    a &= 0xfff;
    if (a < 0x400) return ram.s16(t + 2 * a);
    if (a < 0x800) return ram.s16(t + 2 * (0x800 - a));
    if (a < 0xc00) return -ram.s16(t + 2 * (a - 0x800));
    return -ram.s16(t + 2 * (0x1000 - a));
  }
  /** FUN_8003D360: cosine. */
  cos(a: number): number {
    const t = G.sinTable, ram = this.ram;
    a &= 0xfff;
    if (a < 0x400) return ram.s16(t + 2 * (0x400 - a));
    if (a < 0x800) return -ram.s16(t + 2 * (a - 0x400));
    if (a < 0xc00) return -ram.s16(t + 2 * (0xc00 - a));
    return ram.s16(t + 2 * (a - 0xc00));
  }
  /** atan2 8004F078 (arguments in the game's order). */
  atan2(y: number, x: number): number {
    const negX = x < 0, negY = y < 0;
    if (negX) x = -x | 0;
    if (negY) y = -y | 0;
    if (x === 0 && y === 0) return 0;
    let r: number;
    if (y < x) {
      const i = (y & 0x7fe00000) === 0 ? this.div(y << 10, x) : this.div(y, x >> 10);
      r = this.ram.s16(G.atanTable + 2 * i);
    } else {
      const i = (x & 0x7fe00000) === 0 ? this.div(x << 10, y) : this.div(x, y >> 10);
      r = 0x400 - this.ram.s16(G.atanTable + 2 * i);
    }
    if (negX) r = 0x800 - r;
    if (negY) r = -r;
    return r;
  }
  /** FUN_80041A78: integer square root. */
  sqrt(v: number): number {
    let root = 0;
    if (v !== 0) {
      let rem = 0;
      for (let i = 0; i < 16; i++) {
        rem = (rem | (v >>> 30)) >>> 0;
        const t = (rem - (root * 4 + 1)) | 0;
        root *= 2;
        v = (v << 2) >>> 0;
        if (t >= 0) {
          root += 1;
          rem = t >>> 0;
        }
        rem = (rem << 2) >>> 0;
      }
    }
    return root;
  }
  /** FUN_80030FEC: approximate 3D distance between two vectors in RAM. */
  private distance(p: number, q: number): number {
    const ram = this.ram;
    const d = (o: number) => Math.abs(ram.r32(p + o) - ram.r32(q + o)) | 0;
    let x = d(0), y = d(4), z = d(8);
    const q4 = (v: number) => (v < 0 ? v + 3 : v) >> 2;
    if (x >= y && x >= z) return x + q4(y + z);
    if (y >= x && y >= z) return y + q4(x + z);
    return z + q4(y + x);
  }
  /** FUN_80031264: heading (12 bits) from p to q in the xz plane. */
  private heading(p: number, q: number): number {
    const ram = this.ram;
    return this.atan2(ram.r32(q) - ram.r32(p), ram.r32(q + 8) - ram.r32(p + 8)) & 0xfff;
  }
  /** FUN_80031208: xz distance. */
  private distanceXZ(p: number, q: number): number {
    const ram = this.ram;
    const x = (ram.r32(p) - ram.r32(q)) >> 8, z = (ram.r32(p + 8) - ram.r32(q + 8)) >> 8;
    return this.sqrt((x * x + z * z) >>> 0) << 8;
  }

  // ---- entity paths (entity_path_eval, Crash 3 80020670) ----
  /** Position along the entity's path at `progress` (x.8 point index) into `out`; returns the point count. */
  pathEval(obj: number, progress: number, out: number): number {
    const ram = this.ram;
    const list = ram.r32(obj + 0xf0);
    if (!obj || !list) return -0xe;
    const zone = ram.r32(list + 4);
    let origin = 0, shift = 0;
    if (ram.r32(zone + 8) === 7) {
      origin = ram.r32(zone + 0x14);
      shift = this.propInt(list, 0x30e, 2) & 0x1f; // the entity's own scale, new in Crash 3 (Crash 2: always 2)
    } else this.count("entity_path_eval: path outside a zone");
    const n = this.propCount(list, 0x4b);
    const point = (p: number, i: number) => ((ram.s16(p + 2 * i) << shift) + ram.r32(origin + 4 * (i % 3))) * 0x100;
    for (;;) {
      const whole = progress >> 8;
      let index = progress < 0 ? -progress >> 8 : whole;
      let t = progress & 0xff;
      if (index === n - 1 && index !== 0) {
        t += 0x100;
        index = n - 2;
      }
      const p = this.propFind(list, 0x4b, 0, 0) + index * 6;
      ram.w32(out, point(p, 0));
      ram.w32(out + 4, point(p, 1));
      ram.w32(out + 8, point(p, 2));
      if (n === 1) return 1;
      const nx = point(p + 6, 0), ny = point(p + 6, 1), nz = point(p + 6, 2);
      const x0 = ram.r32(out), z0 = ram.r32(out + 8);
      const dx = nx - x0, dy = ny - ram.r32(out + 4), dz = nz - z0;
      if (ram.r32(obj + 0xac) & 0x8000) {
        // follow the path by the object's position: project it onto this segment (800208FC on). New in Crash 3: a segment
        // starting further away (in x or z) than twice +0x134 is passed over, but for the last point
        const reach = ram.r32(obj + 0x134) << 1;
        if (whole < n - 1 && (Math.abs(ram.r32(obj + 0x60) - x0) > reach || Math.abs(ram.r32(obj + 0x68) - z0) > reach)) {
          progress = (index + 1) * 0x100;
          continue;
        }
        const len = this.sqrt((Math.imul(dx >> 8, dx >> 8) + Math.imul(dz >> 8, dz >> 8)) >>> 0);
        if (len === 0) {
          ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x200);
          const base = progress & ~0xff;
          ram.w32(obj + 0xd4, t < 0xff ? base + t : base + 0xff);
          ram.w32(obj + 0xa0, 0);
        } else {
          const ox = ram.r32(obj + 0x60), oz = ram.r32(obj + 0x68);
          const dot = (Math.imul((ox - x0) >> 4, dx >> 4) + Math.imul((oz - z0) >> 4, dz >> 4)) | 0;
          const along = Math.trunc(dot / len);
          t = Math.trunc(along / len);
          if (t >= 0x100 && whole < n - 1) {
            progress = (index + 1) * 0x100;
            continue;
          }
          const px = (Math.trunc(Math.imul(along >> 4, dx >> 4) / len) + x0) | 0;
          const pz = (Math.trunc(Math.imul(along >> 4, dz >> 4) / len) + z0) | 0;
          const ax = Math.abs(px - ox) | 0, az = Math.abs(pz - oz) | 0;
          ram.w32(obj + 0xa0, az < ax ? ax + Math.trunc(az / 2) : az + Math.trunc(ax / 2));
          if (ram.r32(obj + 0x134) < ram.r32(obj + 0xa0) || (t < 0 && index === 0) || t > 0xff) {
            ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x200);
          }
          // which side of the path the object is on
          const side = (Math.imul(dz, ox >> 8) - Math.imul(dx, oz >> 8) - Math.imul(nz, x0 >> 8) + Math.imul(nx, z0 >> 8)) | 0;
          if (side < 0) ram.w32(obj + 0xa0, -ram.r32(obj + 0xa0));
          const base = progress & ~0xff;
          if (t < 0xff) {
            ram.w32(obj + 0xd4, base);
            if (t >= 0) ram.w32(obj + 0xd4, base + t);
          } else ram.w32(obj + 0xd4, base + 0xff);
        }
      }
      this.pathFlags(obj, n, whole, dx, dy, dz);
      ram.w32(out, ram.r32(out) + (Math.imul(dx, t) >> 8));
      ram.w32(out + 4, ram.r32(out + 4) + (Math.imul(dy, t) >> 8));
      ram.w32(out + 8, ram.r32(out + 8) + (Math.imul(dz, t) >> 8));
      return n;
    }
  }
  /** The end of entity_path_eval (8001F5C4): end-of-path flags and the heading / pitch along the path. */
  private pathFlags(obj: number, n: number, whole: number, dx: number, dy: number, dz: number): void {
    const ram = this.ram;
    const old = ram.r32(obj + 0xa8);
    let f = ram.r32(obj + 0xf4) < 0 || n - 1 <= whole ? old | 4 : old & ~4;
    ram.w32(obj + 0xa8, f);
    f = ram.r32(obj + 0xa8);
    let g: number;
    if ((f & 4) === (old & 4) || ((g = f | 0x10), f & 0x10)) g = ram.r32(obj + 0xa8) & ~0x10;
    ram.w32(obj + 0xa8, g);
    const mode = ram.r32(obj + 0xac);
    const horiz = () => {
      const ax = Math.abs(dx), az = Math.abs(dz);
      return az < ax ? ax + ((az / 2) | 0) : az + ((ax / 2) | 0);
    };
    if (!(mode & 4)) {
      if (mode & 0x800) {
        ram.w32(obj + 0x98, this.atan2(dy, horiz()));
        ram.w32(obj + 0x74, this.atan2(-dx, -dz));
      }
    } else {
      const back = mode & 2 && ram.r32(obj + 0xa8) & 4;
      ram.w32(obj + 0x94, back ? this.atan2(-dx, -dz) : this.atan2(dx, dz));
      if (ram.r32(obj + 0xac) & 0x800) {
        ram.w32(obj + 0x74, this.atan2(dx, dz));
        ram.w32(obj + 0x98, -this.atan2(dy, horiz()));
      }
    }
  }

  // ---- frames, states, events ----
  /** FUN_8001C620: pushes a frame {tag, pc, packed sp/fp} and makes it current. */
  framePush(obj: number, argc: number, tag: number): number {
    const ram = this.ram;
    const sp = ram.r32(obj + 0xbc), fp = ram.r32(obj + 0xc4);
    ram.w32(obj + 0xc4, sp);
    ram.w32(sp, tag);
    ram.w32(sp + 4, ram.r32(obj + 0xc0));
    ram.w32(sp + 8, (sp - argc * 4 - 0x40 - obj) | ((fp - 0x40 - obj) << 16));
    ram.w32(obj + 0xbc, sp + 12);
    return OK;
  }
  /** FUN_8001C688: pops the current frame; with `flags` (an address) its low half gets the saved flags. */
  framePop(obj: number, flags: number): number {
    const ram = this.ram;
    const fp = ram.r32(obj + 0xc4);
    ram.w32(obj + 0xbc, fp + 8);
    const packed = ram.r32(fp + 8);
    if (!(packed >>> 16)) return DONE;
    ram.w32(obj + 0xc0, ram.r32(fp + 4));
    const saved = ram.r32(fp);
    if (flags) ram.w32(flags, (ram.r32(flags) & 0xffff0000) | (saved & 0xffff));
    ram.w32(obj + 0xbc, obj + 0x40 + (packed & 0xffff));
    ram.w32(obj + 0xc4, obj + 0x40 + (packed >>> 16));
    return OK;
  }
  private push(obj: number, v: number): void {
    const sp = this.ram.r32(obj + 0xbc);
    this.ram.w32(sp, v);
    this.ram.w32(obj + 0xbc, sp + 4);
  }

  /** gool_object_change_state 8001C340. */
  changeState(obj: number, state: number, argc: number, argv: number): number {
    // the game has no limit: two states that keep choosing each other would run its stack over
    if (this.stateDepth >= 64) this.fault(`states that change into each other without end (${state})`);
    this.stateDepth++;
    try {
      return this.enterState(obj, state, argc, argv);
    } finally {
      this.stateDepth--;
    }
  }
  private stateDepth = 0;
  private enterState(obj: number, state: number, argc: number, argv: number): number {
    const ram = this.ram;
    const pending = ram.r32(obj + 0xd0);
    if (state === 0xff) return -0xe;
    ram.w32(obj + 0x1c, state);
    const type = ram.r32(obj + 0x0c);
    const desc = ram.r32(type + 0x20) + state * 16;
    ram.w32(obj + 0xb0, ram.r32(desc + 4));
    const code = this.resolve(ram.r32(ram.r32(obj + 0x10) + 0x18) + ram.u16(desc + 8) * 4);
    ram.w32(obj + 0x14, code);
    const block = (v: number, own: number) => (v === 0x3fff ? 0 : ram.r32((v & 0x4000 ? own : type) + 0x14) + (v & 0x3fff) * 4);
    ram.w32(obj + 0xc0, block(ram.u16(desc + 0xe), code));
    ram.w32(obj + 0xcc, block(ram.u16(desc + 0xa), ram.r32(obj + 0x14)));
    ram.w32(obj + 0xc8, block(ram.u16(desc + 0xc), ram.r32(obj + 0x14)));
    ram.w32(obj + 0xd0, 0);
    ram.w32(obj + 0xc4, obj + 0x40);
    ram.w32(obj + 0xbc, obj + ram.r32(ram.r32(type + 0x10) + 0xc) * 4 + 0x40);
    ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x20020);
    ram.w32(obj + 0x100, ram.r32(desc));
    for (let i = 0; i < argc; i++) this.push(obj, ram.r32(argv + 4 * i));
    this.framePush(obj, argc, 0xffff);
    if (pending === 0) this.push(obj, 0);
    else {
      this.framePush(obj, 0, 0xffff);
      ram.w32(obj + 0xc0, pending);
      const r = this.interpret(obj, 0x13, 0);
      if (stops(r)) return r;
    }
    ram.w32(obj + 0xe0, ram.r32(G.frameCount));
    if (ram.r32(obj + 0xc8)) {
      if (obj !== ram.r32(G.currentObject)) return OK;
      this.framePush(obj, 0, 0xffff);
      ram.w32(obj + 0xc0, ram.r32(obj + 0xc8));
      const r = this.interpret(obj, 3, 0);
      if (stops(r)) return r;
    }
    return OK;
  }

  /** gool_send_event(sender, target, event, argc, argv) 8001CC10. */
  sendEvent(sender: number, target: number, event: number, argc: number, argv: number): number {
    const ram = this.ram;
    // Crash 3 (8001DB38): nothing for an object that is gone, nor for an event its type has no slot for
    if (!target || ram.r32(target) === 0 || event >> 8 >= ram.r32(ram.r32(ram.r32(target + 0x0c) + 0x10) + 0x10)) {
      if (sender) ram.w32(sender + 0xd4, 0);
      return OK;
    }
    if (sender) ram.w32(sender + 0xd4, 1);
    ram.w32(target + 0x5c, sender);
    let r = -0x1a;
    let state = 0;
    if (ram.r32(target + 0xcc)) {
      this.push(target, event);
      this.push(target, argv);
      this.framePush(target, 2, 0xffff);
      ram.w32(target + 0xc0, ram.r32(target + 0xcc));
      const out = this.local(19); // the handler's result: [0] state, [1] accepted, [2] argc, [3..] args
      r = this.interpret(target, 8, out);
      const result = ram.r32(out), accepted = ram.r32(out + 4);
      this.release(19);
      if (r !== -0x1a) {
        if (stops(r)) return r;
        state = result;
      }
      if (sender) ram.w32(sender + 0xd4, accepted);
    }
    if (stops(r)) {
      const type = ram.r32(target + 0x0c);
      state = ram.u16(ram.r32(type + 0x1c) + (event >> 8) * 2);
      if (sender) ram.w32(sender + 0xd4, state !== 0xff ? 1 : 0);
      if (state & 0x8000) {
        ram.w32(target + 0x11c, event);
        for (let i = 0; i < argc; i++) this.push(target, ram.r32(argv + 4 * i));
        this.framePush(target, argc, 0xffff);
        ram.w32(target + 0xc0, ram.r32(ram.r32(target + 0x0c) + 0x14) + (state & 0x3fff) * 4);
        return this.interpret(target, 3, 0);
      }
    }
    if (state === 0xff) return OK;
    let mask = ram.r32(target + 0xb0);
    if (event === 0x1800 || event === 0x2600 || event === 0x1900 || event === 0x2500) mask &= ~2;
    const flags = ram.r32(ram.r32(ram.r32(target + 0x0c) + 0x20) + state * 16);
    let hit = mask & flags;
    const effect = ram.r32(target + 0x108);
    if (target === ram.r32(G.player) && ((effect - 3) >>> 0 < 2 || effect === 2)) hit = (mask | 0x402) & flags;
    if (hit === 0) {
      ram.w32(target + 0x11c, event);
      if (event === 0x1800 || event === 0x1900) ram.w32(target + 0xa8, ram.r32(target + 0xa8) | 0x10000);
      this.changeState(target, state, argc, argv);
      return OK;
    }
    if (sender) ram.w32(sender + 0xd4, 0);
    return OK;
  }

  /**
   * gool_event_step (Crash 3 8001DDF4), the per-object step of gool_broadcast_event 8001E34C and gool_send_event_ex
   * 8001E3BC: `rec` = [sender, event, argc, kind, sent, taken, argv]. Kinds 1-6 test collision between the objects first.
   */
  private eventStep(obj: number, rec: number): void {
    const ram = this.ram;
    const kind = ram.r32(rec + 12);
    const sender = ram.r32(rec);
    const solids = this.solids;
    const category = () => solids.category(obj);
    // the selectors register the boxes for the test (part 0 of a model, else around the position; FUN_8002C324) and
    // take them off the solid list again (FUN_8002CA1C). The box at +8 is used, also for turned (kind 1) boxes.
    switch (kind) {
      case 3: // enemies and category 0x400 only, then as 2
      case 2: {
        // the object's position inside the sender's box
        if (kind === 3 && category() !== 0x300 && category() !== 0x400) return;
        const e = solids.register(sender, -2);
        if (!e) return;
        const hit = pointInBox([0x60, 0x64, 0x68].map((o) => ram.r32(obj + o)), solids.box8(e));
        solids.pop();
        if (!hit) return;
        break;
      }
      case 4: // enemies and category 0x400 only, then as 1
      case 1: {
        // the object's box overlaps the sender's
        if (kind === 4 && category() !== 0x300 && category() !== 0x400) return;
        if (obj === sender) return;
        if (kind === 1) {
          // only solid objects; the one the sender stands on or touches gets the event without a test
          if (!(ram.r32(obj + 0xac) & 0x10)) return;
          if (ram.r32(sender + 0x58) === obj) break;
        }
        const a = solids.register(obj, -2);
        if (!a) return;
        const b = solids.register(sender, -2);
        const hit = b !== 0 && boxesOverlap(solids.box8(a), solids.box8(b));
        if (b) solids.pop();
        solids.pop();
        if (!hit) return;
        break;
      }
      case 5: {
        // enemies and category 0x400 whose box overlaps the box of half-sizes +0x90..+0x98 around the sender; from
        // the fourth object reached on, only every fifth one is sent the event
        if (category() !== 0x300 && category() !== 0x400) return;
        const a = solids.register(obj, -2);
        if (!a) return;
        const r = (o: number) => ram.r32(sender + o);
        const box = [r(0x60) - r(0x90), r(0x64) - r(0x94), r(0x68) - r(0x98), r(0x90) + r(0x60), r(0x94) + r(0x64), r(0x98) + r(0x68)];
        const hit = boxesOverlap(solids.box8(a), box);
        solids.pop();
        if (!hit) return;
        const n = ram.r32(rec + 16);
        if (n > 2 && n !== Math.trunc(n / 5) * 5) {
          ram.w32(rec + 16, n + 1);
          return;
        }
        break;
      }
      case 6: {
        // new in Crash 3 (shots): enemies near the sender with any of their model's boxes on the way it moves this
        // frame, in 16 steps
        if (category() !== 0x300) return;
        const pos = [0x60, 0x64, 0x68].map((o) => ram.r32(sender + o));
        const reach = [0xc8000, 0x12c000, 0xc8000];
        if (pos.some((v, i) => Math.abs((ram.r32(obj + 0x60 + 4 * i) - v) | 0) > reach[i])) return;
        const anim = ram.r32(obj + 0xe8);
        const parts = anim && ram.u8at(anim) === 1 ? ram.r32(ram.r32(ram.r32(obj + 8) + 0x20) + 0x14) : 1;
        const step = [0x84, 0x88, 0x8c].map((o) => Math.trunc(ram.r32(sender + o) / 16));
        let hit = false;
        for (let i = 0; i < parts; i++) {
          const e = solids.register(obj, i);
          if (!e) return;
          for (let k = 0; k < 16 && !hit; k++) hit = pointInBox(pos.map((v, a) => v + step[a] * k), solids.box8(e));
          solids.pop();
        }
        if (!hit) return;
        break;
      }
    }
    ram.w32(rec + 16, ram.r32(rec + 16) + 1);
    this.sendEvent(sender, obj, ram.r32(rec + 4), ram.r32(rec + 8), ram.r32(rec + 24));
    if (sender && ram.r32(sender + 0xd4)) {
      ram.w32(rec + 20, ram.r32(rec + 20) + 1);
      if (sender === ram.r32(G.player) && ram.r32(rec + 4) === 0x2e00) ram.w32(obj + 0xac, ram.r32(obj + 0xac) & ~0x10);
    }
  }
  /** FUN_80018B50: children first, then the object. */
  private treePost(obj: number, rec: number): void {
    for (let c = this.ram.r32(obj + 0x4c); c; ) {
      const next = this.ram.r32(c + 0x48);
      this.treePost(c, rec);
      c = next;
    }
    this.eventStep(obj, rec);
  }
  /** FUN_80018D28: every object under a list header or an object. */
  private listPost(list: number, rec: number): void {
    for (let o = this.head(list); o; ) {
      const next = this.ram.r32(o + 0x48);
      this.treePost(o, rec);
      o = next;
    }
  }
  broadcast(sender: number, event: number, kind: number, argc: number, argv: number): void {
    const rec = this.local(7);
    [sender, event, argc, kind, 0, 0, argv].forEach((v, i) => this.ram.w32(rec + 4 * i, v));
    for (let i = 0; i < 8; i++) this.listPost(G.objectLists + 8 * i, rec);
    if (sender) this.ram.w32(sender + 0xd4, this.ram.r32(rec + 20)); // how many took it
    this.release(7);
  }
  sendEventEx(sender: number, target: number, event: number, kind: number, argc: number, argv: number): void {
    const rec = this.local(7);
    [sender, event, argc, kind, 0, 0, argv].forEach((v, i) => this.ram.w32(rec + 4 * i, v));
    this.listPost(target, rec);
    if (sender) this.ram.w32(sender + 0xd4, this.ram.r32(rec + 20));
    this.release(7);
  }

  // ---- the frame (gool_update_all 8001C29C, gool_object_update 8001C718) ----
  /** One game frame of object updates. */
  frame(): void {
    const ram = this.ram;
    ram.w32(G.frameCount, Math.floor((this.clock >>> 0) / 0x22)); // gool_update_all: g_curFrame+0xC / 0x22
    ram.w32(0x80069034 | 0, ram.r32(G.gameTimer)); // g[79] (8001C2DC): what swings and rides by the timer (crates, platforms)
    // gool_scratchpad_setup 80019F08: dt (the previous frame's: 0x22, or what a demo recorded) clamped to 0x66
    ram.w32(SP.dt, Math.min(ram.r32(ram.r32(P.prevFrame) + 0x18) >>> 0, 0x66));
    ram.w32(SP.timer, ram.r32(G.gameTimer));
    this.waves.step(ram.r32(G.gameTimer)); // main_loop: the water is drawn before gool_update_all
    this.lines.length = 0;
    ram.w32(SP.globals, G.globals);
    for (let i = 0; i < 0x52; i++) ram.w32(SP.tableCopy + 4 * i, ram.r32(G.opcodeTable + 4 * i));
    ram.w32(SP.table, SP.tableCopy);
    // new in Crash 3 (8001D16C): how far from Crash things are solid, by his state's class (+0x100 >> 28)
    const crash = ram.r32(G.player);
    const how = crash ? ram.r32(crash + 0x100) >>> 28 : 0;
    const far = how === 8 ? 0x9c4000 : how === 0xd ? 0x1f4000 : 0;
    ram.w32(0x80069220 | 0, far || 0xaf000);
    ram.w32(0x80069224 | 0, far || 0x96000);
    ram.w32(0x8006921c | 0, far || 0x96000);
    this.solids.reset(); // gool_frame_reset? 8002CA98
    this.drawn = [];
    if (ram.r32(G.player)) {
      for (let i = 0; i < 8; i++) {
        const list = G.objectLists + 8 * i;
        for (let o = ram.r32(list + 4); o; ) {
          const next = ram.r32(o + 0x48);
          this.updateTree(o, ram.r32(G.paused) === 0 ? 1 : 0); // gool_update_all(!g_paused)
          // a checkpoint restore during this update can remove the next object (to the free list): stop the list there
          o = next && ram.r32(next + 0x44) === list ? next : 0;
        }
      }
    }
    // new in Crash 3 (8001D16C): riding a jet ski (state 10; 14 with bit 0x40000000 of g_updateMask) touches the solids again
    const rider = ram.r32(G.player);
    const ride = rider ? ram.r32(rider + 0x100) >>> 28 : 0;
    if (ride === 10 || (ride === 14 && ram.r32(0x80068f1c | 0) & 0x40000000)) this.solids.touchAll(rider);
    markInWater(ram, this.drawn); // object_draw_queue_flush 8003DB94
    this.frameEnd();
    this.demoReady = true;
  }

  /**
   * The frame clock (g_curFrame+0xC, from g_vsyncTicks): 0x22 on each frame, or in a demo what was recorded. The
   * camera times its blends by it.
   */
  clock = 0x22;
  /** What the clock will read once the level is in: loading takes LOAD_STEP. */
  get loadedClock(): number {
    return this.clock + LOAD_STEP;
  }
  private prevClock = 0; // g_prevFrame+0xC
  /** The clock when the game paused: main_loop puts it back when the pause screen has closed. */
  private pausedClock = 0;

  /** Whether a frame has run: main_loop looks for a demo before its level switch, so a new level's starts a frame late. */
  private demoReady = false;

  /**
   * zdat_level_start's last part (8001FC74): no demo; with g_gameMode 0x600 (the title left alone) FUN_8002FE58 picks
   * one of the level's PBAK entries (type 0x13, "pb" + a random number below their count + the level + "B") into
   * g_pendingDemo (8005F388), with 800675AC = -1 (nothing drawn) and 8006CD14 = 3 (the pad reads nothing). A level
   * without one (the title, coming back from a demo) gets g_gameMode 0, except the warp room.
   */
  private demoPick(): void {
    const ram = this.ram;
    ram.w32(DEMO.mode, 0);
    ram.w32(DEMO.pending, NO_ENTRY);
    if (ram.r32(P.gameMode) !== 0x600) return;
    const demos = [...this.nsf.entries.values()].filter((e) => e.type === 0x13);
    if (!demos.length) {
      if (ram.r32(G.levelId) !== 2) ram.w32(P.gameMode, 0);
      return;
    }
    const digit = String(this.sound.randomBelow(demos.length));
    const demo = demos.find((e) => entryName(e.eid)[2] === digit);
    if (!demo) throw new Error(`demo ${digit} of this level is missing`);
    ram.w32(DEMO.pending, demo.eid);
    ram.w32(0x80061054 | 0, -1);
    ram.w32(DEMO.mode, 3);
  }

  /**
   * demo_start (Crash 3 800308B8), from main_loop once there is a player: the recording's item at 8005F3D8, the blinking
   * caption (DispC subtype 8, at 0, 0x6400, which keeps itself in g[76]), then demo_begin (Crash 3 800307F4): mode 2, the
   * read position 8005F374 at the first record, 8005F220 = its random seed, g_gameTimer, the clock, the player's box
   * and the checkpoint record (at +0x10) it was recorded from.
   * The item: records (+0), seed (+4), level (+8), g_gameTimer (+0xC), checkpoint record (+0x10, 0xC6C bytes in
   * Crash 3), clock (+0xC7C), box (+0xC80), the first dt (+0xC98), then per frame the clock and the held buttons (+0xC9C).
   */
  demoStart(): void {
    const ram = this.ram;
    const player = ram.r32(G.player);
    if (!this.demoReady || !player || ram.r32(DEMO.pending) === NO_ENTRY) return;
    ram.w32(0x80061054 | 0, 0);
    const base = ram.r32(this.resolve(DEMO.pending) + 0x10);
    ram.w32(DEMO.pending, NO_ENTRY);
    ram.w32(DEMO.data, base);
    const argv = this.scratch(2);
    ram.w32(argv, 0);
    ram.w32(argv + 4, 0x6400);
    this.spawn(G.objectLists + 8, 4, 8, 2, argv, true);
    this.releaseScratch(2);
    ram.w32(DEMO.mode, 2);
    ram.w32(DEMO.at, base + DEMO.records);
    ram.w32(0x800609d4 | 0, ram.r32(base + 4));
    ram.w32(G.gameTimer, ram.r32(base + 0xc));
    this.clock = ram.r32(base + DEMO.clock);
    const data = ram.r32(player + 8);
    for (let i = 0; i < 6; i++) ram.w32(data + 0x30 + 4 * i, ram.r32(base + DEMO.box + 4 * i));
    ram.w32(CK.override, -1);
    this.checkpointRestore(base + 0x10);
    // demo_seed (Crash 3 8003079C): the scripts' random numbers and what they read of earlier play are always the same
    ram.w32(G.rand, 0x3039);
    ram.w32(G.rand + 4, 0xbaec2);
    ram.w32(CK.restores, 0x100);
    ram.w32(0x80069178 | 0, 0x1f);
    for (const a of [CK.restoresHere, CK.deathsInRow, 0x80068f78, CK.checkpointDeaths]) ram.w32(a | 0, 0);
    ram.w32(CK.checkpointNumber, -1);
  }

  /**
   * The pad routine's demo part (FUN_800158E0, pad 0; `held` is what the real pad holds): the held buttons to use.
   * - 2, playing: the next record's (the first one also sets the frame's dt). A button of 0x9F0 pressed on the real
   *   pad, or the last record, ends it: 4, with g_updateMaskNext & 0xFFFF6FF5 (camera, objects and timer stop) and the
   *   screen fading out.
   * - 4, ending: once the screen is black, event 0xE00 to the caption (argument: whether it ran to its end), which
   *   asks for the title, g_updateMaskNext = 0x108 and 3.
   * - 3: nothing held.
   */
  demoPad(held: number, connected: boolean): number {
    const ram = this.ram;
    const mode = ram.r32(DEMO.mode);
    if (mode === 3) return 0;
    const base = ram.r32(DEMO.data);
    const end = base + DEMO.records + 8 * ram.r32(base);
    const caption = ram.r32(DEMO.caption);
    if (mode === 2) {
      const at = ram.r32(DEMO.at);
      if (at === base + DEMO.records) ram.w32(ram.r32(P.prevFrame) + 0x18, ram.r32(base + DEMO.dt));
      ram.w32(DEMO.at, at + 8);
      if ((held & 0x9f0 && connected) || at + 8 >= end) {
        ram.w32(DEMO.mode, caption ? 4 : 0);
        if (caption) {
          ram.w32(G.updateMaskNext, ram.r32(G.updateMaskNext) & 0xffff6ff5);
          if (ram.r32(CK.fade) === 0) ram.w32(CK.fade, -0x100);
        }
      }
      return ram.r32(at + 4);
    }
    if (mode === 4 && (ram.r32(CK.fade) + 1) >>> 0 < 2) {
      if (!caption) ram.w32(DEMO.mode, 0);
      else {
        const argv = this.scratch(1);
        ram.w32(argv, ram.r32(DEMO.at) < end ? 0 : 1);
        this.sendEvent(0, caption, 0xe00, 1, argv);
        this.releaseScratch(1);
        ram.w32(G.updateMaskNext, 0x108);
        ram.w32(DEMO.mode, 3);
      }
    }
    return held;
  }

  /** g_paused (8005F180). */
  get paused(): boolean {
    return this.ram.r32(G.paused) !== 0;
  }

  /**
   * main_loop's pause (Crash 3 8001166C, at the top of each frame, before the level switch). Start pressed (pad 0's pressed
   * buttons 80069944 & 0x800), or the game still paused with the pause screen gone, flips g_paused, unless a demo
   * plays (8006CD14), the screen fades (8006CD18) or 8006CC98 is 0 (FUN_8002F228 sets it). Pausing spawns the pause
   * screen (gool_object_spawn(list 7 8006CB50, DispC, subtype 4), kept in g_pauseObject; a failed spawn leaves the
   * game running) and keeps the clock (g_curFrame+0xC, g_vsyncTicks). Start while it is open sends it event 0xC00 and
   * the game stays paused: the screen closes itself (DispC state 19) and clears g_pauseObject, and the next frame
   * unpauses and puts the clock back, so g_frameCount goes on from where the pause began. The sound's pause signal
   * 8005F18C: 1 the frame the game pauses, −1 the frame it goes on (the music fades out and back, sound_update), 0
   * when Start does nothing (the event to the pause screen leaves it as it was).
   */
  pauseCheck(): void {
    const ram = this.ram;
    const paused = ram.r32(G.paused);
    const pauseObject = ram.r32(G.pauseObject);
    const asked = ram.r32(0x80065bf0 | 0) & 0x800 || (paused === 1 && pauseObject === 0) || (paused === 0 && ram.u8at(0x80065bcc | 0) !== 0);
    // (Crash 3: these only stop a pause from beginning, not from ending, and a white fade does not)
    const refused = paused === 0 && (ram.r32(0x8006909c | 0) !== 0 || ram.r32(0x80069020 | 0) === 0 ||
      (ram.r32(CK.fade) !== 0 && !(ram.r32(G.updateMask) & 0x800000)));
    if (!asked || refused) {
      ram.w32(SND.pauseSignal, 0);
      return;
    }
    if (paused !== 0) {
      ram.w32(G.paused, 0);
      if (pauseObject === 0) {
        ram.w32(SND.pauseSignal, -1);
        this.clock = this.pausedClock;
      } else {
        const argv = this.scratch(1);
        ram.w32(argv, 1);
        this.sendEvent(0, pauseObject, 0xc00, 1, argv);
        this.releaseScratch(1);
        ram.w32(G.paused, 1);
      }
    } else {
      ram.w32(G.paused, 1);
      if (pauseObject !== 0) return;
      const obj = this.spawn(G.objectLists + 8 * 7, 4, 4, 0, 0, false);
      ram.w32(G.pauseObject, obj);
      if (obj > -0xff) {
        ram.w32(G.paused, 0);
        ram.w32(G.pauseObject, 0);
        ram.w32(SND.pauseSignal, 0);
        return;
      }
      this.pausedClock = this.clock;
      ram.w32(SND.pauseSignal, 1);
    }
  }

  /**
   * FUN_8001EC2C(p, out, 1): a world point (x.8) in the sound's camera space, x.8 with y flipped. Its matrix 800607D4
   * and place 8006083C are copies of the camera matrix 80060774 and g_cameraPos (camera_setup_matrices), except in
   * zones whose header +0x29C has 0x1000, which no zone on the disc has.
   */
  viewPoint(p: number[]): number[] {
    const r = gteRotate(cameraMatrix(this.ram, this), cameraRelative(this.ram, p));
    return [r[0] << 8, Math.imul(r[1], -0x100), r[2] << 8];
  }

  /** The screen shake (8006CB78 >> 8) camera_setup_matrices gave SetGeomOffset this frame (`Player.frame`). */
  screenShake = 0;

  /**
   * The pause's shrinking picture: g[73] (8006CC94), 0 to 8, which the pause screen (DispC state 18) counts up a step a
   * frame and state 19 back down. FUN_80016C58, from frame_end, sets the next frame's drawing offset and projection
   * distance from it (`pictureShift` is the frame just drawn's, `nextShift` the coming one's, kept at gp+88) and blacks
   * out what this frame drew outside the smaller picture (`pictureCover`).
   */
  pictureShift = 0;
  nextShift = 0;
  pictureCover = 0;
  /**
   * Whether frame_end filled this frame's background (80016598: g_updateMask 0x2000). The pause screen clears the bit
   * with the world's once the picture is small, so the level's last picture stays on the screen behind the panels.
   */
  backgroundFilled = true;
  /**
   * Whether main_loop drew the world in the frame just run (80011B70: g_updateMask 1, as it was before frame_end took
   * the next one). The first frame, and those after a level switch that the game does not draw (800675AC), go by the next frame's mask:
   * the title's script turns the world off in the first of them.
   */
  get worldDrawn(): boolean {
    return (this.frameMask & 1) !== 0 && (!this.undrawn || (this.ram.r32(G.updateMask) & 1) !== 0);
  }
  private frameMask = PLAY_MASK;
  private undrawn = true;
  /** Whether it will fill the coming frame's. */
  get fillsNext(): boolean {
    return (this.ram.r32(G.updateMask) & 0x2000) !== 0;
  }

  /** The fade frame_end drew this frame: 0 none, else the level subtracted (or added, `fadeAdds`) from the screen. */
  fadeShade = 0;
  fadeAdds = false;

  /**
   * frame_end (Crash 3 80016634), the parts the objects see: the screen fade (8006CD18) and g_updateMask = g_updateMaskNext.
   * A fade above 0 fades in by 8006CD1C a frame down to 0; below −2 it fades out, up by the step: at 0 it becomes −2
   * (unless g_updateMask has 0x400000), and −2 / −1 draw full black and become −1, which the scripts wait for.
   * FUN_80016B08 draws it: a full-screen rectangle of the level from the table at 8005B500, subtractive (additive with
   * g_updateMask 0x800000).
   */
  private frameEnd(): void {
    const ram = this.ram;
    const mask = ram.r32(G.updateMask);
    ram.w32(0x80069078 | 0, ram.r32(0x80069078 | 0) + 1); // g[96]: every frame, paused or not
    if (ram.r32(G.paused) === 0 && mask & 0x1000) ram.w32(G.gameTimer, ram.r32(G.gameTimer) + 1);
    this.frameMask = mask;
    this.undrawn = !this.demoReady || ram.r32(0x80061054 | 0) !== 0;
    this.pictureShift = this.nextShift;
    this.pictureCover = this.nextShift = ram.r32(0x8006901c | 0); // FUN_80016C58
    this.backgroundFilled = (mask & 0x2000) !== 0;
    let fade = ram.r32(CK.fade);
    let drawn = 0;
    if (fade !== 0 && ram.r32(G.paused) !== 1) { // (Crash 3: a fade waits while the game is paused, and is not drawn)
      if (fade < 1) {
        if (fade < -2) {
          fade += ram.r32(CK.fadeStep);
          drawn = fade + 0x100;
          if (fade === 0 && !(mask & 0x400000)) fade = -2;
        } else {
          drawn = 0x100;
          fade = -1;
        }
      } else {
        fade -= ram.r32(CK.fadeStep);
        if (fade < 0) fade = 0;
        drawn = fade;
      }
      ram.w32(CK.fade, fade);
    }
    this.fadeShade = 0;
    if (drawn !== 0) {
      const i = (drawn >>> 0) >>> 4;
      const a = ram.u8at(CK.fadeShades + i), b = ram.u8at(CK.fadeShades + i + 1);
      this.fadeShade = ((((b - a) * (drawn & 0xf)) >> 4) + a) & 0xff;
      this.fadeAdds = (mask & 0x800000) !== 0;
    }
    // sound_update (800334A0), after the fade and the screen's backdrop
    this.sound.update();
    // the memory card manager's step (FUN_800345C8) while g_updateMask has 0x200000 (CardC sets it); the game also
    // adds 0x22 to g_vsyncTicks then, which nothing here reads
    if (mask & 0x200000) this.card.update();
    ram.w32(0x80068fa4 | 0, 0x11); // g[43]: the clock since the frame began (0x11 in a demo): one tick, never a slow frame
    // the clock: a demo's recorded one (8005F374), and the frame's dt from it (Crash 3: 0x21 to 0x23 count as 0x22, other
    // steps as they are). The clock runs on while a level loads, so the first frame's step is long. dt counts from
    // g_prevFrame, which stays the frame from before the load while 800675AC counts the frames not drawn
    const last = this.clock;
    if (ram.r32(0x80061054 | 0) === 0) this.prevClock = last;
    this.clock = ram.r32(DEMO.mode) === 2 ? ram.r32(ram.r32(DEMO.at)) : (last + (this.demoReady ? 0x22 : LOAD_STEP)) | 0;
    const step = (this.clock - this.prevClock) | 0;
    ram.w32(ram.r32(P.prevFrame) + 0x18, (step - 0x21) >>> 0 < 3 ? 0x22 : step);
    // 800675AC counts the frames left before frame_end draws again after a level switch (2); once at 0, with
    // g_updateMask 0x40000 FUN_8002706C copies the full-screen stream's picture (VRAM x 0, y 264, its width x 240)
    // into the frame being drawn, under everything DrawOTag then draws (8004C644)
    let wait = ram.r32(0x80061054 | 0);
    if (wait > 0) ram.w32(0x80061054 | 0, --wait);
    this.screenCopy = wait === 0 && (mask & 0x40000) !== 0 && this.streams.screen !== 0;
    ram.w32(G.updateMask, ram.r32(G.updateMaskNext));
  }
  /** Whether frame_end copied the full-screen picture into this frame (FUN_8002706C). */
  screenCopy = false;
  /** A script fault stops that object (the player stops updating; others are removed) and is recorded. */
  private guard(obj: number, f: () => number): number {
    const stack = this.cstack;
    try {
      return f();
    } catch (e) {
      if (!(e instanceof GoolFault)) throw e;
      this.cstack = stack;
      this.faults.push(e.message);
      if (obj === this.ram.r32(G.player)) this.ram.w32(obj + 4, 0);
      else this.kill(obj, false);
      return DONE;
    }
  }

  /** gool_tree_foreach 80018AA8 with gool_object_update. */
  private updateTree(obj: number, run: number): number {
    const r = this.guard(obj, () => this.update(obj, run));
    if (r === DONE && this.ram.r32(obj) === 0) return DONE;
    if (r === DONE) {
      this.kill(obj, false);
      return DONE;
    }
    for (let c = this.ram.r32(obj + 0x4c); c && this.ram.r32(c) !== 0; ) {
      const next = this.ram.r32(c + 0x48);
      this.updateTree(c, run);
      c = next;
    }
    return r;
  }
  /** gool_object_update (Crash 3 8001D674) (update half; the draw half is the renderer's). */
  update(obj: number, run: number): number {
    const ram = this.ram;
    if (ram.r32(obj + 4) !== 3) return OK;
    if (obj === ram.r32(G.player)) this.physics.input(); // FUN_800158E0
    const mask = ram.r32(G.updateMask);
    let on = mask & 8;
    if (on) {
      if (ram.r32(obj + 0x100) & 0x40000) run = 1;
      if ((ram.r32(obj + 0xac) & 0x2000000 || ram.r32(obj + 0x100) & 0x8000) && mask & 0x8000) on = 1;
      else {
        const category = ram.r32(ram.r32(ram.r32(obj + 0x0c) + 0x10) + 4);
        if (category === 0x100) on = mask & 0x20;
        else if (category === 0x200) on = mask & 0x100;
        else if (category === 0x300 || category === 0x500 || category === 0x600) on = mask & 0x80;
        else if (category === 0x400 || category === 0x900) on = mask & 0x400;
      }
    }
    ram.w32(G.currentObject, obj);
    if (run && on) {
      {
        ram.w32(obj + 0xdc, ram.r32(G.frameCount));
        // the position and rotation before this frame's code, for a platform carrying what stands on it (the game
        // saves them only for +0xAC & 0x10 and leaves its stack as it was otherwise)
        const prev = [0x60, 0x64, 0x68, 0x6c, 0x70, 0x74].map((o) => ram.r32(obj + o));
        if (ram.r32(obj + 0xc8)) {
          this.framePush(obj, 0, 0xffff);
          ram.w32(obj + 0xc0, ram.r32(obj + 0xc8));
          const r = this.interpret(obj, 3, 0);
          if (stops(r)) return r;
        }
        const wait = ram.r32(ram.r32(obj + 0xbc) - 4);
        if (wait >>> 24 < 2 || wait >>> 24 <= (ram.r32(G.frameCount) - (wait & 0xffffff)) >>> 0) {
          ram.w32(obj + 0xbc, ram.r32(obj + 0xbc) - 4);
          const r = this.interpret(obj, 4, 0);
          if (stops(r)) return r;
        }
        this.physics.effect(obj); // gool_object_effect 8001BFDC
        this.physics.physics(obj, prev); // gool_object_physics 8001D63C (which builds the matrix)
        ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) & ~0x20);
      }
    } else this.physics.transform(obj); // gool_object_transform 8001AA80
    if (this.drawable(obj, run)) this.drawn.push(obj);
    ram.w32(G.currentObject, 0);
    return OK;
  }

  /** The draw half of gool_object_update (8001CA0C-8001CBE4): whether the object goes to gool_object_render. */
  private drawable(obj: number, run: number): boolean {
    const ram = this.ram;
    if (!ram.r32(obj + 0xe8) || ram.u8at(obj + 0x120) === 1 || ram.r32(obj + 0xac) & 0x100) return false;
    const mask = ram.r32(G.updateMask);
    if (!(mask & 4)) return false;
    let on = 0;
    if ((ram.r32(obj + 0xac) & 0x2000000 || ram.r32(obj + 0x100) & 0x8000) && mask & 0x4000) on = 1;
    else {
      const category = ram.r32(ram.r32(ram.r32(obj + 0x0c) + 0x10) + 4);
      if (category === 0x100) {
        // the player's category: effect 4 blinks it, every other frame (unless paused)
        if (mask & 0x10) on = ram.r32(G.gameTimer) & 1 || ram.r32(G.paused) || ram.r32(obj + 0x108) !== 4 ? 1 : 0;
      } else if (category === 0x200) {
        on = mask & 0x200;
        // while the pause screen is up (g[12]) the HUD goes, but for what runs through a pause
        if (!run && !(ram.r32(obj + 0x100) & 0x40000) && ram.r32(0x80068f28 | 0) !== 0) return false;
      }
      else if (category === 0x300 || category === 0x500 || category === 0x600) on = mask & 0x40;
      else if (category === 0x400 || category === 0x900) on = mask & 0x800;
    }
    if (!run && !(mask & 0x8000000) && !(ram.r32(obj + 0x100) & 0x40000)) on = 0;
    return on !== 0;
  }

  // ---- the interpreter (gool_interpret 8003A014) ----
  private fault(msg: string): never {
    const e = this.entryOf(this.s0);
    // the word offset in the code item (item 1) of the entry that holds the pc, as the GOOL listings number it
    let at = "";
    for (const f of [0x10, 0x14]) {
      const entry = this.ram.r32(this.s0 + f);
      const code = entry ? this.ram.r32(entry + 0x14) : 0;
      if (code && this.s5 >= code && this.s5 < code + 0x10000) {
        at = `, ${entryName(this.ram.r32(entry + 4))} @${((this.s5 - code) >> 2).toString(16)}`;
        break;
      }
    }
    throw new GoolFault(`${msg} (object entry ${(e >>> 0).toString(16)}, pc ${(this.s5 >>> 0).toString(16)}${at}, state ${this.ram.r32(this.s0 + 0x1c)})`);
  }

  /** gool_operand_get 80039E80. */
  private get(o: number): number {
    const ram = this.ram;
    o &= 0xfff;
    if (!(o & 0x800)) return ram.r32((o & 0x400 ? this.s3 : this.s4) + (o & 0x3ff) * 4);
    if (!(o & 0x400)) {
      if (!(o & 0x200)) return ((o << 23) >> 23) << 8;
      if (!(o & 0x100)) return ((o << 24) >> 24) << 4;
      if (!(o & 0x80)) return ram.r32(this.s7 + ((o << 25) >> 25) * 4);
      return o & 0x10 ? 1 : 0;
    }
    if (!(o & 0x200)) {
      const link = ram.r32(this.s0 + 0x40 + ((o >> 6) & 7) * 4);
      return link ? ram.r32(link + 0x40 + (o & 0x3f) * 4) : 0;
    }
    if (o === 0xe1f) {
      this.s6 -= 4;
      return ram.r32(this.s6);
    }
    return ram.r32(this.s0 + 0x40 + (o & 0x1ff) * 4);
  }
  /** gool_operand_ref 80039D2C: an address; immediates are written to the scratchpad at fp + `slot`. */
  private ref(o: number, slot: number): number {
    const ram = this.ram;
    o &= 0xfff;
    if (!(o & 0x800)) return (o & 0x400 ? this.s3 : this.s4) + (o & 0x3ff) * 4;
    if (!(o & 0x400)) {
      if (!(o & 0x200)) {
        ram.w32(SCRATCHPAD + slot, ((o << 23) >> 23) << 8);
        return SCRATCHPAD + slot;
      }
      if (!(o & 0x100)) {
        ram.w32(SCRATCHPAD + slot, ((o << 24) >> 24) << 4);
        return SCRATCHPAD + slot;
      }
      if (!(o & 0x80)) return this.s7 + ((o << 25) >> 25) * 4;
      return o & 0x10 ? 1 : 0;
    }
    if (!(o & 0x200)) {
      const link = ram.r32(this.s0 + 0x40 + ((o >> 6) & 7) * 4);
      return link ? link + 0x40 + (o & 0x3f) * 4 : 0;
    }
    if (o === 0xe1f) {
      this.s6 -= 4;
      return this.s6;
    }
    return this.s0 + 0x40 + (o & 0x1ff) * 4;
  }
  /** FUN_80039E10 (called with w << 21): the destination of a two-operand instruction (bits 0-10). */
  private dest(w: number): number {
    const ram = this.ram;
    if (!(w & 0x400)) return this.s7 + ((w << 25) >> 25) * 4;
    if (!(w & 0x200)) {
      const link = ram.r32(this.s0 + 0x40 + ((w >> 6) & 7) * 4);
      return link ? link + 0x40 + (w & 0x3f) * 4 : 0;
    }
    if ((w & 0x3ff) === 0x21f) {
      const a = this.s6;
      this.s6 += 4;
      return a;
    }
    return this.s0 + 0x40 + (w & 0x1ff) * 4;
  }
  /** gool_var_ref_pop 80039F74 / gool_var_ref_push 80039F9C: 6-bit var fields, 0x1F = the stack. */
  private varPop(v: number): number {
    if (v === 0x1f) {
      this.s6 -= 4;
      return this.s6;
    }
    return this.s0 + 0x40 + v * 4;
  }
  private varPush(v: number): number {
    if (v === 0x1f) {
      const a = this.s6;
      this.s6 += 4;
      return a;
    }
    return this.s0 + 0x40 + v * 4;
  }
  private pushS(v: number): void {
    this.ram.w32(this.s6, v);
    this.s6 += 4;
  }

  /** 0x50 gool_op_vector_angles (Crash 3 800389C8): the pitch and yaw of the vector in operand B, to operand A. */
  vectorAngles(obj: number, w: number): void {
    const ram = this.ram;
    const out = this.refC(obj, w >>> 12);
    this.anglesOf(this.refC(obj, w), out);
  }

  /** The pitch and yaw of the vector at `v`, to `out`; the roll is 0. */
  anglesOf(v: number, out: number): void {
    const ram = this.ram;
    const x = ram.r32(v), z = ram.r32(v + 8);
    const ax = Math.abs(x) >> 8, az = Math.abs(z) >> 8;
    ram.w32(out + 4, this.atan2(x, z));
    const flat = this.sqrt((Math.imul(ax, ax) + Math.imul(az, az)) >>> 0) << 8;
    ram.w32(out, 0x400 - this.atan2(ram.r32(v + 4), flat));
    ram.w32(out + 8, 0);
  }

  /** gool_operand_ref_c 80036D0C (handlers outside the interpreter): obj fields hold sp / fp. */
  private refC(obj: number, o: number): number {
    const ram = this.ram;
    if ((o & 0xe00) === 0xe00) {
      if ((o & 0xfff) === 0xe1f) {
        const a = ram.r32(obj + 0xbc) - 4;
        ram.w32(obj + 0xbc, a);
        return a;
      }
      return obj + 0x40 + (o & 0x1ff) * 4;
    }
    o &= 0xfff;
    if (!(o & 0x800)) return ram.r32(ram.r32(obj + (o & 0x400 ? 0x14 : 0x10)) + 0x18) + (o & 0x3ff) * 4;
    if (!(o & 0x400)) {
      if (!(o & 0x200) || !(o & 0x100)) {
        const t = ram.r32(G.refToggle) === 0 ? 1 : 0;
        ram.w32(G.refToggle, t);
        const a = SCRATCHPAD + 0x40 + 4 * t;
        ram.w32(a, !(o & 0x200) ? (o << 23) >> 15 : (o << 24) >> 20);
        return a;
      }
      if (!(o & 0x80)) return ram.r32(obj + 0xc4) + ((o << 25) >> 23);
      if (o === 0xbe0) return 0;
      return o === 0xbf0 ? 1 : 0xbf0;
    }
    const link = ram.r32(obj + 0x40 + ((o >> 4) & 0x1c));
    return link ? link + 0x40 + (o & 0x3f) * 4 : 0;
  }
  /** FUN_80036E30: like refC, with its own scratch toggle; `push` makes 0xE1F push instead of pop. */
  private ref36(obj: number, o: number, push: boolean): number {
    const ram = this.ram;
    o &= 0xfff;
    if (!(o & 0x800)) return ram.r32(ram.r32(obj + (o & 0x400 ? 0x14 : 0x10)) + 0x18) + (o & 0x3ff) * 4;
    if (!(o & 0x400)) {
      if (!(o & 0x200) || !(o & 0x100)) {
        const t = ram.r32(G.refToggle2) === 0 ? 1 : 0;
        ram.w32(G.refToggle2, t);
        const a = ram.r32(0x80060a24 | 0) + 4 * t;
        ram.w32(a, !(o & 0x200) ? (o << 23) >> 15 : (o << 24) >> 20);
        return a;
      }
      if (!(o & 0x80)) return ram.r32(obj + 0xc4) + ((o << 25) >> 23);
      if (o === 0xbe0) return 0;
      return o === 0xbf0 ? 1 : 0xbf0;
    }
    if (o & 0x200) {
      if ((o & 0x1ff) !== 0x1f) return obj + 0x40 + (o & 0x1ff) * 4;
      const sp = ram.r32(obj + 0xbc);
      ram.w32(obj + 0xbc, push ? sp + 4 : sp - 4);
      return push ? sp : sp - 4;
    }
    const link = ram.r32(obj + 0x40 + ((o >> 4) & 0x1c));
    return link ? link + 0x40 + (o & 0x3f) * 4 : 0;
  }
  private varC(obj: number, v: number): number {
    if (v !== 0x1f) return obj + 0x40 + v * 4;
    const a = this.ram.r32(obj + 0xbc) - 4;
    this.ram.w32(obj + 0xbc, a);
    return a;
  }
  private pushC(obj: number, v: number): void {
    this.push(obj, v);
  }

  /** gool_interpret(obj, flags, out) 8003A014: runs the object's code from obj+0xC0 until a handler stops it. */
  interpret(obj: number, flags: number, out: number): number {
    const saved = [this.s0, this.s1, this.s2, this.s3, this.s4, this.s5, this.s6, this.s7];
    const ram = this.ram;
    this.s0 = obj;
    this.s1 = flags;
    this.s2 = out;
    this.s5 = ram.r32(obj + 0xc0);
    this.s6 = ram.r32(obj + 0xbc);
    this.s7 = ram.r32(obj + 0xc4);
    this.s3 = ram.r32(ram.r32(obj + 0x14) + 0x18);
    this.s4 = ram.r32(ram.r32(obj + 0x10) + 0x18);
    try {
      const r = this.run();
      ram.w32(obj + 0xc0, this.s5);
      ram.w32(obj + 0xbc, this.s6);
      ram.w32(obj + 0xc4, this.s7);
      return r;
    } finally {
      [this.s0, this.s1, this.s2, this.s3, this.s4, this.s5, this.s6, this.s7] = saved;
    }
  }

  private run(): number {
    const ram = this.ram;
    const obj = this.s0;
    for (let n = 0; ; n++) {
      if (n > 200000) this.fault("runaway GOOL loop");
      if (this.s5 >= 0) this.fault("pc is not a code address");
      const w = ram.r32(this.s5);
      this.s5 += 4;
      ram.w32(obj + 0xc0, this.s5);
      this.steps++;
      const op = w >>> 24;
      const A = () => this.get(w >>> 12);
      const B = () => this.get(w);
      const pushAB = (f: (a: number, b: number) => number) => {
        const a = A(), b = B();
        this.pushS(f(a, b));
      };
      // type-b handlers (80039FE4): obj, w, flags, result; a non-zero result leaves the interpreter
      const callB = (f: () => number): number => {
        ram.w32(obj + 0xbc, this.s6);
        ram.w32(obj + 0xc4, this.s7);
        const r = f();
        this.s5 = ram.r32(obj + 0xc0);
        this.s6 = ram.r32(obj + 0xbc);
        this.s7 = ram.r32(obj + 0xc4);
        return r;
      };
      // type-a handlers (80039FC4): obj, w; the result is ignored
      const callA = (f: () => void) => {
        callB(() => {
          f();
          return 0;
        });
      };
      switch (op) {
        case 0x00: pushAB((a, b) => (b + a) | 0); break;
        case 0x01: pushAB((a, b) => (b - a) | 0); break;
        case 0x02: pushAB((a, b) => Math.imul(a, b)); break;
        case 0x03: pushAB((a, b) => this.div(b, a)); break;
        case 0x04: pushAB((a, b) => (a === b ? 1 : 0)); break;
        case 0x05: pushAB((a, b) => (a !== 0 ? b : 0)); break;
        case 0x06: case 0x08: pushAB((a, b) => b | a); break;
        case 0x07: pushAB((a, b) => b & a); break;
        case 0x09: pushAB((a, b) => (b < a ? 1 : 0)); break;
        case 0x0a: pushAB((a, b) => (a < b ? 0 : 1)); break;
        case 0x0b: pushAB((a, b) => (a < b ? 1 : 0)); break;
        case 0x0c: pushAB((a, b) => (b < a ? 0 : 1)); break;
        case 0x0d: pushAB((a, b) => this.rem(b, a)); break;
        case 0x0e: pushAB((a, b) => b ^ a); break;
        case 0x0f: pushAB((a, b) => ((a & b) === a ? 1 : 0)); break;
        case 0x10: { // RAND (8003A354): the seed at 8005F29C, result in [B, A)
          const a = A(), b = B();
          const s0 = ram.r32(G.rand), s1 = ram.r32(G.rand + 4);
          const n0 = ((s0 >>> 8) | (s1 << 24)) | 0;
          const n1 = ((s1 >>> 8) | ((s0 + (s1 >>> 8) + (n0 >>> 8)) << 24)) | 0;
          ram.w32(G.rand, n0);
          ram.w32(G.rand + 4, n1);
          const range = (a - b) >>> 0;
          this.pushS(((range === 0 ? n1 : (n1 >>> 0) % range) + b) | 0);
          break;
        }
        case 0x11: { const a = A(); ram.w32(this.dest(w & 0x7ff), a); break; }
        case 0x12: { const a = A(); ram.w32(this.dest(w & 0x7ff), a === 0 ? 1 : 0); break; }
        case 0x13: this.pushS(this.oscillate(w)); break;
        case 0x14: { const a = this.ref(w >>> 12, 28); ram.w32(this.dest(w & 0x7ff), a); break; }
        case 0x15: pushAB((a, b) => (a >= 0 ? b << (a & 31) : b >> (-a & 31))); break;
        case 0x16: { // push B, then the word at A
          const ra = this.ref(w >>> 12, 28), b = B();
          const v = ra ? ram.r32(ra) : 0;
          this.pushS(b);
          if (ra) this.pushS(v);
          break;
        }
        case 0x17: { const a = A(); ram.w32(this.dest(w & 0x7ff), ~a); break; }
        case 0x18: { // code address (8003A4A4)
          const d = this.varPush((w >>> 18) & 0x3f);
          const t = w & 0x3fff;
          ram.w32(d, t === 0x3fff ? 0 : ram.r32(ram.r32(obj + (w & 0x4000 ? 0x14 : 0x0c)) + 0x14) + t * 4);
          break;
        }
        case 0x19: { const a = A(); ram.w32(this.dest(w & 0x7ff), a < 0 ? -a | 0 : a); break; }
        case 0x1a: this.pushS(this.pad(w & 0x1fffff, 0)); break;
        case 0x1b: { const dt = ram.r32(SP.dt); pushAB((a, b) => ((Math.imul(a, dt) >> 10) + b) | 0); break; }
        case 0x1c:
          ram.w32(obj + 0xbc, this.s6);
          ram.w32(obj + 0xc4, this.s7);
          this.misc(obj, w);
          this.s3 = ram.r32(ram.r32(obj + 0x14) + 0x18);
          this.s4 = ram.r32(ram.r32(obj + 0x10) + 0x18);
          this.s6 = ram.r32(obj + 0xbc);
          break;
        case 0x1d: { // 8003A58C
          const a = A(), b = B();
          const big = 0xffff < a ? 1 : 0;
          const s = this.sin(this.div(b << 11, a) - 1024);
          this.pushS(Math.imul((s + 4096) >> (big * 2), a) >> (13 - big * 2));
          break;
        }
        case 0x1e: { const t = ram.r32(SP.timer); pushAB((a, b) => this.rem((a + t) | 0, b)); break; }
        case 0x1f: { const b = B(); this.pushS(ram.r32(ram.r32(SP.globals) + (b >> 8) * 4)); break; }
        case 0x20: { const a = A(), b = B(); ram.w32(ram.r32(SP.globals) + (b >> 8) * 4, a); break; }
        case 0x21: pushAB((a, b) => ((a << 20) - (b << 20)) >> 20); break;
        case 0x22: this.pushS(this.approach(w)); break;
        case 0x23: {
          const base = ram.r32(obj + 0x40 + ((w >>> 10) & 0x1c));
          this.pushS(ram.s16(base + ((w >>> 14) & 0x7e) + 0x20));
          break;
        }
        case 0x24: {
          const b = B();
          const base = ram.r32(obj + 0x40 + ((w >>> 10) & 0x1c));
          ram.w16(base + ((w >>> 14) & 0x7e) + 0x20, b);
          break;
        }
        case 0x25: this.pushS(this.approachAngle(w)); break;
        case 0x26: {
          const ra = this.ref(w >>> 12, 28), rb = this.ref(w, 24);
          this.pushS(rb);
          if (ra) this.pushS(ra);
          break;
        }
        case 0x27: {
          const a = A();
          ram.w32(this.dest(w & 0x7ff), (a >>> 8) * 4 + ram.r32(ram.r32(obj + 0x0c) + 0x24));
          break;
        }
        case 0x29: callA(() => this.entityProp(obj, w)); break;
        case 0x2a: { const a = A(), b = B(); this.pushS(ram.r32(b + (a >>> 8) * 4)); break; }
        case 0x2b: { const a = A(); const d = this.dest(w & 0x7ff); ram.w32(d, this.sin(a)); break; }
        case 0x2c: { const a = A(); const d = this.dest(w & 0x7ff); ram.w32(d, this.sin(a + 0x400)); break; }
        case 0x2d: { const a = A(); const rb = this.ref(w, 24); this.pushS(this.atan2(ram.r32(rb), a)); break; }
        case 0x2e: {
          const ra = this.ref(w >>> 12, 28);
          const d = this.dest(w & 0x7ff);
          for (let i = 0; i < 3; i++) ram.w32(SCRATCHPAD + 0x20 + 4 * i, ram.r32(ra + 4 * i));
          // FUN_8001EAD8: the vector, camera-relative, turned into the world
          const out = this.physics.cameraToWorld([0, 1, 2].map((i) => ram.r32(ra + 4 * i)));
          for (let i = 0; i < 3; i++) ram.w32(d + 4 * i, out[i]);
          break;
        }
        case 0x2f: case 0x30: break;
        case 0x31: { const r = this.ret(); if (r !== undefined) return r; break; }
        case 0x32: this.branch(w); break;
        case 0x33: if (ram.r32(this.varPop((w >>> 14) & 0x3f)) !== 0) this.branch(w); break;
        case 0x34: if (ram.r32(this.varPop((w >>> 14) & 0x3f)) === 0) this.branch(w); break;
        case 0x35: case 0x36: case 0x37: {
          if (op !== 0x35) {
            const v = ram.r32(this.varPop((w >>> 14) & 0x3f));
            if ((op === 0x36) !== (v !== 0)) {
              this.s6 -= (w >>> 8) & 0x3c;
              break;
            }
          }
          const r = callB(() => this.opChangeState(obj, w, this.s1));
          if (r) return r;
          break;
        }
        case 0x38: case 0x39: { const r = callB(() => this.opAnimFrame(obj, w, this.s1, op === 0x39)); if (r) return r; break; }
        case 0x3a: callA(() => this.opVector(obj, w)); break;
        case 0x3b: this.call(w, (w >>> 20) & 0xf, (() => {
          const t = w & 0x3fff;
          return t === 0x3fff ? 0 : ram.r32(ram.r32(obj + (w & 0x4000 ? 0x14 : 0x0c)) + 0x14) + t * 4;
        })()); break;
        case 0x3c: case 0x44: case 0x45: { const r = callB(() => this.opSendEvent(obj, w, this.s1, op)); if (r) return r; break; }
        case 0x3d: case 0x3e: {
          const r = callB(() => this.opEventResult(obj, w, this.s1, this.s2));
          this.s1 = ram.r32(SP.flags);
          if (r) return r;
          break;
        }
        case 0x3f: case 0x46: callA(() => this.opSpawn(obj, w)); break;
        case 0x40: callA(() => this.opEntry(obj, w)); break;
        case 0x41: callA(() => {
          // gool_op_sound_play (8003780C): the volume operand (bits 12-23, a halfword), the sample operand (bits
          // 0-11, the word naming it); sound_play's handle into +0x12C
          const volume = this.refC(obj, w >>> 12);
          const sample = this.refC(obj, w);
          ram.w32(obj + 0x12c, this.sound.play(obj, sample, ram.s16(volume)));
        }); break;
        case 0x42: callA(() => {
          // gool_op_sound_control (800378F8): the operand (bits 0-11), the target from a variable (bits 12-17; 0 the
          // next sound's template), the kind (bits 20-23; 15 = stop), bit 18 stop when the fades end, bit 19 fade;
          // sound_control's result into +0xD4
          const at = this.refC(obj, w);
          const v = (w >>> 12) & 0x3f;
          const target = v ? ram.r32(this.varC(obj, v)) : 0;
          let op = (w >>> 20) & 0xf;
          if (op === 0xf) op = 0x80000000;
          if (w & 0x40000) op |= 0x40000000;
          if (w & 0x80000) op |= 0x20000000;
          ram.w32(obj + 0xd4, this.sound.control(target, op | 0, at, obj));
        }); break;
        case 0x43: callA(() => this.opCollision(obj, w)); break;
        case 0x47: { // call through a pointer (8003AB64)
          const a = A();
          const r = this.ref(w, 24);
          const target = r ? ram.r32(r) : 0;
          if (!target) this.s6 -= a * 4;
          else this.call(w, a >> 8, target);
          break;
        }
        case 0x48: callA(() => {
          // FUN_80025FDC(B, &A): a camera message B with its arguments from A (0x500 / 0x600: 3,
          // else 1), handled by the camera's next update (FUN_8002609C in camera_update)
          const a = this.refC(obj, w >>> 12);
          const kind = ram.r32(this.refC(obj, w));
          const n = kind === 0x500 || kind === 0x600 ? 3 : 1;
          const args = Array.from({ length: n }, (_, i) => ram.r32(a + 4 * i));
          if (this.cameraMessage) this.cameraMessage(kind, args);
        }); break;
        case 0x49: { // native code (8003AAD4)
          this.native(w);
          if (this.s5 === 0) {
            const r = this.ret();
            if (r !== undefined) return r;
          }
          break;
        }
        // the stream opcodes (gool_op_stream_* 80039A14 / 80039AA4 / 80039B14 / 80039C08; `streams.ts`)
        // 0x4A: opens a stream on the entry reference at operand C and pushes it (FUN_80027664)
        case 0x4a: callA(() => { const ref = this.refC(obj, w); this.push(obj, this.streams.open(ref)); }); break;
        // 0x4B: closes the stream in operand C (FUN_800278F8)
        case 0x4b: callA(() => { this.streams.close(ram.r32(this.refC(obj, w))); }); break;
        // 0x4C: seeks the stream in operand C to the frame in operand A (FUN_800270C4); what changed in obj+0xD4
        case 0x4c: callA(() => {
          const target = this.refC(obj, w >>> 12);
          const stream = this.refC(obj, w);
          ram.w32(obj + 0xd4, this.streams.seek(ram.r32(stream), ram.r32(target)));
        }); break;
        // 0x4D: pops the stream and an animation offset (the sprite record = the entry's animation items + offset
        // >> 8 words) and draws into the record's frame in operand C what operand A's flags say (FUN_80027600)
        case 0x4d: callA(() => {
          const flags = this.refC(obj, w >>> 12);
          const frame = this.refC(obj, w);
          const sp = ram.r32(obj + 0xbc);
          const offset = ram.r32(sp - 4) >>> 0, stream = ram.r32(sp - 8);
          ram.w32(obj + 0xbc, sp - 8);
          const rec = ram.r32(ram.r32(obj + 0xc) + 0x24) + (offset >>> 8) * 4;
          this.streams.draw(stream, rec, ram.r32(frame), ram.r32(flags));
        }); break;
        case 0x4e: { const a = A(), b = B(); this.s6 -= 4; ram.w32(b + (a >>> 8) * 4, ram.r32(this.s6)); break; }
        // Crash 3's three new opcodes (its addresses). 0x4F gool_op_waves_height 800388C8: the height of the waves at the
        // position in operand B, and their slope to operand A (none when A gives no address)
        case 0x4f: callA(() => {
          const slope = this.refC(obj, w >>> 12);
          const pos = this.refC(obj, w);
          this.push(obj, this.waves.heightAt(slope, pos, (v) => this.sqrt(v)));
        }); break;
        case 0x50: callA(() => this.vectorAngles(obj, w)); break;
        // 0x51 (80039C78): a line between two points (x.8), coloured from end to end, that adds to what is behind it
        case 0x51: {
          const a = this.ref(w >>> 12, 28);
          const b = this.ref(w, 24);
          const point = (p: number) => [0, 4, 8].map((o) => ram.r32(p + o) >> 8);
          const color = (at: number) => ram.u8at(obj + at) | (ram.u8at(obj + at + 2) << 8) | (ram.u8at(obj + at + 4) << 16);
          this.lines.push({ a: point(a), b: point(b), colors: [color(0x28), color(0x34)], slot: ram.r32(obj + 0x118) });
          break;
        }
        default:
          this.fault(`opcode ${op.toString(16)} not ported`);
      }
    }
  }

  /** Branch (8003AC98): pc += signed bits 0-9 words, pop bits 10-13 words. */
  private branch(w: number): void {
    this.s5 += (w << 22) >> 20;
    this.s6 -= (w >>> 8) & 0x3c;
  }
  /** Call (8003AAEC) and call through a pointer (8003AB64): frame {flags, pc, packed}, flags &= ~9. */
  private call(_w: number, argc: number, target: number): void {
    const ram = this.ram, obj = this.s0;
    ram.w32(this.s6, this.s1);
    ram.w32(this.s6 + 4, this.s5);
    ram.w32(this.s6 + 8, (this.s6 - argc * 4 - obj - 0x40) | ((this.s7 - obj - 0x40) << 16));
    this.s7 = this.s6;
    this.s6 += 12;
    this.s5 = target;
    this.s1 &= ~9;
  }
  /** Return (8003ABE8): a value to leave the interpreter with, or undefined to go on. */
  private ret(): number | undefined {
    const ram = this.ram, obj = this.s0;
    const packed = ram.r32(this.s7 + 8);
    let code = DONE;
    let next = 0;
    if (packed >>> 16) {
      this.s6 = (packed & 0xffff) + 0x40 + obj;
      this.s5 = ram.r32(this.s7 + 4);
      const low = ram.u16(this.s7);
      this.s7 = (packed >>> 16) + 0x40 + obj;
      next = (this.s1 & 0xffff0000) | low;
      code = OK;
    }
    if (this.s1 & 8) {
      if (!(this.s1 & 0x20)) return -0x1a;
      ram.w32(this.s2, 0xff);
      return OK;
    }
    if (this.s1 & 1 || code > OK) {
      if (this.s1 & 0x10 && code < -0xfe) this.pushS(0);
      return code;
    }
    if ((next & 0xffff) !== 0xffff) this.s1 = next;
    return undefined;
  }
  /** Native code (opcode 0x49) on the R3000 core, with the interpreter's registers. */
  private native(w: number): void {
    const r = this.cpu.r;
    r.fill(0);
    r[R.s0] = this.s0; r[R.s1] = this.s1; r[R.s2] = this.s2; r[R.s3] = this.s3; r[R.s4] = this.s4;
    r[R.s5] = this.s5; r[R.s6] = this.s6; r[R.s7] = this.s7;
    r[R.fp] = SCRATCHPAD;
    r[R.gp] = 0x80060878;
    r[R.sp] = this.cstack - 0x40;
    r[R.a0] = SP.tableCopy;
    r[R.a1] = w;
    r[R.a3] = 0x800398e8;
    try {
      this.cpu.run(this.ram, this.s5);
    } catch (e) {
      if (e instanceof NativeFault) this.fault(e.message);
      throw e;
    }
    if (r[R.s0] !== this.s0) this.fault("native code changed s0");
    this.s1 = r[R.s1]; this.s2 = r[R.s2]; this.s3 = r[R.s3]; this.s4 = r[R.s4];
    this.s5 = r[R.s5]; this.s6 = r[R.s6]; this.s7 = r[R.s7];
  }

  /** Opcode 0x13 (8003A7CC): moves the value at B towards A and bounces back past it. */
  private oscillate(w: number): number {
    const ram = this.ram;
    let target: number, step = 256;
    if (((w >>> 12) & 0xfff) === 0xbf0) {
      this.s6 -= 4; step = ram.r32(this.s6);
      this.s6 -= 4; target = ram.r32(this.s6);
    } else target = this.get(w >>> 12);
    const p = this.ref(w, 24);
    const cur = ram.r32(p);
    let a0: number, a2: number;
    if (target >= 0) {
      a2 = (cur + step) | 0;
      if (((cur - target + step) | 0) >= 0) a2 = (2 * step - target) | 0;
      a0 = a2 >= 0 ? a2 : -a2 | 0;
    } else {
      a2 = (cur - step) | 0;
      if (((cur - target - step) | 0) <= 0) a2 = (-target - 2 * step) | 0;
      a0 = a2 <= 0 ? a2 : -a2 | 0;
    }
    ram.w32(p, a2);
    return a0;
  }
  /** Opcode 0x22 (8003A680): B moved towards A by a step (256, or popped with its target). */
  private approach(w: number): number {
    const ram = this.ram;
    let target: number, step = 256;
    if (((w >>> 12) & 0xfff) === 0xbf0) {
      this.s6 -= 4; step = ram.r32(this.s6);
      this.s6 -= 4; target = ram.r32(this.s6);
      if (step < 0) step = -step | 0;
    } else target = this.get(w >>> 12);
    const cur = this.get(w);
    const d = (target - cur) | 0;
    if (d >= 0) return ((d - step) | 0) <= 0 ? target : (cur + step) | 0;
    return ((d + step) | 0) >= 0 ? target : (cur - step) | 0;
  }
  /** Opcode 0x25 (8003A718): angle B turned towards A by step x dt. */
  private approachAngle(w: number): number {
    const ram = this.ram;
    let target: number, step = 256;
    if (((w >>> 12) & 0xfff) === 0xbf0) {
      this.s6 -= 4; step = ram.r32(this.s6);
      this.s6 -= 4; target = ram.r32(this.s6);
    } else target = this.get(w >>> 12);
    const cur = this.get(w);
    const turn = Math.imul(ram.r32(SP.dt), step) >> 10;
    const d = ((target << 20) - (cur << 20)) >> 20;
    if (((d < 0 ? -d : d) - turn) <= 0) return target;
    return (d >= 0 ? cur + turn : cur - turn) & 0xfff;
  }
  /** gool_pad_test 800356B8; the direction table 8005BF00 has 16 bytes per D-pad combination (12 in Crash 2). */
  private pad(w: number, pad: number): number {
    const ram = this.ram;
    const p = G.padState + pad * 0x50;
    const held = ram.r32(p), pressed = ram.r32(p + 4), w8 = ram.r32(p + 8), wc = ram.r32(p + 12);
    const kind = (w >>> 12) & 3;
    let hit = 1;
    if (kind === 1) hit = held & 0xfff & w;
    else if (kind === 2) hit = pressed & 0xfff & w;
    else if (kind === 3) hit = w & 0xfff & (held | wc);
    if (hit === 0) return (w >>> 20) & 1;
    const dir = (w >>> 16) & 0xf;
    const dirOf = (v: number) => ram.r32(G.padDirections + ((v & 0xf000) >>> 12) * 0x10);
    const bit = (v: number) => (dir === 9 ? v & 0x1000 : dir === 10 ? v & 0x2000 : dir === 11 ? v & 0x4000 : dir === 12 ? v & 0x8000 : -1);
    const dk = (w >>> 14) & 3;
    let r = hit;
    if (dk === 2) {
      const b = bit(pressed);
      r = b >= 0 ? b : dir === dirOf(pressed) ? 1 : 0;
    } else if (dk === 1) {
      const b = bit(held);
      r = b >= 0 ? b : dir === dirOf(pressed) ? (dir !== dirOf(w8) ? 1 : 0) : 0;
    } else if (dk > 2) r = dir === dirOf(pressed) || dir === dirOf(w8) ? 1 : 0;
    if (w & 0x100000) r = r === 0 ? 1 : 0;
    return r;
  }

  /** gool_op_entity_prop 8003756C (opcode 0x29). */
  private entityProp(obj: number, w: number): void {
    const ram = this.ram;
    const id = ram.r32(this.refC(obj, w >>> 12));
    let d: number;
    if ((w & 0xe00) === 0xe00) {
      if ((w & 0xfff) === 0xe1f) {
        d = ram.r32(obj + 0xbc);
        ram.w32(obj + 0xbc, d + 4);
      } else d = obj + 0x40 + (w & 0x1ff) * 4;
    } else d = this.refC(obj, w & 0xfff);
    if (d) ram.w32(d, ram.r32(obj + 0xf0) ? this.propInt(ram.r32(obj + 0xf0), id >>> 8) : 0);
  }

  /** gool_op_change_state 8003900C. */
  private opChangeState(obj: number, w: number, flags: number): number {
    const ram = this.ram;
    const argc = (w >>> 10) & 0xf;
    const argv = this.local(16);
    for (let i = argc - 1; i >= 0; i--) {
      const sp = ram.r32(obj + 0xbc) - 4;
      ram.w32(obj + 0xbc, sp);
      ram.w32(argv + 4 * i, ram.r32(sp));
    }
    let mask = ram.r32(obj + 0xb0);
    const effect = ram.r32(obj + 0x108);
    if ((effect - 3) >>> 0 < 2 || effect === 2) mask |= 0x402;
    let r = 0;
    const state = w & 0x3ff;
    if ((mask & ram.r32(ram.r32(ram.r32(obj + 0x0c) + 0x20) + state * 16)) === 0) {
      r = this.changeState(obj, state, argc, argv);
      if (stops(r) || !(flags & 2)) {
        ram.w32(obj + 0xbc, ram.r32(obj + 0xbc) - 4);
        r = 0;
      }
    }
    this.release(16);
    return r;
  }

  /** gool_op_anim_frame 80039104 / gool_op_anim_frame_var 800391D8. */
  private opAnimFrame(obj: number, w: number, flags: number, byVar: boolean): number {
    const ram = this.ram;
    if (byVar) {
      let p: number;
      if ((w & 0xe00) === 0xe00) {
        if ((w & 0xfff) === 0xe1f) {
          p = ram.r32(obj + 0xbc) - 4;
          ram.w32(obj + 0xbc, p);
        } else p = obj + 0x40 + (w & 0x1ff) * 4;
      } else p = this.refC(obj, w & 0xfff);
      ram.w32(obj + 0xec, ram.r32(p));
    } else {
      ram.w32(obj + 0xec, (w & 0x7f) << 8);
      ram.w32(obj + 0xe8, ram.r32(ram.r32(obj + 0x0c) + 0x24) + ((w >>> 5) & 0x7fc));
    }
    this.push(obj, (((w >>> 16) & 0x3f) << 24) | ram.r32(G.frameCount));
    const facing = (w >>> 22) & 3;
    const sx = ram.r32(obj + 0x78);
    if ((facing === 1 && sx >= 1) || (facing === 0 && sx < 0) || facing === 2) ram.w32(obj + 0x78, -sx | 0);
    return flags & 4 ? OK : 0;
  }

  /** gool_op_send_event 80039310, gool_op_broadcast_event 80039684, gool_op_send_event_ex? 800394C4. */
  private opSendEvent(obj: number, w: number, flags: number, op: number): number {
    const ram = this.ram;
    const target = op === 0x44 ? 0 : ram.r32(obj + 0x40 + ((w >>> 19) & 0x1c));
    let ev: number;
    if ((w & 0xe00) === 0xe00) {
      if ((w & 0xfff) === 0xe1f) {
        ev = ram.r32(obj + 0xbc) - 4;
        ram.w32(obj + 0xbc, ev);
      } else ev = obj + 0x40 + (w & 0x1ff) * 4;
    } else ev = this.refC(obj, w & 0xfff);
    ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) & ~0x20000);
    const cond = this.varC(obj, (w >>> 12) & 0x3f);
    if (ram.r32(cond) === 0 || (op !== 0x44 && !target) || !ev) ram.w32(obj + 0xd4, 0);
    else {
      const argc = (w >>> 18) & 7;
      const argv = this.local(18);
      for (let i = 0; i < argc; i++) ram.w32(argv + 4 * i, ram.r32(ram.r32(obj + 0xbc) + (i - argc) * 4));
      const event = ram.r32(ev);
      if (op === 0x3c) this.sendEvent(obj, target, event, argc, argv);
      else if (op === 0x44) this.broadcast(obj, event, (w >>> 21) & 7, argc, argv);
      else this.sendEventEx(obj, target, event, (w >>> 21) & 7, argc, argv);
      this.release(18);
    }
    if (!(ram.r32(obj + 0xa8) & 0x20000)) ram.w32(obj + 0xbc, ram.r32(obj + 0xbc) - ((w >>> 16) & 0x1c));
    else {
      if (flags & 2) return OK;
      ram.w32(obj + 0xbc, ram.r32(obj + 0xbc) - 4);
    }
    return 0;
  }

  /** gool_op_event_result 8003981C (opcodes 0x3D / 0x3E). */
  private opEventResult(obj: number, w: number, flags: number, out: number): number {
    const ram = this.ram;
    const action = (w >>> 22) & 3, cond = (w >>> 20) & 3;
    ram.w32(SP.flags, flags);
    if (!(flags & 8)) return -0xe;
    let ok = 0;
    if (cond === 0) ok = 1;
    else if (cond === 1) ok = ram.r32(this.varC(obj, (w >>> 14) & 0x3f));
    else if (cond === 2) ok = ram.r32(this.varC(obj, (w >>> 14) & 0x3f)) === 0 ? 1 : 0;
    if (ok === 0) {
      if (action === 0) {
        ram.w32(obj + 0xc0, ram.r32(obj + 0xc0) + ((w << 22) >> 20));
        ram.w32(obj + 0xbc, ram.r32(obj + 0xbc) - ((w >>> 8) & 0x3c));
      }
      return 0;
    }
    flags |= 0x20;
    ram.w32(out + 4, w >>> 24 !== 0x3d ? 1 : 0);
    ram.w32(SP.flags, flags);
    if (action === 1) {
      const argc = (w >>> 10) & 0xf;
      for (let i = argc - 1; i >= 0; i--) {
        const sp = ram.r32(obj + 0xbc) - 4;
        ram.w32(obj + 0xbc, sp);
        ram.w32(out + 12 + 4 * i, ram.r32(sp));
      }
      ram.w32(out + 8, argc);
      const r = this.framePop(obj, 0);
      if (stops(r)) return r;
      ram.w32(out, w & 0x3ff);
    } else if (action === 2) {
      const r = this.framePop(obj, 0);
      if (stops(r)) return r;
      ram.w32(out, 0xff);
    } else return 0;
    return OK;
  }

  /** gool_op_spawn 80038AFC (0x3F, and 0x46 which may reclaim an object). */
  private opSpawn(obj: number, w: number): void {
    const ram = this.ram;
    let count = w & 0x3f;
    const argc = (w >>> 20) & 0xf;
    let pop = argc;
    if (count === 0) {
      pop = argc + 1;
      count = ram.r32(ram.r32(obj + 0xbc) - pop * 4);
    }
    for (let i = 0; i < count; i++) {
      const child = this.spawn(obj, (w >>> 12) & 0xff, (w >>> 6) & 0x3f, argc, ram.r32(obj + 0xbc) - argc * 4, w >>> 24 === 0x46);
      if (child < -0xfe) {
        ram.w32(child + 0x50, obj);
        ram.w32(obj + 0xd4, child);
      } else ram.w32(obj + 0xd4, 0);
    }
    ram.w32(obj + 0xbc, ram.r32(obj + 0xbc) - pop * 4);
  }

  /** gool_op_entry 80038F00 (opcode 0x40). */
  private opEntry(obj: number, w: number): void {
    const ram = this.ram;
    const kind = ram.r32(this.ref36(obj, (w >>> 12) & 0xfff, false));
    const p = this.ref36(obj, w & 0xfff, false);
    switch (kind) {
      case 1: case 6: ram.w32(obj + 0xd4, this.resolve(p)); break;
      case 2: ram.w32(obj + 0xd4, this.resident(p, true)); break;
      case 3: this.push(obj, this.resident(p, false)); break;
      case 4: this.push(obj, this.freePages()); break;
      case 5: {
        // FUN_80014918 counts the listed entries that still need a page: none, as every entry is resident
        const n = ram.r32(p);
        const sp = ram.r32(obj + 0xbc) - n * 4;
        ram.w32(sp, 0);
        ram.w32(obj + 0xbc, sp + 4);
        break;
      }
    }
  }

  /** gool_op_vector 8003817C (opcode 0x3A): vectors at obj+0x60 + 12 x n. */
  private opVector(obj: number, w: number): void {
    const ram = this.ram;
    const v = obj + ((w >>> 12) & 7) * 12 + 0x60;
    const p = this.refC(obj, w);
    const sub = (w >>> 18) & 7;
    switch (sub) {
      case 0:
        if (p && ram.r32(obj + 0xf0)) {
          const tmp = this.local(3);
          for (let i = 0; i < 3; i++) ram.w32(tmp + 4 * i, ram.r32(v + 4 * i));
          this.pathEval(obj, ram.r32(p), tmp);
          for (let i = 0; i < 3; i++) ram.w32(v + 4 * i, ram.r32(tmp + 4 * i));
          ram.w32(obj + 0xfc, ram.r32(v + 4));
          this.release(3);
        }
        break;
      case 2: {
        const heading = ram.r32(obj + 0x94) & 0xfff;
        const speed = ram.r32(p);
        ram.w32(v, Math.imul(this.sin(heading) >> 4, speed) >> 8);
        const c = Math.imul(this.cos(heading) >> 4, speed) >> 8;
        if (((ram.u8at(obj + 0x120) - 6) >>> 0) < 2) ram.w32(v + 4, c);
        else ram.w32(v + 8, c);
        ram.w32(obj + 0x104, speed);
        break;
      }
      case 1: {
        // FUN_8001ED60: vector A projected onto the screen (RTPS with the camera matrix 80060774): x from the centre,
        // y up from row 0x6C, depth, all x.8; then the three words at p scaled by 0x118 / depth
        const b = obj + ((w >>> 15) & 7) * 12 + 0x60;
        const s = screenSetup(ram, this.screenShake);
        const q = gteRtps(cameraMatrix(ram, this), cameraRelative(ram, [ram.r32(v), ram.r32(v + 4), ram.r32(v + 8)]), s.h, s.ofx, s.ofy);
        ram.w32(b, (q.sx - 0x100) * 0x100);
        ram.w32(b + 4, (0x6c - q.sy) * 0x100);
        ram.w32(b + 8, q.sz << 8);
        const depth = ram.r32(b + 8) >> 8;
        if (ram.r32(p) !== 0 && depth !== 0) {
          for (let i = 0; i < 3; i++) ram.w32(p + 4 * i, Math.trunc(Math.imul(ram.r32(p + 4 * i), 0x118) / depth) | 0);
        }
        break;
      }
      case 3: case 6: {
        // vertex *p >> 8 of the linked object's model frame (3 bytes each after the frame's boxes; the frame in
        // between averaged in): sub-op 3 by transform_local_point (Crash 3 8001FFF0) with the model's scale, not turned;
        // sub-op 6 by the object's matrix (800200C8), plus the frame's own offset (+8), scaled as the model and the
        // object are
        const link = ram.r32(obj + 0x40 + ((w >>> 19) & 0x1c));
        const anim = ram.r32(link + 0xe8);
        if (!anim || ram.u8at(anim) !== 1) break;
        const data = ram.r32(link + 8);
        const vertex = (f: number) => {
          const b = f + (ram.r32(p) >>> 8) * 3 + ram.r32(f + 0x14) * 0x28 + 0x1c;
          return [
            (ram.s16(f) + ram.u8at(b) * 0x20) * 0x100,
            (ram.s16(f + 2) + ram.u8at(b + 2) * 0x20) * 0x100,
            (ram.r32(f + 4) + ram.u8at(b + 1) * 0x20) * 0x100,
          ];
        };
        const f0 = ram.r32(data + 0x20), f1 = ram.r32(data + 0x24);
        let local = vertex(f0);
        if (f0 !== f1) {
          const other = vertex(f1);
          local = local.map((x, i) => (x + other[i]) >> 1);
        }
        const pos = [ram.r32(link + 0x60), ram.r32(link + 0x64), ram.r32(link + 0x68)];
        let out: number[];
        if (sub === 3) {
          const sc = ram.r32(ram.r32(data + 0x28) + 0x10);
          out = this.physics.localPoint(local, pos, [0, 0, 0], [ram.r32(sc), ram.r32(sc + 4), ram.r32(sc + 8)]);
        } else {
          // the point >> 4 through the s16 matrix at the data block (mat3_apply), × 16
          const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => ram.s16(data + 2 * (3 * i + j))));
          const r = gteRotate(m, local.map((x) => x >> 4));
          const sc = ram.r32(ram.r32(data + 0x28) + 0x10);
          const shift = (f: number) => [ram.s16(f + 8), ram.s16(f + 0xa), ram.r32(f + 0xc)];
          const a = shift(f0), b = shift(f1);
          out = r.map((x, i) => {
            const by = Math.imul(ram.r32(sc + 4 * i), ram.r32(link + 0x78 + 4 * i)) >> 12;
            const moved = f0 === f1 ? Math.imul(a[i], by) >> 4 : Math.imul(a[i] + b[i], by) >> 5;
            return (Math.imul(x, 16) + pos[i] + moved) | 0;
          });
        }
        for (let i = 0; i < 3; i++) ram.w32(v + 4 * i, out[i]);
        break;
      }
      case 4: case 5: {
        // sub-op 5: transform_local_point (Crash 3 8001FFF0), the point (two popped words and *p) turned by the angles
        // at +0x90 about vector A, into vector B. Sub-op 4 (new in Crash 3): the point *p ahead of the linked object,
        // by its pitch and yaw; the two popped words are not used
        const z = ram.r32(p);
        let sp = ram.r32(obj + 0xbc) - 4;
        const y = ram.r32(sp);
        sp -= 4;
        const x = ram.r32(sp);
        ram.w32(obj + 0xbc, sp);
        const r3 = (o: number) => [ram.r32(obj + o), ram.r32(obj + o + 4), ram.r32(obj + o + 8)];
        let out: number[];
        if (sub === 4) {
          const link = ram.r32(obj + 0x40 + ((w >>> 19) & 0x1c));
          const pitch = -ram.r32(link + 0x6c) | 0, yaw = ram.r32(link + 0x70);
          const flat = Math.imul(z >> 2, this.cos(pitch)) >> 12;
          out = [
            ((Math.imul(flat, this.sin(yaw)) >> 10) + ram.r32(link + 0x60)) | 0,
            ((Math.imul(z >> 2, this.sin(pitch)) >> 10) + ram.r32(link + 0x64)) | 0,
            ((Math.imul(flat, this.cos(yaw)) >> 10) + ram.r32(link + 0x68)) | 0,
          ];
        } else out = this.physics.localPoint([x, y, z], [ram.r32(v), ram.r32(v + 4), ram.r32(v + 8)], r3(0x90), null);
        const b = obj + ((w >>> 15) & 7) * 12 + 0x60;
        for (let i = 0; i < 3; i++) ram.w32(b + 4 * i, out[i]);
        break;
      }
      case 7: {
        // FUN_8001EC2C(a, b, 0): vector A in camera space (RotTrans with the camera matrix 80060774), x.8, y flipped
        const b = obj + ((w >>> 15) & 7) * 12 + 0x60;
        const r = gteRotate(cameraMatrix(ram, this), cameraRelative(ram, [ram.r32(v), ram.r32(v + 4), ram.r32(v + 8)]));
        ram.w32(b, r[0] << 8);
        ram.w32(b + 4, Math.imul(r[1], -0x100));
        ram.w32(b + 8, r[2] << 8);
        break;
      }
    }
  }

  /**
   * gool_op_collision 80038700 (opcode 0x43): world probes from the object's position. Vector B (bits 15-17) gets the
   * probed position, the result operand three words from the handler's stack frame. The disc uses sub-ops 0 (bounceTrace), 1 (the floor
   * under the object, FUN_80028A28, into +0xD4), 3 (the light of the ground under it, FUN_80028FE0) and 6 (the light
   * its entity names, FUN_800294B4). For 1 and 3 the game never fills the three result words: they are whatever its
   * stack held there; here the frame starts zeroed, so they are 0 (the disc's scripts write them to v38-v40).
   */
  private opCollision(obj: number, w: number): void {
    const ram = this.ram;
    const v = obj + ((w >>> 12) & 7) * 12 + 0x60;
    this.ref36(obj, w & 0xfff, false);
    const sub = (w >>> 18) & 7;
    const world = this.physics.collision;
    if (sub === 6) {
      world.entityLight(obj);
      return;
    }
    if (sub > 6) return;
    const frame = this.local(32); // the handler's 0x80-byte frame
    const pos = [ram.r32(obj + 0x60), ram.r32(obj + 0x64), ram.r32(obj + 0x68)];
    let p: number[], result: number;
    if (sub === 0) {
      // Crash 3 800296F8, a bounce trace from the object's middle along vector A (thrown fruit, SwiOC in 0E and 1C)
      p = [pos[0], (pos[1] + Math.trunc(ram.r32(ram.r32(obj + 8) + 0x40) / 2)) | 0, pos[2]];
      const vel = [0, 1, 2].map((i) => ram.r32(v + 4 * i));
      ram.w32(obj + 0xd4, world.bounceTrace(p, vel));
      result = 32;
      vel.forEach((s, i) => ram.w32(frame + result + 4 * i, s));
    } else if (sub === 1) {
      const player = ram.r32(G.player);
      if (obj === player || ram.r32(obj + 0x44) === player) world.playerGround(obj, [...pos]);
      p = [...pos];
      ram.w32(obj + 0xd4, world.groundFollow(p));
      result = 80;
    } else {
      const alt = sub === 5 || sub === 3;
      const zone = ram.r32(obj + 0x18) || ram.r32(G.currentZone);
      const side = (ram.r32(ram.r32(zone + 0x10) + 0x2dc) & 1) !== 0;
      world.groundLight(obj, pos, (side ? 2 : 1) | (alt ? 4 : 0), (sub - 4) >>> 0 > 1);
      p = pos;
      result = 64;
    }
    if ((w & 0xfff) !== 0xbe0) {
      let d: number;
      if ((w & 0xe00) === 0xe00) {
        if ((w & 0xfff) === 0xe1f) {
          d = ram.r32(obj + 0xbc);
          ram.w32(obj + 0xbc, d + 4);
        } else d = obj + 0x40 + (w & 0x1ff) * 4;
      } else d = this.refC(obj, w);
      for (let i = 0; i < 3; i++) ram.w32(d + 4 * i, ram.r32(frame + result + 4 * i));
    }
    this.release(32);
    const b = obj + ((w >>> 15) & 7) * 12 + 0x60;
    for (let i = 0; i < 3; i++) ram.w32(b + 4 * i, p[i]);
  }

  /** gool_op_misc (Crash 3 80035D08) (opcode 0x1C). */
  private misc(obj: number, w: number): void {
    const ram = this.ram;
    let p: number;
    if ((w & 0xe00) === 0xe00) {
      if ((w & 0xfff) === 0xe1f) {
        p = ram.r32(obj + 0xbc) - 4;
        ram.w32(obj + 0xbc, p);
      } else p = obj + 0x40 + (w & 0x1ff) * 4;
    } else p = this.refC(obj, w & 0xfff);
    const arg = (w << 12) >> 27;
    const link = () => ram.r32(obj + 0x40 + ((w >>> 10) & 0x1c));
    const sub = (w >>> 20) & 0xf;
    const flagsOf = (v: number) => G.entityFlags + 4 * (v >>> 8);
    switch (sub) {
      case 1: case 6: {
        // distances from p (sub-op 6) or the object to the linked object, or to the origin (bit 3): 0 / 4 about, 1
        // exact, and over the ground: 2 / 6 about, 3 exact, 7 exact for long ways (whole 0x10000s); 5 pushes nothing
        const a = sub === 6 ? p : obj + 0x60;
        const b = arg & 8 ? ORIGIN : link() + 0x60;
        const kind = arg & 7;
        if (kind === 0 || kind === 4) this.pushC(obj, this.distance(a, b));
        else if (kind === 1) this.pushC(obj, this.distanceExact(a, b));
        else if (kind === 3) this.pushC(obj, this.distanceXZ(a, b));
        else if (kind !== 5) {
          const dx = (ram.r32(a) - ram.r32(b)) | 0, dz = (ram.r32(a + 8) - ram.r32(b + 8)) | 0;
          if (kind === 7) {
            const x = dx >> 16, z = dz >> 16;
            this.pushC(obj, this.sqrt((Math.imul(x, x) + Math.imul(z, z)) >>> 0) << 16); // 80031D4C
          } else {
            const x = Math.abs(dx), z = Math.abs(dz); // 80031B50
            this.pushC(obj, x < z ? z + (x >> 2) : x + (z >> 2));
          }
        }
        break;
      }
      case 2:
        if (((ram.u8at(obj + 0x120) - 6) >>> 0) < 2) {
          // FUN_80031298: the angle from the linked object to p in the x-y plane (side views)
          const l = link() + 0x60;
          this.pushC(obj, this.atan2(ram.r32(p) - ram.r32(l), ram.r32(p + 4) - ram.r32(l + 4)) & 0xfff);
        } else this.pushC(obj, this.heading(arg & 1 ? ORIGIN : link() + 0x60, p));
        break;
      case 3: this.pushC(obj, ram.r32((ram.r32(p) >>> 8) * 4 + link() + 0x40)); break;
      case 4: {
        const target = link();
        const sp = ram.r32(obj + 0xbc) - 4;
        ram.w32(obj + 0xbc, sp);
        ram.w32((ram.r32(p) >>> 8) * 4 + target + 0x40, ram.r32(sp));
        break;
      }
      case 5: {
        // changed in Crash 3: the vector at p gets the popped length (bit 0: over the ground only, y stays)
        const sp = ram.r32(obj + 0xbc) - 4;
        ram.w32(obj + 0xbc, sp);
        const want = ram.r32(sp) >> 8;
        const x = ram.r32(p) >> 8, y = ram.r32(p + 4) >> 8, z = ram.r32(p + 8) >> 8;
        let len: number;
        if (arg & 1) len = this.sqrt((Math.imul(x, x) + Math.imul(z, z)) >>> 0);
        else {
          len = this.sqrt((Math.imul(x, x) + Math.imul(y, y) + Math.imul(z, z)) >>> 0);
          ram.w32(p + 4, len === 0 ? 0 : Math.trunc(Math.imul(y, want) / len) << 8);
        }
        let nx = 0, nz = 0;
        if (want < 0x11) {
          if (len !== 0) {
            nx = Math.trunc(Math.imul(ram.r32(p), want) / len);
            nz = Math.trunc(Math.imul(ram.r32(p + 8), want) / len);
          }
        } else {
          len >>= 4;
          if (len !== 0) {
            nx = Math.trunc(Math.trunc(Math.imul(x, want) / 16) / len) << 8;
            nz = Math.trunc(Math.trunc(Math.imul(z, want) / 16) / len) << 8;
          }
        }
        ram.w32(p, nx);
        ram.w32(p + 8, nz);
        break;
      }
      case 7: {
        if (!p) return;
        let found = 0;
        const id = ram.r32(p);
        if (id !== 0 && ram.r32(flagsOf(id)) & 1) found = this.findByEntity(id);
        this.pushC(obj, found);
        break;
      }
      case 8:
        if (p) ram.w32(flagsOf(ram.r32(p)), arg === 0 ? ram.r32(flagsOf(ram.r32(p))) | 2 : ram.r32(flagsOf(ram.r32(p))) & ~2);
        break;
      case 9: {
        let zone = ram.r32(G.currentZone);
        if (p) zone = this.physics.collision.zoneAt([0, 4, 8].map((o) => ram.r32(p + o))); // zone_find_neighbour_at 80027DEC
        if (zone < -0xfe) ram.w32(link() + 0x18, zone);
        break;
      }
      case 10: {
        // the jump table at 80010878: set or clear the entity's flags 4, 8 and 1; kinds 4 and 5 also take the
        // entity off / put it on the level's saved record list (8001F94C / 8001F8B4) before clearing / setting 8
        if (!p || arg >>> 0 >= 10) break;
        const f = flagsOf(ram.r32(p));
        if (arg === 4) this.recordClear(ram.r32(p));
        if (arg === 5) this.recordAdd(ram.r32(p));
        const bits = [~4, 4, ~8, 8, ~8, 8, 0, 0, ~1, 1][arg];
        if (bits) ram.w32(f, bits < 0 ? ram.r32(f) & bits : ram.r32(f) | bits);
        break;
      }
      case 11:
        if (arg === 1 || arg === 2 || arg === 3) {
          const f = p ? ram.r32(flagsOf(ram.r32(p))) : 0;
          this.pushC(obj, !p ? 0 : arg === 2 ? f & 4 : arg === 1 ? ((f >>> 1) ^ 1) & 1 : f & 8);
        }
        break;
      case 12: this.command(obj, w, p, link); break;
      case 13: {
        // the nearest object of the categories in bits 15-19 that would take the event *p (FUN_80018E68 over
        // list 4, then list 3 when any of bits 0-2, 4 is set)
        const kind = (w >>> 15) & 0x1f;
        const best = { obj: 0, dist: 0x7fffffff };
        const self = link(), event = ram.r32(p);
        const visit = (o: number) => this.nearestStep(o, kind, self, event, best);
        this.treeWalk(G.objectLists + 8 * 4, visit);
        if (kind & 0x17) this.treeWalk(G.objectLists + 8 * 3, visit);
        this.pushC(obj, best.obj);
        break;
      }
      case 14: {
        // the point p inside the linked object's box (part 0 of its model, else around its position)
        const l = link();
        const e = (l & 0xff800003) === (0x80000000 | 0) ? this.solids.register(l, -2) : 0;
        if (!e) {
          this.pushC(obj, 0);
          break;
        }
        this.pushC(obj, pointInBox([0, 4, 8].map((o) => ram.r32(p + o)), this.solids.box8(e)) ? 1 : 0);
        this.solids.pop();
        break;
      }
      case 15: // the memory card commands and the records (Crash 3 80017CA8); the result in obj+0xD4
        ram.w32(obj + 0xd4, this.cardCommand(obj, (w >>> 15) & 0x1f, ram.r32(p)));
        break;
    }
  }
  /** FUN_8001456C: the page buffers less the pages (of either table) in use and referenced. */
  private freePages(): number {
    const ram = this.ram;
    let n = ram.r32(G.pageCount);
    for (const t of [G.pageCount2, G.pageCount]) {
      for (let i = 0, r = t + 4; i < ram.r32(t); i++, r += 0x2c) if (ram.s16(r + 4) !== 1 && ram.u8at(r + 0xf) !== 0) n--;
    }
    return n;
  }
  /** FUN_8003118C: the exact distance (isqrt 80041A78 of the squares of the differences >> 8), << 8. */
  private distanceExact(a: number, b: number): number {
    const ram = this.ram;
    const d = (o: number) => (ram.r32(a + o) - ram.r32(b + o)) >> 8;
    const x = d(0), y = d(4), z = d(8);
    return isqrt((Math.imul(x, x) + Math.imul(y, y) + Math.imul(z, z)) | 0) << 8;
  }
  /** gool_tree_find 80018BE4 with a callback that never stops it: every object under a list header, parents first. */
  private treeWalk(header: number, visit: (o: number) => void): void {
    const ram = this.ram;
    const walk = (o: number) => {
      for (; o; ) {
        const next = ram.r32(o + 0x48);
        visit(o);
        walk(ram.r32(o + 0x4c));
        o = next;
      }
    };
    walk(ram.r32(header + 4));
  }
  /** gool_tree_find 80018BE4 from a list header: the first object (parents first) the test accepts, else 0. */
  treeFind(header: number, test: (o: number) => boolean): number {
    const ram = this.ram;
    const find = (o: number): number => {
      for (; o; ) {
        const next = ram.r32(o + 0x48);
        if (test(o)) return o;
        const c = find(ram.r32(o + 0x4c));
        if (c) return c;
        o = next;
      }
      return 0;
    };
    return find(ram.r32(header + 4));
  }
  /** gool_lists_foreach 80018DD0 with gool_list_foreach_post 80018D28: every object of lists 0-7, children first. */
  private listsWalkPost(visit: (o: number) => void): void {
    const ram = this.ram;
    const post = (o: number) => {
      for (let c = ram.r32(o + 0x4c); c; ) {
        const next = ram.r32(c + 0x48);
        post(c);
        c = next;
      }
      visit(o);
    };
    for (let i = 0; i < 8; i++) {
      for (let o = ram.r32(G.objectLists + 8 * i + 4); o; ) {
        const next = ram.r32(o + 0x48);
        post(o);
        o = next;
      }
    }
  }
  /** FUN_80018E68: keep `o` as the nearest when it is of a wanted category and would take the event. */
  private nearestStep(o: number, kind: number, self: number, event: number, best: { obj: number; dist: number }): void {
    const ram = this.ram;
    if (o === self) return;
    const type = ram.r32(o + 0x0c);
    if (!((1 << ((ram.r32(ram.r32(type + 0x10) + 4) >> 8) & 0x1f)) & kind)) return;
    const dist = this.distance(o + 0x60, self + 0x60);
    if (best.dist <= dist) return;
    let take = true;
    if (event !== 0xff) {
      const state = ram.u16(ram.r32(type + 0x1c) + (event >> 8) * 2);
      const effect = ram.r32(o + 0x108);
      const shielded = (effect - 3) >>> 0 < 2 || effect === 2;
      if (state !== 0xff) {
        if (!(state & 0x8000)) {
          const mask = ram.r32(o + 0xb0) | (shielded ? 0x402 : 0);
          if (mask & ram.r32(ram.r32(type + 0x20) + state * 16)) return;
        } else if (event === 0xf00) {
          // ask the object's handler (FUN_8001D22C with the argument 0x100); it answers in self+0xD8
          ram.w32(o + 0x5c, self);
          this.push(o, 0x100);
          this.framePush(o, 1, 0xffff);
          ram.w32(o + 0xc0, ram.r32(type + 0x14) + (state & 0x3fff) * 4);
          this.interpret(o, 3, 0);
          if (ram.r32(self + 0xd8) === 0) return;
        }
      } else if (event === 0x300 && !shielded && !(ram.r32(o + 0xb0) & 2)) {
        take = true;
      } else if (event === 0xa00 && !(ram.r32(o + 0x100) & 0x200)) {
        take = true;
      } else if (event !== 0x1d00 || ram.r32(o + 0x100) & 0x800000) return;
    }
    if (take) {
      best.obj = o;
      best.dist = dist;
    }
  }
  /** FUN_8001F94C: the entity's entry in the saved record list (g_entityRecords 8006935C) is emptied (1, or 0 at the end). */
  private recordClear(id: number): void {
    const ram = this.ram;
    const key = ((id >> 8) | (ram.r32(ram.r32(G.levelHeader) + 8) << 9)) & 0xffff;
    for (let a = G.entityRecords; ram.u16(a) !== 0; a += 2) {
      if (ram.u16(a) === key) {
        ram.w16(a, ram.u16(a + 2) === 0 ? 0 : 1);
        return;
      }
    }
  }
  /** FUN_8001F8B4: the entity is added to the saved record list (into the last hole, else at the end), unless the
   * current zone has flag 0x2000. */
  private recordAdd(id: number): void {
    const ram = this.ram;
    const key = ((id >> 8) | (ram.r32(ram.r32(G.levelHeader) + 8) << 9)) & 0xffff;
    if (ram.r32(ram.r32(ram.r32(G.currentZone) + 0x10) + 0x2dc) & 0x2000) return;
    let a = G.entityRecords, hole = 0;
    for (; ram.u16(a) !== 0; a += 2) {
      if (ram.u16(a) === key) return;
      if (ram.u16(a) === 1) hole = a;
    }
    ram.w16(hole || a, key);
  }
  /** FUN_80019FA0: the object spawned from an entity (obj+0xB8 = ID << 8), searched in lists 3 and 4. */
  findByEntity(id: number): number {
    const ram = this.ram;
    const find = (o: number): number => {
      for (; o; o = ram.r32(o + 0x48)) {
        if (ram.r32(o + 0xb8) === id) return o;
        const c = find(ram.r32(o + 0x4c));
        if (c) return c;
      }
      return 0;
    };
    for (let i = 3; i < 5; i++) {
      const f = find(ram.r32(G.objectLists + 8 * i + 4));
      if (f) return f;
    }
    return 0;
  }
  /** Game commands (misc sub-op 12, bits 15-19). */
  /**
   * FUN_80019E28(zone) / FUN_80019D30: the objects in `zone` not spawned from an entity (+0xB8 = 0), without +0xAC &
   * 0x1000000 and +0x100 & 0x10000 (Crash 3), get event 0x1A00 and die if still there (or 800608D0 = −1).
   */
  private killLoose(z: number): void {
    const ram = this.ram;
    this.listsWalkPost((o) => {
      if (ram.r32(o + 0xb8) || !ram.r32(o) || ram.r32(o + 0x18) !== z) return;
      if (ram.r32(o + 0xac) & 0x1000000 || ram.r32(o + 0x100) & 0x10000) return;
      this.sendEvent(0, o, 0x1a00, 0, 0);
      if (ram.r32(o + 0x18) === z || ram.r32(0x80065d60 | 0) === -1) this.kill(o, false);
    });
  }

  /** The 16 bytes world_wave_phases_update (8002FB84) left at 1F800100 this frame, for the 0x200 world renderer. */
  readonly waveTable = new Uint8Array(16);

  /**
   * world_wave_phases_update? (8002FB84): 16 phases at 8005F4AC, a triangle wave of size 8005F214 (127) stepped by
   * 8005F210 (10). With `reset` (FUN_8002F228) phase i = ((size + 1) / 8)·i − size; else, unless the game is paused,
   * each phase += step and goes back to 1 − size past size, and the table at 1F800100 gets |phase| as bytes. main_loop
   * runs it right before world_render, when the world is drawn (g_updateMask 1) and the zone has worlds; the
   * scratchpad is overwritten later in the frame (gool_scratchpad_setup), so the table is kept here too.
   */
  wavePhases(reset: boolean): void {
    const ram = this.ram;
    const step = ram.r32(crash2(0x8005f210)), size = ram.r32(crash2(0x8005f214));
    for (let i = 0; i < 16; i++) {
      const at = (crash2(0x8005f4ac) + 4 * i) | 0;
      if (reset) ram.w32(at, Math.trunc((size + 1) / 8) * i - size);
      else {
        if (ram.r32(G.paused) === 0) {
          const v = ram.r32(at) + step;
          ram.w32(at, v > size ? 1 - size : v);
        }
        this.waveTable[i] = Math.abs(ram.r32(at)) & 0xff;
        ram.w8((0x1f800100 + i) | 0, this.waveTable[i]);
      }
    }
  }

  /**
   * FUN_8002F228(fresh) (Crash 3 attempt_reset 8002FDC4): the state of one attempt at the level, from level_preload_common_gool (fresh) and the
   * restore. object_world_collide(0, 0, 0) has nothing kept here to reset; world_wave_phases_update(1) resets the
   * wave phases (8002F30C).
   */
  private attemptReset(fresh: boolean): void {
    const ram = this.ram;
    this.wavePhases(true);
    for (const a of [0x8006901c, 0x80068ff0, 0x800690f0, 0x80069118, CK.noDeath, 0x80068e40]) ram.w32(a | 0, 0);
    if (ram.r32(0x8006909c | 0) !== 2) ram.w32(0x80069028 | 0, 0);
    ram.w32(0x80069020 | 0, 1);
    if (fresh) {
      for (const a of [0x80069124, 0x80069128, CK.restores, CK.deathsInRow, 0x80068f38, 0x800690c8,
        CK.restoresHere, CK.checkpointNumber, CK.keptGlobal, 0x8006907c, 0x800690b0, 0x800690c4, 0x800691e0]) {
        ram.w32(a | 0, 0);
      }
      ram.w32(CK.override, -1);
      const level = ram.r32(ram.r32(G.levelHeader) + 8);
      ram.w32(CK.checkpointDeaths, (ram.r32(CK.deaths + level * 8) & 0xf) << 8);
    }
    ram.w32(CK.fadeStep, 0x20);
    if (ram.r32(0x80068f3c | 0) !== 0x600) ram.w32(CK.fade, 0x120); // g_gameMode (8006CBB4) 0x600 keeps its fade
  }

  /** The 4-bit death count of checkpoint `n` in level `level` (80069718), and its word. */
  private deathCount(level: number, n: number): [number, number] {
    const word = CK.deaths + (level * 2 + (n >> 3)) * 4;
    return [word, (n - (n >> 3) * 8) * 4];
  }

  /**
   * checkpoint_save (8002F34C)(obj, record, start, mode), in zones without flag 0x2000. Mode 0 keeps the place:
   * event 0x4400 to the player, the player's position, angles (as 0) and scale, the saving object's position unless it
   * draws side-on (+0x120 = 6 / 7), 8006CD08 when 8006CC84 > 0; the zone, camera path and progress, level, the
   * checkpoint's number (property 0x288 of the saving object's entity) and its death count; the pages in use
   * (FUN_80014638). Every mode keeps the entity flags, except that mode 2 only adds the flags set since record 1 was
   * kept (for a return from a bonus round).
   */
  checkpointSave(obj: number, rec: number, start: number, mode: number): void {
    const ram = this.ram;
    const zone = ram.r32(G.currentZone);
    if (!zone) {
      this.count("checkpoint_save: no current zone");
      return;
    }
    if (ram.r32(ram.r32(zone + 0x10) + 0x2dc) & 0x2000) return;
    if (mode === 0) {
      const player = ram.r32(G.player);
      this.sendEvent(obj, player, 0x4400, 0, 0);
      if (start === 0) ram.w32(CK.deathsInRow, ram.r32(CK.deathsInRow) + 0x100);
      else {
        ram.w32(CK.deathsInRow, 0);
        ram.w32(CK.sinceCheckpoint, 0);
      }
      ram.w32(rec + 0x34, start);
      for (let i = 0; i < 9; i++) ram.w32(rec + 4 * i, ram.r32(player + 0x60 + 4 * i));
      if (((ram.u8at(obj + 0x120) - 6) >>> 0) > 1) for (let i = 0; i < 3; i++) ram.w32(rec + 4 * i, ram.r32(obj + 0x60 + 4 * i));
      const override = ram.r32(CK.override);
      if (override > 0) for (let i = 0; i < 3; i++) ram.w32(rec + 4 * i, ram.r32(CK.overridePos + 4 * i));
      for (let i = 3; i < 6; i++) ram.w32(rec + 4 * i, 0);
      ram.w32(rec + 0x24, ram.r32(zone + 4));
      const cam = this.checkpointCamera?.where() ?? null;
      ram.w32(rec + 0x2c, cam ? cam.progress : 0);
      const level = ram.r32(ram.r32(G.levelHeader) + 8);
      ram.w32(rec + 0x30, level);
      // entity_property_get_int(g_cameraPath, 0x173): the path's own index
      let pathIndex = 0;
      if (cam) {
        const z = this.zone(cam.zone);
        const item = z ? ram.r32(z + 0x10 + 4 * (ram.r32(ram.r32(z + 0x10) + 0x184) + cam.path * 3)) : 0;
        pathIndex = item ? this.propInt(item, 0x173) : 0;
      }
      ram.w32(rec + 0x28, pathIndex);
      if (override < -1 || !ram.r32(obj + 0xf0) || rec === CK.bonus) ram.w32(rec + 0x38, -1);
      else {
        const n = this.propInt(ram.r32(obj + 0xf0), 0x288);
        ram.w32(rec + 0x38, n);
        if (n !== 0) {
          const [word, shift] = this.deathCount(level, n);
          ram.w32(CK.checkpointDeaths, ((ram.r32(word) >>> shift) & 0xf) << 8);
          ram.w32(CK.checkpointNumber, n);
        }
      }
      this.pagesInUse(rec + CK.pages);
    }
    if (mode === 2) {
      ram.w32(rec + CK.since, ram.r32(rec + CK.since) + ram.r32(CK.sinceCheckpoint));
      for (let i = 0; i < CK.flagCount; i++) {
        const f = rec + CK.flags + 4 * i;
        ram.w32(f, ram.r32(f) | (~ram.r32(rec + CK.size + CK.flags + 4 * i) & ram.r32(G.entityFlags + 4 * i)));
      }
    } else {
      ram.w32(rec + CK.since, ram.r32(CK.sinceCheckpoint));
      ram.w32(rec + CK.kept, ram.r32(CK.keptGlobal));
      for (let i = 0; i < CK.flagCount; i++) ram.w32(rec + CK.flags + 4 * i, ram.r32(G.entityFlags + 4 * i));
    }
  }

  /** FUN_80014638: one bit per page (by its index +0x14 >> 1) for the pages in use and referenced, in both tables. */
  private pagesInUse(bits: number): void {
    const ram = this.ram;
    for (let i = 0; i < 8; i++) ram.w32(bits + 4 * i, 0);
    for (const [count, first] of [[G.pageCount2, G.pageCount2 + 4], [G.pageCount, G.pageCount + 4]]) {
      for (let i = 0; i < ram.r32(count); i++) {
        const page = first + 0x2c * i;
        if (ram.u16(page + 4) === 1 || ram.u8at(page + 0xf) === 0) continue;
        const n = ram.r32(page + 0x14) >> 1;
        ram.w32(bits + (n >> 5) * 4, ram.r32(bits + (n >> 5) * 4) | (1 << (n & 31)));
      }
    }
  }

  /**
   * level_restore_checkpoint (8002F6C8)(record). The checkpoint's death count goes up (to 15 at most); event 0x1300 to
   * every object; everything queued is killed, the active neighbours' loose objects too (deactivateZone, with
   * 800608D0 = -1, so nothing moves to another zone instead); the pages not in use at the save would be released (FUN_80014790: entries are not paged here);
   * the camera is reset; the entity flags come back from the record (8006CC84 > 0 marks that entity done), none spawned,
   * the level's saved records marked (entity_flags_mark_level 8001F858); camera_set_path to the saved place (flags
   * 0x1B, 0x1A for record 1), which spawns what is there; the player goes to the saved place, still, in the saved zone;
   * the timers, g_updateMaskNext = 0x0C01FFFF, the restore counters, FUN_8002F228(0) (the fade in) and 8006CC68.
   */
  checkpointRestore(rec: number): void {
    const ram = this.ram;
    const bonus = rec === CK.bonus;
    const n = ram.r32(rec + 0x38);
    if (n < 0 || bonus) {
      ram.w32(CK.checkpointDeaths, 0);
      ram.w32(CK.checkpointNumber, 0);
    } else {
      const [word, shift] = this.deathCount(ram.r32(rec + 0x30), n);
      if (((ram.r32(word) >>> shift) & 0xf) < 0xf && ram.r32(CK.noDeath) === 0) ram.w32(word, ram.r32(word) + (1 << shift));
      ram.w32(CK.checkpointDeaths, ((ram.r32(word) >>> shift) & 0xf) << 8);
      ram.w32(CK.checkpointNumber, n);
    }
    this.broadcast(0, 0x1300, 0, 0, 0);
    const zone = ram.r32(G.currentZone);
    if (zone) {
      this.checkpointCamera?.killQueued();
      ram.w32(0x80065d60 | 0, -1);
      const h = ram.r32(zone + 0x10);
      for (let i = 0; i < ram.r32(h + 0x190); i++) {
        if (!this.resident(h + 0x194 + 4 * i, false)) continue;
        this.deactivateZone(this.resolve(h + 0x194 + 4 * i));
      }
      this.drawn = []; // FUN_800163B4: the frame's object draw queue
    }
    ram.w32(G.currentZone, 0);
    for (let i = 0; i < CK.flagCount; i++) ram.w32(G.entityFlags + 4 * i, ram.r32(rec + CK.flags + 4 * i));
    const override = ram.r32(CK.override);
    if (!bonus && override > 0) {
      const f = G.entityFlags + 4 * (override >> 8);
      ram.w32(f, (ram.r32(f) & ~2) | 8);
    }
    for (let i = 0; i < CK.flagCount; i++) ram.w32(G.entityFlags + 4 * i, ram.r32(G.entityFlags + 4 * i) & ~1);
    this.markLevel(ram.r32(ram.r32(G.levelHeader) + 8));
    const zoneEid = ram.r32(rec + 0x24);
    if (this.checkpointCamera) this.checkpointCamera.place(zoneEid, ram.r32(rec + 0x28), ram.r32(rec + 0x2c), bonus ? 0x1a : 0x1b);
    else this.enterZone(this.zone(zoneEid));
    const player = ram.r32(G.player);
    if (!player) this.count("level_restore_checkpoint: no player to put back (gool_object_spawn 8006CB48)");
    else {
      for (let i = 0; i < 9; i++) ram.w32(player + 0x60 + 4 * i, ram.r32(rec + 4 * i));
      ram.w32(player + 0x18, ram.r32(G.currentZone));
      for (const a of [0x110, 0x84, 0x88, 0x8c, 0x104]) ram.w32(player + a, 0);
      ram.w32(player + 0x94, ram.r32(player + 0x70));
      const rider = ram.r32(player + 0x58);
      if (rider) {
        ram.w32(rider + 0x58, 0);
        ram.w32(player + 0x58, 0);
      }
    }
    ram.w32(G.gameTimer, 0);
    ram.w32(0x80068f00 | 0, 0);
    ram.w32(0x80060ab4 | 0, 0);
    ram.w32(G.updateMaskNext, PLAY_MASK);
    if (bonus) {
      if (ram.r32(CK.restores) === 0) ram.w32(CK.restores, 0x100);
    } else {
      ram.w32(CK.restores, ram.r32(CK.restores) + 0x100);
      ram.w32(CK.restoresHere, ram.r32(rec + 0x34) === 0 ? ram.r32(CK.restoresHere) + 0x100 : 0);
    }
    this.attemptReset(false);
    ram.w32(CK.sinceCheckpoint, ram.r32(rec + CK.since));
    ram.w32(CK.keptGlobal, ram.r32(rec + CK.kept));
  }

  /**
   * g_currentZone, and what camera_set_path's FUN_80020998 (80020608) takes from the zone's header: +0x29C into
   * g[30] (8006CBE8), before the spawn queue runs. The scripts test two of its bits: 0x800, a side-view zone (enemies
   * face and turn another way there, and the ones by an ice wall make their reflection), and 0x400000.
   */
  enterZone(zone: number): void {
    const { ram } = this;
    ram.w32(G.currentZone, zone);
    if (zone) ram.w32(0x80068f70 | 0, ram.r32(ram.r32(zone + 0x10) + 0x2dc));
  }

  /** The zones made active (+0x27C & 1), in that order. */
  private readonly activeZones = new Set<number>();

  /**
   * camera_set_path when the zone changes (80020134-800201D0), before anything else: 800608D0 = the new zone, and the
   * old zone's active neighbours that are not neighbours of the new one (8001FF50) are deactivated.
   *
   * The game does that here only for neighbours with flag 0x10 (+0x1B4); the others are deactivated when their page
   * leaves memory (the zone entries' unload handler 8001FF30), and activated when it comes in while they are
   * neighbours (8001FEEC). Entries always stay in memory here, so a zone counts as loaded while it is a neighbour, and
   * the flag makes no difference.
   */
  leaveZone(to: number): void {
    const { ram } = this;
    const from = ram.r32(G.currentZone);
    if (!from || !to || from === to) return;
    ram.w32(0x80065d60 | 0, to);
    const near = new Set(this.neighbours(to));
    for (const z of [...this.activeZones]) if (!near.has(z)) this.deactivateZone(z);
  }

  /** The same, once g_currentZone is set (80020628-800206B0): zone_activate (8001FFCC) on the new zone's neighbours. */
  activateZones(zone: number): void {
    const { ram } = this;
    if (!zone) return;
    for (const z of this.neighbours(zone)) {
      const at = ram.r32(z + 0x10) + 0x2bc;
      if (ram.r32(at) & 1) continue;
      ram.w32(BOX.lastObject, 0);
      ram.w32(BOX.lastEntity, 0);
      ram.w32(BOX.missing, 0x19000);
      ram.w32(at, ram.r32(at) | 1);
      this.activeZones.add(z);
    }
  }

  /** A zone's neighbours (header +0x190, +0x194), itself among them. */
  private neighbours(zone: number): number[] {
    const { ram } = this;
    const h = ram.r32(zone + 0x10);
    const out: number[] = [];
    for (let i = 0; i < ram.r32(h + 0x190); i++) if (this.resident(h + 0x194 + 4 * i, false)) out.push(this.resolve(h + 0x194 + 4 * i));
    return out;
  }

  /**
   * zone_deactivate (8002001C): an active zone (+0x27C & 1) loses its loose objects (FUN_80019E28: fruit, broken
   * pieces, whatever no entity spawned; near Crash, fruit moves to the zone in 800608D0 instead), a player in it moves
   * to 800608D0, and the bits clear.
   */
  private deactivateZone(z: number): void {
    const { ram } = this;
    const at = ram.r32(z + 0x10) + 0x2bc;
    // (Crash 3 8002157C: the player first, whether the zone is active or not)
    const player = ram.r32(G.player);
    if (player && ram.r32(player + 0x18) === z) ram.w32(player + 0x18, ram.r32(0x80065d60 | 0));
    if (!(ram.r32(at) & 1)) return;
    this.activeZones.delete(z);
    this.killLoose(z);
    ram.w32(at, ram.r32(at) & ~3);
  }

  /** entity_flags_mark_level (8001F858): flag 8 on the entities of `level` in g_entityRecords. */
  private markLevel(level: number): void {
    const ram = this.ram;
    for (let a = G.entityRecords; ram.u16(a) !== 0; a += 2) {
      const r = ram.u16(a);
      if (r >>> 9 === level) {
        const f = G.entityFlags + 4 * (r & 0x1ff);
        ram.w32(f, ram.r32(f) | 8);
      }
    }
  }

  /**
   * Crash 3 80017CA8(obj, kind, value). Kinds 0x13 and 0x14 read and write a time record: the table at 8006B0E8, 0x24
   * bytes a level (value >> 8, below 0x28), 9 a record: the name (3 bytes), a word and a halfword. The others are the memory
   * card's, in the overlay WARPSCUS.BIN (cardmanager.ts); any other kind gives 1.
   */
  private cardCommand(obj: number, kind: number, value: number): number {
    const ram = this.ram;
    if (kind !== 0x13 && kind !== 0x14) return this.card.command(kind, value);
    const level = value >> 8;
    const at = (0x8006b0e8 + level * 0x24 + (value & 0xff) * 9) | 0;
    const known = level < 0x28;
    const get = (o: number, n: number) => Array.from({ length: n }, (_, i) => ram.u8at(at + o + i) << (8 * i)).reduce((a, b) => a | b, 0);
    if (kind === 0x13) {
      this.pushC(obj, known ? get(7, 2) : 0);
      this.pushC(obj, known ? get(3, 4) : 0);
      this.pushC(obj, known ? get(0, 3) : 0);
      return ram.r32(ram.r32(obj + 0xbc) - 4);
    }
    const sp = ram.r32(obj + 0xbc) - 12;
    if (known) {
      const put = (o: number, n: number, v: number) => { for (let i = 0; i < n; i++) ram.w8(at + o + i, (v >>> (8 * i)) & 0xff); };
      put(0, 3, ram.r32(sp + 8));
      put(3, 4, ram.r32(sp + 4));
      put(7, 2, ram.r32(sp));
    }
    ram.w32(obj + 0xbc, sp);
    return 0;
  }

  /**
   * Crash 3 800302AC(level, place, 0, 800691AC): counts a death at a checkpoint: 4 bits for each of 16 places a
   * level (8006C2D8), up to 15, not while g_800691AC is set; g[146] = the count, g[145] = the place.
   */
  private countAt(level: number, place: number, frozen: number): void {
    const ram = this.ram;
    if (place < 0) {
      ram.w32(0x80069140 | 0, 0);
      ram.w32(0x8006913c | 0, 0);
      return;
    }
    const at = (0x8006c2d8 + (place >> 3) * 4 + level * 8) | 0, shift = (place & 7) * 4;
    if (((ram.r32(at) >>> shift) & 0xf) < 0xf && frozen === 0) ram.w32(at, ram.r32(at) + (1 << shift));
    ram.w32(0x80069140 | 0, ((ram.r32(at) >>> shift) & 0xf) << 8);
    ram.w32(0x8006913c | 0, place);
  }

  private command(obj: number, w: number, p: number, link: () => number): void {
    const ram = this.ram;
    const kind = (w >>> 15) & 0x1f;
    switch (kind) {
      case 2: {
        // to an object list, or (bits 12-14 = 1, new in Crash 3) under an object
        const how = (w >>> 12) & 7;
        if (how === 0) this.link(obj, G.objectLists + (ram.r32(p) >>> 8) * 8);
        else if (how === 1) this.link(obj, ram.r32(p));
        break;
      }
      case 8: {
        const o = link();
        const d = this.distanceXZ(o + 0x60, p);
        this.pushC(obj, this.atan2(ram.r32(o + 0x64) - ram.r32(p + 4), d));
        break;
      }
      case 9: ram.w32(G.nextLevelId, ram.r32(p) >>> 8); break;
      case 14: ram.w32(link() + 0x14, ram.r32(p)); break;
      case 15: this.pushC(obj, ram.r32(ram.r32(p) + 0x14)); break;
      case 16: ram.w32(link() + 0x10, ram.r32(p)); break;
      case 17: this.pushC(obj, ram.r32(ram.r32(p) + 0x10)); break;
      case 18: {
        const count = this.local(2);
        ram.w32(count + 4, 1);
        let ids = this.propFind(ram.r32(obj + 0xf0), 0x287, 0, 0, count);
        for (let i = 0; ids && i < ram.r32(count); i++, ids += 2) {
          const f = G.entityFlags + 4 * ram.s16(ids);
          if (!(ram.r32(f) & 1)) {
            if (!(ram.r32(f) & 2)) {
              this.sendEvent(obj, ram.r32(G.player), 0x4800, 0, 0);
              ram.w32(f, ram.r32(f) | 2);
            }
          } else {
            const target = this.findByEntity(ram.s16(ids) << 8);
            if (target) this.sendEvent(obj, target, 0x300, 1, count + 4);
          }
        }
        this.release(2);
        break;
      }
      case 3: break; // FUN_800324A0 is empty in this build
      case 4: ram.w32(ram.r32(p) + 0x18, ram.r32(0x80065d60 | 0)); break; // the object's zone <- 800608D0
      case 5: ram.w16(SND.masterStep, -0x1f0); break; // Crash 3 80034C0C: the master volume fades out
      case 6: this.sound.musicVariant(ram.r32(p)); break; // FUN_80034C1C: Aku Aku's tune on or off
      case 7: {
        // FUN_80019E5C: in each resident neighbour of the current zone, the objects not spawned from an entity get
        // event 0x1A00 and are killed (FUN_80019E28 / FUN_80019D30)
        const zone = ram.r32(G.currentZone);
        if (!zone) break;
        const h = ram.r32(zone + 0x10);
        for (let i = 0; i < ram.r32(h + 0x190); i++) {
          if (!this.resident(h + 0x194 + 4 * i, false)) continue;
          this.killLoose(this.resolve(h + 0x194 + 4 * i));
        }
        break;
      }
      // checkpoint_save 8002F34C(obj, record byte 1 of the operand, 0, mode its high half): the checkpoint crates, the
      // bonus-round entries (record 1) and Crash's returns from them (mode 2)
      case 0: this.checkpointSave(obj, CK.records + ram.u8at(p + 1) * CK.size, 0, ram.u16(p + 2)); break;
      // level_restore_checkpoint 8002F6C8(record operand >> 8): Crash's death states, once the fade is black
      case 1: this.checkpointRestore(CK.records + (ram.r32(p) >>> 8) * CK.size); break;
      case 10: break; // FUN_80012E4C seeks the CD to a level file ahead of loading it: nothing to do here
      case 11: { // game_new (Crash 3 8002FCA0): 1 everything, 0 only the level's saved entity records
        const how = (w >>> 12) & 7;
        if (how === 0) this.newGame();
        else if (how === 1) for (let i = 0; i < 0x200; i += 4) ram.w32((0x8006aee8 + i) | 0, 0);
        break;
      }
      case 12: ram.w32(p, this.clock); break; // g_vsyncTicks
      case 13: this.clock = ram.r32(p); break;
      case 23: this.countAt(ram.r32(ram.r32(G.levelHeader) + 8), ram.r32(0x8006913c | 0), ram.r32(CK.noDeath)); break;
      case 20: {
        // the analog stick: with a pad that answers (80069920 = 0), its type; for the analog types 0x53 / 0x73 the
        // left stick (80069926 / 80069927) into p[0] / p[1]
        let type = 0;
        if (ram.u8at(0x80065bcc | 0) === 0) {
          type = ram.u8at(0x80065bcd | 0);
          if ((type === 0x53 || type === 0x73) && p) {
            ram.w32(p, ram.u8at(0x80065bd2 | 0));
            ram.w32(p + 4, ram.u8at(0x80065bd3 | 0));
          }
        }
        this.pushC(obj, type);
        break;
      }
      case 21: {
        // the model frame and matrix now rather than at the next update (FUN_8001A4A4, gool_object_transform 8001AA80)
        this.physics.frameModel(obj);
        this.physics.transform(obj);
        break;
      }
      default:
        this.count(`command ${kind}`);
    }
  }
}
