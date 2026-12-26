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

Not done: "Plan" from step 2 on.

## Disc (checked 2026-12-26)

- Image `game/Crash Bandicoot - Warped.bin` / `.cue`: one track, `MODE2/2352`, 121229 sectors (285,130,608 bytes),
  volume ID `SCUS-94244`. `SYSTEM.CNF`: `BOOT = cdrom:\SCUS_942.44;1`, `TCB = 4`, `EVENT = 16`, `STACK = 801FFFF0`.
- 42 levels (NSD/NSF pairs): S0 `02`-`07`, `0A`-`0F`; S1 `10`-`1E`; S2 `1F`-`2A`; S3 `3A 3B 3C`.
- Other files: `S0/WARPSCUS.BIN` (14,336 bytes, starts with RAM addresses 8006FA48...: probably code or data loaded for the
  warp room, **unverified**; Crash 2 had nothing like it), `DRAGON/` (the Spyro demo: `SPYRO.EXE`, `WAD.WAD`, `CDEMO.STR`),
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
| Level index (`nsd.ts`, `test/levels.ts`) | every NSD is exactly 0x100 bytes longer than Crash 2's layout says. In the four looked at, the spawn records start at header +0x2DC, not +0x1DC. Probably the GOOL map has 128 slots instead of 64, which also fits entity types above 63 (73, 78, 84, 86). **Fix this first**: most of the other failures follow from it |
| World geometry (`test/scenery.ts`), draw lists (`test/slst.ts`) | no problems. Eight levels have no WGEO at all: 05, 0D, 13, 17, 19, 1F, 21, 27 |
| GOOL format (`test/goolformat.ts`, `gooldis.ts`) | the same shape and opcodes, plus new ones: **0x4F, 0x50, 0x51** (Crash 2 stops at 0x4E). CknOC in 0B holds something else among its code |
| GOOL interpreter (`test/gool.ts`) | starts `WillC` on every level; 32 of 42 run without faults, the rest mostly stop at 0x4F. It still looks up Crash 2's tables at Crash 2's addresses, so the results mean little yet |
| Object models (`test/objects.ts`) | many models are not found in the level or read wrongly (59060 problems): the frame format changed (compressed frames, **unverified**), and the matrix table is read at Crash 2's address |
| Picture streams (`test/streams.ts`) | all 27 VIDO entries decode (181 frames), in 02 and 3C |
| Entities (`test/entities.ts`) | the property lists read; only the types above 63 are reported |
| Camera, spawning, collision, deaths, sound... | need the level index and the addresses first. Some of their tests say "no problems" only because nothing ran |

## Crash 2 functions found in Crash 3's program: hints

From `python tools/match_functions.py <Crash 2 exe> CRASH2_RE_NOTES.md extracted/SCUS_942.44`, which compares the kinds of
instruction, not the meaning. **Only the three in "Named so far" are checked in Ghidra.** Most lie in the same order in both programs, which speaks for
them. Score 1.00 is the same sequence of operations; a much lower score means the function changed, so read it again
before porting. When a runner-up came close, or the function is short, treat it as a guess.

