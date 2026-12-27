# Crash Bandicoot: Warped (PS1, NTSC-U): reverse-engineering notes

Read this first in every session, together with `CLAUDE.md`. Add findings as you go, with the game's addresses and the
date checked. Mark anything not yet checked against the executable or the real game as **unverified**.

`CRASH2_RE_NOTES.md` (next to this file) describes the closest relative of this engine in detail; the Crash 1 notes are
`C:\Users\INTEL\Downloads\Crash\CRASH_RE_NOTES.md`. Use them as a map of what to look for. An address, offset or constant
from them is only a hint here until it is checked.

## Status (2026-12-26)

Prepared at the end of the Crash 2 project. Done:

- This folder: a copy of the Crash 2 engine without its unused Crash 1 code. It type-checks and builds. The disc reader,
  names, card prefix and browser storage names are changed to Crash 3's; nothing else is ported.
- The disc is extracted into `extracted/` (91 files, `node engine/tools/extract.ts <image> extracted`).
- Crash 2's readers and tests were run on Crash 3's levels as they are (table below).
- The disc boots in DuckStation, and its GDB server can read the running game (`tools/duckstation/`).

- Plan step 1: the git repository (github.com/Nathan-Rubio/Crash3-engine-browser, branch `main`) and the Ghidra
  project (see "Setting up Ghidra").

- Plan step 2: the level index reads on all 42 levels (section "Level index").