| Crash 2 | Crash 3 | Score | Runner-up | Name in Crash 2 |
|---|---|---|---|---|
| 8001144C | 800112B8 | 1.00 | 0.20 | InitHeap |
| 80014B44 | 80014B04 | 0.81 | 0.47 | nsd_find_entry(eid) |
| 8001521C | 80015110 | 0.63 | 0.21 | nsf_close |
| 80017AF8 | 80018988 | 1.00 | 0.08 | camera_matrix_finish |
| 800186D8 | 800192F8 | 0.84 | 0.36 | text_glyph_draw |
| 80019E5C | 8001AAC8 | 0.61 | 0.17 | zone_kill_loose_objects |
| 8001A23C | 8001AE64 | 0.64 | 0.20 | entity_spawn_queue_run(zone, only) |
| 8001A4A4 | 8001B0BC | 0.70 | 0.21 | gool_object_frame_model |
| 8001A710 | 8001B328 | 0.92 | 0.30 | object_contact(a, aBox, b, bBox) |
| 8001BFDC | 8001CA68 | 0.68 | 0.12 | gool_object_effect |
| 8001E3DC | 8001FAC8 | 0.71 | 0.04 | angle_turn_toward |
| 8001E780 | 8001FE98 | 0.85 | 0.38 | mat_from_angles |
| 8001FFCC | 80021530 | 0.61 | 0.18 | zone_activate |
| 800236DC | 800255BC | 0.65 | 0.08 | camera_anim_step(state, table, dir) |
| 80023E60 | 80025CE8 | 0.62 | 0.13 | camera_ease |
| 80026A08 | 80028740 | 0.63 | 0.15 | camera_path_place |
| 80027DEC | 80028D8C | 0.77 | 0.27 | zone_find_neighbour_at |
| 80028A28 | 80029C1C | 0.63 | 0.29 | probe_ground_follow |
| 80028C48 | 80029E40 | 0.63 | 0.42 | probe_player_ground |
| 80028FE0 | 8002A22C | 0.65 | 0.42 | probe_ground_light |
| 800294B4 | 8002A728 | 0.71 | 0.27 | probe_entity_light |
| 8002A8D0 | 8002B9A4 | 0.78 | 0.19 | solid_box_height |
| 8002B164 | 8002C230 | 0.72 | 0.17 | collide_floor_step |
| 8002C0F0 | 8002CEA8 | 0.80 | 0.18 | collide_move_step |
| 8002C324 | 8002D0E8 | 0.65 | 0.16 | solid_register |
| 8002CB1C | 8002D944 | 0.81 | 0.32 | wall_map_stamp_outline |
| 8002CC50 | 8002DA74 | 0.74 | 0.14 | collide_object_walls_turned |
| 8002E280 | 8002F0F8 | 0.66 | 0.19 | wall_map_resolve |
| 8002FF54 | 80030A34 | 0.94 | 0.21 | vec_from_angles(out, length, pitch, yaw) |
| 8002FFFC | 80030AD8 | 0.80 | 0.17 | box_slice |
| 80030498 | 80030F88 | 0.81 | 0.25 | quad_plane_height |
| 80030680 | 8003116C | 0.78 | 0.17 | point_in_quad |
| 800309A8 | 8003148C | 0.84 | 0.19 | obb_world_box |
| 800310EC | 80031BD0 | 0.80 | 0.13 | vec_outside_box |
| 8003118C | 80031C74 | 1.00 | 0.71 | vec_distance_exact |
| 80031298 | 80031DDC | 1.00 | 1.00 | vec_angle_xy |
| 800312F0 | 80031E34 | 1.00 | 0.06 | angle_approach |
| 80031340 | 80031E84 | 0.84 | 0.27 | angles_toward |
| 8003C88C | 8003B874 | 0.98 | 0.44 | wall_map_build |
| 8003CD0C | 8003BD18 | 1.00 | 0.60 | octree_cells_floor_average |
| 8003D040 | 8003C04C | 0.87 | 0.58 | octree_cells_lowest_bottom |
| 8003D3CC | 8003C3D0 | 0.95 | 0.17 | text_matrix |
| 8003DB94 | 8003F3AC | 0.92 | 0.43 | object_draw_queue_flush |
| 8003EAD4 | 8003F520 | 0.81 | 0.14 | points_rotate_translate |
| 800429D0 | 80041B7C | 0.78 | 0.09 | world_water_wave |
| 80043270 | 800422A0 | 1.00 | 0.04 | angle_cos_sin |
| 800445B8 | 8003CE70 | 0.72 | 0.11 | obj_transform_lit |
| 80044BB4 | 80042C58 | 0.80 | 0.03 | world_dark_vertex |
| 80049254 | 80048120 | 1.00 | 0.16 | sprintf |

## Named so far (read in the decompiler, 2026-12-26; names not yet set in Ghidra)