- Plan step 3: 257 functions and 45 globals named by `tools/ghidra_scripts/NameCrash3.java` (sections "Named so far", "Entry type
  handlers", "GOOL opcodes", "Camera modes").

- Plan step 4: the engine uses Crash 3's addresses and the layouts that go with them (section "Addresses moved").
  Levels 10 and 14 open in the browser at their real start with scenery, some objects and the game camera; Crash is not
  drawn, and stays in state 0.
- Plan step 5: every level runs its scripts for the test's frames without a fault (`test/gool.ts`: 42 levels, 0 with faults).
  Sections "GOOL opcodes" and "The script runtime, changed". `test/physics.ts`, `turned` and the new `waves` pass too.

- Plan step 6: scenery, cameras, object models, sprites, text and the particle fields draw (sections "Scenery and world
  renderers", "Object models" and "Camera modes"). Seen in the browser at the start of 23 levels: scenery
  looks right in 13 (02 0A 0B 0C 0E 10 12 14 18 1B 1C 1D 24); 25 and 28 are dark on purpose (the night race; the intro film); 3B and 3C are menus; Crash
  drawn, textured and animated in 10, 0C and 1B, HUD, Continue screen, title text and stars. The sea of the
  water levels and the ground of the flying levels draw too (section "The sea and the flying levels' ground").

- Plan step 8, begun: the jet ski (section "The jet ski and the stick") the flying levels and the motorbike races, which can be played to their
  ends (sections "The flying levels" and "The motorbike races").

- Plan step 7, first part: **levels can be played**: Crash lands, walks, jumps, spins, breaks crates, dies, comes back, and
  pauses (section "Playing"). Seen in the browser in 02 0A 0C 0E 10 12 14 1B 26. Saving and loading work (section
  "Memory card"). Left of step 7: the open points at the end of that section.

- Plan step 9, demos: the title's seven demos play as in the original, to the same last frame, place and state
  (section "The demos, beside the real game").

- The sound effects are Crash 3's own code and match the demos' recordings (section "Sound").

- The 19 ordinary levels and the four jet ski levels can be finished, and the five bosses beaten (sections "The ordinary levels, played to their ends"
  "The boss fights" and "The jet ski levels, sailed to their ends").

Not done: the rest of steps 7 and 8, and the plan after step 9.

## Disc (checked 2026-12-26)

- Image `game/Crash Bandicoot - Warped.bin` / `.cue`: one track, `MODE2/2352`, 121229 sectors (285,130,608 bytes),
  volume ID `SCUS-94244`. `SYSTEM.CNF`: `BOOT = cdrom:\SCUS_942.44;1`, `TCB = 4`, `EVENT = 16`, `STACK = 801FFFF0`.
- 42 levels (NSD/NSF pairs): S0 `02`-`07`, `0A`-`0F`; S1 `10`-`1E`; S2 `1F`-`2A`; S3 `3A 3B 3C`.
- Other files: `S0/WARPSCUS.BIN` (14,336 bytes, code for the warp room and title levels, see "Named so far";
  Crash 2 had nothing like it), `DRAGON/` (the Spyro demo: `SPYRO.EXE`, `WAD.WAD`, `CDEMO.STR`),
  `ZDUMMY` (padding).
- The only streamed CD audio (7440 sectors) lies inside the Spyro demo's `CDEMO.STR`. So the game's own music and speech
  are in the NSF files, as in Crash 2.

## Executable `SCUS_942.44` (read from the file, 2026-12-26)

- 333,824 bytes, MD5 `eebd7777cf9b2d8954fd08f48ba36527`. PS-X EXE: entry `800489F8`, `t_addr 80010000`, `t_size 0x51000`,
  so the image ends at `80061000`. Ghidra base address `8000F800`.
- The entry code is Crash 2's (PsyQ): clears `80060A38`-`8006EA78`, sets **`gp = 80060878`**, calls InitHeap `800112B8`,
  then `main` `80011628`.
- Entry type table: records of 0x1C bytes, names at `8005BCD0` (TGEO, type 2), `8005BCEC` WGEO, SLST, TPAG, LDAT, ZDAT, CPAT, BINF,
  OPAT, `8005BDCC` GOOL, ADIO, MIDI, INST, VCOL, LINK, **RAWD** (17; Crash 2's MDAT), IPAL, PBAK, SDIO, `8005BEE4` VIDO. In Crash 2
  the table (8005B1E0) holds each type's handlers, a good way into the level loading code.

## Crash 2's code on Crash 3's levels, nothing ported (2026-12-26)

| Part | Result |
|---|---|
| NSF pages and entries (`nsf.ts`) | read on all 42 levels: SVTX 4366, TGEO 2922, WGEO 445, SLST 2006, TPAG 334, ZDAT 1717, GOOL 557 (182 distinct), ADIO 1977, MIDI 64, INST 156, VCOL 6, RAWD 28, PBAK 7, SDIO 166, VIDO 27. Page types 0, 1, 3, 4, 5, as in Crash 2 |
| Level index (`nsd.ts`, `test/levels.ts`) | every NSD was 0x100 bytes longer than Crash 2's layout says. **Fixed 2026-12-26**, see "Level index" |
| World geometry (`test/scenery.ts`), draw lists (`test/slst.ts`) | no problems. Eight levels have no WGEO at all: 05, 0D, 13, 17, 19, 1F, 21, 27 |
| GOOL format (`test/goolformat.ts`, `gooldis.ts`) | the same shape and opcodes, plus new ones: **0x4F, 0x50, 0x51** (Crash 2 stops at 0x4E). CknOC in 0B holds something else among its code |
| GOOL interpreter (`test/gool.ts`) | starts `WillC` on every level; 32 of 42 run without faults, the rest mostly stop at 0x4F. It still looks up Crash 2's tables at Crash 2's addresses, so the results mean little yet |
| Object models (`test/objects.ts`) | many models are not found in the level or read wrongly (59060 problems): the frame format changed (compressed frames, **unverified**), and the matrix table is read at Crash 2's address |
| Picture streams (`test/streams.ts`) | all 27 VIDO entries decode (181 frames), in 02 and 3C |
| Entities (`test/entities.ts`) | the property lists read; the types above 63 are fine since the level index fix. What is left is camera path items, see "Level index" |
| Camera, spawning, collision, deaths, sound... | need the level index and the addresses first. Some of their tests say "no problems" only because nothing ran |

## Level index (NSD), checked 2026-12-26 in the code and on all 42 levels (`test/levels.ts`: 0 problems)

- nsf_open (80014BC8) keeps `0x814 + entries × 8 + (spawns - 1) × 0x18` bytes (Crash 2: 0x714); every file is that long.
- The same as Crash 2 up to the header: 256 hash buckets, `0x400` chunk count, `0x404` entry count, `0x408` the level's
  EID, `0x520` entry table. `0x40C`-`0x51F` is zero, except numbers at 0x420-0x51F in 0F, 20 and 28 (left from the
  build; nothing found that reads them).
- **Level header** (80061044): `+0x00` spawn count, `+0x08` level ID, `+0x0C` unknown, `+0x10` **GOOL map, 128 slots**
  (gool_object_init refuses types from 0x80 up), `+0x210` 0x5A in every level (use not found), `+0x2DC` spawn records of
  0x18 bytes: zone EID, path, word 2, x, y, z.
- ldat_level_start takes record g_spawnIndex (80069104), which is 0 except in level 02: there the table 8005C5E8 (pairs of
  bytes: level, record) picks it from the level Crash came back from. The engine's `levelStart` still uses Crash 2's
  table and addresses (plan step 4).
- **What the tests say now that levels start:** `death`, `levelchange`, `pause`, `sound`, `camera`, `leftovers` and `objects`
  stop in `gamecamera.ts` placeOf: the camera paths of levels **0D, 19, 1F, 21 and 27** (all 624 of them) have no property
  0x4B (the points) and no 0x131, which the other 2010 paths have. These levels have no WGEO either. Their paths are a grid:
  see "Camera modes". Before the fix some of these tests "passed" because no level started. `spawns` runs out of memory at
  level 05; cause not looked at.

## Named so far

**The list is `tools/ghidra_scripts/NameCrash3.java`** (257 functions, 45 globals): run it once from Ghidra's Script Manager, then
save. It replaces only automatic names. Add new names there, so a rebuilt project gets them too. Tested 2026-12-26 on a
fresh import: 302 set, 0 skipped. Run and saved in the real project 2026-12-26 (887 functions there now).

How the names were found (2026-12-26): both programs were decompiled and aligned in link order, by instructions, constants,
callers and callees. Low scores were then read side by side with Crash 2's code. High scores were accepted without reading
the whole function, so **a name says which Crash 2 function it is, not that nothing changed in it**: compare before porting.
Clearly changed by size: gool_event_step (173 to 342 instructions), gool_object_physics (871 to 1231), main_loop (392 to
575), collide_substeps (298 to 151), camera_setup_matrices (360 to 213), collide_ceiling_scan (430 to 312).

Not found yet: most assembler renderers (`model_*`, `world_dark_*`, `mat_build_*`: 80040C20 fits three of them),
box_overlaps_box, world_water_wave (about 80041B7C) and world_dark_vertex (about 80042C58): the last two have no function start there.
`tools/match_functions.py` is the older, simpler matcher.

What was seen in the functions read first:

| Address | Name | What was seen |
|---|---|---|
| 800489F8 | entry | clears `80060A38`-`8006EA78`, InitHeap from `8006EA7C`, then main |
| 80011628 | main | 80048AA0, sets 800608A4 = 1, then 800154AC, 8001166C(0x3C), 80015658 (the last three not looked at) |
| 800112B8 | InitHeap(base, size) | first block at 80060A38, end at 80060A48, size - 4 at 80060A40 |
| 80014B04 | nsd_find_entry(eid) | starts at the hash bucket `(eid >> 13) & 0x3FC` of the table that 80061038 points to, walks 8-byte records until +4 is the eid |
| 80015110 | nsf_close(nsd) | calls the handler at +0x18 of each of the **22** (0x16) entry type records from `8005BC98`, then frees the pages (count at +0x28) and the NSD's blocks |
| 80014B50 | nsd_find_entry_checked(eid) | the same, -10 past the end of the table |
| 80014BC8 | nsf_open(state, level) | state 80061030: [1] level, [2] buckets, [3] entry table, [4] NSD + 0x408, [5] level header, [6] NSD; up to 21 pages of 64 KB |
| 8001166C | main_loop(level) | game globals, nsf_open, preload, then the frame loop; reopens on 80060AC0 (next level; -2 reloads) |
| 8002FBD0 | game_globals_init | once as main_loop starts |
| 8002FA1C | level_preload_common_gool | GOOL map slots 0, 5, 0x1D, 0x22, 3, 4, 9, not in levels 0x28-0x2A and 0x3A-0x3C; ends by pointing 1F80005C at the opcode table |
| 80021084 | ldat_level_start | LDAT handler slot 1 (+0xC) |
| 800215E8 | camera_set_path(zone, path, progress, flags) | called by ldat_level_start and level_restore_checkpoint; not read itself |
| 80030388 | level_restore_checkpoint(record) | main_loop calls it after a reload |
| 8001A5C8 | gool_object_init(obj, type, subtype, ...) | type through the GOOL map |
| 80038E28 | gool_interpret | fetches from the object's +0xC0, `jr a3` at 80038EA4 through the table pointer at 1F80005C, index `ins >> 24` |
| 8005D120 | g_goolOpcodeTable | 0x52 handlers (opcodes 0x00-0x51). 8001D16C, 8001E78C and 8002FA1C point 1F80005C at it; 8001AB64 copies 8005D120-8005D268 to the scratchpad and points there |
| 80016234 | warp_overlay_load(level) | levels 2 and 3C: reads `WARPSCUS.BIN` to 8006EA78, compares file_checksum (80012634) with its last word, moves the heap up to 80072230 and sets VIDO's two handlers. Other levels: heap from 8006EA80, handlers 0 |
| 80017CA8 | (unnamed) | object requests 2-0x14, most into the overlay |
| 80028A78 | camera_update | see "Camera modes" |
| 80028740 | camera_path_place | all zeros when the path has no points (0x4B); path length from property 0x27F |

`S0/WARPSCUS.BIN` is therefore **code for the warp room and title levels**, linked at 8006EA78. The checksum computed from the
file is the stored one (0x138266F8). It has to be loaded into the same Ghidra project, or its own, before step 7's warp room.

## Entry type handlers

g_entryTypes 8005BC98, 22 records of 0x1C bytes: name, a word not looked at, then five handlers (+8 to +0x18, slots 0-4).

| Type | Handlers |
|---|---|
| NONE | 0: 800163F8, 4: 80016544 |
| TGEO, WGEO | 2: tgeo_on_load 80018304; 2: wgeo_on_load 800182B4 |
| SLST | 8002A97C, 8002A9DC |
| LDAT | 1: ldat_level_start 80021084 |
| ZDAT | 2: zdat_on_load 80021330 (each path item gets its zone and path), 3: zdat_on_unload 80021474 (zone_deactivate) |
| CPAT | 0: camera_reset 80026038 |
| BINF | 8002D8E0, 8002D93C |
| OPAT | gool_objects_init 8002049C, 1: gool_level_id_set 80020638, gool_objects_free 800205F4 |
| GOOL | 2: 80019624 |
| ADIO, MIDI | sound_system_init 8003315C, 80033238; music_init 80034B8C, 800351EC |
| PBAK | 80030780, 80030794 |
| VIDO | 1: 8006F64C, 4: 8006F780, in the overlay, set by warp_overlay_load |

## GOOL opcodes

The three new ones are ported (`runtime.ts`, `waves.ts`, `objectLines` in `effects.ts`). `test/waves.ts` runs the game's own code for
0x4F and 0x50 beside ours: 20,000 heights and 8,000 angles, no differences.

All 0x4F handlers of Crash 2 were compared with Crash 3's by instruction. 0x00-0x4E keep their meaning in the interpreter; the
functions they call (gool_op_misc, gool_op_vector, gool_op_collision, gool_event_step...) are not all read and some did change.

- 0x4A-0x4D call the overlay (8006F280, 8006F514, 8006ECF4, 8006F21C), so they only work in levels 2 and 3C.
- **0x4F** gool_op_waves_height 800388C8: `push(waves_height_at(B, A))`. 800450D4 gives the height of the water at a point (x, z of
  B) from a grid of 0x400-unit triangles, and writes the slope (a unit vector, x.12) to A when A is not null.
- **0x50** gool_op_vector_angles 800389C8: A[0] = 0x400 - atan2(B.y, |B.xz|), A[1] = atan2(B.x, B.z), A[2] = 0. (B a vector;
  the order of atan2's arguments is as the calls pass them to 8004F794.)
- **0x51** (80039C78, inside gool_interpret): a shaded, half transparent line (packet 0x52, then draw mode 0xE1000A20) between two
  world points A and B, through the camera at 80065CB0. Colours: bytes at the object frame's +0x28/2A/2C and +0x34/36/38; depth from
  its +0x118. Nothing is drawn when a point is behind the camera limit.
- Which register each operand of 0x51 reads (`s0`) was read from the machine code only.

## The script runtime, changed (plan step 5, 2026-12-26)

Every function of the runtime was compared between the two games. Addresses here are Crash 3's.

**State word, obj+0x100: the bits moved.** Most are two places lower:

| Crash 2 | Crash 3 | | Crash 2 | Crash 3 |
|---|---|---|---|---|
| 0x200 | 0x80 | | 0x100000 | 0x40000 |
| 0x800 | 0x200 | | 0x200000 | 0x80000 |
| 0x10000 | 0x4000 | | 0x800000 | 0x200000 |
| 0x20000 | 0x8000 | | 0x2000000 | 0x800000 |
| 0x40000 | 0x10000 | | 0x20000000 | 0x2000000 |
| 0x80000 | 0x20000 | | 0x80000000 | 0x4000000 |

Bits 8, 0x10 and 0x20 stay. The top 4 bits are now a number, the kind of state Crash is in (8, 10, 13, 14 seen), in place of
Crash 2's single bits. The mask of a protected Crash is 0x402 (was 0x1002).

- **Object types:** 128 (was 64). The old limit caused the "pc is not a code address (object entry 0)" faults.
- **gool_object_init** 8001A5C8: +0xB4 = type << 16 | subtype; +0x120 (draw kind) from the entity's property 0x47.
- **entity_spawn** 80019CE4: sets the entity fields before the object's first code runs; crates stack within 0x28 and 400 up; an
  entity with bit 0 of property 0x342 never comes. The spawn queue (8001AE64) looks at 16 neighbours (was 8).
- **gool_send_event** 8001DB38: nothing for an object that is gone or an event its type has no slot for.
- **gool_event_step** 8001DDF4: the record is 7 words; the sender's +0xD4 is how many objects took the event. New kind 6
  (shots): enemies whose boxes meet the sender's way this frame, in 16 steps.
- **gool_object_update** 8001D674: Crash 2's hold (+0xAC 0x10000000) is gone; the HUD is hidden while g[12] is set.
- **gool_frame** 8001D16C: three distances (8006921C, 80069220, 80069224) by the kind of state.
- **op_misc** 80035D08: sub-ops 1 and 6 have more distances (over the ground, to the origin); sub-op 5 sets a vector's length;
  sub-op 15 kinds 0x13 / 0x14 read and write time records (8006B0E8, 0x24 bytes a level, 9 a record). Commands: 2 can link
  under an object, 12 / 13 read and set the clock, 23 counts deaths at a checkpoint (800302AC, 4 bits each at 8006C2D8).
- **op_vector** 80036B88: sub-op 4 is new (a point ahead of a linked object); sub-ops 3 and 6 use the new model frame.
- **Model frames:** the animation record holds the entry at +0x10, the model at +0xC and the interpolation flag at +4 bit 0;
  in the frame, the box count is at +0x14, boxes from +0x1C, Crash's own boxes from +0x20. Vertices are times 0x20 (was 4).

**Left for later**
- `objmesh.ts` still expects Crash 2's animation record, so object models are not drawn (step 6).
- Collision and physics still have Crash 2's state bits and none of the vehicle code (step 7). Crash falls through the floor on
  28 levels. Falling on, he gets events meant for him on the ground: state 143 or 69, whose code is in `2009I` / `2010I`. As
  in Crash 2 those names are placeholders for outfits a level lacks, on no level of the disc. That is the fault
  `collision` and `touch` still report on levels 14, 15, 20 and 25.
- op_misc 15's memory card kinds are in the overlay (WARPSCUS.BIN), see "Memory card". Command 22 (overlay
  80072194) is not ported.
- States that change into each other without end stop as a fault after 64 (the game has no limit). WavOC on level 18 did it
  when the camera was left at 0, so the tests without a camera put it where Crash is (`cameraAtCrash`, `test/known.ts`).
- The 0x51 lines and the vehicle levels' waves have not been seen in the browser: those levels wait for the grid camera.

## Camera modes

camera_update 80028A78 (Crash 2's modes were numbers; most are now single bits). Property 0x29 of a path gives the mode; the
counts are over all 2634 paths of the disc.

| Mode | Function | Paths |
|---|---|---|
| 1 | camera_mode0 800247DC | 734 |
| 2 | camera_mode2_auto 80024918 | 346 |
| 4 | camera_mode3 8002444C | 287 |
| 8 | camera_mode4 800233DC | 6 |
| 0x80 | camera_mode8 800246A0 | 36 |
| 0x200 | camera_mode_200 80023EBC | 586 |
| 0x400 | camera_mode_400 80023A94 | 10 |
| 0x800 | camera_mode_800 80024124 | 5 |
| 0x1000 | camera_mode_1000_grid 80022EB4 | 624 |

- Follow mode g_cameraFollowMode 8005C634: 0x10 normal (Crash 2's 5), 0x20 camera_follow6, 0x40 camera_follow7, 0x100
  camera_follow9.
- **Property 0x27F is the number of points** (all 2010 paths with points have the same count in both).
- **The grid (levels 0D, 19, 1F, 21, 27, every path):** no points. Property 0x309, 8 words: cell size x, z (4000, 8000), cells in x, z,
  this path's block in x, its row in z, origin x, z. The camera looks at the object at 8005C640: cell = ((position >> 8) - origin) / size,
  block = cell x / the path's count (17, or 12 in 1F). It moves at most one block and row per frame, through
  camera_grid_find_path 80023170, which looks for the neighbour in the links (0x109).
- The engine has every mode since 2026-12-26 (`gamecamera.ts`); `test/camera.ts` runs all of them on the 42 levels.
- camera_mode_800 also puts the camera at that object's place and angles after choosing the path.

## Scenery and world renderers (2026-12-26, `scenery.ts`, `worldview.ts`)

- The WGEO entry is Crash 2's, but **vertex offsets are unsigned** (80041140-80041170 shift them right by 2 without
  sign) and everything is in quarters of a world unit's scale (origins 80018EBC, `>> 2`; camera `>> 10`). A world can so be
  65,536 units wide. Read as signed, they gave the stray triangles of 1B.
- **Sky domes keep their origin** (header +0xC = 1; 80018EBC): the camera is at its middle, so the vertices, unsigned, are
  brought back around the camera by an origin such as -7616, -7616, -7616. Crash 2 took 0; with that the dome hung to one side and
  the plain background colour showed. Domes are in 03 0A 0B 0C 0E 0F 11 12 1B 1C 1D 24 28 2A. frame_end's background (80016634,
  properties 0x1FA and 0x1F9) is Crash 2's.
- Property 0x27F also is a mask of the zone's worlds to set up at each point (80065DD4); not used here, the draw lists name the polygons.
- **Two versions of far ground** (2026-12-27; `twins.ts`). Much ground is in a world twice, in the same place: 0B's path
  has one wide quad a row (3B0B) and also five quads and a triangle (3B0C, 3B0E, 3B0F, 3B12, 3B16, 2165), with other colours. The draw
  lists change from one to the other along the camera's path and name both at the points between (in 0C, 10 and 0A at about half to three
  quarters of the points). world_render walks the list from its end, and by default (80041550) links each polygon before the
  last one: of two in one place the one later in the list shows. The depth buffer showed patches of both, which flickered.
  Now what a later twin covers is drawn a little behind it (`coveredIds`, polygon offset).
  The gap filler kept from Crash 2 (`slst.ts` under) did the same more often: it took the other version from the lists
  of the next points and drew it by depth. Only the other halves of listed quads are drawn by depth now; the rest stays
  behind everything listed. 38 lists read from the real game in 0B are the same as ours, id for id.
- Ordering-table slot = 1904 - mean depth / 32 (world units) for the world (80041744), models (8003CB24) and sprites
  (8003D5D8); Crash 2 used the sum of the three depths. Text still does (800192F8), from 0x800 - H / 2.
- Distance table 8005D350 (Crash 2's bytes), index (mean depth >> 5) >> property 0x307 (800676E0, 6 without it; it is 6 on
  every path of the disc).
- camera matrix 80065CB0 is loaded whether or not the world is drawn (main_loop), so stars use it in the title too.
- world_render_mode_from_zone 80021E94 picks by zone flags 80067A28 (property 0x185); the last that matches wins:

| Flag | Setup / triangles / quads | What | Where |
|---|---|---|---|
| none | 8003F518 / 80041648 / 800418CC | plain | |
| 0x800004 | 80041E88 / 80042EF8 / 80042F70 | dark, two lights at 80067700 and 80067708: 4 (1300 - distance) each, used within 2100 (quarters) of the polygon's first vertex | 24, 25, 28 |
| 8 | 80041E1C / 80041C64 / 80041D28 | water: vertices with y bit 2 move in x and z (80041B7C), those with y bit 3 take colour [80069118] | 0B, 0C, 0F, 10, 1D |
| 0x8000000 | 80043004 / 800428D0 / 800429E4 | the same wave, and all but y bit 3 vertices go toward colour 0x282C300 by its sine | 04, 0E, 1C |
| 0x40 | 80041E58 / 80042648 / 80042764 | y bit 2 pulses to black; else, first vertex with y bit 3, fade near the camera | 12, 1E |

- Crash 2's renderers 0x20, 0x100, 0x200, 0x8000 and 0x200000 are gone.
- Streaks (rain) 80043050: the box is 32768 x 16384 x 32768. Dots (stars) 80043310: brought onto a sphere, y upward only.
- Not ported: flags 0x4000000 (property 0x2F9) and 0x345.

## Level 28 and the white blocks of 10 (2026-12-26)

Neither needed a change to the engine.

- **28 is the intro film** (IntOC, no player), about 4,800 frames, then it asks for level 2. It starts with the space station in front of
  the Earth, and is black where the script fades it (frames 520 to 640, level 255). The scenes with Uka Uka and Cortex (zones 06, 07, a7)
  have flag 4, dark with one moving light. The black pictures of step 6 were taken in such moments. It runs without a script fault.
- 80021E94 gives 28 another way to put polygons in the ordering table (800415A4 for 80041550, under flag 0x400000). That is only the draw
  order, which the depth buffer replaces.
- **The white blocks of 10** were the metal crates of the first stack. Before step 7 the scale of an object's path was not read, so the
  stack stood 5,500 units to the right and its crates 1,600 apart instead of 400, up between the trees.
- In 10 the drops of the fish's splash (PartC state 25) go to height 0x80000000 while the camera flies in: there the zone's settings have no water
  (no flag 1), and the program sets g[118] to that value too. Not a fault.

## The sea and the flying levels' ground (2026-12-26, `surface.ts`)

main_loop draws them after the world, when g_updateMask & 0x20000001, from the zone's flags (80067A28). Each is a grid of 48 x 48
cells around the camera, made anew every frame; the game skips the cells behind the camera (tables 8005D2E8, 8005D31C) and
draws in one of four orders by the camera's yaw, ours makes every cell and uses the depth buffer.

- **Sea**, 80043FFC, flag 0x1000000: 0D 19 21 27, and 0E 1C as a ceiling at y -4800. Cells of 1024. Wat1R and Wat2R hold 28 frames of
  32 x 32 words, 8 ticks each and blended: byte 3 the height, 0 and 1 the place in the texture, 2 the brightness. The level's first
  entry (Wat3R, 6, 9, C) is a map of 256 x 255 cells: bits 0-4 how high the waves are, bits 5-7 water, none, or half a cell. All
  added to the picture; fades out from 2048 to 6144 quarters of a unit. The texture is item 3 of the level's third entry (Wat5R, 8, B,
  E), or item 14 of Wat2R in 0E 1C.
- The game counts the sea's columns from 25600 left of the camera but draws them from 24576, so **the sea it draws is one cell to the
  right of the heights the objects float at** (800450D4) and of the buoys. Kept as it is.
- **Buoys**, 800452A0, not in 0E 1C: item 0 of the third entry has 256 row offsets, then pairs (column, kind); a kind lasts until the next
  pair's column. 1 yellow, else red. Item 1: 16 frames, and one for far away.
- **Ground**, 800435DC, flag 0x10000000: 05 13 17 1F. Cells of 4096, from a map of 64 x 64 that repeats (item 1 of Ter4R, Ter1R, Ter2R,
  Ter3R): byte 3 the height / 32, the rest the colour. Item 0: textures for 8 x 8 cells, four times over, one for each drawing order.
  From 16384 to 20480 quarters it fades: the picture behind is darkened, then the cell added.
- **Wake** of the jet ski, 8005D370: 7 strips a side between the 8 pieces 8005D968 leaves (block +0x138 the newest's offset, +0x140 the
  pieces, 64 bytes each). Textures: item 2 of the third entry, 8 in turn.
- `test/surface.ts`: draws all ten levels from 144 places each, and compares the sea's heights with `waves.ts` (within 8 units).

## The jet ski and the stick (2026-12-26, `waves.ts`, `physics.ts`)

- Player state 10 (obj+0x100 >> 28), script WildC, state 57 and on. gool_object_physics (8001F250) moves it with 80044CA0 instead of
  the world's collision. The level's second entry (Wat4R, 7, A, D) has a byte for every 1024 x 1024 units: bits 7 5 3 1 are walls, 6 4 2 0
  cut corners that throw it back.
- 8001F514-8001F738: coming down fast it dives (+0x17C speed, +0x178 depth) and is pushed up again; else it follows the wave.
- The script gets the water's height and slope through obj+0x134. obj+0x13C is a higher floor for one frame.
- **g[161], g[162] (8006917C, 80069180) are the stick's x and y**, set by 800158E0; the D-pad gives them from the last two bytes of its
  table 8005BF00 (up to +127, -128). Without them the jet ski did not steer. The second pad's: 80069198, 8006919C.
- `test/waves.ts` runs the game's own code for the step, the wake and the landing against ours: 4,000 of each in every sea level, no
  differences. The drawing of the wake was only looked at.

## The flying levels (2026-12-26)

- 13 (blimps), 17 (bombers), 1F (rings) and 05 (N. Gin) run to their ends. `test/flight.ts` flies them with the pad only and checks that
  each asks for the next level: 2, 2, 2 and 3A. It refills the health in 05 and 17, because the autopilot does not dodge.
- Player state 13 (obj+0x100 >> 28): the program only changes how far away things are solid (0x1F4000, 8001D16C). Scripts WiljC (states 40 to 43 of WillC) and Wil5C (05,
  states 36 to 38) move it. Controls: D-pad steers, **Circle or R1 fires, X brakes, Square rolls**. Health is v41 (0 to 100, x.8).
- A blimp falls after 10 hits (v41 of ZeppC). A bomber shot from close by keeps its guns on the hidden wreck (BOMOC state 5): its script
  only removes them (event 81) when the level of detail changes. The kill has been counted by then.
- After the boss, 05 waits for Triangle at the message (NGinC state 12, @4c4).
- New in `objectSettings`, from 80021E94: g[164]-g[167] (80069188-80069194) from property 0x2F9 under flag 0x4000000 (WiltC in 0A and
  11) and g[192] (800691F8) from property 0x345 (PartC). They stayed 0 before; no flying level sets either.
- Globals the scripts read that the engine still doesn't set: g[91] (80069064, the screen's x shift), g[101] g[100] g[112] g[113]
  (the pad's vibration). g[195] (80069204) is 0 or the graphics chip's type.
- Not compared with the real game in DuckStation.

## The motorbike races (2026-12-26)

- 14, 15, 20 and 25 run to their ends, won or lost, without a change to the engine. Player state 14 (obj+0x100 >> 28) changes two things
  in the program: solid boxes 100000 wider (8002D0E8), and with g_updateMask 0x40000000 the solids touched again after the objects
  (8001D16C). Both were ported in step 7. The rest is scripts.
- WilkC (WillC's states 44 to 55): 44 waits at the lights, 45 start boost, 46 stands, 47 rides, 48 jump (BiROC, event 21), 49 stopped by
  an obstacle, 51 arrow pad, 52 blown up, 53 off the road, **54 lost, 55 won**.
- Controls: X drives, R1, Circle or Square brakes, the stick (D-pad) steers. **Start boost:** press X after the second light and hold it until
  green (event 76 of RBrOC with 1, 2, 3). Holding it from before gives none; letting go loses it.
- Speeds (obj+0x104): 2867200 at most, 3686400 on an arrow pad (BikOC state 21, event 60), cut to 1911466 and falling on the verge
  (floor class 5, event 0x40 from the program at 8002B1CC).
- The race's object is HRdOC subtype 0, state 1 (entity 100): v64 is the place. The rivals (HRdOC state 6) follow the road at fixed
  speeds and send event 14 when they pass Crash or are passed. The first one home sets v41 to 1. At the finish line (RBrOC, g[11] = 2)
  v41 becomes 258 for first place, else 257: low byte 1 means **lost** (event 14 to the player), 2 won (event 22).
- After a win the level asks for 2. After a loss 14, 15 and 20 ask for 3A while there are no crystals or gems (g[191], someone talks), 25 for 2.
- 25 is the night race: only the bike's light shows the road, and signs and cars fade in by distance (scripts test level 0x25). Its darkness
  is meant.
- `test/race.ts` drives each race with the pad only, as it comes and once with the place set to first at the finish. Racing honestly, an
  autopilot came first in 15 and, after a search for good settings, in 20 (frame 3428); its best was third in 14 (3693, the
  first rival is home at 3556) and second in 25 (4143, 4096).
- Not compared with the real game in DuckStation.

## Object models (2026-12-26, `objmodel.ts`, `objmesh.ts`, `gool/water.ts`)

- An animation frame no longer names its model: the script's animation record does (+0xC model, +0x10 frames). The
  frame's header size is at +0x18, its place offset at +8, and vertex bytes are worth 32. All 57,210 frames decode.
- Emitter kinds (obj+0x122): 0 plain, 1 fading in with distance (3072 to 5120), 2 all additive, 3 and 4 lit (4 and 5 in Crash 2), 7 all
  additive with an own shade.
- Render modes (obj+0x121, else 80067A1C): 6 plain, 8 dark zones and moving light, 10 in water, 14 and 30 with a reflection in
  water, 18 and 22 cut at a height, 26. The zone's default is 6, 10 under flag 1 with property 0x186, 8 under 0x8800004.
  Modes 18, 22 and 30 come up in none of the tests, so they are unseen.
- **Animated textures** run on a clock in the draw record (word 6, gool_object_render 8001B7A0): obj+0xE4 when obj+0xAC has
  0x100000, else g_gameTimer. A crate's kind is a still picture of one animated texture, picked by obj+0xE4; on the game's
  timer nearly every crate kept changing.
- In screen space a model is at 16 times the projection distance and 16 times the size; the engine draws it at 1/16.

## Addresses moved (2026-12-26)

**Rule** (also in `engine/src/addr.ts`): an address in the engine's code is Crash 3's; one in a comment is still Crash 2's,
unless the comment says Crash 3, until that function is ported again. They were moved in place, not gathered in one file:
most already have names in the tables at the top of their files (`G`, `P`, `CK`, `DEMO`, `S`).

How they were found: the same instruction in matched functions of both programs, tables by content, then reading the code
where the two disagreed. All 8005xxxx-8006xxxx below; Crash 2 on the left, the first three digits (800) left out.

- 6CB10-6CDE7 (object system, GOOL globals): each is 0x3C78 lower in Crash 3. Script global numbers are unchanged;
  Crash 3 adds new ones at the end.
  4400C→3E754, 44178→3F044, 4427C→3D470, 44334→40C20, 443EC→3D030, 44410→3D054, 44468→3CFA8, 444BC→3D078,
  444E0→3EBE0, 44558→3E67C, 44594→3D0C0, 445B8→3CE70, 446F0→3D3AC, 447DC→3EC34, 5B198→5BC58, 5B440→5BF00,
  5B500→5C000, 5B520→5C074, 5B650→5C1B0, 5B690→5C1F0, 5B708→5C270, 5B7B0→5C380, 5B7C4→5C398, 5B7D8→5C3B0,
  5B7EC→5C3C8, 5B800→5C3E0, 5B814→5C3F8, 5B828→5C410, 5B83C→5C428, 5B850→5C440, 5B864→5C458, 5B878→5C470,
  5B88C→5C488, 5B8B8→5C4BC, 5B8C8→5C4D0, 5B8DC→5C4E8, 5B914→5C5E8, 5BB68→5C7D4, 5BB78→5C7E4, 5BC18→5C884,
  5BCB0→5C91C, 5C500→5C014, 5C514→5D120, 5C650→5D268, 5DFCC→5F6B8, 5F17C→60878, 5F180→6087C, 5F18C→60888,
  5F1EC→60924, 5F1F4→60928, 5F204→609C0, 5F208→609C4, 5F220→609D4, 5F224→609D8, 5F290→60A20, 5F294→60A24,
  5F298→60A28, 5F29C→60A2C, 5F2D0→60AC8, 5F2FC→60AFE, 5F300→60B00, 5F374→60A60, 5F388→60A64, 5F38C→60A90,
  5F3B4→60AB4, 5F3B8→60A94, 5F3D8→60A88, 5F3EC→60ABC, 5F3F0→60AC0, 5F494→6AED8, 5F4A0→6C2C8, 607F4→65CF0,
  60800→65CFC, 60804→65D00, 60808→65D04, 60884→65D54, 608CC→65D5C, 608D0→65D60, 60914→65DA4, 60930→65DC0,
  60934→65DC4, 60938→65DC8, 60944→69034, 60958→65DD8, 6097C→65DFC, 60980→65E00, 60984→65E04, 619B8→66A44,
  62A3C→676E4, 62A40→676E8, 62A44→676EC, 62A58→67700, 62A60→67708, 62A6C→67714, 62A70→67718, 62A74→6771C,
  62A78→67720, 62A7C→67724, 62A80→67728, 62A84→6772C, 62A88→67730, 62A8C→67734, 62A90→67738, 62A94→6773C,
  62A98→67740, 62A9C→67744, 62AA0→67748, 62ACC→67A1C, 62AD0→67A20, 62AD4→67A24, 62AD8→67A28, 62ADC→67A2C,
  62AE0→67A30, 62AE4→67A34, 6302C→67A38, 63450→61A7C, 6759C→61044, 675AC→61054, 675B0→61058, 67950→613F8,
  67FE4→67E40, 68FE4→68E40, 6935C→6AEE8, 69718→6C2D8, 6991C→65BC8, 69920→65BCC, 69921→65BCD, 69926→65BD2,
  69927→65BD3, 69944→65BF0, 69948→65BF4, 69958→65C04, 6995C→65C08, 69960→65C0C, 6B1C4→6B688, 6CDF0→69210,
  6CDF4→69214, 6CDF8→69218, 6CDFC→69228, 6CF7C→69348, 6DF7C→69C48, 6DFE8→69CB4.
- Object draw routines, by their place in the two draw-kind tables: the matrix builders and transforms are in the same
  order. The sprite routine 44830 is 3D524 by likeness only.

**Layouts that changed**, applied in the engine:

- Frame context: dt at +0x18 (was +0x14), clock +0x10 (was +0xC). Physics divides by 0x3FC, not 0x400.
- Pads: 0x50 bytes a record (was 0x4C). D-pad table 8005BF00: 16 bytes a row (was 12), with stick x and y added.
- Player movement table 8005C380: six words a row (was five; the new fifth one is the slowing with no direction held), and
  the row is chosen by the player's state, obj+0x100 >> 28 (`walk` in `physics.ts` is ported from 8001E78C). The wanted
  heading is at obj+0x16C and the steering time at +0x170, 4 higher than before.
- Zone header: from +0x27C on, everything is 0x40 further (flags +0x2DC, active +0x2BC, music +0x2E4, fog +0x2F4).
- Level header: the start position is at +0x2E8 + 0x18 * record. This was missed in step 2 and put Crash at 6396347F.
- Checkpoint record: 0xC6C bytes (was 0x1060): +0x3C g[170], +0x48 the 0x300 entity flags, +0xC48 g[62], +0xC4C pages.
  Record 1 is 80066A44. The PBAK header is shorter by the same amount.
- Entity flags: 0xC00 bytes (was 0x1000). Solid list: 72 entries (was 96) in 0x900 bytes.
- Warp room start: byte pairs {level, record} at 8005C5E8.
- New game and options values: ported from 8002FBD0, 8002FC50, 8002FCA0; per-attempt values from 8002FDC4.

**Not moved**: kept apart with `crash2(...)`, 1 MB higher, so they cannot overwrite Crash 3's data.

- 5F210, 5F214, 5F4AC (wave phases) and 62AB4-62ABC (depth fade): no counterpart found. Property 0x1DE is not used in Crash 3.
- 5F264-5F31C (memory card) and 69334-69358 (picture streams) are in `WARPSCUS.BIN`'s code: see "Memory card"; the streams are ported.
- 10804 (three zero words used as angles).
- `test/channel.ts` and `test/ground.ts` run Crash 2 code by address, and need Crash 3's routines first.

**Known differences left for later**: obj+0x100 state bits in `effect` and `player.ts`; the hoverboard-like state 10
in 8001E78C; box records in model frames moved by 4 (solid_register 8002D0E8).

Tests after the move (`node test/<name>.ts ../extracted`): `levels`, `music`, `scenery`, `slst` and `streams` pass, as before. `gool`:
the 0E loop and all "matrix builder" errors are gone; 10 levels have faults, mostly opcodes 0x4F and 0x51.
New faults, now that Crash is in the level: WEfOC in 1B (state 31), and in 11 `ChoOC` sends event 0xC00 to something that is
not an object, which stops `soundends`. `collision`: "never landed" on 28 levels, where before Crash was not over any floor.
The camera tests still stop at the grid paths (0D, 19, 1F, 21, 27).

## Playing (plan step 7, 2026-12-26)

- **Why Crash never landed: entity property 0x30E**, the shift that makes path points into positions (default 2; in Crash 2 it is
  always 2), read by entity_path_eval 80020670. The bubble he arrives in (WEfOC) was put in the wrong place, and him with it.
- **Collision** (`gool/collision.ts`, `solids.ts`, `channel.ts`): object_world_collide 8002AA94 and what it calls, compared
  function by function with Crash 2's. `test/collide.ts` runs our port and the game's own machine code (`r3000.ts`) on the same
  400 random moves per level: **15,200 moves on 38 levels, no difference** (28 29 2A 3C have no player box). The list of
  neighbour zones has flags at zone header +0x1D4. The path edge tables `vcm?X` (8002F678) are in 0C 10 12 18 1E 24.
- obj+0x100, top 4 bits: what the player is doing (2 swims, 9 / 11 / 14 rides, 10 jet ski, 13 flies, 14 motorbike).
- **Camera from the script:** with g_updateMask 0x40000000 (05 13 17 1F flying, 14 15 20 25 motorbike) main_loop does not run the
  camera. The player's script posts camera message 0xB00 in the middle of its update, which runs it (`player.ts` cameraNow).
- **Pause** (8001166C): what can refuse it is only looked at when not paused; a white fade (0x800000) does not; event 0xC00 has
  argument 1. The fade stands still while paused. Start does nothing in 07 (80069020 = 0).
- **Level changes:** title 3C, NEW GAME, intro 28, then the warp room 02 at spawn record 1 (`test/levelchange.ts`).
- After a death objects with obj+0x100 & 0x10000 stay, such as fruit in state 12 (zone_deactivate's rule).
- **Shadows** (`shadow.ts`, FUN_8001CD80): real silhouettes. ShadC is a sprite of two pieces (the second 5% larger) on the ground;
  each frame the owner's model is drawn into its texture from 6800 units under the ground (projection 0x1EB), through emitter
  kind 5 (8003FC18): flat 0x204088, the pixel 0x1111, so four texels of palette entry 1. The picture in the file (a grey ramp) is only a
  placeholder. The shadow objects are at 800690C4 and 800691E0, the owners' draw records at 80060A98 / 80060A9C. The table 8005C230
  is the flash setup by emitter kind (record word 10).
  In DuckStation the shadow lies a little to the right and nearer the camera than ours. The sprite's corners and the silhouette's
  triangles in its memory agree with ours: that is the PS1's texture mapping without perspective, not a fault.
- **Crash's yo-yo** (idle animation, PartC state 43): the string is 16 lines of opcode 0x51 at Crash's own slot + depth, all
  nearer than his body. The real game shows every one of them over him too (checked in DuckStation, 0B, about 1300 frames idle).
- **Tests:** pass: camera collide collision death fade gool leftovers levelchange levels music objects pause physics flight race scenery slst
  spawns streams surface touch turned waves card demo. `sound` and `soundends` too since the sound code was
  ported (section "Sound"). Fail: `effects` (title without stars in the test), `entities` (a camera item in 0D). Written for Crash 2's levels and not moved over:
  credits disc gooldis goolformat ground jetpack looks mud snowgo.
- Opcode 0x43 sub 0 (800296F8, `bounceTrace`; the octree part 80028ED8, `bounceLeaf`) is ported: it moves a thing until a solid
  object or a wall is in the way and turns its speed there. Thrown fruit (FruiC, every level) and SwiOC (0E, 1C) use it.
  `test/collide.ts` compares it with the game's code, 400 traces a level. In the huge zones of 1F the arithmetic can
  overflow and the game's own loop never ends; ours gives up after 5000 rounds.
- Compared with the real game: only what the demos show (next section).

## The demos, beside the real game (2026-12-26, `tools/duckstation/`, `test/demo.ts`)

All seven demos (order in the title: 19 06 18 11 0B 0E 13) were recorded from DuckStation and from our engine
(`engine/tools/dumpframes.ts`) and compared, every object in every frame. All have the same number of frames, and Crash
ends at the same place in the same state. `test/demo.ts` checks that. What was wrong and is fixed (all of it also in
ordinary play, except the seeds):
- Gravity (8001E78C): 0x3E8000 a second through the rounding of the other speeds, not 4000 a tick.
- Walking with no direction held (8001EEF4): the speed runs down by the table's word 4.
- demo_seed (8003079C): the random seeds and the checkpoint counters at a demo's start.
- main_loop 80011AD8 clears the low two bits of the camera matrix once the world has drawn, before scripts use it.
- The camera's two look states (8005C6BC, 8005C6D4) are never reset: a level starts with those of the level before
  (`LevelCarry.looks`). `dumpframes.ts` takes them as an argument: 18 needs 1,1; 11 and 0B 1,0; 13 0,1.
- Object matrix (8003E7D4): a mirrored object's scale keeps its sign (Crash 2 shifted it unsigned, which leaked into
  the matrix). It turned the mines' boxes in 0E by half a degree.
- pad_update 80015798: the mask with the pad off is 0xFFFF0F13; a second pad that isn't connected keeps the first's stick.

Differences left. Traced to memory the scripts read without setting it, which holds what was there before:
- 0E: Aku Aku's angle (DoctC +0x1A8), and the bubbles that start from him.
- 0B, 18: flag 0x1000000 of +0xA8 from PartC's +0xE0.
- 13, 19: for the first frame the camera follows an object left from the title (8005C640). Given the same camera, 19 loses more
  than half of its differences. In 13 the camera object (BarOC subtype 6, state 2) also eases from three unset values
  (+0x140, +0x14C, +0x158). It agrees with the original by frame 300; later sparks and shots differ by random numbers.
Not traced one by one: the rest in 19 (fruit a frame behind until collected, mines up to 12 units off). The frame clock carried
from level to level (section "Sound") removed more than half of them, and most of 11's.
Harmless: DispC +0x64, the vibration words g[112] and g[113].

Not covered: the music, the picture itself, and all that the demos don't show (bosses, motorbikes, the tiger, menus).

## Menus: directions and text (2026-12-26, `gool/runtime.ts` pad, `sprites.ts`)

- gool_pad_test 800356B8 compares directions through the table 8005BF00, 16 bytes per D-pad combination (12 in Crash 2). Read with 12,
  most directions came out wrong in the pause and load/save menus (up and down as bits, 9 and 11, did work).
- text_layout 8001C3F8: ~sx / ~sy sizes last until the next one (Crash 2: one glyph), and the pen moves on by the glyph's advance x
  width / 400. Without it the menus' left arrow covered the first letter ("~sx800~<~sx400~STEREO~sx800~>").
- Not checked: the picture shown for an empty save slot.

## Sound (2026-12-26, `audio/gamesound.ts`, `tools/duckstation/sounds.py`)

The engine still ran Crash 2's sound code. Crash 3's (80033000-80035400) differs in:
- Voices: effects use 16-23 in every level (80060B04 = 0x10), music 0-15. Crash 2 chose by level.
- **Reach** (flags bits 9-12, FUN_8003328C): distances are divided by 1 << (reach + 6), so each step up carries twice as far. 0 = as
  loud everywhere, and not following its object. A level's own is 5, or 6 in 05 0A 0D 0E 11 13 14 15 17 19 1C 1F 20 21 25 27
  (FUN_80033000). sound_control 8 sets it (1 = the level's own); 9 does nothing; 10 is debug text, 11 reverb.
- sound_play answers -99 when it can't play, and always resets the template then. sound_control ignores -99. The template's object is
  1 = whoever plays it; sound_control 5 can give another, or 0 for none.
- Volumes given to sound_control are scaled by the option too.
- sound_control 14 without 0x100 reads how open a mouth is from a speech entry's second item (800340A8), 4 bits a frame.
- Music in mono when the option says so (8005AA14). The reverb is never on.
- Flags moved: reverb 0x2000, stream state 0x38000, waiting 0x40000, voice bits 19-24.
- **The frame clock runs on from level to level** (`LevelCarry.clock`): new objects are stamped with it (+0xE0). Ours started again at
  1, which made the fires of 11 (ChoOC, sound Fl1aA) sound 60 frames too early. gool_objects_init clears only g_frameCount.

The voice table (8006C7D8, 0x50 a voice) is in the demo recordings; `sounds.py` sets both games' sounds side by side. The same sample
within a frame: 06 146 of 151, 0B 402 of 402, 0E 812 of 835, 11 383 of 385, 13 169 of 212, 18 329 of 333, 19 154 of 155. The rest follow the
known differences in the demos (bubbles, sparks, random numbers). Volumes agree, except where those bubbles are paired up in another order.
- **The spin** (spn0A) stops early on purpose: WillC @f74 fades it over 3 frames when he stops turning. In the four demos with spins
  every one starts and ends on the same frame as in the real game (in 13, one frame apart).
- A voice often frees a frame later than in the original, because the console's own time per frame is not simulated. The sample is over by then.
- **28, 3A and 3B have no music**: their zones name none (zone header +0x2E4). The test read Crash 2's +0x2A4.
- Not compared: the music, and what actually comes out of the speakers.

## The ordinary levels, played to their ends (2026-12-26, `tools/autopilot.ts`, `test/playthrough.ts`)

- All 19 levels on foot, swimming or riding that have an exit portal are played from start to portal with the pad only, with
  no script fault and nothing "not ported": 0A 0B 0C 0E 0F 10 11 12 16 18 1A 1B 1C 1D 1E 22 23 24 26. Each then asks for
  level 3A (the scene after some first finishes) or 2 (the warp room).
- The exit is entity type 0x1E (WEfOC) subtype 8. Touching it puts Crash in state 142 and sets `nextLevelId` (80060AC0).
- `tools/autopilot.ts` finds a run by searching from saved states of the whole engine, nearest to the exit along the camera
  paths first. `test/plays.json` holds the runs (pad words only), and `test/playthrough.ts` plays them again in about half
  a minute. A change to how the engine plays can make a run miss a jump: search for a new run then.
- 1C: the nearest exit is behind iron and nitro crates; the run takes the other one (`exit=1`). 26: rides the baby dinosaur.
- 18's flood is a cycle of 300 frames of g[194]: dry for 120, then it rises, about 270 at its highest, and falls. High floors and
  the raft PlatC #280 (59903, 117760), which floats up with the water, are the safe places. Player states 65, 67, 69: caught.
- **Not covered:** the runs take the shortest way: no boxes, gems, bonus rounds, death routes or time trials, and they
  are not compared with the real game. The jet ski levels and the bosses have their own
  sections.

## The boss fights (2026-12-26, `tools/bossfight.ts`, `test/playthrough.ts`)

- All five can be won with the pad only, from the level's start, without a script fault: 03 Dingodile (DingC), 04 N. Tropy (NTroC),
  05 N. Gin (NGinC), 06 Tiny (TigOC), 07 Cortex (NCorC). No engine change was needed. The runs are in `test/plays.json`.
- The bar on the screen is BosBC state 1; its creator (+0x50) is the boss, with the health in v41 (+0xE4), or v57 (+0x124) for N. Gin.
  Three hits each. N. Gin has two ships: five parts, then seven; the second one's six guns take 20 hits each (their own v41, states
  27 28 39 to 42), and the body follows.
- After the fight 03 to 06 ask for level 3A. 07 asks for 29 (WillC @16a5), or 2A when a value reaches 0xFA000 (@16a1, probably the
  percentage, x.12). 29 and 2A run by themselves to their ends (4843 and 7950 frames) and then ask for the warp room.
- N. Gin was beaten without the refilled health that `test/flight.ts` uses. It is close: the run ends with 2 of 100 left.
- **Not covered:** the attack patterns, their speed and the picture are not compared with the real game. The scripts are the disc's own.

## The jet ski levels, sailed to their ends (2026-12-26, `tools/autopilot.ts`, `tools/seachart.ts`)

- 0D, 19, 21 and 27 are sailed from start to portal with the pad only, without a script fault; the engine needed no change. 0D and 19 ask
  for level 3A, 21 and 27 for 2. The runs are in `test/plays.json`, played again by `test/playthrough.ts`.
- The course is long: in 0D the exit is 145,000 units away in a straight line and 1.13 million round the islands. `seachart.ts` works
  it out from the wall map (pointer at 80067760).
- **21 and 27: the exit is closed by five nitro crates** (type 0x22, subtype 18). The ! crate (subtype 24; 21: 28296, 26091; 27: 54068,
  69123) blows them up: BoxsC state 15 on, which also sets bit 1 of g[139] (@94b). So the way is first there, then to the exit. Both ! crates
  float high (y 1535 and 1227) and are reached by a jump.
- WildC state 64: blown up by a mine (OcMiC) or a nitro crate. He comes back at the start about 100 frames later.
- **Not covered:** the runs go straight for the exit: no other boxes, and nothing is compared with the real game.

## Memory card (2026-12-26, `gool/cardmanager.ts`)

The manager is in `WARPSCUS.BIN` at 8006F9B8-80072094. It is Crash 2's, grown; what is not listed is the same.

| What | Crash 3 |
|---|---|
| Struct | [80060908], 0x1D74 bytes, made by 800716A0 for levels **2 and 3C**, freed by 8007170C; g[94] = struct + 0x6F4 |
| Other words | 8006090C the new-card flag kept between visits (1 in the program); 800721E8 / EC last flags and state (-1), 80072218 / 1C / 20 created, writing, save number (0): the overlay's own, so fresh on every load of it |
| File | "BASCUS-94244" + 2 digits + 6 random digits, title "Crash Bandicoot 3", one block: title frame, 3 icon frames, 45 frames of game slots |
| Game slot (4) | 0x58C bytes: +0 version **6**, +4 1 while empty, +0xC name, +0x20 99, +0x28 key of the game, +0x2C 5, +0x70 / +0x74 0xFF, +0x78 progress (the 0x200 bytes at 8006C2D8), +0x2BC best times of 20 levels |
| Seal | slot 0's +0x24: 0x12345678 + the sum of 0x58C words with itself at 0; slot 0's +0x278: a random key (80071B5C; checked by 80071BD0) |

- **The best times belong to the file, not to a slot:** slot 0 holds levels 0-19 and slot 1 levels 20-39, whatever game is there, and
  emptying a slot (command 15) keeps them. Storing (13) and loading (14) both merge them with the table in memory, 8006B0E8 (80071E14):
  the three fastest of both stay, in both places; the fourth record is memory's own.
- **Loading the game being played** (g[159] equal to the slot's +0x28, and the same name) leaves the progress alone (80072094).
- Commands (80017CA8): 2 3 5 10 12 13 14 15 16 17 18, and 19 / 20 for the times. Crash 2's 7 and 8 are gone. Format (5) also works from
  state 4.
- **The dongle:** a file "BESCES-00000DONGLE" on the card sets g[95] to 0x2A. The title's DonOC waits for that, or for g[68]; without
  either it crashes the console on purpose after 240 frames. The game sets g[95] = 0x2A itself at boot, so it never happens.
- The warp room's save pad (WObOC) opens CardC's menu when Crash stands still on it. 80072194 starts the Spyro demo on the disc: not
  ported.
- `test/card.ts` runs the game's own code from the overlay against ours (the slots, the times, the seal and its check: no difference),
  then a session through the manager (unformatted, format, save, read back in 02 and 3C, damaged, full, no card), and last the real menu
  by pad: save under a name, load on the next visit. In the browser: saved, page reloaded, loaded; the overwrite question.
- **Not compared with the console:** the card's timing step by step, the file with a real one from an emulator, the messages for a
  damaged or missing card on screen, deleting a game.

## Expected differences from Crash 2 (from general knowledge of the game; all unverified)

- Models: compressed animation frames; speech, and lip movement in the holograms.
- More moves: super belly flop, double jump, death tornado spin, fruit bazooka, crash dash.
- Time trials: the clock, time crates, relics; 30 levels in five warp rooms plus the secret one.
- Ways to play that need their own movement and camera code: swimming, the jet ski, the motorbike, the biplane, riding
  Pura and the baby T. rex, Coco as a second player character.
- The analog stick matters more (the bike, the plane). The engine only has the digital pad so far.
- The memory card save is different (relics, times): confirmed, see "Memory card".

## Plan (first milestones)

1. **Set up**: done 2026-12-26.
2. **Level index**: done 2026-12-26.
3. **Name the program**: done 2026-12-26 (`NameCrash3.java`).
4. **Move the addresses**: done 2026-12-26 (section "Addresses moved").
5. **GOOL**: done 2026-12-26, but for the GOOL listing tools (`decompile.ts`, `gooldis`, `goolformat`), still Crash 2's.
6. **See it**: done 2026-12-26. What looked wrong then is explained: see "Level 28 and the white blocks of 10".
7. **Play it**: physics, collision, solids, spawning, deaths, level changes; then sound, memory card, warp room, HUD, pause.
8. **New ways to play**, one at a time, with the levels that use them.
9. **Demos**: done 2026-12-26 (section "The demos, beside the real game"). Crash 3 has 7 PBAK entries, so the frame by frame comparison works here too. Do it as soon as levels run, not
   at the end: in Crash 2 it found faults in ordinary play that had been there for weeks.

## Setting up Ghidra

Ghidra 12.2 is in `C:\Users\INTEL\Downloads\ghidra_12.2_PUBLIC_20261016\ghidra_12.2_PUBLIC`. The project is outside the repository, in
`C:\Users\INTEL\Documents\Crash3 Decompile` (it contains the executable). Made and analysed 2026-12-26 with this command (one
line); it found 885 functions, 0x43BC1 bytes of code in them, and `gp` = 80060878:

    support\analyzeHeadless.bat "C:\Users\INTEL\Documents\Crash3 Decompile" "Crash3 Decompile"
      -import extracted\SCUS_942.44 -loader BinaryLoader -loader-baseAddr 0x8000F800 -processor MIPS:LE:32:default
      -scriptPath tools\ghidra_scripts -preScript SetupPsxExe.java 80060878 800489F8

- `ProgramStats.java 800489F8` (as `-postScript`) prints what the analysis found; Crash 2 gave 872 functions.
- `FixGoolDispatch.java` makes the decompiler follow the GOOL interpreter's switch. It has Crash 3's addresses since
  2026-12-26 and refuses to run on another game's program without arguments. Tested on a throwaway project: 82 handlers,
  gool_interpret 3648 bytes, 79 cases shown. The decompiler still drops some blocks as unreachable: read those handlers as
  machine code. Run in the real project 2026-12-26.
- `NameCrash3.java` sets the known names; see "Named so far".
- The GhidraMCP connection works on this project (checked 2026-12-26).
- **In a session:** the GhidraMCP tools work on whichever program is open in Ghidra's CodeBrowser. Call `get_program_info`
  first: it must say `SCUS_942.44`, not one of the earlier games.
- **From the command line**, while the project is closed in Ghidra (an open project is locked):
  `analyzeHeadless.bat <dir> <project> -process SCUS_942.44 -noanalysis -readOnly -scriptPath tools\ghidra_scripts -postScript Decomp.java <out.c> <addresses>`.
  `+ADDR` adds the functions it calls, `?ADDR` lists what refers to it.
- The decompiler loses the hand-written assembler (renderers, matrix and collision inner loops). Read those as machine
  code.

## Lessons from Crash 2

- **Port from the code, then compare with the real game.** Reading alone missed things: a wrong global cleared, a global
  never copied. See `tools/duckstation/README.md`.
- **Object scripts do most of the work.** When something is missing on screen, first look at which script makes it and
  what its state waits for; often it is one global or one opcode result the engine never sets.
- **Count what is not ported.** The interpreter counts calls to missing operations per level; that list was the best guide to
  what came next.
- **Every level, every time.** A change that fixes one level can break another; the tests run all of them. Keep a run's
  output to compare with after a change.
- **Drawing order** was behind most of the visual faults (logos, portals, crystals, far snow). The world uses the depth
  buffer, the game used draw order, so coplanar and see-through things need care.
- **Known gaps carried over from Crash 2:** the analog stick; emitter kind 1; draw kind 7; world-space text facing the
  camera; screen shake not moving the 3D picture; deleting saves and the card's failure paths; see-through world polygons
  not sorted among see-through objects.