| Address | Name | What was seen |
|---|---|---|
| 800489F8 | entry | clears `80060A38`-`8006EA78`, InitHeap from `8006EA7C`, then main |
| 80011628 | main | 80048AA0, sets 800608A4 = 1, then 800154AC, 8001166C(0x3C), 80015658 (the last three not looked at) |
| 800112B8 | InitHeap(base, size) | first block at 80060A38, end at 80060A48, size - 4 at 80060A40 |
| 80014B04 | nsd_find_entry(eid) | starts at the hash bucket `(eid >> 13) & 0x3FC` of the table that 80061038 points to, walks 8-byte records until +4 is the eid |
| 80015110 | nsf_close(nsd) | calls the handler at +0x18 of each of the **22** (0x16) entry type records from `8005BC98`, then frees the pages (count at +0x28) and the NSD's blocks |

## Expected differences from Crash 2 (from general knowledge of the game; all unverified)

- Models: compressed animation frames; speech, and lip movement in the holograms.
- More moves: super belly flop, double jump, death tornado spin, fruit bazooka, crash dash.
- Time trials: the clock, time crates, relics; 30 levels in five warp rooms plus the secret one.
- Ways to play that need their own movement and camera code: swimming, the jet ski, the motorbike, the biplane, riding
  Pura and the baby T. rex, Coco as a second player character.
- The analog stick matters more (the bike, the plane). The engine only has the digital pad so far.
- The memory card save is different (relics, times), so `cardmanager.ts` must be checked field by field.

## Plan (first milestones)

1. **Set up**: done 2026-12-26.
2. **Level index**: fix `nsd.ts` from `nsf_open`'s code, until `test/levels.ts` has no problems on all 42 levels.
3. **Name the program**: check the hint table in Ghidra, walk `main` and `main_loop`, the entry type handlers, the GOOL
   interpreter and its opcode table. Keep a "Named so far" table here as in the Crash 2 notes.
4. **Move the addresses**: about 350 lines in `engine/src` name Crash 2 addresses, most in `gool/runtime.ts`, then `gool/physics.ts`,
   `player.ts`, `effects.ts`, `objmesh.ts`, `gool/collision.ts`. Consider gathering them in one file while doing it.
5. **GOOL**: opcodes 0x4F-0x51 and changes in the others; the disassembler, then the interpreter on every level.
6. **See it**: worlds, zones, camera, then the new model format, then sprites and text.
7. **Play it**: physics, collision, solids, spawning, deaths, level changes; then sound, memory card, warp room, HUD, pause.
8. **New ways to play**, one at a time, with the levels that use them.
9. **Demos**: Crash 3 has 7 PBAK entries, so the frame by frame comparison works here too. Do it as soon as levels run, not
   at the end: in Crash 2 it found faults in ordinary play that had been there for weeks.

## Setting up Ghidra

Ghidra 12.2 is in `C:\Users\INTEL\Downloads\ghidra_12.2_PUBLIC_20261016\ghidra_12.2_PUBLIC`. The project is outside the repository, in
`C:\Users\INTEL\Documents\Crash3 Decompile` (it contains the executable). Made and analysed 2026-12-26 with this command (one
line); it found 885 functions, 0x43BC1 bytes of code in them, and `gp` = 80060878:

    support\analyzeHeadless.bat "C:\Users\INTEL\Documents\Crash3 Decompile" "Crash3 Decompile"
      -import extracted\SCUS_942.44 -loader BinaryLoader -loader-baseAddr 0x8000F800 -processor MIPS:LE:32:default
      -scriptPath tools\ghidra_scripts -preScript SetupPsxExe.java 80060878 800489F8

- `ProgramStats.java 800489F8` (as `-postScript`) prints what the analysis found; Crash 2 gave 872 functions.
- `FixGoolDispatch.java` makes the decompiler follow the GOOL interpreter's switch. Its addresses are Crash 2's: give
  Crash 3's table, opcode count and `jr` address as arguments once they are found.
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
