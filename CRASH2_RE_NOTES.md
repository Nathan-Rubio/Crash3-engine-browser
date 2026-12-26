# Crash Bandicoot 2 and 3 (PS1, NTSC-U): reverse-engineering notes

Read this first in every session, together with `CLAUDE.md`. Add findings as you go, with the game's addresses and the
date checked. Mark anything not yet checked against the executable or the real game as **unverified**.

The Crash 1 notes (`C:\Users\INTEL\Downloads\Crash\CRASH_RE_NOTES.md`) describe the same family of engine in detail.
Use them as a map of what to look for, but don't trust a Crash 1 address, offset or constant here until it is checked.

## Status (2026-12-22)

Milestone 1 done: disc extracted, executable facts recorded, Ghidra project made and analysed, GhidraMCP connected to
`SCUS_941.54` (checked with `get_program_info`: MD5 `843f68e631f5350df87b513eac19baee`, 872 functions).

Milestone 2 done: the NSD/NSF layout is confirmed in the executable (sections below), and the engine reads every
level: `engine/src/nsf.ts` (Crash 2 type names, chunk type 5), `engine/src/nsd.ts` (Crash 2 level header, spawn
records, hash lookup), `engine/src/disc.ts` (accepts SCUS_941.54). `node test/levels.ts ../extracted` lists all 38
levels and checks the layout: 0 problems. The developer page's Entries tab shows the level header, spawns and GOOL map.

Game loop mapped (section "Game loop"): about 40 functions and 35 globals named in the Ghidra project.
GOOL format worked out (section "GOOL format"; `engine/src/goolformat.ts`, checked on every GOOL entry by
`engine/test/goolformat.ts`): Crash 1's bytecode with the opcodes renumbered, plus native R3000 code blocks.
Entity property lists worked out (section "Entities and property lists"; `engine/src/entity.ts`, checked on every
zone by `engine/test/entities.ts`; the developer page's Entries tab lists each level's entities).
GOOL disassembler written (section "GOOL disassembler"; `engine/src/gool/disasm.ts`, listings by
`engine/test/gooldis.ts`, the developer page's Scripts tab).
GOOL runtime written (section "GOOL runtime"; `engine/src/gool/runtime.ts` and `r3000.ts`, run on every level by
`engine/test/gool.ts`: 0 script faults). The world-dependent parts (physics, collision, sound, input, camera) were
stubs then; each is ported in its own section below.
World geometry drawn (section "World geometry"; `engine/src/scenery.ts`, `worldmesh.ts`, `worldview.ts`, checked
on every WGEO by `engine/test/scenery.ts`): the developer page's 3D view shows each level's worlds and sky domes,
textured, with animated and distance-picked textures, from a free camera.
Game camera ported (section "Zones and the game camera"; `engine/src/gamecamera.ts`, `trig.ts`, run on every level by
`engine/test/camera.ts`): the developer page's game camera follows a stand-in for Crash along the camera paths, draws
only the current zone's worlds and clears to the zone's background; orbit and free cameras as in Crash 1 (C cycles).
Object physics ported (section "Object physics"; `engine/src/gool/physics.ts`, checked on every level by
`engine/test/physics.ts`): gool_object_effect, gool_object_physics (all but world collision and touch registration)
and the pad's D-pad part. Particles fly, boxes fall to their floors, enemies turn.
World collision ported (section "World collision"; `engine/src/gool/collision.ts`, checked on every level by
`engine/test/collision.ts`): Crash lands, runs, jumps, slides on ice and is stopped by walls. The developer page runs
Crash himself (`engine/src/player.ts`): arrows/WASD and Space move him, the game camera follows him, the pad steers
relative to the camera path's yaw (80060914).
Objects drawn (section "Object models and drawing"; `engine/src/objmodel.ts`, `objmesh.ts`, checked on every SVTX
frame and every level's object draws by `engine/test/objects.ts`): Crash, crates, enemies, fans, the warp-in rings and
the other models the scripts queue, with the game's matrices (8001AA80), vertex decoding, polygon commands, textures,
vertex colours, flash colour and one-sided faces. Render modes 1, 6 (objects in water), 10 (dark levels), 12
(reflections), 19 (Crash's warp-in cut) and 8 (Cortex's holograms) and emitter kinds 0, 3, 4 and 5 (lit gems, crystals and N. Gin's mech)
ported (section "Object render modes and emitters"), and the screen-space draw kinds 6, 11, 13 and 14 (the title
screen's logos, the warp room's gem and crystal icons, the menus' letters); draw kind 7 not yet. Sprites and text: see below.
Solid objects ported (section "Solid objects and touches"; `engine/src/gool/solids.ts` and the object parts of
`collision.ts`, checked on every level by `engine/test/touch.ts`): the solid list (8002C324), object floors, walls and
ceilings, contacts, GOOL event selectors 1-5 and misc 14. Crash stands on crates, breaks them, is stopped by them and
spins enemies.
Entity spawn queue ported (section "The entity spawn queue"; `engine/src/gool/spawnqueue.ts` and the walk in
`gamecamera.ts`, checked on every level by `engine/test/spawns.ts`): entities spawn and go as the game camera passes
the points of its paths, Crash himself from the start path's list.
The GOOL operations finished (section "GOOL operations finished"; `engine/src/gool/gte.ts`, `runtime.ts`,
`collision.ts`): vector sub-ops 1 and 3-7, misc ops 1, 2, 9, 10, 13, the free page count, the spawn reclaim, game
commands 3-5, 7, 10, 11, 20, 21, the world probes of opcode 0x43, opcode 0x48's camera messages and box stacking in
entity_spawn. Left for their own areas: sound (ops 0x41 / 0x42, the voice release in kill, command 6: since ported,
section "Sound"), the stream ops
0x4A-0x4D (levels 02 and 3C only: since ported, section "Picture streams"), misc 15 (FUN_8003670C: since ported,
section "Memory card").
Deaths and checkpoints ported (section "Deaths and checkpoints"; `engine/src/gool/runtime.ts`, `gamecamera.ts`,
`player.ts`, `worldview.ts`, checked on every level by `engine/test/death.ts`): the level start and checkpoint crates
save record 0, Crash's deaths fade the screen out, restore the record (he is back at the crate or the start, the camera
on the saved path, the entities as they were) and fade back in. g_updateMask now runs as the game's (0x0C01FFFF,
g_updateMaskNext copied at frame_end).
Turned (kind 1) solid boxes ported (section "Turned solid boxes"; `solids.ts`, `collision.ts`, `test/turned.ts`).
Zone world renderers: water (flag 8), depth cue (0x20, and 0x200000 while g[149] is 0), the 0x8000 tint, and
(2026-12-20) the waves and near fade (0x200), the pulse (0x40) and the light from two objects (0x100) ported
(section "Zone render flags"; `gamecamera.ts` renderSettings, `worldview.ts` shader, the page's "Fog and light" box).
Every camera mode on the disc ported, with the follow modes 6, 7, 9 the gates start and the paths' events (section
"Zones and the game camera", "The other camera modes"; `gamecamera.ts`, checked on every level by `test/camera.ts`).
The camera's look states (800237F8) ported 2026-12-24 (section "The look states").
The last zone renderer, the ground Crash raises while he digs (DirnD, 80045C18; levels 15 and 24), ported 2026-12-24
(section "Zone render flags", "Raised ground"; `ground.ts`, `test/ground.ts`).
Zone activation ported and the eel's electric water shows (2026-12-24; sections "Zone activation" and "Zone render
flags"): fruit left over from broken crates is gone after a death, and level 0F has its lightning.
Collision codes 29-38 send their camera messages (2026-12-20; section "World collision", "Camera trigger cells").
The warp room's portals work (2026-12-20; section "Warp room portals"): the rings show in the doorways and walking
into a portal opens its level (02 → 0x1E checked). It needed the rest of camera_setup_matrices (the camera in the GOOL
globals g[37]-g[42], g[15], the screen shake's decay; `player.ts`).
The picture streams ported (2026-12-20; section "Picture streams"; `engine/src/gool/streams.ts`, `test/streams.ts`):
the warp room's save slots show their level pictures, and its portal ring animation runs.
The memory card ported (2026-12-20; section "Memory card"; `engine/src/gool/cardmanager.ts`, `memcard.ts` CardPort):
the warp room's menu checks the card, formats it, lists, saves and loads games. Crash 2's pages keep their card in
the browser under "crash2-engine.memcard", apart from Crash 1's "nsf-engine.memcard".
The pause ported (2026-12-19; `runtime.ts` pauseCheck, section "Game loop", main_loop step "Pause"; `test/pause.ts`):
Start (Enter on the developer page) opens the pause screen in every level but the intro's cutscenes.
The warp room start is ported (zdat_level_start's spawn record choice, "Zones and the game camera"): Crash used to start
on record 0, outside the room, and fall through the floor again and again.
Level switches ported (section "Level switches"; `runtime.ts` levelRequest / leaveLevel, `player.ts` levelChange,
the page opens the level asked for; `test/levelchange.ts`): the title (3C) goes to the intro (1C) on Start, and on to
3B when the lives run out.
Sprites and text drawn (section "Sprites and text"; `engine/src/sprites.ts`, counted on every level by
`test/objects.ts`): animation kinds 2, 5 and 4: wumpa fruit, particles, Aku Aku's sparkles, the boss and logo sprites,
the title's menu, the warp room's memory card menu, the intro's "ONE YEAR LATER", the game over screen.
The HUD ported (2026-12-19; `runtime.ts` preloadCommon): level_preload_common_gool (8002EE48) spawns its four DispC
objects at every level open (section "Level switches", Opening). Triangle (I on the developer page) shows the wumpa,
crate and lives counters.
GOOL g[0], the level ID, is set as the game does (section "The level ID, g[0]"): the intro (1C) plays its cutscenes
and leaves Crash playing at home, X skips it to the warp room; the scripts' other level tests now run too (07, 09).
Sound ported (2026-12-19; section "Sound"; `engine/src/audio/gamesound.ts`, `test/sound.ts`): the sound effects of
opcodes 0x41 / 0x42 with the game's voice records, panning, fades and streamed (SDIO) samples, the zone music with its
fades, Aku Aku's tune, the pause fade, on the Crash 1 software SPU and sequencer (`audio/spu.ts`, `music.ts`).
The game page runs Crash 2 (2026-12-22; section "Game page"; `engine/play.html`, `play.ts`): it reads the player's disc
image and starts where `main` does, on level 0x3C. The title's demos play (section "Demos"; `test/demo.ts`).
The title sequence put right (2026-12-22; section "Stars, rain, snow, and the title's draw order"; `effects.ts`,
`worldview.ts` drawOrdered, `test/effects.ts`): its stars, the Universal logo's seams, the Naughty Dog logo's parts. The
same routines give the rain (0F, 1E), the snow (0E, 1D, 25) and the starry skies (02, 07, 28, 29).
The demos play as in the original, compared with it frame by frame in DuckStation (2026-12-26; section "Demos").

### Named so far (Crash 2, in the Ghidra project)

| Address | Name | Evidence |
|---|---|---|
| 80049B2C | entry | PS-X EXE `pc0`; PsyQ startup |
| 8001144C | InitHeap | called by `entry` with the heap start `0x8006F1F4`; stores heap start/end/size in `8005F2A4`/`8005F2B4`/`8005F2AC` |
| 800117BC | main | called by `entry` right after `InitHeap`; sets `DAT_8005F1A4 = 1` (CD file names), calls `main_loop(0x3C)` |
| 80011800 | main_loop(level) | `nsf_open(&g_nsfState, level)`, then the per-frame loop; reopens on a level change (`DAT_8005F3F0`; 0x3B after "dead" in game modes 0x200-0x400) |
| 80012170 | build_level_path(type, id) | type 0 NSD, 1 NSF, else -14. CD: `\S%X\S%07X.NSD` with (id>>4, id); dev PC: `%s%ss%07x.nsd` with `c:\src\crash2\target\` / `streams\` |
| 80014C68 | nsf_open(state, level) | reads the NSD, trims it to the header, makes the hash buckets pointers, runs handler slot 0 of every type, allocates up to 21 pages of 64 KB, then handler slot 1 |
| 80014B44 | nsd_find_entry(eid) | bucket `(eid >> 15) & 0xFF`, walk the table until the EID matches (no bound) |
| 80014B90 | nsd_find_entry_checked(eid) | same, returns -10 past the entry count |
| 8001F9C4 | zdat_level_start | LDAT handler slot 1 (see "Entry types": the table's records start with the name): picks the spawn record, resolves its zone, starts the camera on its path |
| 8001EE64 | gool_objects_init? | OPAT handler slot 0 (nsf_open): g_player 0, the object pool (0x60 objects of 0x23C at 8006CB14, free list 8006CB58), the player object (0x33C, 8005F388), the eight object lists (not yet set in Ghidra) |
| 8001F018 | gool_level_id_set? | OPAT handler slot 1 (nsf_open, after zdat_level_start): GOOL g[0] (8006CB70) = level header +8 (the level ID) << 8 (not yet set in Ghidra) |
| 8001EFD8 | gool_objects_free? | OPAT handler slot 4 (nsf_close): frees the pool and the player object, g_player 0 (not yet set in Ghidra) |
| 8002EE48 | level_preload_common_gool | right after nsf_open: GOOL map slots 0, 5, 0x1D, 0x22, 3, 4, 9 (not in levels 0x28, 0x29, 0x3B, 0x3C) |
| 8002EFE4 | game_globals_init? | once as main_loop starts: the lasting globals (lives 0x400 at 8006CBEC, 8006CBC0 = 99, ...), g_gameMode 0, then FUN_8002F0DC(1) (not yet set in Ghidra) |
| 8002F0DC | game_new? | (1): a new game: the progress globals, box records (80069718) and saved entity records cleared; GOOL command 11 (not yet set in Ghidra) |
| 8001521C | nsf_close | handler slot 4 (+0x18) of every entry type, frees the pages and the NSD (not yet set in Ghidra) |
| 80049254 | sprintf | |
| 80011E24 | world_render_set_default_handlers | fills the render mode struct 80062A18 (+0x14..+0x20) with 80042420 / 800426A0 / 80042548 / 80042818 |
| 80020A24 | world_render_mode_from_zone? | sets the other render modes from the zone's flags (camera property 0x185); 800214D0 is inside it (the 0x20 branch), not a function |
| 80016F44 | entry_textures_patch(entry, ?, eid) | runs texture_records_patch for each of an entry's texture records |
| 80017198 | wgeo_on_load | WGEO handler slot 2: `entry_textures_patch(entry, 1, 0x6396347F)` |
| 80018474 | texture_records_patch(record, pages) | fills in each record's VRAM bits from its page's VRAM descriptor (see "World geometry") |
| 800200A8 | camera_set_path(zone, path, progress, flags) | see "Zones and the game camera" |
| 80026CA0 | camera_update | per frame: bounds, look states, messages, then the mode's function |
| 800241A8 | camera_reset | follow mode 5, prevRot 0x1001, mode 5, clears the queue and offsets, settings item 1 |
| 80026A08 | camera_path_place | position and angles of a path at a progress |
| 8002271C / 80022314 / 80022878 | camera_mode0 / camera_mode3 / camera_mode2_auto | the camera modes |
| 80022224 | camera_select_settings(n) | 800608D8 = path item 1, 800608DC = item n |
| 80023154 | camera_rot_blend_start | rotation blend from 80060918 over 0x155 vsync ticks |
| 8002433C | camera_window_side | player before (−1), inside (0) or past (1) the distance window |
| 80023B04 | camera_window_at | the window (property 0x142) at a place |
| 80024658 | camera_chase | where the camera has to go, on its path or a linked one |
| 80024B6C / 800254D4 | camera_search_pull / camera_search_push | walk one path toward an edge |
| 80024A48 / 800253B0 | camera_search_pull_both / _push_both | both directions, keep the better |
| 800267C4 | camera_links | the open links at the path end ahead (property 0x109) |
| 80023E60 | camera_ease | how far the camera moves this frame |
| 800231B0 | camera_turn | turn toward the player, blends, smoothing, limits |
| 800224A0 | camera_sink | properties 0x252/0x254 |
| 80025D18 | camera_bounds_check | properties 0x1E2-0x1E4, posts message 0 |
| 80026334 | camera_gates | property 0x1A8 records, handlers at 80010468 |
| 8002648C | camera_gate_fire(gate, side) | the gate's type picks a handler from 80010468 (see "The other camera modes") |
| 80021A08 / 800225C0 / 80021F4C | camera_mode4 / camera_mode8 / camera_mode10 | the warp room's, the by-height, level 08's (not yet set in Ghidra) |
| 80022A5C / 80022E74 / 80022F58 | camera_follow6 / camera_follow7 / camera_follow9 | the follow modes 8005B994 picks (not yet set in Ghidra) |
| 80023084 | camera_path_events(path, progress) | property 0x198's events to the player (not yet set in Ghidra) |
| 800236DC | camera_anim_step(state, table, dir) | a 0..0x400 value eased toward 0x400 or 0 (not yet set in Ghidra) |
| 80024268 / 80026764 | camera_advance / camera_link_first | move a spot along its path; the first open link at its end (not yet set in Ghidra) |
| 8002FF54 | vec_from_angles(out, length, pitch, yaw) | a step of `length` along a view (not yet set in Ghidra) |
| 80031340 / 800312F0 | angles_toward / angle_approach | yaw/pitch toward a vector; angle step with a cap |
| 8001BFDC | gool_object_effect | timed effects (+0x108/+0x10C) and the light colours (+0x20..+0x3E) |
| 8001D63C | gool_object_physics | see "Object physics" |
| 8001D2C4 | player_steer_velocity | the pad pushes the player's velocity, camera-relative |
| 8001E3DC / 8001E544 | angle_turn_toward / angle_turn_signed | turning helpers (flags +0xA8 0x800 arrived, 8 direction) |
| 8001A4A4 / 8001A90C | gool_object_frame_model / anim_frame_items | current frame, model, player box |
| 8001E780 / 8001E8E4 | mat_from_angles / transform_local_point | Ry(z)·Rx(x)·Ry(y−z)·scale; origin + M·point |
| 8001EAD8 | vec_camera_to_world | opcode 0x2E |
| 800158E0 | pad_update | pad records at 80069920 |
| 800310EC | vec_outside_box | sets +0xA8 0x8000 when outside |
| 80029884 / 80029D0C / 8002C0F0 | object_world_collide / collide_substeps / collide_move_step | world collision, see "World collision" |
| 8002B164 / 8002A3B0 / 8003CD0C | collide_floor_step / collide_floor_scan / octree_cells_floor_average | floors |
| 80029538 / 80030E1C / 80030F58 | collide_cache_refill / box_overlaps_box / box_inside_box | leaf cache at 80067FE4 (collector 8003BF90 is asm, commented) |
| 8002DE08 / 8003C88C / 8002E280 | collide_walls_step / wall_map_build / wall_map_resolve | walls; also wall_map_cell_free 8002DF68, wall_map_add_steps 8002DFA8, wall_map_stamp_box 8002CB68 |
| 8002BC38 / 8002B57C / 8003D040 | collide_ceiling_step / collide_ceiling_scan / octree_cells_lowest_bottom | ceilings |
| 8002BF58 / 80027DEC | collide_zone_check / zone_find_neighbour_at | the object's zone (+0x18), falling out of the zones |
| 8002A554 / 8002D6E4 / 8002B57C | collide_object_floors / collide_object_walls / collide_ceiling_scan | the solid objects' floors, walls and ceilings (see "Solid objects and touches") |
| 8002E884 | collide_path_grid_slide? | not ported |
| 8002C324 / 8002CA1C / 8002CA98 | solid_register / solid_pop / gool_frame_reset? | the solid list (pointers 8006CDFC, count 8006CB6C, next free 8006CB68, entries 8006CF7C) |
| 8001A710 | object_contact(a, aBox, b, bBox) | +0x58 both ways (nearest wins), inset +0x128 → +0xA8 0x1000 |
| 80030EC0 / 80030D98 | box_touches_box / point_in_box | the solid list's box tests |
| 800309A8 / 8002A8D0 | obb_world_box / solid_box_height | a turned (kind 1) solid's world box; a solid's top or bottom over a point |
| 8002CB1C / 8002CC50 | wall_map_stamp_outline / collide_object_walls_turned | a solid's footprint outline every 8 cells; a turned solid's cuts in the wall map |
| 8003EAD4 / 8002FFFC | points_rotate_translate / box_slice | points through a matrix (MVMVA, a shift) plus a translation; a turned box cut at a height (not yet set in Ghidra) |
| 80020A24 / 8004299C / 800429D0 / 8004399C / 800439D4 / 80044980 / 800449B0 | zone_render_setup / world_water_setup / world_water_wave / world_cue_setup / world_cue_tri_emit / world_tint_setup / world_tint_tri_emit | the zone render flags and three of its world renderers (not yet set in Ghidra) |
| 80030680 / 80030498 / 80030EC0 | point_in_quad / quad_plane_height / box_overlap_region | the turned-face tests of solid_box_height; 8002CC50's first test (not yet set in Ghidra) |
| 8001E5FC | value_approach | a toward b by a step |
| 8001A23C | entity_spawn_queue_run(zone, only) | runs the spawn/kill queue (8006302C, 12-byte entries, count 8005F3B8); see "The entity spawn queue" |
| 8001A054 / 8001A014 / 8001A13C | spawn_queue_add / spawn_queue_kill_all / camera_point_queue_spawns | filling the queue from a camera path point's lists 0x13C / 0x13B |
| 800217F8 | camera_point_lists_208? | the same walk for lists 0x208 / 0x209 (FUN_80021900; not ported, not traced) |
| 8002F6C8 | level_restore_checkpoint | puts a checkpoint record back (see "Deaths and checkpoints") |
| 8002F34C / 8002F228 | checkpoint_save / attempt_reset | the checkpoint record save; the per-attempt state and fade in (not yet set in Ghidra) |
| 80016B08 / 800241A8 | fade_draw / camera_reset | frame_end's fade rectangle; the camera reset (not yet set in Ghidra) |
| 8001FFCC / 8002001C / 8001FF50 | zone_activate / zone_deactivate / zone_is_neighbour | camera_set_path's zone activation (+0x27C & 1; see "Zone activation") (not yet set in Ghidra) |
| 80014638 / 80014790 | pages_in_use_save / pages_release_unsaved | the checkpoint's page bitmap (not yet set in Ghidra) |
| 8001AA80 | gool_object_transform | an object's model matrix and scale into its data block, by draw kind (table 8005B650) |
| 8004400C / 80044178 / 8004427C / 80044334 | mat_build_zx / mat_build_yxy / mat_build_yxz / mat_build_zxy | the matrix builders (asm; see "Object models and drawing") |
| 8004408C | mat_apply_scale | (object scale × model scale) >>> 12 on the matrix columns (asm, commented in Ghidra) |
| 8001ABF8 | gool_object_render | queues a model record on g_nextFrame+0x2088 |
| 8003DB94 | object_draw_queue_flush | per record: transform (record[1]), prep and draw (record[2], [3]) |
| 8003DD14 | svtx_vertices_decode | asm: an SVTX frame's vertices (packed or bit-compressed) into the scratch cache |
| 80044830 / 8004380C | sprite_draw / sprite_pieces_draw | render mode 3's draw (table 8005B708) for animation kinds 2 and 5 (asm labels inside the draw code; see "Sprites and text") |
| 8001BD84 / 8001B83C | text_draw / text_layout | animation kind 4: sprintf the frame's string, align it, lay out and queue the glyphs (names not yet set in Ghidra) |
| 800186D8 / 8001856C | text_glyph_draw / text_box_draw | one glyph's POLY_GT4 / the box's POLY_FT4 from a rectangle in text units (not yet set in Ghidra) |
| 8003D3CC | text_matrix | the GTE matrix and translation of a text object, in screen or world space (not yet set in Ghidra) |
| 8003E360 / 8003EF24 | model_draw_frame / model_draw_between | render mode 1 (same frame / in-between frame) (asm, commented in Ghidra) |
| 8001ED60 / 8001EC2C / 8001E9EC | vec_project_screen / vec_to_camera_space / model_point_to_world | opcode 0x3A sub-ops 1, 7, 6 (names not yet set in Ghidra: it was closed on 2026-12-17) |
| 80017AF8 / 8001798C | camera_matrix_finish / camera_globals_reset | the camera matrix's last step (row 1 × −5 >> 3, row 2 negated); H 0x120 and translation 0 (not yet set in Ghidra) |
| 8003118C / 80031298 / 80018E68 | vec_distance_exact / vec_angle_xy / nearest_object_step | misc 1, misc 2 (side views), misc 13 (not yet set in Ghidra) |
| 8001F94C / 8001F8B4 / 8001456C | entity_record_clear / entity_record_add / nsf_free_page_count | misc 10 kinds 4 / 5; opcode 0x40 kind 4 (not yet set in Ghidra) |
| 80019E5C / 80019D30 / 80012E4C / 8002F0DC | zone_kill_loose_objects / kill_loose_object_step / cd_seek_level / game_progress_reset | game commands 7, 10, 11 (not yet set in Ghidra) |
| 8003DA00 / 80030CD8 | octree_probe / octree_box_contains | opcode 0x43's octree probe (asm) (not yet set in Ghidra) |
| 80028A28 / 80028C48 / 80028FE0 / 800294B4 | probe_ground_follow / probe_player_ground / probe_ground_light / probe_entity_light | opcode 0x43 sub-ops 1, 3, 6 (not yet set in Ghidra) |
| 800289C4 / 80028968 / 8002890C | object_set_light / light_from_code / object_set_shade | object light +0x22 and shade +0x118 (not yet set in Ghidra) |
| 80025FDC / 8002609C / 800260F4 | camera_message_post / camera_messages_run / camera_message_process | opcode 0x48's camera messages (not yet set in Ghidra) |
| 8003EBC4 | model_tri_emit_default | emitter kind 0: NCLIP, colours, flash (DPCT), GPU 0x30/0x34/0x36 (asm, commented in Ghidra) |
| 8003E118 / 8003F1C8 / 800437D8 / 800454A4 / 8003E940 / 80045878 | model_draw_cut / model_draw_cut_between / model_cut_level / model_tri_cut / model_cut_edge / model_cut_piece_emit | render mode 19 (and 8 with 8003E4FC): the cut at a height (asm, not yet commented in Ghidra) |
| 80040168 / 800417B0 / 800434EC | model_draw_mirror / model_draw_mirror_between / model_mirror_prep | render mode 12: each triangle mirrored at a height, then itself (asm) |
| 80043310 / 800432F4 | model_cut_prep / model_water_prep | prep of modes 8 and 19 / mode 6: record words 0x15-0x17 to scratch 292 / 300 / 304 (asm) |
| 80044558 / 80044594 | obj_transform_screen / obj_transform_screen_world | screen-space draw kinds 6 / 13 and 7, both through 80043090 (asm) |
| 80043324 / 800433A4 / 80043374 / 80044A70 / 80044BB4 / 80044E48 / 80044EC0 / 80044B00 / 80044AA8 / 80044AA0 | model_dark_prep / model_dark_amount / model_dark_prep_uncapped / world_dark_setup / world_dark_vertex / world_dark_tri / world_dark_quad / world_dark_vertex_both / world_dark_vertex_one / world_dark_vertex_none | mode 10 and world renderer 0x800004: the dark levels (asm) |
| 8003FF14 / 80040FC4 / 8003DEDC / 8003EF8C / 8003F59C / 80041218 / 8003FB24 / 80041784 / 800437BC / 800437F4 / 8003FD14 | model_draw_water / model_draw_water_between / model_water_local / model_water_local_between / model_tri_water / model_tri_water_world / model_water_piece / model_water_piece_world / model_water_level / model_water_level_world / model_vertex_world | render mode 6: objects in water (asm) |
| 8004351C / 8004075C / 80040948 | model_lit_setup / model_tri_emit_lit / model_tri_emit_lit2 | emitter kinds 4 and 5: lit per polygon, additive front faces (asm) |
| 80041B80 | model_tri_emit_onscreen | emitter kind 3: kind 0 plus a cull of polygons wholly off one screen edge (asm) |
| 800445B8 / 800446F0 / 800447DC / 80043090 | obj_transform_lit / obj_transform_lit_y / obj_transform_lit_fade / obj_matrix_screen | draw-time transforms (table 8005B690) that also turn the light vectors; 80043090 the screen-space matrix (asm) |
| 80043270 / 80042FD0 / 80043074 / 80041A78 | angle_cos_sin / gte_rot_times / gte_set_rot / isqrt | helpers of the above (asm) |
| 80043554 | model_flash_setup | kind 0 setup: IR0 = flash amount, far colour = flash colour << 4 (asm, commented in Ghidra) |
| 80018194 | mat3_apply | s16 3×3 matrix × vector >> 12; Ghidra runs its body on into 80018290 (zone_worlds_resolve, commented there, not yet its own function) |

## Sources

- Disc images (the user's own copies, in ignored folders, never committed): Crash 2 is in
  `game/Crash Bandicoot 2 - Cortex Strikes Back.bin` / `.cue`. Crash 3 goes into `game/` when its turn comes. Extract the
  game's files into `extracted/`.
- Expected executables: Crash 2 `SCUS_941.54` (checked, see below), Crash 3 `SCUS_942.44` (**unverified**).
- Community reference for the file formats: CrashEdit (github.com/cbhacks/CrashEdit, C#), which reads and writes
  NSF/NSD for all three games. Good for a first guess at a format; the executable is the authority.

## Crash 2 disc (checked 2026-12-13)

- Image: one track, `MODE2/2352`, 81979 sectors (192,814,608 bytes). Volume ID `SCUS-94154`, system ID `PLAYSTATION`.
  All sectors are Mode 2 Form 1 except 4 Form 2 sectors, so no XA audio or video streams: music and sounds live in
  the NSF files, as in Crash 1.
- `SYSTEM.CNF` (LBA 23): `BOOT = cdrom:\SCUS_941.54;1`, `TCB = 4`, `EVENT = 16`, `STACK = 801FFFF0`.
- `SCUS_941.54` (LBA 81669, 327,680 bytes): PS-X EXE, entry `pc0 = 0x80049B2C`, `t_addr = 0x80010000`,
  `t_size = 0x4F800`, `gp0 = 0` in the header (read the real `gp` from the entry code), stack `0x801FFFF0`. Region
  string "for North America". Ghidra base address = `0x8000F800`.
- Levels: 38 NSD/NSF pairs in `S0`-`S3`. IDs: S0 `02 03 06 07 08 09 0A 0C 0D 0E 0F`; S1 `10`-`13 15`-`1F`;
  S2 `20`-`29`; S3 `3B 3C`. `S0000002.NSF` is by far the biggest (14 MB, probably the warp rooms/title, **unverified**).
  No other files on the disc.
- Extracted 2026-12-13 into `extracted/` (`S0`-`S3`, `SCUS_941.54`, `SYSTEM.CNF`, 78 files, 160 MB). The Crash 1
  engine's `src/disc.ts` reads this image unchanged: all 78 files byte-identical to the extracted copies. Only its
  serial check (`checkGame`, `wantedFile`: `SCUS_949.00`) needs to change.

## Crash 2 executable `SCUS_941.54` (checked 2026-12-13)

- Startup (`entry`, 80049B2C) is the same PsyQ code as Crash 1's 8003E018: clears BSS `0x8005F2A4`-`0x8006F1F0`,
  stack top read from `DAT_8005F188` (minus 8, OR 0x80000000), heap vars at `8005CB28` (start = `0x8006F1F0`) and
  `8005CB2C` (size), saves `ra` at `8005F320`, sets **`gp = 0x8005F17C`**, calls `InitHeap` (8001144C) then `main`
  (800117BC). `main` calls 80049BD4, sets `DAT_8005F1A4 = 1`, then 80015614, 80011800(0x3C), 800157A0 (not named
  yet).
- Ghidra project: `C:\Users\INTEL\Documents\Crash2 Decompile` (`Crash2 Decompile.gpr`), program `SCUS_941.54`,
  Raw Binary, `MIPS:LE:32:default`, base `0x8000F800` (block `ram` `8000F800`-`8005F7FF`), plus an uninitialised
  `bss` block `8005F800`-`801FFFFF`; `gp = 0x8005F17C` over the whole range. Made headless with
  `tools/ghidra_scripts/SetupPsxExe.java` as a pre-script (before auto-analysis), so the analysis already used `gp`:
  `analyzeHeadless "<project dir>" "Crash2 Decompile" -import SCUS_941.54 -loader BinaryLoader -loader-baseAddr
  0x8000F800 -processor MIPS:LE:32:default -scriptPath tools/ghidra_scripts -preScript SetupPsxExe.java 8005F17C
  80049B2C`. After auto-analysis: 872 functions covering 0x40E24 bytes. `tools/ghidra_scripts/ProgramStats.java`
  prints those figures; `Decomp.java` works on this project the same way as on Crash 1's.
- GOOL jump tables (`FixGoolJumpTables.java`) are not done yet: that needs the GOOL interpreter found first.
- Globals: `g_nsfState` = 80067588 (passed to nsf_open; [1] level, [2] hash buckets 80067590, [3] entry table
  80067594, [4] NSD+0x408 80067598, [5] level header 8006759C, [6] NSD buffer 800675A0, [10] page count, [11..] pages
  stride 0x2C, [0x28F] per-chunk table init 0xFFFFFFEE). CD level file table at 80069034 + level × 12 (+0 NSD
  position, +8 NSF position & 0xFFFFFF), as in Crash 1. Spawn index (warp room) `DAT_8006CD7C`.

## Game loop (checked 2026-12-13 in Ghidra; names set in the project)

Matched against the Crash 1 notes by structure and constants; Crash 1's address in brackets where it is the same
routine. **?** = tentative.

**Start-up:** `entry` (80049B2C) -> `InitHeap` (8001144C) -> `main` (800117BC): `__main` (80049BD4),
`g_useCD` (8005F1A4) = 1, `system_init` (80015614: clears the scratchpad, GPU/CD/pad/sound init, opens the root-counter
event `0xF2000002`), `main_loop(0x3C)`, `system_shutdown` (800157A0).

**`main_loop(level)` (80011800)** [Crash 1 `game_loop` 80011FC4]:
1. Once: `game_globals_init?` (8002EFE4), `nsf_open(&g_nsfState, level)`, `level_preload_common_gool` (8002EE48).
2. Every frame:
   - Pause: Start (`g_padButtons? & 0x800`, 80069944) toggles `g_paused` (8005F180 = gp+4) and spawns the pause
     object (`gool_object_spawn(list 7 8006CB50, type 4, subtype 4)`, kept in `g_pauseObject` 8006CBA0); unpausing sends it
     event 0xC00.
     Exactly (80011838-8001199C): the toggle runs when Start is pressed or when the game is paused with no pause
     object, and never while a demo plays (8006CD14), the screen fades (8006CD18) or 8006CC98 is 0 (FUN_8002F228 sets
     it to 1; the intro's script clears it during its cutscenes). Pausing with no
     pause object spawns it (a failed spawn leaves the game running) and keeps the clock (g_curFrame+0xC in 8005F2C8,
     g_vsyncTicks in 8005F2C4) and sets 8005F18C = 1. Start while the object is there sends it event 0xC00 with one
     argument 0 and keeps g_paused at 1: the pause screen (DispC state 18, flags 0x100000, so it runs while paused)
     goes to state 19, fades g[73] from 8 to 0, puts g[4] (g_updateMaskNext) back, clears g[12] and ends; the next
     frame finds "paused, no pause object", unpauses, puts the clock back (so g_frameCount goes on from the pause) and
     sets 8005F18C = −1. State 18 clears g[4] & 0xF7FBDFFE as it opens: no world (bit 0), no objects that do not run
     while paused (0x8000000); its children (subtypes 20, 21, 23, 18) draw the level name, Resume / Options / Warp
     Room and the crystal, gem and percentage panels. frame_end (8001645C) adds to g_gameTimer only when not paused
     and g_updateMask has 0x1000; the engine used to add every frame.
     Ported as `GoolRuntime.pauseCheck` (it also sets 8005F18C, read by sound_update), run by the page before the level
     switch; the camera and the world's animated textures stand while paused. Checked by `test/pause.ts` on every
     level with Crash: 32 pause and unpause (Crash and g_gameTimer stand, the clock is put back); the intro (1C)
     refuses (8006CC98 = 0) and the warp room has no g_player in that test. In the browser (0A): the screen shows,
     Start closes it, and Warp Room asks for level 02.
     **The pause's picture** (2026-12-22): the level stays visible, small, at the top left. State 18 counts g[73]
     (8006CC94) up to 8 a step a frame with the world still drawn; frame_end's FUN_80016C58(g[73], the last frame's,
     gp+88) moves the next frame's drawing offset by −floor(100n / 8), −floor(60n / 8) pixels (of 512 x 240), makes
     its projection distance 80060884 = H − trunc(H / 24) · n (2/3 at 8), and blacks out x >= 512 − 25n, y >= 240 −
     15n and x < 9n / 8 of this frame, over everything. The background's split line also goes up 15 lines a step
     (800166A0). Then the script clears g_updateMask 1 (world) and 0x2000: without 0x2000 frame_end does not fill the
     background (80016598), so nothing clears the screen and the last small picture stays under the panels in both
     draw buffers. State 19 does it backwards. Engine: `GoolRuntime.pictureShift / nextShift / pictureCover /
     backgroundFilled`, `shrunkProjection` (player.ts), and in `worldview.ts` the offset and distance in the
     projection, the black rectangles, and copies of the last pictures (keepPicture / drawKept: a frame without a fill
     goes over the one of two frames before). Only the game camera does this. The world is now drawn by the mask the
     frame ran with (`worldDrawn`); it used the next frame's, which dropped the world from the last small picture.
     No level runs without 0x2000 in its first 900 frames; the pause and the scripts' g[4] = 0x20 do.
   - Three empty debug hooks (80011E80/88/90, `jr ra`) around the frame.
   - `demo_start?` (8002FDCC) when `g_pendingDemo?` (8005F388) is set (spawns type 4 subtype 8).
   - Level switch: `g_nextLevelId` (8005F3F0) != -1, or game mode 0x200/0x300/0x400 (prints "dead", next = 0x3B):
     broadcast event 0x2900, `nsf_close` (8001521C), `nsf_open` the new level, preload. -2 = reload the same level.
   - `nsf_update_paging(-1)` (80012BC4) [800134C8].
   - `camera_update` (80026CA0) [8002B2BC] unless paused.
   - `camera_setup_matrices` (80017BC4) [80017A14].
   - World: if `g_updateMask & 1` (80011B70) and the zone has worlds: `gte_set_rot_matrix` (8004EF28), copies each world's
     8-word record of the current zone into the scratchpad at 1F800280, `world_wave_phases_update?` (8002FB84),
     `world_render(g_worldDrawList, nextFrame, &80062A18, g_gameTimer)` (80041E5C); else `ot_clear` (8003BC5C).
     `world_render` draws from the sorted polygon list (`g_worldDrawList`, 8005F390): u16 ids, bits 13-15 world
     (8 at most), bit 11-12 tri/quad kind, bits 0-10 polygon. The game draws the world in that order (like Crash 1's
     SLST; our engine keeps the depth buffer, see CLAUDE.md).
   - Weather-like effects when `g_updateMask & 0x20000001` and the zone's flags (80062AD8) have 0x10
     (80044F54, stars / rain / snow) or 0x400000 (80045218, dots): section "Stars, rain, snow, and the title's draw
     order".
   - `gool_update_all(!paused)` (8001C29C) [8001D5EC].
   - `object_draw_queue_flush` (8003DB94): draws the per-object records queued by `gool_object_render`.
   - `frame_end` (8001645C) [80016E5C].
   - Quits when `DAT_8005F1D0` is set (nsf_close, return).

**Objects:**
- `gool_update_all` (8001C29C): `g_frameCount` (8006CB64) = curFrame clock / 0x22; `gool_frame_reset?` (8002CA98);
  `gool_scratchpad_setup` (80019F08: dt clamped to 0x66 at 1F800054, `g_gameTimer` at 1F800050, copies 0x9E words
  from `g_goolOpcodeTable` 8005C514 to 1F800060 and points 1F80005C at the copy); then, when `g_player` is set,
  `gool_lists_foreach(gool_list_foreach_tree, gool_object_update, run)`.
- `g_objectLists` (8006CB18): 8 list headers x 8 bytes {tag 2, head}, as in Crash 1. `gool_lists_foreach` (80018DD0)
  calls a function on each; `gool_list_foreach_tree` (80018CAC); `gool_tree_foreach` (80018AA8, recursive; result
  -0x19 kills the object, 80019BBC).
- **Object links moved:** next sibling `+0x48`, first child `+0x4C` (Crash 1: +0x68 / +0x6C). Status at `+0x04`
  (3 = alive) as in Crash 1. More fields seen: `+0x08` the object's own data (animation/model pointers at +0x20..+0x28),
  `+0x0C` the GOOL entry (its header item at +0x10: [1] = category 0x100..0x900), `+0x58` interacting object,
  `+0x5C` event sender, `+0x60/+0x64/+0x68` position, `+0x6C/+0x70/+0x74` rotation, `+0x78` scale,
  `+0x84/+0x88/+0x8C` velocity, `+0x94` heading, `+0xA8`/`+0xAC`/`+0x100` flag words, `+0xBC` stack pointer,
  `+0xC0` pc, `+0xC4` frame pointer, `+0xC8` trans block, `+0xCC` event handler, `+0xDC` last update frame,
  `+0xE8` current animation record (byte 0 = kind: 1 model, 2 sprite, 4 text, 5 fragments), `+0xEC` frame (x.8),
  `+0xFC` floor height, `+0x104` speed, `+0x108`/`+0x10C` effect id / start frame, `+0x120` render flags.
- `gool_object_update` (8001C718) [8001DA0C]: needs status 3; update-mask gating by category (0x100 -> 0x20, 0x200
  -> 0x100, 0x300/0x500/0x600 -> 0x80, 0x400/0x900 -> 0x400; bit 8 overall, bit 0x8000 for flagged objects); runs the
  trans block (`gool_interpret(obj, 3, 0)`), resumes the code block when the wait at stack[-1] has run out (high
  byte = frames, low 24 bits = start frame), then `gool_object_effect` (8001BFDC), `gool_object_physics` (8001D63C);
  then draw gating (bit 4 overall, 0x10/0x40/0x200/0x800 by category) -> `gool_object_render` (8001ABF8).
- `gool_object_physics` (8001D63C) [8001F30C]: stick steering through speed tables at 8005B7B0-8005B8DC (chosen by
  flags), velocity from heading x speed, gravity `-4000 x dt` (clamped at -0x2EE000), integration, collision via
  `object_world_collide?` (80029884), floor snap (`+0xFC`), riding a platform (`+0x58`), player position history.
- `gool_object_render` (8001ABF8) [8001DE78]: queues a draw record on the next frame's list (+0x2088 head, +0x2090
  free pointer) with setup/draw/finish functions from tables at 8005B6D0..8005B770, by animation kind.
  `gool_object_transform` (8001AA80): model matrix from rotation + scale, by a per-object kind table (8005B650).
- `gool_object_spawn(parent, type, subtype, argc, argv, reclaim)` (80019800) [8001C6C8]: type 0 subtype 0 uses the
  dedicated player object `g_playerObject` (8006CB10) and sets `g_player` (8005F38C); others come from the free list;
  -0x16 when none is free. `gool_object_init` (80019988).
- `gool_send_event(sender, target, event, argc, argv)` (8001CC10) [80024040]: runs the target's event handler
  (`+0xCC`, interpreter flags 8), else looks the event (>> 8) up in the GOOL entry's event table (u16: 0x8000 =
  run code at that offset, else a state index) and checks the state's flag mask; `gool_object_change_state`
  (8001C340) [8001D698]. `gool_broadcast_event` (8001D194) [80025134].
- **GOOL interpreter** `gool_interpret(obj, flags, out)` (8003A014) [800201DC]: a dispatch loop, not one big switch.
  See the section "GOOL format" for the opcodes. `tools/ghidra_scripts/FixGoolDispatch.java` adds the 0x4F jump
  references and a switch override, so the interpreter decompiles as one function (applied to the project on
  2026-12-13; opcode 0x2F points at the fetch itself, so the fetch label shows as `gool_op_2F`).
- Entity properties: `entity_property_find` (80031AE8) and `entity_property_get_int` (800321D4), see
  "Entities and property lists". Used e.g. on camera paths (property 0x29 in
  camera_setup_matrices).

**Camera:** `camera_update` (80026CA0) switches on `g_cameraMode` (800608F0): 0 (8002271C), 2 (80022878),
3 (80022314), 4 (80021A08), 8 (800225C0), 10 (80021F4C), default `camera_set_path(g_currentZone, g_cameraPath,
g_cameraProgress, 0)` (800200A8) [80025A60]; zone header byte 8005B994 = 5/6/7/9 picks other followers (80022A5C,
80022E74, 80022F58). `camera_setup_matrices` (80017BC4): `g_cameraPos` (800607F4) x.8, `g_cameraRot` (80060800),
background colour from the zone header (+0x2B4..0x2B6), zone flag 0x1000 at +0x29C = a wobbling camera. Its tail
(80017F48-80018150, ported 2026-12-20 in `Player.frame`): SetGeomOffset (8004EFE8) 0x100 + 8006CC20 across, 0x6C +
8006CC24 + (g[2] 8006CB78 >> 8) down (the screen shake), then, unless paused, the shake swings to the other side one
step smaller (n = g[2] >> 8: n > 0 → 1 − n, n < 0 → ~n, 0 clears it); g[37]-g[42] (8006CC04-8006CC18) =
g_cameraPos and g_cameraRot (the scripts' camera: CHeOC's portal rings read the yaw g[41], BoudC the camera z g[39],
PartC, WillC and others); 8006083C = g_cameraPos and 80060914 = the path's yaw (see "steer yaw"); g[15] (8006CBAC) =
80060914, 80060930 / 34 / 38 = sin12 / 0 / cos12 of it >> 4; then FUN_80018294 with the zone header.
Globals: `g_currentZone` 800608CC, `g_cameraPath` 800608D4, `g_cameraProgress` 800608E0.

**Frame and timing:** `frame_end` (8001645C) [80016E5C]: frame counter 8006CCF0, `g_gameTimer` (80060944) += 1 when
not paused and `g_updateMask & 0x1000`; screen fade (8006CD18); sky/background bands (80016A60); rotates the
frame contexts `g_prevFrame`/`g_curFrame`/`g_nextFrame` (80063450/54/58: +0x0C clock, +0x14 dt, +0x18 ordering table,
+0x2088 object draw list); clock `g_vsyncTicks` (8003BEA4, +0x22 per frame in fixed-step mode 0x200000);
dt `8006CC1C` = 0x11 in demo mode (8006CD14); `g_updateMask` (8006CB94) = `g_updateMaskNext` (8006CB80) at the
end (both 0x0C01FFFF at level start). Game mode `g_gameMode` (8006CBB4): 0x100 playing, 0x200/0x300/0x400 send the
game to level 0x3B, 0x600 demo.

**Level-level globals:** `g_levelId` (8005F3EC), `g_nextLevelId` (8005F3F0), `g_spawnIndex` (8006CD7C),
`g_entityRecords` (8006935C: u16 `level << 9 | entity`, persists) and `g_entityFlags` (8006B1C4, cleared per level;
`entity_flags_mark_level` 8001F858 sets bit 8 for this level's records), as in Crash 1.
`entry_ref_resolve(ref, flags, load)` (80014260) [80015118]: an odd value is an EID, looked up and written back.

## GOOL format (checked 2026-12-13 in Ghidra and on all 82 distinct GOOL entries, `engine/test/goolformat.ts`)

In short: **Crash 1's GOOL with the opcodes renumbered to 0x00-0x4E, the object 0x20 bytes shorter in front, and
native R3000 code embedded in the bytecode.** Reader: `engine/src/goolformat.ts`.

**Entry items** (gool_object_change_state 8001C340, gool_object_init 80019988):
- 6 items (71 entries: header, code, constants, state map, state descriptors, animations) or 3 (11 code-only
  entries: header, code, constants), as in Crash 1.
- item 0, 6 words: [0] object type (= its GOOL map slot, checked for every map slot), [1] category 0x100-0x900,
  [2] 1 (0 in code-only entries), [3] words before the stack (stack starts at obj + 0x40 + 4 x [3]), [4] event
  slots (0x50 in every entry), [5] **unknown**, 1-0xDC (it is not the item 3 size; Crash 1 has 2 everywhere).
- item 3, u16: event slots 0-0x4F, then the initial state of each subtype (`item3[item0[4] + subtype]`, 0xFF = none).
  An event slot with bit 0x8000 is a code offset run as a subroutine (84 such slots), as in Crash 1.
- item 4, 16-byte state descriptors: +0 flags (obj+0x100), +4 mask (obj+0xB0), +8 u16 index into the constants of
  the obj+0x10 entry (the spawn type) giving the code entry (resolved into obj+0x14 by gool_object_change_state), +A event / +C trans / +E code block (word
  offsets in item 1; 0x3FFF none; 0x4000 = in the code entry). Same as Crash 1.
- Object entry pointers: +0x0C the type's GOOL entry (states, animations at entry+0x24 = item 5), +0x10 the same at
  spawn (operand constants with bit 10 clear), +0x14 the current state's code entry (constants with bit 10 set).

**Object variables** start at obj+0x40 (Crash 1: +0x60) with the **same numbering as Crash 1**: var n is at
obj + 0x40 + 4n, so every Crash 1 field above v8 moved down 0x20 bytes (pos +0x60, rot +0x6C, scale +0x78, vel +0x84,
status +0xA8, mode +0xAC, state mask +0xB0, subtype +0xB4, sp/pc/fp/trans/event/pending +0xBC-+0xD0, result +0xD4,
frame entered +0xE0, anim +0xE8, anim frame +0xEC, entity +0xF0, state flags +0x100, speed +0x104, sound handle
+0x12C). Links v0-v7 at +0x40-+0x5C: self, parent, sibling, child, creator, player, collider, sender.

**Instructions**: 32-bit words, opcode in bits 24-31, handlers in `g_goolOpcodeTable` (8005C514, 0x4F entries;
gool_scratchpad_setup copies it to 1F800060 with `copy_halfwords?` 8003B940, count 0x9E halfwords). Operands are
Crash 1's 12-bit operands exactly (gool_operand_get 80039E80 / gool_operand_ref 80039D2C): constants of +0x10 /
+0x14 entry (bit 10), signed 9-bit << 8, signed 8-bit << 4, frame slot fp + 4 x s7, 0xBE0 null / 0xBF0 pair,
linked object's var, own var, 0xE1F stack. 6-bit var fields (0x1F = stack): gool_var_ref_pop 80039F74 /
gool_var_ref_push 80039F9C.

| Op | Crash 1 | Meaning (handler or helper) |
|---|---|---|
| 00-27 | 00-27 | unchanged: ADD SUB MUL DIV EQ ANDL ORL AND OR LT LE GT GE MOD XOR TST RAND MOV NOTL approach LEA SHIFT PUSH NOT code address ABS PAD (8003A510 -> 80036FAC) dt-add misc (`gool_op_misc` 80037698) trig (1D) timer-mod (1E, game timer at 1F800050) GLOAD GSTORE (globals at 8006CB70) angle approach2 u16 load/store pair-angle PUSH-addresses item5 address |
| 28 | new | push entity property B>>8 of obj+0xF0 (A passed along; `gool_op_entity_prop_push` 80037448; never used) |
| 29 | new | B := entity property A>>8 (`gool_op_entity_prop` 8003756C) |
| 2A / 4E | new | array load B[A>>8] / store (pops the value) |
| 2B / 2C | new | trig through 8003A9B8 (2C adds 0x400) |
| 2D | new | push atan2 (`atan2` 8004F078, table 8005DFCC) |
| 2E | new | copy a vector to 1F800020 and call 8001EAD8 (not looked at) |
| 2F / 30 | 80 / 81 | NOP (2F is the fetch itself; 30 an empty function) |
| 31 | 82 kind 2 | return |
| 32 / 33 / 34 | 82 kind 0 | branch: always / var != 0 / var == 0 (var bits 14-19); pc += signed bits 0-9 words, pop bits 10-13 words |
| 35 / 36 / 37 | 82 kind 1 | change state (bits 0-9, args bits 10-13): always / var != 0 / var == 0 (`gool_op_change_state` 8003900C) |
| 38 / 39 | 83 / 84 | animation frame (imm / var): frame bits 0-6, animation bits 7-15 (item 5 word), wait bits 16-21, facing bits 22-23 |
| 3A | 85 | vector ops, vectors at obj+0x60 + 12 x n (`gool_op_vector` 8003817C) |
| 3B | 86 | call (imm14 in item 1; pushes flags, pc, packed fp/sp) |
| 3C | 87 | send event to a linked object (`gool_op_send_event` 80039310) |
| 3D / 3E | 88 / 89 | accept / reject the event (`gool_op_event_result` 8003981C), with Crash 1's condition and kind bits |
| 3F / 46 | 8A / 91 | spawn child (type bits 12-19, subtype 6-11, count 0-5, argc 20-23; 46 = reclaim) (`gool_op_spawn` 80038AFC) |
| 40 | 8B | entry ops (`gool_op_entry` 80038F00) |
| 41 | 8C | play sound, handle to obj+0x12C (`gool_op_play_sound` 80038C14) |
| 42 | 8D | sound control (`gool_op_sound_control` 80038D08) |
| 43 | 8E | collision / ground follow / floor probes (`gool_op_collision` 80038700) |
| 44 | 8F | broadcast event (`gool_op_broadcast_event` 80039684) |
| 45 | 90 | send event, variant (`gool_op_send_event_ex` 800394C4 -> 8001D1E0) |
| 47 | new | call through a pointer (skips if null) |
| 48 | new | queue a request {kind 0x500-0x800, 0-3 words} at 8005BA58, 8 at most (`gool_op_queue_request?` 80038E14) |
| 49 | new | **run native code** at pc (handler 8003AAD4: `jalr s5`) |
| 4A-4D | new | an entry-backed stream: open / close / seek / draw (`gool_op_stream_*?` 80039A14..80039C08; 6/6/2/2 uses) |

So Crash 1's opcode 0x80 + n is Crash 2's 0x35 + n for n >= 3 (0x83 -> 0x38 ... 0x91 -> 0x46).

**Native code** (opcode 0x49): the words after the 0x49 instruction are R3000 machine code, entered with the
interpreter's registers live: s0 = object, s5 = pc, s6 = GOOL stack, s7 = frame, fp (s8) = scratchpad 1F800000.
A block returns with `jalr s5,ra` (0x03E0A809): back into the interpreter's fetch, GOOL goes on at the word after
the delay slot. `jr ra` with `ori s5,zero,0` in the delay slot ends the routine instead (s5 = 0 -> the return
handler 8003ABE8; 154 blocks). A block is read in order up to its first exit that none of its own branches jump past
(PartC and CHeOC have such conditional exits); other branches go to native blocks elsewhere in the same entry,
across GOOL words (checked: every native branch lands in native code). On the disc: 1418 native blocks, 25,299 words
(about 20 % of all GOOL code) in 31 of the 82 entries, among them NGinC 449 blocks, CHeOC 144, PartC 102, FflOC 93,
RivOC 88, RatOC 74, WillC 8. The native code never calls the executable (no `jal`, no other `jalr`) and uses no
GTE: about 30 integer instructions (lw/sw/lh/sh, addu/addiu/subu, ori/xori/andi/lui, slt/slti/sltiu, mult/div with
mflo/mfhi, shifts, beq/bne/bgez), memory through s0 (4731), s6 (1728), s7 (560), fp (141) and pointers read from
the object (linked objects). It looks like GOOL compiled to MIPS: to run it faithfully the engine needs a small
R3000 integer interpreter working on the object and the GOOL stack, or a per-block port.

Opcode use over the disc (GOOL words only): every opcode 0x00-0x4E occurs except 0x28 and 0x2F. Most used: 11 MOV
18,825, 34 branch-if-zero 6,365, 00 ADD 6,126, 16 PUSH 6,119, 32 branch 5,347.

## GOOL disassembler (checked 2026-12-15 on all 453 GOOL entries of the 38 levels, `engine/test/gooldis.ts`)

`engine/src/gool/disasm.ts` (with `engine/src/gool/mips.ts` for native blocks) turns a GOOL entry into a listing:
header, event and subtype maps, state descriptors, then every code word with labels for state blocks, event handlers,
call targets (`sub_`), code addresses (`code_`) and native branch targets (`n_`). `node test/gooldis.ts <extracted>`
checks every level (no branch or call outside the code, no GOOL branch into native code, every native branch lands in
native code, every native block has an exit) and with `OUT=../gool_listings` writes one listing per entry (game data:
`gool_listings/` is git-ignored). The developer page's Scripts tab shows the same listings.

**Same-named GOOL entries differ between levels**: WillC has 31 versions across the 38 levels (code, constants, states
and animations), BoxsC 9, PartC 23, PlatC 11, DispC 5, DoctC 6... The engine must always run the level's own copy.
WillC's constants 1-11 are slots for Crash's extra code entries, used by the states that run code from them:
1 Wil9C, 2 WilkC, 3 WiltC, 4 WiliC, 5 Wil2C, 6 WiloC, 7 WilnC, 8 WileC, 9 WilaC, 10 WildC, 11 WilsC. A level fills
in only the slots whose entries it has; the others hold placeholder IDs `2001I`-`2011I` (no such entry on the disc),
so those states can't be entered there.

Instruction fields checked in the handlers (beyond the opcode table above):
- 0x18 code address (8003A4A4): destination var bits 18-23 (0x1F push), target bits 0-13 (0x3FFF null), bit 14 =
  in the state's code entry (obj+0x14) instead of the type's (obj+0x0C). 0x3B call (8003AAEC): same target bits, argc
  bits 20-23.
- 0x29 (8003756C): B := entity_property_get_int(entity, A >> 8, row 0, mode 2). 0x28 (80037448): push property B >> 8
  at progress A (mode 0, interpolated).
- 0x2B / 0x2C: B := sin(A) / cos(A) (8003A9B8: quarter-wave table at 8005BCB0, full circle 0x1000).
- 0x3D / 0x3E (gool_op_event_result 8003981C): condition bits 20-21 (0 always, 1 var, 2 !var) on var bits 14-19;
  action bits 22-23: 0 branch (bits 0-9, pops 10-13) when the condition fails, 1 change state (bits 0-9, argc 10-13),
  2 return. Returns -0xE outside event handling (status flag 8).
- 0x3C / 0x44 / 0x45: link (or broadcast selector) bits 21-23, argc 18-20, condition var 12-17 (0 = always), event B.
- 0x1C misc (gool_op_misc 80037698): sub-op bits 20-23 as Crash 1 except that sub-op 0 is gone; 10 uses the jump
  table 80010878 (entity flags 0x4/0x8/0x1 as Crash 1). Game commands (sub-op 12, bits 15-19) include 9 next level,
  12/13 read/write the vsync tick counter, 14-17 set/read a linked object's entry pointers (+0x14 / +0x10), 18
  **trigger the entity list in property 0x287** (for each entity ID: if its object exists, send it event 0x300
  with argument 1; else if not done, set its flag 0x2 and send event 0x4800 to the player), 20 analog stick (pad type
  0x53/0x73), 21 recompute the object's transform. Commands 0-7, 10, 11 are calls not named yet.
- 0x3A vector (8003817C) and 0x43 collision (80038700): vectors A bits 12-14, B bits 15-17, sub-op bits 18-20 (and
  link bits 21-23 for vector sub-ops 3 and 6); as Crash 1, plus vector sub-op 3 (model vertex through 8001E8E4).
- 0x42 sound control (80038D08): voice var bits 12-17 (0 none), kind bits 20-23 (0xF all), new flag bits 18 and 19.

Still shown raw (details for later): 0x2E, 0x40 entry commands, 0x42 kinds, 0x48, misc sub-ops 14/15
and the unnamed game commands, vector sub-op 7, collision sub-op 6.

Entity properties read by GOOL (from the listings): 0x32 (into var 54, 219 reads), 0x277, 0x288, 0x298, 0x2A0,
0x28B, 0x28C, 0x118.

## GOOL runtime (checked 2026-12-15 on all 38 levels, `engine/test/gool.ts`)

`engine/src/gool/runtime.ts` runs Crash 2's objects with the game's own memory layout, and `engine/src/gool/r3000.ts`
runs the native MIPS blocks (opcode 0x49). `node test/gool.ts ../extracted` spawns the player, then every zone's
entities zone by zone, runs 30 frames per zone (`FRAMES=n` to change), and removes the zone's objects again. Result:
all 38 levels, 7,336 entity objects spawned (67 refused, as the game would: one per level is the player's entity a second time (-0xE, g_player is set); 24 in levels 15 and 24 are -0x1B from `gool_object_init`, the subtype's initial state being 0xFF), 3.8 million GOOL and
9.2 million native instructions, **0 script faults**,
and every object's stack and frame pointers stay inside its stack area after every frame.

**Memory.** The program image (file offset 0x800, 0x4F800 bytes) is copied to 0x80010000, so every table and global
the scripts reach is at its real address. The NSD level header goes in a heap block (heap from 0x80200000, above the
game's 2 MB) and its address in `8006759C`. The scratchpad 1F800000-1F8003FF is mapped (`engine/src/ram.ts`).
Handler locals (event result buffers, argument copies) go on a C stack below 0x801FF000.

**Entry references.** A reference word holds an EID (bit 0 set) until it is resolved; then it points to the entry's
8-byte NSD record {location, EID}, whose first word is the entry's address once its page is resident (bit 0 clear) or
a page reference (bit 0 set). `entry_ref_resolve` 80014260 returns the address (-10 for the null EID). The runtime
makes one record per EID and treats every entry as resident; page streaming (FUN_80013FD8) is not ported.
Opcode 0x40 kinds 2/3 are `entry_ref_resident` 800143C0 → `entry_record_resident` 8001434C (record, or 1 when a page
load is requested and no page buffer holds it: FUN_80014148 looks it up in the page table at 800675B4, 0x2C bytes
each, count 800675B0). Kind 4 (FUN_8001456C) counts free pages, kind 5 (FUN_80014918) counts the listed entries that
still need a page (0 here).

**Ported (each names its source in the code):** `gool_interpret` 8003A014 with every inline opcode, the operand
decoders (80039D2C, 80039E10, 80039E80, 80039F74, 80039F9C, `gool_operand_ref_c` 80036D0C, `gool_operand_ref_d`
80036E30), call / return / branch, `gool_frame_push` 8001C620, `gool_frame_pop` 8001C688, `gool_object_change_state`
8001C340, `gool_op_change_state` 8003900C, `gool_object_spawn` 80019800, `gool_object_init` 80019988, `entity_spawn`
80019098, `gool_object_kill` 80019BBC, `gool_object_link` 800189CC, `gool_objects_init` 8001EE64, `gool_object_update`
8001C718 (the update half), `gool_send_event` 8001CC10, broadcast / send to children with event selector 0
(`gool_event_step` 8001CEDC over `gool_list_foreach_post` 80018D28 / `gool_tree_foreach_post` 80018B50),
`gool_op_event_result` 8003981C, the animation-frame ops 80039104 / 800391D8, `gool_op_spawn` 80038AFC, the entity
property op 8003756C, `entity_property_find` 80031AE8 (mode 2) and `entity_property_get_int` 800321D4,
`entity_path_eval` 8001F054 (not the follow-by-position branch), the misc op 80037698 (sub-ops 1-9, 11, game commands
2, 8, 9, 14-18), vector op sub-ops 0 and 2, `gool_find_by_entity` 80019FA0 (lists 3 and 4), `gool_pad_test`
80036FAC, `sin12` 8003D2EC / `cos12` 8003D360, `atan2` 8004F078, `isqrt` 80041A78, `vec_distance_approx` 80030FEC,
`vec_heading_xz` 80031264, `vec_distance_xz` 80031208.

**Native blocks** run with the interpreter's registers: s0-s7 as in `gool_interpret`, fp = 0x1F800000, a0 =
1F800060 (the opcode table copy), a1 = the instruction word, a3 = 8003AAD4 (the return address `jalr s5,ra` /
`jr ra` lands on), gp = 8005F17C. The R3000 core emulates branch and load delay slots. If a block leaves s5 = 0 the
return handler runs, as at 8003AADC.

**Not ported yet (kept to their stack effects; the test counts each call):** the analog stick in pad_update 800158E0
(its demo playback: since ported, section "Demos"),
sound (ops 0x41, 0x42, the voice release in kill FUN_80032808, command 6 FUN_80033DE0: since ported, section
"Sound"), the stream ops 0x4A-0x4D
(gool_op_stream_* 80039A14 / 80039AA4 / 80039B14 / 80039C08 → FUN_80027664 / 800278F8 / 800270C4 / 80027600; only the
warp room (02) and title (3C) scripts use them: since ported, section "Picture streams"), misc 15 (FUN_8003670C: since ported, section "Memory card"), opcode 0x43 sub-ops 0, 2, 4, 5 (not on the
disc). See "GOOL operations finished" and "Deaths and checkpoints" for the rest.

**Assumptions to check against the real game:**
- The clock runs 0x22 a frame (a demo plays its recorded clock), `g_frameCount` = clock / 0x22, dt comes from the clock
  step (section "Demos"), and `g_gameTimer` 80060944 counts one per frame. The step over a level load is made up: 2000
  ticks (`LOAD_STEP`, section "Game page").
- The update mask (8006CB94) and g_updateMaskNext (8006CB80, GOOL g[4]) start at 0x0C01FFFF as zdat_level_start sets
  them for play; frame_end copies the next mask each frame (scripts change g[4], e.g. Crash's deaths clear bit 2).
- Entity property lists hold 0 at +4 on the disc, but `entity_path_eval` reads the zone entry from there. The runtime
  writes the zone's address there when a zone is loaded; the game's writer is not traced yet.
- Pads read as nothing pressed (records at 80069944 stay 0).

**Seen so far:** in level 11 Crash's object (WillC, g_playerObject) starts in state 0, goes to state 69 (code
@12DF: reads global 0, the level, to choose its intro) and waits there at the spawn record position; with no physics
and no input it doesn't move yet. Its effects spawn as children (WillC states 72-75, PartC, ShadC).

## GOOL operations finished (checked 2026-12-17 in Ghidra; run on every level by all the Node tests, 0 script faults)

**GTE** (`engine/src/gool/gte.ts`): the parts of the geometry coprocessor the scripts need. MulMatrix (8004ECB8,
>> 12 and 16-bit saturation), rotation (MVMVA), RTPS with the hardware's unsigned Newton-Raphson division (0x1FFFF on
overflow) and the screen limits −0x400..0x3FF. The camera matrix 80060774 is built from the camera angles as
camera_setup_matrices 80017BC4 does: Rz(−roll 80060808) · Rx(−pitch 80060800) · Ry(−yaw 80060804), then
FUN_80017AF8 turns row 1 × −5 >> 3 and negates row 2; translation 0 (80060144.., cleared by FUN_8001798C); H at
80060884 (SetGeomScreen 8004F008, 0x120 at a reset); offsets 0x100 + 8006CC20 and 0x6C + 8006CC24 + (8006CB78 >> 8).

**Opcode 0x3A** (gool_op_vector 8003817C), vector A = bits 12-14, B = bits 15-17:
- 1: FUN_8001ED60: A projected (RTPS of (A − g_cameraPos) >> 8) into B = ((sx − 0x100) · 0x100, (0x6C − sy) · 0x100,
  SZ3 << 8); then the three words at the operand × 0x118 / depth.
- 3 / 6: vertex *p >> 8 of the linked object's model frame (frame data +0x20, averaged with +0x24 when it differs;
  bytes after the frame's boxes at +0x18 + count(+0xC) · 0x28, three per vertex; x = (s16 +0 + b0 · 4) · 256,
  y = (s16 +2 + b2 · 4) · 256, z = (s32 +4 + b1 · 4) · 256), then sub 3: transform_local_point 8001E8E4 with the
  angles at 80010804 and the model's scale (*(data +0x28) + 0x10); sub 6: FUN_8001E9EC, the point / 16 through the
  matrix at the data block, × 16, plus the position.
- 4 / 5: transform_local_point of (second pop, first pop, *p) about A with the object's angles +0x6C and scale +0x78
  (sub 4) or +0x90 unscaled (sub 5), into B.
- 7: FUN_8001EC2C(A, B, 0): A in camera space (RotTrans), x.8, y flipped.

**Misc ops** (gool_op_misc 80037698): 1 with bit 0: the exact distance FUN_8003118C (isqrt 80041A78); 2 in side
views (draw kind 6 / 7): FUN_80031298, atan2 in the x-y plane; 9: zone_find_neighbour_at 80027DEC; 10: the jump
table at 80010878 sets / clears entity flags 4, 8, 1 (kinds 0-3, 8, 9), kind 4 also clears the entity's saved record
(FUN_8001F94C) and kind 5 adds one (FUN_8001F8B4; g_entityRecords 8006935C, u16 `level << 9 | id`, holes 1, not in
zones with flag 0x2000); 13: the nearest object of the categories in bits 15-19 that would take the event (FUN_80018E68
through gool_tree_find over list 4, then list 3 when bits 0-2 or 4 are set; event 0xF00 asks the target's handler,
which answers in the asker's +0xD8).

**Game commands** (misc 12): 3 FUN_800324A0 is empty; 4 sets an object's zone (+0x18) to 800608D0; 5 writes 0xFD56 to
8005F300 (FUN_80033DD0); 7 FUN_80019E5C: in every resident neighbour of the current zone, objects not spawned from an
entity (+0xB8 = 0, without +0xAC & 0x1000000 and +0x100 & 0x40000) get event 0x1A00 and die; 10 FUN_80012E4C seeks the
CD (nothing to do here); 11 FUN_8002F0DC(1): a new game (progress globals, 80069718 and g_entityRecords cleared);
20 the analog stick (80069920 status, 80069921 type, sticks 80069926 / 27 for types 0x53 / 0x73; a digital pad
answers 0x41); 21 the model frame and matrix at once (FUN_8001A4A4, gool_object_transform 8001AA80).

**Opcode 0x40 kind 4** (FUN_8001456C): free pages = nsf_open's page count (800675B0, 21) less the pages, in both its
tables (0x2C-byte records from 800675B4, and 37 at 80067954), that are not free (+4 ≠ 1) and referenced (+0xF ≠ 0).
The runtime writes the tables as nsf_open leaves them; entries are not paged here, so all 21 stay free.

**Reclaim:** with no free object, gool_object_spawn (with its reclaim argument) and entity_spawn kill (with the event)
the first object of lists 0-7, parents first, with +0x100 & 0x80000 (the test at 80019074) and try again.

**Opcode 0x43** (gool_op_collision 80038700). The disc uses three forms only: 4306DE26 (sub 1, 105 times), 430EDE26
(sub 3, 34) and 431A5E26 (sub 6, 31), all writing the result to v38. Sub-ops 0, 2, 4, 5 are not on the disc.
- The octree probe FUN_8003DA00 (asm): descends the zone's octree to p's leaf. Mode bit 0: a solid leaf puts p.y on its
  top, an empty one below its bottom; else p.z before the leaf's near side; bit 3 passes leaves of class 6 / 8. Callers
  repeat it in the first collision neighbour (+0x1B4 & 4) whose octree box (FUN_80030CD8) holds p until it finds a leaf.
- Sub 1, FUN_80028A28: the floor under the object (mode 9), or the highest solid object top (+0xAC & 0x20000, within
  20000 across, at most the object's height, solid_box_height 8002A8D0) when higher; into +0xD4 and vector B's y. For
  the player and its children, FUN_80028C48 first sets the parent's shade +0x118 (FUN_8002890C, table 8005BB68 by the
  leaf's bits 10-13, or the found object's own +0x118; + 0x18 without +0x100 & 0x10).
- Sub 3, FUN_80028FE0 (mode 1 or 2 by zone flag 1, + 4): the leaf or solid object under the point 25000 above the
  object; its light code ((leaf & 0x3F0) >> 4 in 0x30-0x3F, or the object's +0x138) sets the object's light +0x22
  (FUN_800289C4 / FUN_80028968: 0x1000 − byte 8005BB78[code] · 0x14, eased by 0x100 with value_approach) and its
  parent's. The probe's result is not kept.
- Sub 6, FUN_800294B4: the light from the entity's property 0xF2.
- The three result words of subs 1 and 3 come from the handler's stack, which the game never fills there (stale data
  in the game, 0 here).

**Opcode 0x48** (FUN_80025FDC): a camera message (code B, 1-3 words from A) into the camera's queue (8005BA58, count
8005B9E0, at most 8), run by camera_update through FUN_8002609C / FUN_800260F4. Messages 0x500-0x800 set the words at
8005B9E8..8005BA10 that camera_turn and camera mode 4 read (see "The other camera modes").

**Box stacking** (entity_spawn 80019098): a box whose first path point lies within 9 of the last box's, 100 higher,
gets the box below in +0x84 (and that box this one in +0x88); boxes of the stack already done add 0x19000 to the
height the stack is short of (8006CDF4), and each linked box drops by it less 0x19000; spawn argument 2 with 0x80000
opts out. 8006CDF0 / 8006CDF8 hold the last box object and entity. Before this, Crash fell through the top crate of a
two-crate stack (level 0F's start): now he lands on it (checked in the browser).

## Entities and property lists (checked 2026-12-14 in Ghidra and on all 1843 zones, `engine/test/entities.ts`)

Crash 2 entities and camera paths are **property lists** (Crash 1's fixed-layout entity records are gone).
Reader: `engine/src/entity.ts`.

**Zone items** (ZDAT): zone header (item 0) words `+0x184` = header items (always 2: item 0 and item 1),
`+0x188` = camera items, `+0x18C` = entities; the three add up to the item count in every zone. `entity_spawn`
(80019098) takes entity n from item `[0x184] + [0x188] + n`. Item 1 starts with the zone origin (3 words, world
units; then 3 words that look like the zone size). Zone header `+0x190` = neighbour count, `+0x194` neighbour zone
references, `+0x1B4` per-neighbour flags (seen in FUN_80028C48, not checked further).
Camera items come in triples (1990 camera paths = 5970 items): a path list (has 0x29 and 0x4B), a second list
(has 0x131), and a small list (0x173/0x174, sometimes 0x16E, 0x185, 0x186, 0x1B5-0x1B8).

**Property list layout** (entity_property_find 80031AE8): `+0` u32 item length, `+4` 0 on disc (in RAM the owning
zone entry: entity_path_eval reads the zone through it), `+8` 0 on disc (in RAM the next list to search when an ID
is missing), `+0xC` u32 property count, `+0x10` 8-byte headers sorted by ID (binary search): u16 ID, u16 offset
(from +0xC), u8 type, u8 element size, u16 rows.
- Type bits 0-4 = element kind: 1 u8, 2 u16, 3/4/5 32-bit, 6 three s16, 7 three s32, 0x11 s8, 0x12 s16, 0x13 s32
  (entity_property_get_int 800321D4 reads u8/u16/s8/s16 by kind, anything else as a word).
- Type 0x20: each row has an s16 key; lookups by progress (x.8) pick the row by key and interpolate between it and
  the next (all kinds above). Type 0x40: each row has its own element count. Type 0x80: last property of the list.
- Data at +0xC + offset: u16 element count (with 0x40: u16 counts[rows]), then s16 keys[rows] (with 0x20), then,
  4-byte aligned, the rows one after another. Lookup mode 2 (used for entity fields) takes row = the given index.
- `entity_property_count` (800322C0): the element count of a property's row (path length).

**Entity properties** (read by entity_spawn and entity_path_eval):
| ID | Kind | Meaning |
|---|---|---|
| 0x2C | u8 string | name, e.g. `obj_willy`, `obj_box_tnt#115_264` (every entity) |
| 0x4B | 3 x s16 | path points, zone-relative: world (x.8) = ((point << 2) + zone origin) << 8; obj+0xF8 = point count << 8 |
| 0x9F | s32 | entity ID: index into `g_entityFlags` (flag 0x1 or 0x2 set = not spawned; spawning sets 0x1); obj var 30 (+0xB8) = ID << 8 |
| 0xA4 | words | spawn arguments, passed to gool_object_init as argc/argv (3810 entities) |
| 0xA9 | s32 | object type = GOOL map slot; type 0 (or IDs 1-4) spawns into the player object |
| 0xAA | s32 | subtype (initial state from item3[0x50 + subtype]) |

Type 0x22 (boxes) are linked into stacks by entity_spawn (ported, see "GOOL operations finished"): a box whose first
path point is 100 above the previous box's (x, y, z each within 9) is linked to it. Property 0xF2 is a light code
(bits 4-9, 0x30-0x3F) for opcode 0x43 sub-op 6. Property 0x287 (143 entities, s16 array) is a list of entity IDs that misc game command 18 triggers (see
"GOOL disassembler"). Other entity properties, read by GOOL through opcodes 28/29 (not identified yet): 0x32 (249
entities), 0x118 (30), 0x277 (282), 0x288 (179), 0x28B (36), 0xF2 (58), 0x28C, 0x298,
0x2A0, 0x2A2. Camera property IDs used by the camera code (camera_set_path 800200A8 and others): 0x29, 0xC9, 0x103,
0x109, 0x119, 0x130, 0x160, 0x173, 0x176, 0x183, 0x185, 0x186, 0x198, 0x1A8, 0x1AA, 0x1B6, 0x1E2, 0x1E4, 0x1F9,
0x1FA, 0x252 (meanings not looked at yet).

**Checked on the disc:** 7403 entities, every list parses (length word, sorted IDs, last-property bit, no data
overlaps), every entity has a type that is a GOOL map slot holding a GOOL entry. Entity IDs are unique per level,
except two IDs in level 25 that appear in two zones each. In the browser, level 11's `obj_willy` lands on spawn
record 0 (x 69600, y 4612, z 180599 vs the spawn's 69600, 4612.4, 180600).

## Object physics (checked 2026-12-15 in Ghidra; ported in `engine/src/gool/physics.ts`, checked on all 38 levels by `engine/test/physics.ts`)

gool_object_update (8001C718) calls, for the player first, `pad_update` (800158E0); then, after the trans and code
blocks, `gool_object_effect` (8001BFDC) and `gool_object_physics(obj, prev, matrices)` (8001D63C), where `prev` is
the position and rotation saved before the code ran (only when `+0xAC & 0x10`). Per-second rates become per-frame
steps as `rate · dt / 1024` (toward zero), dt = `g_prevFrame` (80063450) +0x14 clamped to 0x66 (0x22 here).

**gool_object_physics**, in order:
1. The player (+0xA8 & 0x2000000, or +0x100 & 0x4000000, or within 11 frames of +0x16C unless +0x100 & 0xA08000):
   `player_steer_velocity` (8001D2C4) with table 8005B88C (also stored at 8005F1EC): the pad's direction, turned by
   vec_camera_to_world, adds to vx/vz; drag 199/256 (or table[2]); clamp ±table[1]; speed +0x104 from the distance
   moved since last frame (8005F494). Other +0x100 states: vx/vz · 0xE6/256 and all three clamped to ±[8005B8B8].
2. Others that walk with the pad (+0xAC & 0x80, `g_gameMode` 8006CBB4 = 0x100): a speed table by state (8005B7B0,
   7C4, 7D8, 7EC, 800, 814, 828, 83C, 850, 864, 878, 8C8, 8DC: [0] acceleration, [1] top speed, [2] drag, [3]
   deceleration, [4] turn rate); heading +0x94 toward the pad angle + 80060914 (the camera path's yaw); speed +0x104
   up or down; vx = sin(h)·speed·magnitude, vz = cos(h)·...
3. The player's position (8005F494) and a history of its +0xA8 flags in its data block (+0x4C..+0x68).
4. +0xA8 cleared except 0xFACA207E (0xF8CA207E when standing and not +0x100 & 8).
5. Turning: +0xAC & 1 y angle +0x70 toward the heading at rate +0x90 (`angle_turn_toward` 8001E3DC: the step shrinks
   near the goal for +0xAC & 0x20000000; flag 0x800 arrived, 8 turning down); & 0x80000 the same with the signed
   rate (8001E544); & 0x2000 x angle +0x6C toward +0x98 at +0x124.
6. `gool_object_frame_model` (8001A4A4): data block +0x20 frame item, +0x24 next one, +0x28 model, +0x2C frame
   number (anim_frame_items 8001A90C; anim +8 bit 0 = every other frame interpolated); the player's box at data
   +0x30..+0x44 = (frame +0x1C..+0x24 offset + min +0x28.. / max +0x34..) >> 8 · scale >> 4. Then
   gool_object_transform (8001AA80, drawing matrices by the table at 8005B650; not ported).
7. +0x58 (the object it touches/stands on) is cleared unless the GOOL header's first word is 5.
8. +0xAC & 0x40 moves: position += velocity · dt / 1024, or with +0xAC & 8 through **object_world_collide
   (80029884)** (ported, section "World collision"; physics sets +0x11C = 0xFF first). & 0x8000: the floor +0xFC from the
   entity path followed by position (entity_path_eval's projection branch, ported in runtime.ts; +0xA0 distance from
   the path, signed by side; +0xD4 progress; +0xA8 0x200 when off it, which puts the object back). & 0x1000 clamps
   the velocity to ±+0x98. & 0x4000 lands on +0xFC (+0xA8 |= 1, +0x110 = frame, +0x114 = landing speed).
9. +0xAC & 0x200000: a platform carries what stands on it (+0x58): moved by its own motion, turned about it by its
   rotation change (transform_local_point 8001E8E4).
10. +0xAC & 0x20 gravity: vy −= 4000 · dt, not below −0x2EE000.
11. +0xAC & 0x10 near the player (box 0x7D000 × 0xAF000 × 0x7D000, else +0xA8 |= 0x8000): solid_register 8002C324
    puts it on the solid list (every box of a model frame, else part −1); see "Solid objects and touches".

**gool_object_effect**: +0x108 kinds: 2 pulse (light +0x24 from the game timer), 3 for 0x1C3 frames, 4 for 0x3C,
5 for 0x25A (or until +0x100 & 0x20000000), 6/7 for 0x10 frames then +0xAC |= 0x80; others clear +0x24. Then the
light colour (+0x26, +0x3A, +0x3E) from the strongest of three sources (+0x22/+0x2E, +0x20/+0x28, +0x24/+0x34).

**pad_update (800158E0)**: pad records from 80069920 (count 8006991C), 0x4C bytes: +0 status (0 = connected), +1
type ('S'/'s' analog: stick angle by atan2, magnitude; not ported), +2 buttons (active low, bytes swapped into the held
word: 0x1000 up, 0x2000 right, 0x4000 down, 0x8000 left, 0x0100 select, 0x0800 start, 0x01 L2, 0x02 R2, 0x04 L1,
0x08 R1, 0x10 triangle, 0x20 circle, 0x40 cross, 0x80 square). +0x24 pressed, +0x28 held, +0x2C/+0x30/+0x34 history,
+0x38 angle, +0x3C magnitude (0x100 full), +0x40 direction (0-7, 8 none). Crash's script (WillC in 1E) tests
square for the spin and "R1 or circle" (0x28) for crouching and sliding, plus X, L1, L2 and triangle. The developer
page's keys (`worldview.ts` KEY_PAD, 2026-12-20, as the Crash 1 page): WASD / arrows the D-pad, Space or K cross,
Shift or J square, E R1 (crouch, slide), Q L1, L circle, I triangle, Enter Start, Backspace Select; keys tapped
between two game frames still count. A gamepad in the browser's "standard" mapping (an Xbox pad) gives A ✕, B ○,
X □, Y △, LB / RB L1 / R1, LT / RT L2 / R2, View Select, Menu Start, the D-pad and the left stick as the D-pad (the
game's analog reading is not ported); the right stick turns the orbit camera. The D-pad picks direction, angle and
magnitude from the table at 8005B440 (12 bytes per combination; up wins over down, left over right). The second pad
is copied to 8006CD6C and cleared. **vec_camera_to_world (8001EAD8, opcode 0x2E)**: (Rz(−80060808) ·
Ry(−80060914))ᵀ · v.

**On the disc** (`test/physics.ts`, 30 frames per zone): particles (PartC) fly and fall; boxes (BoxsC) fall to their
floors; Crash only gains falling speed (his movement is collision); about 20 kinds of enemies turn toward their
headings (turtles, seals, rats, penguins, armadillos, lab assistants...). The test checks that no object lands below
its floor, turned angles stay in range (or equal their goal, which the turn helpers return unmasked) and gravity
stops at −0x2EE000.

## World collision (checked 2026-12-16 in Ghidra; ported in `engine/src/gool/collision.ts`, checked on every level by `engine/test/collision.ts`)

Crash 1's collision (its notes, "Zone collision" and the collision runtime; Crash 1 engine `src/collision.ts`) with
Crash 2's changes. Everything below is ported unless marked.

**object_world_collide(obj, move, ctx = 80067FE4)** (80029884): data(+8)+0x48 = 0. Step height `8005F204` = 0xF424,
or 0x27AC4 in levels 0x17/0x1D/0x22/0x25 when +0x100 & 0x20000000. A move that got nowhere last frame (flag
8005F2D0, move kept at 8005F4A0..A8): if the new move is within 10 of it on every axis, x and z are zeroed. After the
move: not stuck before, x or z moved, and the position changed by < 2 on every axis → keep the move, stuck = 1; else
stuck = 0. Writes the position, then if +0xA8 & 0x400 handles the event in +0x11C: ≥ 0x40000 → a camera message
(FUN_80025FDC, 80029B94): codes 29-36 (0x4001D-0x40024) message 0, the gates, with 0x100 << (event − 0x4001D);
codes 37, 38 message 0x100, the settings item (event − 0x40024) << 8 (ported 2026-12-20, `collision.ts`, through
`rt.cameraMessage` to `GameCamera.post`; the sllv keeps the shift's low 5 bits); 0x3000/0x3100 → gool_broadcast_event(0, ev); 0x900 skipped when grounded;
0x1F00 skipped when the solid floor (ctx+0x1040) ≠ 0; 0x4200 only below water level 8006CD48 − 0x19000, sent as 0x2100
with 8006CD48; else gool_send_event(0, obj, ev, 1, [0x6400]).

**Camera trigger cells** (codes 29-38 on the disc, 2026-12-20): cells carrying them are in 24 levels' zones. Code 34
(gate bit 0x20) is the most common: thin floors at the bottom of pits (0A, 0C-0E, 10, 11, 13, 15, 17, 1B, 1E, 1F,
23, 24, 26, 27), matched by bit-0x20 gates of type 1 or 3 on the zone's paths (58 + 14 path ends): falling in, the
camera leaves the path for follow mode 7 or 6 and watches Crash drop. Codes 30 / 32 (bits 2 / 8) are tall sheets at
path forks (0A, 0C, 0F, 15, 1B, 1F, 23), matched by type-2 gates (links: which path the camera takes at that end) or
type 3. Code 29 / 31 / 35 (bits 1 / 4 / 0x40) only in 0F. Code 37 (settings item 1) in 1E and 1F, code 38 (item 2)
in 15, 17, 1B, 24. Code 33 (bit 0x10) is on no cell; what sends the bit-0x10 gates (60 type-1 path ends, 02's warp room among them)
is not traced (GOOL opcode 0x48, or the camera's own box checks, are the candidates). Checked in Node and the browser: in 1E, walking south off start record 3 (zone 18_uZ)
Crash falls onto the code-34 cells at y ≈ 4794, the message goes out and the camera switches from follow mode 5 to 7
and looks down the pit; crossing 1E's code-37 sheet (z ≈ 34700, zone 30_uZ) sends settings item 1. In 0F, R1_fZ's
code 30 sends bit 2.

**collide_substeps** (80029D0C): n = max(|dx|/0x6400, |dy|/0x25800, |dz|/0x6400) + 1 steps of
d·((i << 8)/n) >> 8 each. (Before them the pre-pass of the river, boulder
and bee levels: "The channel" below.)
**collide_move_step** (8002C0F0): floor (8002B164), walls (8002DE08), the nearest free cell (8002E280); target cell =
trunc((cand − cur)·4 / 0x2000) + 16, back to a position as (r − 16)·0x800 + cur; flag 0x100 when the target was not the
centre and came back unchanged; then the ceiling (8002BC38) and the zone check (8002BF58).

**The channel** (2026-12-24; pre-pass 80029D5C-80029F9C, collide_channel_slide? 8002E884; `channel.ts`,
`test/channel.ts`). Runs while g_updateMask has 0x4000000 and the zone flags 80062AD8 have 0x20000: the river levels
19 Hang Eight, 20 Air Crash, 21 Plant Food, the boulder levels 17 18 1B, and with 0x40000 the bee levels 15 24 (there
only for objects with +0x100 & 0x20000000; the polar bear is ridden in 1D and 22, which have no channel). It is what keeps the jet board between the river's banks: there are no
wall cells there, and without it Crash rides through them.
- Table: entry vcm?X (type 15; ? = the level ID's character in the alphabet 8005B198; name built from 8005F208),
  item 0: origin x y z (+0, +4, +8), cell size (+0xC, 512 or 600 units), +0x10, +0x14, rows (+0x18), then a word per row
  of cells along z (+0x1C). Low half = the side toward +x, high half = the side toward −x: cell number (bits 0-12) and
  the edge's direction through the row (bits 14-15: 0 x grows with z, 0x4000 x falls with z, 0x8000 straight); bit 13 =
  the row is outside the channel.
- 8002E884(position, move, flags & 0x40000, margin): if the move ends past a side, or nearer to it than the margin, its
  x and z are changed to end at the nearest allowed point of the three rows around it. Beside a row outside the
  channel: an end wall with flag 0x40000, without it the slide does nothing.
- Margin: 0x40 units; 0x200 with flag 0x40000; 0x1C2 with flag 0x200 while the player has +0x100 & 0x20000000 (on the
  board). (The 0x40 is set in the delay slot of 80029DD8, so it is the value *without* 0x40000.)
- With flag 0x80000 what was taken off the move is spent along the move's own direction and held once more.
- The test runs the game's own machine code for all this (the R3000 core with absolute jumps on) against the port:
  160,000 moves over the eight levels, no difference.
- Riding straight into a bank that slants the other way stops the board; the game's code does the same.
- The board: RivOC subtype 2 (state 10) is the one Crash picks up, subtype 3 (state 12) where the ride ends.

**Context record 80067FE4:** +0 leaf cache (0x200 × 8 bytes), +0x1000 cached, +0x1004 count, +0x1008 cache box,
+0x1020 query box, +0x1038 floor, +0x103C ceiling, +0x1040 solid floor average, +0x1044 ground average, +0x1048 object
floor, +0x104C step counter.

**Leaf cache** (collide_cache_refill 80029538): box x/z ±0x12C00, y = p.y + H/2 ± 0x25800 (or −0x10B80/+0x3A480 with
+0x100 & 0x40000000); the current zone's neighbours (header +0x190 count, +0x194 EIDs) with flag 4 (+0x1B4 + 4i)
whose box overlaps (box_overlaps_box 80030E1C: zone min < box max, box min ≤ zone max). The collector 8003BF90 (asm)
stores 2 entries per zone header, then each leaf as (child & 0x3FFE) << 2 | depth with the corner >> 4 in s16s.
Zone item 1 is Crash 1's octree (origin, size, u16 root +0x1C, depths +0x1E/+0x20/+0x22). A leaf of value 0 (child 1) is
plain ground: it is the most common leaf on the disc (6.4 million).
**Floor** (collide_floor_step 8002B164): query box ±0x9600, y..y+H (refill unless inside the cache, box_inside_box
80030F58); scan box x/z ±0x640 from 0x4B00 under the feet to the top, limit = cand.y + step (+ cur.y − cand.y if
positive). The scan (8003CD0C) takes cells whose top ≤ limit: class < 2 with code 0 or ≥ 0x30 directly, others through
the callback 8002A1B8. **The floor is the average top** (class 0 → ground average, others → solid average), so an object
can stand a little inside a cell. +0x100 & 0x40: no floors. No floor or vy > 0 → none (vy > 0 clears flags &
0xFFDBBFFE). floor = solid (status 0x40001) else ground (status 1); if obj.y (+ step with a solid floor) < floor + 1 →
y = cur.y, else y = max(cand.y, floor + 1). Landing: +0x114 = vy, vy = 0, flags |= status, +0x110 = frame.
Object floors (collide_object_floors 8002A554): see "Solid objects and touches".
**Cell codes** (callback 8002A1B8, jump table 800104AC, codes 1-38): 1 → 0x700, 2 → 0xC00, 3 → 0x2100, 4 → 0x1F00
(0x900 for +0x100 & 0x40000000 on class 0), 5 → 0x1E00, 6 → 0xD00, 7-10 → 0x1200 (flags |= 0x2000, no 0x400), 11 →
0x900, 12 → 0x2300, 13 → 0x3300, 14 → 0x3500 (flags |= 0x2000400; ice: Crash slides, state 5, in level 11),
15 → flags |= 0x4000000, 18 → 0x4200, 27 → 0x3000, 28 → 0x3100, 29-38 → 0x40000 + code. Then by class: 3 → 0x900,
5 → 0x4000, 4 and 2 (unless 80062AD8 & 0x200 and +0x100 & 0x24000000 == 0x24000000) stand on it.
**Walls** (8002DE08): off with current zone header +0x29C & 0x100000 or +0x100 & 0x10000000. A 32 × 32 map of 0x800
cells around the object (wall_map_build 8003C88C): classes 1/5 are walls between step and top; others (code 0, > 0x1A,
or invincible: effect 2-4 or +0xB0 & 2) from 0x3200 above the feet; each wall cell's outline gets the footprint disc
(8005BC18, 32 rows). wall_map_resolve (8002E280) searches the 152 pairs at 8005B520 for the nearest free cell; when
stuck: depth > 0xFF or riding (+0x58's GOOL header word 0 == 0x22) → flags |= 0x100000 and no move; else flags |=
0x8000, the step cells are cleared and re-stamped (wall_map_add_steps 8002DFA8, which keeps a stale depth register
for the cell height; kept) and it searches again with depth 0x100. Object walls (8002D6E4): see "Solid objects and
touches".
**Ceiling** (8002BC38 / 8002B57C / 8003D040, the lowest bottom of class 0/1/5 cells over x/z ±0x2580 up to
cand.y + 5H/4): flags |= 0x80 when one is found; if it is below the head and the object is not grounded, y = ceiling −
H − 1 (swimmers approach at 20000 per step with value_approach 8001E5FC and get event 0x3300), vy > 0 → 0.
**Zone check** (8002BF58): zone_find_neighbour_at(g_currentZone, cand) (80027DEC, neighbours with flag 4, last first)
→ obj+0x18. Out of every zone and below the zone's bottom: zone flags 2 (effect ≠ 2) → event 0x900; levels
0x19/0x20/0x21 without zone flag 0x800 → event 0x2100; else land on the zone's bottom.

**On the disc** (`test/collision.ts`: the player and the entities of his start zone and its neighbours, 600 frames
with the D-pad up/right/down/left and jumps): Crash lands and walks in all 30 normal levels (92 to 452 frames on the
ground, 2,800 to 9,700 units from the start), walls stop him at times (levels 0C, 17, 1B, 24). In levels 02 (warp
room, 32 spawn records), 07, 09 and 1C the start has no collision cell in its column at all (in 02, 1C even outside
the start zone's box). Since g[0] is set (2026-12-19, "The level ID, g[0]"): in 07 and 09 WillC goes to states of
its own (77/78 in WiliC, 123 in Wil9C, levels with CortC / NGinC), and in 1C it waits through the intro's cutscenes
and is then put at home; the warp room's start is the spawn record choice. Level 03 (Tiny) used to end in a script
loop (Taz3C's event 3 handler @182 picking a platform in state 1 while all were still rising); since the GOOL
operations and deaths work (update mask 0x0C01FFFF, g_nextLevelId −1) no test meets it, and on 2026-12-17 it left
test/known.ts: Tiny's 9 platforms rise (state 4), settle (state 1) and Taz3C goes on to state 2. In the browser (level 11), Crash slides on ice and clears the gap at z 173,950-172,900 when he jumps at the
edge, and falls into it otherwise (no object fills it).

## Solid objects and touches (checked 2026-12-16 in Ghidra; ported in `engine/src/gool/solids.ts` and `collision.ts`, checked on every level by `engine/test/touch.ts`)

**The solid list.** Each frame `gool_frame_reset?` (8002CA98, from gool_update_all) empties it: pointer array
8006CDFC, count 8006CB6C, next free byte 8006CB68 in the 0x1000-byte buffer 8006CF7C. More than 0x5F entries pops the
last one first (solid_pop 8002CA1C). Entry kind 0 is 8 words: [0, object, x0, y0, z0, x1, y1, z1] (a world box);
kind 1 is 0x11 words: the local box at +8, the position at +0x20 and its world box at +0x2C, built by obb_world_box
800309A8 with mat3_apply 80018194 from the data block's matrix (as shorts).

**solid_register(obj, part)** (8002C324), from gool_object_physics (8001E2E4-8001E3A4) for objects with +0xAC & 0x10
near the player (vec_outside_box 800310EC, 0x7D000 × 0xAF000 × 0x7D000):
- Model animations register every box of the frame; others part −1. Part −2 is part 0 when the animation
  (+0xE8) has kind byte 1; part −1 is the position ± scale · 200 >> 4.
- Boxes come from the SVTX frame (data +0x20): count at +0xC, 0x28-byte records from +0x18 (+0 kind, +4..+0xC offset,
  +0x10..+0x24 min / max, all × 256). The offset goes through transform_local_point 8001E8E4 unless the object is
  unrotated with scale.x 0x1000, then is scaled. Kind 0 boxes turn by quarter yaws (at a half turn only z is mirrored).
- Path flags 80062AD8 & 0x200 with the player's +0x100 & 0x20000000 widen x and z by 41000.

**object_contact(a, aBox, b, bBox)** (8001A710): the two become each other's +0x58, unless a already touches a
nearer object (vec_distance_approx 80030FEC); if b has +0x100 & 0x800 only b +0x58 = a is set. A positive inset
(+0x128) gives +0xA8 |= 0x1000.

**passesThrough(mover, solid)**: ((mover +0x100 & 0x10 or effect 5) and ((solid category 0x300 and not solid +0xB0 &
0x1012) or solid +0x100 & 0x20)) or mover +0x100 & 0x10000; never when solid +0x100 & 0x10000.

**Object floors** (collide_object_floors 8002A554, in collide_floor_step 8002B164): solids with +0xAC & 0x20000 that
the mover does not pass through, under x/z ± 0x4B00 from y to y + H; the limit is the candidate y + 0xF424 (plus the
fall). The game's `& 0x400000 != 1` test never passes. The top comes from solid_box_height 8002A8D0 (kind 0 ported;
kind 1: see "Turned solid boxes"). Platforms that carry (+0xAC & 0x200000) have their own rules. Accepted: solid +0xA8 |=
0x4000, data +0x48 = solid, result top + 1; the last box hit becomes a contact. In the floor step: object top ≥ world
floor → status 1 (0x4001 when dc − 110 > 3) | 0x200000; standing on a 0x400000 platform lifts by 0x19000. So Crash
stands on a crate at its box top + 2.

**Object walls** (collide_object_walls 8002D6E4, from collide_walls_step with the candidate and from the
wall_map_resolve retry with the current position): the region comes from the mover's box (data +0x30..+0x44) with a
game bug kept: the x max uses the box's z max. Solids: walls on, +0xAC & 0x10000, not passed through, not +0xA8 &
0x4000 (what the mover stands on), and GOOL header kind ≠ 0xE (or below it). The target cell bit is cleared, the box
less its inset is stamped (wall_map_stamp_box 8002CB68) and, when contacts are on, its footprint outline every 8 cells
(wall_map_stamp_outline 8002CB1C → 8003CBF0). Contact when the target bit is set, or (kind 0) the mover's box
overlaps. Kind 1 boxes go through 8002CC50 (see "Turned solid boxes").

**Object ceilings** (collide_ceiling_scan 8002B57C): solids with +0xAC & 0x8000000, not +0xA8 & 0x4000. The lowest
bottom below the world ceiling gives both objects +0xA8 |= 0x80; event 0x1700 (argument 0x6400) goes to the solid if
the mover's vy ≥ 0 or the solid's vy < 0; the object's bottom is the ceiling unless the mover has +0x100 & 0x200000.

**GOOL event selectors** (gool_event_step 8001CEDC): 1 box vs box (both registered with part −2, then two pops; a
sender with no box reads address 8 in the game, counted); 2 the target's position inside the sender's box; 3 / 4 as 2
/ 1 for categories 0x300 / 0x400 only; 5 category check, then the target's box against the sender's position ±
+0x90..+0x98, and from the 4th object on only every 5th is tested. The box at +8 is used even for kind 1 entries.
**Misc 14**: the link object's box (part −2) contains point p → push 1, else 0; then pop.

**On the disc** (`test/touch.ts`: each case a fresh run of the start zone and its neighbours, 150 frames of warm-up,
then Crash put above a crate, beside a crate walking into it, or beside an enemy spinning): 44 of the 58 crates
nearest the starts are landed on at their top + 2, 38 of them react (bounce state, break); 35 stop Crash; 14 of 48
enemies react to a spin. The rest are out of reach (other crates or the level in the way; in levels 1D and 22 the polar bear (BerOC) puts
Crash in its riding state, so the test cannot drop him onto the crates). In the browser (level 23) Crash lands on a crate and walks into
a crate stack and stops against it. Not checked against DuckStation yet.

## Turned solid boxes (checked 2026-12-17 in Ghidra headless; ported in `engine/src/gool/solids.ts` and `collision.ts`, checked on every level by `engine/test/turned.ts`)

Kind 1 entries of the solid list (0x11 words: the local box at +8, the position at +0x20, the world box from
obb_world_box at +0x2C) are boxes turned with the object's matrix (data +0, 3x3 shorts, which may carry the scale).
Only 6 animations on the disc have them, one box in one frame each: Pl13V / Pl23V (TazOC, Tiny's platforms in 03),
Pl1aV (PlatC, the sinking platforms of 0A, 0D, 23), Is1eV (SmasC, 0E, 11, 13) and Ra1kV (RivOC, 19, 20, 21).

**Corners** (FUN_8003EAD4(out, in, matrix, translation, 8, 4)): the 8 corners (x0 y0 z0) (x0 y1 z0) (x1 y1 z0)
(x1 y0 z0) (x0 y0 z1) (x0 y1 z1) (x1 y1 z1) (x1 y0 z1), each >> 4 into V0 (16 bits each), MVMVA (sf 1, rotation, no
translation, IR held to 16 bits), << 4, plus the position. The faces are corner lists at 8005BBB8 (5674 6237 2103 1540
1265 4730); the edge from each face corner to the next is at 8005BC98 (bytes: the 12 edges are those of faces 0-3).

**Heights** (solid_box_height 8002A8D0, kind 1): the world box must pass the same y, lo / hi and x/z tests as a kind 0
box (no inset). Then, for each face in order: its winding in x/z (((c1.z − c0.z) >> 7)·((c2.x − c0.x) >> 7) −
((c1.x − c0.x) >> 7)·((c2.z − c0.z) >> 7)) must be < 0 for a top, > 0 for a bottom; the query box's x/z centre must
lie in the face's x/z outline (FUN_80030680, all in >> 7 units around the face's average x, z: the outline's crossings
of the row sorted and taken in pairs); FUN_80030498 gives the face's height there (the first two edges spanning the
row give a point each, the height is interpolated between them in x) and the result is height · 0x80 + the face's
average y, then held to the query's y range and lo / hi (NONE when outside: no other face is tried). A top found with
a slope address (the floor test passes solid +0x9C when the solid has +0xAC & 0x200; the ceiling scan and FUN_80028A28
pass 0) also writes the face's lowest corner from the face's centre there (x, y, z; the middle of the lowest edge when
two corners share the lowest y; x = z = 0 when three do).

**Walls** (collide_object_walls_turned 8002CC50(entry, region, centre, contacts), from collide_object_walls 8002DCE4
for kind 1 solids that pass its tests): FUN_80030EC0 tests the region against the world box; the corners are cut
(box_slice FUN_8002FFFC) at the region's bottom, middle and top (each held to the world box's y range; bottom, then
middle, then top, a height equal to the one before skipped). A cut: each of the 12 edges strictly crossing the
height gives a point; each face joins two of its points or corners lying on the plane into a side (an edge lying in
the plane is taken once; a face touching the plane at one corner only ends the cut with 1 side). Cuts with 3 or more
sides go into the wall map: the cells (0x800, around the centre) of the sides' ends; with contacts off the cut must
reach the 32 × 32 map, with them on the map less 16 cells on each side (and the outline is stamped over that range).
Each side is walked row by row (Bresenham), each row keeping its leftmost and rightmost cell (held to −1..32; a side
walked mostly across records a row's cells only as it enters and leaves it), and with contacts on every 8th cell of
the walk inside the x range gets the footprint outline (wall_map_stamp_outline 8002CB1C; the last cell walked is
stamped at the end when the count did not reach it; a flat side stamps every 8 cells and its end). Then each row is
filled between its two cells (held to 0..31). Contacts are made by collide_object_walls as for kind 0 (the target
cell set).

**On the disc** (`test/turned.ts`: for every entity whose object registers a kind 1 box, at most 4 per level, the
player warped in, the entity spawned where the level puts it and Crash moved there; TazOC objects are made by Taz3C,
not entities, so they are not in it): Crash dropped on 29 objects lands on all 29 at the height the floor test found +
2, never inside the box; walking into them he is stopped by 9 (PlatC) and never gets inside; the 20 others he cannot
walk to (water or a pit before them). Level 03 runs 1500 frames with Tiny's platforms registering their boxes and no
script fault. In the browser (level 23) Crash dropped onto a sewer platform (PlatC) stands on it and sinks with it.
Not checked against DuckStation yet.

## Deaths and checkpoints (checked 2026-12-17 in Ghidra headless; ported in `engine/src/gool/runtime.ts`, checked on every level by `engine/test/death.ts`)

**Records** (8002F34C / 8002F6C8): 0x1060 bytes each from 80060958; record 0 is the checkpoint, record 1 (800619B8) the
bonus-round entry. Layout: +0 the player's position, angles (saved as 0) and scale (9 words), +0x24 the zone's EID,
+0x28 the camera path's property 0x173 (the path the restore uses), +0x2C g_cameraProgress, +0x30 the level ID, +0x34
1 for a level start, +0x38 the checkpoint's number (−1 none), +0x3C g_entityFlags (0x400 words), +0x103C 8006CC68,
+0x1040 the page bitmap (FUN_80014638: the pages in use and referenced, by index +0x14 >> 1).

**checkpoint_save (8002F34C)(obj, record, start, mode)**, skipped in zones with flag 0x2000 (header +0x29C). Mode 0:
event 0x4400 to the player; start 0 adds 0x100 to 8006CC00, start 1 clears it and 8006CC68; +0x34 = start; the
player's 9 words, then the saving object's position unless it draws side-on (+0x120 = 6 / 7), then 8006CD08 (GOOL
g[102..104]) when 8006CC84 (g[69]) > 0; the zone, path, progress and level; +0x38 = −1 when 8006CC84 < −1, the object
has no entity or the record is record 1, else its entity's property 0x288, and when that is not 0 8006CDB8 (g[146]) =
its death count << 8 and 8006CDB4 (g[145]) = the number. Mode 2 adds 8006CC68 to +0x103C and ORs into the flags those
set now but not in record 1 (flags & ~record1.flags); other modes copy 8006CC68 and every flag. Callers: entity_spawn
for the player when g_nextLevelId = −1 (8001970C: 8006CC84 = −1, record 0, start 1), camera_set_path when it spawns
the player itself (8002095C, the same), and GOOL game command 0 (record = operand byte 1, mode = its high half): the
box script's checkpoint state (BoxsC s15: g[69] = its entity ID, g[102..104] = its position, flag 8 on its entity,
then `cmd0 #0`), the bonus-round platforms (`cmd0 #1`, record 1; PartC) and Crash's returns (mode 1 / 2, WillC).

**level_restore_checkpoint (8002F6C8)(record)**, GOOL game command 1 (record = operand >> 8):
1. Unless record 1 or +0x38 < 0: the checkpoint's 4-bit death count in 80069718 (two words per level, one nibble per
   number) goes up to 15 at most; 8006CDB8 / 8006CDB4 from it (else both 0). 8006CC60 = 0.
2. gool_broadcast_event(0, 0x1300). With a current zone: spawn_queue_kill_all then entity_spawn_queue_run(zone, −1)
   (every queued entity killed), 800608D0 = −1, FUN_8002001C on each resident neighbour (a zone with +0x27C & 1 loses
   its loose objects, the player leaves it, the bits clear: see
   "Zone activation"), FUN_80014790 (pages not in the bitmap released: entries are not paged here),
   FUN_800163B4 (the frame's object draw queue).
3. g_currentZone = g_cameraPath = 0; SetGeomScreen(80060884); the camera reset FUN_800241A8 (mode 5, 80060918 =
   0x1001, message queue, gates, blend and message words, 8006CD98 = 0x100, camera_select_settings(1)).
4. g_entityFlags from the record; unless record 1, 8006CC84 > 0 clears flag 2 and sets 8 on that entity; flag 1 off
   everywhere; entity_flags_mark_level (8001F858).
5. camera_set_path(record zone, its path +0x28, progress +0x2C, flags 0x1B, 0x1A for record 1): the path walk spawns
   what is listed there.
6. The player (spawned from 8006CB48 if none): the record's 9 words, +0x18 the current zone, +0x110, +0x84/88/8C
   (velocity), +0x104 = 0, +0x94 = +0x70; a rider link +0x58 is cut both ways.
7. g_gameTimer, 8006CB78, 8005F3B4 = 0, g_updateMaskNext = 0x0C01FFFF; unless record 1: 8006CB84 += 0x100, 8006CD20 =
   +0x34 ? 0 : 8006CD20 + 0x100. FUN_8002F228(0); 8006CC68 = +0x103C.

**FUN_8002F228(fresh)** (level_preload_common_gool with 1, the restore with 0): 8006CC94, 8006CC68, 8006CC74, 8006CD68,
8006CD90, 80068FE4 = 0, 8006CCA0 = 0 outside demos (8006CD14 ≠ 2), 8006CC98 = 1; fresh also clears 8006CD9C, 8006CDA0,
8006CB84, 8006CC00, 8006CD40, 8006CD20, 8006CDB4, sets 8006CC84 = −1 and 8006CDB8 from checkpoint 0's death count;
object_world_collide(0, 0, 0) and world_wave_phases_update(1) (nothing kept here to reset); fade step 8006CD1C = 0x20 and
fade 8006CD18 = 0x120 (a fade in) unless g_gameMode (8006CBB4) is 0x600.

**The fade** (frame_end 8001645C, GOOL g[106] = 8006CD18): above 0 it goes down by the step to 0 (fading in); below
−2 it goes up by the step, and at 0 becomes −2 (unless g_updateMask has 0x400000); −2 / −1 draw full black and become
−1. FUN_80016B08(level 0..0x100) draws a full-screen rectangle, grey from the table at 8005B500 (17 bytes, interpolated
by the low 4 bits), subtracted from the picture (blend mode 2) or added (mode 1) with g_updateMask 0x800000. Ported in
the runtime's frameEnd and drawn by `worldview.ts` drawFrameEnd.

**What the fade does not cover (2026-12-26).** The ordering table starts at +24 of the frame's buffer, and the fade links
at +8212 (80016BE4), which is its last slot, 2047, the one the emitters hold the nearest things to (text: 80018944). A
slot draws what was linked last first, and frame_end comes after the objects, so whatever is in slot 2047 is drawn over
the fade. The pause's black borders (FUN_80016C58, 80016D94) go there too, after the fade, so under it. The engine drew
the fade over everything (`LAST_SLOT`, `test/credits.ts`). Objects in the world with a large offset (IntOC +400,
CHeOC +220, WinOC +400) could have near polygons in that slot too; the engine still covers those.

**The endings.** Cortex's defeat (CortC in 07) asks for level 0x29; 0x28 is the other ending. In both, WinOC state 1 is the
credits: it rises 50 units a second, and its children (state 0, 145 lines, offset v54 = 8000, so slot 2047) end above
the top; with none left it fades out, sets g_gameMode 0x300, g_spawnIndex 0, and asks for level 2 (from 0x29) or 0x3C
(from 0x28). In 0x29 WinOC state 5 fades the scene to black 390 frames into the credits (g[106], then g[4] bit 0 off: no
world), and the credits go on over black for some 3,100 frames (100 s) before the warp room opens. With the fade over
them the game looked stuck on a black screen. Nothing in WinOC reads the pad there: the credits cannot be skipped.

**Crash's deaths** (WillC, level 11): the death states play their animation, set g[106] = −0x100 (fade out) and wait
for −1, call the routine at d77, then `cmd1` with its result and go to state 69 (the warp-in). d77 picks the record:
0 when g[0] = 2; 1 (record 1, no life lost) in a bonus round (g[119] & 0x20 and g[132] ≠ 2); else a life off v65, or,
with none left, g[4] (g_updateMaskNext) = 0x20 and the routine at 0 with 2 (game over, not followed yet). State 51
(event 9, a fall) clears bit 2 of g[4] first: camera_update (main_loop, with g_updateMask & 2) stops while he falls.

**Checkpoint crates** are boxes (type 0x22) of subtype 4 (state 14), their number in property 0x288. A crate with
property 0x277 is a checkpoint only when g[146] (deaths at the last checkpoint) ≥ 0x277 and g[145] = its 0x288, or its
entity has flag 8; otherwise it becomes an ordinary box (subtype 10): the checkpoints that appear after repeated deaths.

**Main loop:** the level switch runs while g_nextLevelId (8005F3F0) ≠ −1 (see "Level switches"); after a reload
(−2) main_loop writes −1 there and restores record 0.

### Level switches (2026-12-19)

**main_loop (80011800)**, at the start of each frame (before camera_update), 80011A6C:
- **When:** g_nextLevelId (8005F3F0) ≠ −1. Or, with none asked and outside the warp room (level 2), g_gameMode
  0x200 / 0x300 / 0x400: it prints "dead" and asks for level 0x3B with g_spawnIndex 0 (seen: the lives run out in
  level 1C, then level 3B, GamOC).
- **Before closing:** gool_broadcast_event(0, 0x2900) to every object; −2 means a reload of the checkpoint's level
  (record 0 +0x30, 80060988) and sets 8005F1F4 = 1 (zdat_level_start then takes record 0's zone, path and progress);
  800675AC = 2; nsf_close (8001521C: handler slot 4 of every entry type, frees the pages); g_paused and 8005F3B8 0;
  for levels 2, 0x3B and 0x3C, g[10] (8006CB98) = g_gameMode.
- **Opening:** nsf_open (80014C68: g_nextLevelId −1, g_player 0, g_levelId (8005F3EC) the level, the NSD, the
  pages, handler slots 0 and 1: zdat_level_start, then OPAT's 8001F018 setting GOOL g[0] to the level ID << 8), level_preload_common_gool (8002EE48: four DispC objects
  in list 8006CB20, subtypes 0, 1, 5, 0x16, kept at 8006CB8C / 88 / A8 / E4, not in levels 0x28, 0x29, 0x3B, 0x3C;
  then FUN_8002F228(1)); it also clears g_pauseObject (8006CBA0, GOOL g[12]), reads the pad (FUN_800158E0) and, with
  the four objects, resolves the level header's GOOL map slots 0, 5, 0x1D, 0x22, 3, 4, 9 with load (the common types'
  entries). Ported 2026-12-19 as `GoolRuntime.preloadCommon` (the pad read is the page's): the HUD (wumpa, crates,
  lives) shows on Triangle in level 0A; the counters' changes on pickups not checked in the browser; after a reload g_nextLevelId −1 and level_restore_checkpoint (8002F6C8) of record 0.
- **What lasts:** everything in the program's own memory (its globals, the GOOL globals 8006CB70.., the box records
  80069718, the saved entity records, the checkpoint records); the level's memory (NSD, pages, objects) is new.
- **game_globals_init (8002EFE4)** runs once, as main_loop starts (before the first level): 8006CBC0 = 99, CBBC = −1,
  CBB8 = 7, CBF8 / CBFC = 0x100, CBEC = 0x400 (the starting lives), CCEC = 1, CDD0 / CDD4 = 0x80, CDE0 / CDE4 = 0xFF,
  eleven others 0, g_gameMode 0, then FUN_8002F0DC(1) (a new game, as GOOL command 11).
- **zdat_level_start** also clears g_entityFlags (8006B1C4, 0x1000 bytes) and marks the level's saved records
  (entity_flags_mark_level 8001F858) before the camera starts (a fresh memory needed neither; a switch does).
  FUN_8001798C (the camera's globals: H 0x120, matrices) is left to the game camera here.

**Ported:** `GoolRuntime` takes what the last level left (`LevelCarry`: memory 0x80010000-0x801FFFFF and the reload
flag) instead of the program image, or boots with game_globals_init; `levelRequest()` / `leaveLevel()` are main_loop's
steps; `Player.levelChange()` asks each frame; the view stops and the page opens the level asked for (from the files
given; it says so when the level is not among them) with the carried memory. Enter is Start on the developer page (the
scripts read it; main_loop's own pause is ported since: section "Game loop").

**Checked** (`test/levelchange.ts`): level 02's menu (X) reloads 02 with the memory carried, twice; the title (3C),
after its intro and Start, asks for 1C (the intro), whose X skips to the warp room (02); the intro played through
leaves Crash playing at home; every level opened again by a switch to itself has Crash back, without faults, and the
lasting globals and box records come through unchanged. In the browser: the title → 1C → 3B, the page following each
switch (before g[0] was set: Crash then fell and died in 1C until the lives ran out, which asked for 3B). Not
checked: level 3B's screen (sprites and text, not drawn: black), a reload (−2).

**Not ported:** the page release,
the camera_set_path branch that spawns the player when no list did, game over (the routine at WillC 0 with 2).

### Zone activation (2026-12-24)

Zone header +0x27C bit 0 says the zone is active. What it is for: *loose* objects, those no entity spawned (+0xB8 = 0:
the fruit and pieces of a broken crate, splashes), are cleared when their zone stops being active.
- zone_activate (8001FFCC): if the bit is clear, sets it and resets the crate stacking (8006CDF0 = 8006CDF8 = 0,
  8006CDF4 = 0x19000).
- zone_deactivate (8002001C): if the bit is set, FUN_80019E28 / 80019D30 go over the zone's loose objects (left out:
  +0xAC & 0x1000000, +0x100 & 0x40000): event 0x1A00, then killed if still in that zone, or always while 800608D0 is
  −1. A player in the zone moves to 800608D0; bits 0-1 clear. FruiC answers 0x1A00 near Crash by moving itself to the
  zone in 800608D0, so fruit beside him follows him into the next zone.
- camera_set_path (800200A8), zone changing: first, unless its flags have 0x10, 800608D0 = the new zone and
  zone_deactivate on the old zone's neighbours (neighbour flag +0x1B4 & 0x10, resident) that are not the new zone's
  (8001FF50); then, with g_currentZone set, zone_activate on the new zone's flagged neighbours, before the last
  queue run. The zone entries' page handlers do the same for the others: 8001FDDC / 8001FEEC on load while a
  neighbour, 8001FF30 on unload.
- level_restore_checkpoint: 800608D0 = −1 and zone_deactivate on every neighbour, so a death clears all of them.

Engine: `GoolRuntime.leaveZone` / `activateZones` / `deactivateZone`, called by `GameCamera.setPath`. Entries are never
paged out here, so a zone counts as loaded while it is a neighbour and the 0x10 flag makes no difference (otherwise the
splashes of a zone without it, 01_pZ in level 19, would never go). `test/leftovers.ts` breaks crates and kills Crash on
every level (`--off` shows the fruit staying). Not compared with the real game.

### The level ID, g[0] (2026-12-19)

GOOL g[0] (8006CB70) is the level ID << 8. nsf_open sets it through the OPAT entry type's handler slot 1 (8001F018:
level header +8 << 8; it returns −14 when header +4 is 0, else −0xFF), after zdat_level_start. The engine never
set it, so every script saw level 0: WillC's start (state 0) and its warp-in (state 69) test it for their level's own
behaviour, and so do others. Now set in `GoolRuntime`'s constructor (nsf_open part).

**The intro, level 1C** (IntOC, WillC, WilsC): WillC state 0 for level 28 sets g[74] = 0, spawns IntOC subtype 0
(the director; g[126] = it), and state 69 goes, while g[36] is 0, to state 132, whose code is in WilsC: no physics
(mode 0) until g[119] & 4 is clear, then Crash is put at home (WilsC c[410..412]: 26400, 3600, 113700), plays the
sleep and waking animations, waiting for event 8 (IntOC), then g[74] = 1, record 0 saved there (command 0,
checkpoint_save 8002F34C) and state 42, play. IntOC 0 clears g[4] bits 2 and 0x800000 (no camera_update; 0x800000 is the
fade's add mode) and runs its timeline on v39: zone Ia (Cortex falling, IntOC 1 / 2), Ib (the cave, the Master Crystal),
xx (one year later: text, not drawn), Ic (the space station), Id (N. Gin, the crystal), Ie / If (Cortex at the
window), then zone 01, Crash's home (Coco, IntOC 3), about 1,730 frames; Crash plays from about frame 2,200. Its
transition (sub_0A3) after 135 frames takes X or Start to state 1: fade out, then g_nextLevelId 2 (the warp room).
The jungle past his home (zones 02-13: crates, fruit, an armadillo) ends at a WarpC (obj_warp_out), not walked yet.

**Checked:** `test/levelchange.ts` (Start on the title, X in the intro → level 02; the intro played to its end: Crash
in state 1 at home); `test/death.ts` waits out state 132 in 1C, then Crash dies and comes back at home. In the
browser: Cortex falling, the cave, the space station, N. Gin and the crystal, Cortex at the window, Crash asleep with
Coco, then Crash standing, playable. Test counts moved with g[0]: spawns 32,896 / kills 30,621 (were 31,513 / 29,246),
mode 10 draws 3,561 (were 4,115). `test/gool.ts` and `test/physics.ts` now spare Crash's own objects when they clear a
zone: in the warp room a killed DoctC left Crash's creator (obj+0x50, which DoctC sets to itself) pointing at a WillC
subtype 5 that took its place, and event 0xF arg 4 (WillC's handler @D2A forwards it to the creator) went back and
forth for ever. Not checked: the real game in DuckStation, the black frames between scenes (fades, or text not drawn),
the intro's end (WarpC).

## The entity spawn queue (checked 2026-12-16 in Ghidra; ported in `engine/src/gool/spawnqueue.ts` and `gamecamera.ts`, checked on every level by `engine/test/spawns.ts`)

**Entities come and go with the camera, not with zones.** Each camera path (item 0) has two keyed lists per point:
0x13C, the entities to spawn when the camera reaches that point going toward the path's end, and 0x13B, the ones to
kill when it leaves that point going toward the end (kind 0x13, 4-byte elements). An element is a key: byte 0 = which
of the current zone's neighbours (header +0x194, the first 8 only), bytes 1-2 = the entity ID (g_entityFlags index),
byte 3 = the entity's index in that zone.

**camera_set_path (800200A8)**, when anything changes and the new zone has worlds (header +0 ≠ 0): from the old point
(800608E8) to the new one it calls camera_point_queue_spawns (8001A13C) for each point passed. A new path, or a jump
farther than the way from either end of the path, first marks every queued entity for killing (spawn_queue_kill_all
8001A014) and walks again from the nearer end, so the entities still listed are marked to spawn again and stay. Then
entity_spawn_queue_run(…, 0x13B) runs the kills, and after the camera has moved, entity_spawn_queue_run(g_currentZone,
−1) runs everything.
- **camera_point_queue_spawns(path, progress, dir)**: going toward the end (dir 2), the previous point's 0x13B list is
  queued as kills and this point's 0x13C list as spawns; going back (dir 1), the next point's 0x13C list as kills and
  this point's 0x13B list as spawns. Lookups are entity_property_find mode 1 (exact key).
- **spawn_queue_add (8001A054)**, last key first: an entry for the same entity (key & 0xFFFF00) takes the new key and
  request; otherwise an entry [key, 0, request] goes on the end. Queue 8006302C, 12-byte entries, count 8005F3B8.
- **entity_spawn_queue_run (8001A23C)**, last entry first: sets 8006CDF0 = 0, 8006CDF8 = 0, 8006CDF4 = 0x19000. A kill
  (0x13B) of an entity that is out (flags & 1) kills its object (found by gool_find_by_entity 80019FA0 when the entry
  has none) with event 0x1A00, unless +0xAC & 0x1000000 or +0x100 & 0x40000; the entry goes. A spawn (0x13C) of an
  entity not out: entity_spawn on neighbour (byte 0) entity (byte 3); a failure removes the entry. Otherwise the entry
  stays as done (request 0) with its object (or the one gool_find_by_entity finds).
- The same walk handles lists 0x208 / 0x209 (camera_point_lists_208? 800217F8 → FUN_80021900): not ported.

**Quirks the port keeps:** gool_find_by_entity searches lists 3 and 4 only, so when a spawn list names Crash's entity
again its entry has no object. Some scripts let go of their entity (FflOC fireflies in level 27, DraFC in 0C clear
+0xB8): the entry keeps the object it had, or finds none when queued again, and the entity stays out.

**On the disc** (`test/spawns.ts`: the game camera started on spawn record 0 and the player from its path's lists,
then a stand-in walked through every entity of each level as test/camera.ts does, the objects run every frame with
Crash held at the stand-in): every level's start list spawns its player object. 218,483 frames, 29,247 spawns, 27,864
kills, the queue never longer than 46, no script faults. In the browser (level 23) Crash runs from the start zone into
the next one: the two entities behind him go, those ahead come. The Node tests other than spawns.ts still spawn the
start zone and its neighbours once.

## Zones and the game camera (checked 2026-12-15 in Ghidra; ported in `engine/src/gamecamera.ts`, run on all 38 levels by `engine/test/camera.ts`)

**Zone header (ZDAT item 0)**: +0 world count, 0x30-byte world records from +4 (+0 WGEO EID; the sky dome first
when the zone has one); +0x184 header items (2), +0x188 camera items, +0x18C entities; +0x190 neighbour count,
+0x194 neighbour zone EIDs (camera links name them by index), +0x1B4 neighbour flags; +0x29C zone flags (0x1000
special view); +0x2B4..+0x2B6 the far colour (GTE RFC/GFC/BFC, camera_setup_matrices 80017BC4). Item 1 +0: origin
x, y, z in world units. main_loop draws only the current zone's worlds (its records go to scratch 1F800280).

**Camera paths** are three property lists, camera items 3k, 3k+1, 3k+2 (0x173 = k, 0x174 = 0/1/2 in each).
- Item 0: 0x29 mode, 0x4B points (row 0, one 3×s16 element per point, zone-relative, not shifted: position x.8 =
  (origin + point) · 256), 0xC9 ease speed, 0x103 SLST, 0x109 links (keyed: key 0 = links at the start, last key =
  at the end; 4 bytes each: [0] 1 = enter the other path at its start (else its end), [1] path index, [2] neighbour
  index), 0x130 projection H (interpolated, default 0x120), 0x176 link masks (start/end, default 0xFFFF), 0x1A8
  gates, 0x1AA pitch offset toward the player.
- Item 1: 0x4B two angle triples per point (point i: element 2i = pitch, yaw, roll; 2i+1 a second triple, 80060924),
  0x119 limits [yaw max, yaw min, pitch max, pitch min] around the path angles, 0x142 distance window
  [near, far, near2, far2], 0x16E pitch offset, 0x183 weights toward the path angles, 0x1E2-0x1E4 bounds,
  0x1F9 split line, 0x1FA background [kind, colour, colour 2], 0x252/0x254 camera_sink.
- Item 2 (or 1, by camera_select_settings): 0x160 mode 2 speed, 0x183, 0x142, 0x16E.
- Modes on the disc (paths): 0 = 1333, 3 = 454, 2 = 150, 8 = 27, 4 = 24, 10 = 2.

**Property lookups** (entity_property_find 80031AE8, ported as `propertyFind` in `entity.ts`): mode 2 takes row
`at` by index; modes 0/1/3 take keyed rows at key = progress >> 8 (the last row whose key ≤ it; none before the first
key; mode 1 exact). Mode 3 interpolates toward the next row: f = (progress − key·256)·256 / ((next − key)·256),
v = a + ((((b − a)·f) >> 7) + 1 >> 1). Elements start at `elem` of the row.

**camera_set_path (800200A8)**: clamps the progress to the path, records the old angles (80060918), and on a change
sets the zone, path, progress, point count and mode; a new mode starts camera_rot_blend_start; then
camera_select_settings, camera_path_place, 80060888 = 0x1AA, link masks from 0x176 on a path change. The camera's
position and angles become the path's (camera_path_place), H = 0x130. It walks the path's spawn and kill lists (see
"The entity spawn queue"). (It also steps the SLST draw lists, see "World draw lists",
and spawns the player from 8006CB48 when no list did, not ported: every level's start list has him.)

**zdat_level_start (8001F9C4)** picks the spawn record g_spawnIndex (8006CD7C) and starts the camera on its zone and
path (record +4) with camera_set_path(zone, path, progress, 0); the player is then placed at the record's x, y, z by
entity_spawn (or by camera_set_path's own spawn, 80020898). Ported as `GoolRuntime.levelStart()`, which `Player`
calls at each start:
- **The warp room (level 2)**: record 4 while g[90] (8006CCD8) has bit 1. Otherwise the level Crash came from: g[89]
  (8006CCD4), or g[20] (8006CBC0) when that is 99, shifted down 8 unless it is still 99 (8001FAA8 branches to 8001FAB4
  with a `nop` in its delay slot, past the `sra`; corrected 2026-12-22, the shift was applied to 99 too, which made a
  new game level 0 → record 4, the save pad and its menu). 99 is not in the table: record 3. The jump table at 800102EC maps a few levels to others first: 3 → 0xD
  (g[27] 8006CBDC bit 8 set or g[10] 8006CB98 = 0x300) else 0x21; 6 → 0x11 (bit 0x40 / 0x300) else 0x1E; 7 → 0x10;
  8 → 0x21 (bit 0x100 / 0x300) else 0x11; 9 → 0x10 (bit 0x200 / 0x300) else 0xD; 0x25 → 0x17; 0x27 → 0xD. The
  record is 1 + the level's position in the table at 8005B914 (25 14 30 0 24 31 29 32 17 35 27 34 10 33 23 22 19 21
  13 36 15 12 18 16 38 26 45 43 44 47 46, ended by −1); a level not in it gives record 3.
- **Elsewhere** g_spawnIndex stays as the scripts set it (g[131]) before a level switch.
- An index at or past the record count (header word 0) becomes 0.
- With 8005F1F4 = 1 (then cleared), the record takes checkpoint record 0's zone and path (8006097C / 80060980) and
  the camera starts at its progress (80060984).

**A new game** (g[89] = g[20] = 99: after the intro, played or skipped, or level 02 opened directly) gives record 3,
(1385, 0, −800). When Crash's warp-in ends CHeOC (subtype 3, sub @16F) finds g[70] bit 2 clear and goes to state 7, the
first hologram; Crash is held in WillC state 66 for about 1000 frames, then free (state 1). Checked in Node
(`engine/test/levelchange.ts`) and in the browser. The title's LOAD GAME sets g[90] bit 1 → record 4: zone 0__2Z,
path 1, (745, 0, −2062), the save pad, whose menu opens. Record 0 (0, 1100, −5200) is outside zone 0__2Z's box (z −4800..4800), so starting there
had no floor. On the pad the hologram (CHeOC state 5, once Crash has stood still on it for v38 = 0x1200 or 0x3900, by v70) opens
the memory card menu (CardC sub 1) and Crash waits in state 32 for event 21; closing the menu sends CHeOC to state 6,
which frees Crash (state 1). Section "Memory card" has the menu's paths. A level opened onto the pad (a loaded
game) opens the menu again by the same script.

### Warp room portals (2026-12-20; CHeOC in level 02; checked in Node and in the browser)

**The room manager** is CHeOC subtype 3 (state 0, then 1), at the room's centre (0, 1200, 0); v67 is its spawn
argument (0 on the floor checked), v84 its table (c[246..] there). Each frame its state 1 or 2 calls:
- **@059:** v64 = atan2(−player.x, −player.z) & 0xFFF, Crash's angle around the centre; v66 = the portal sector:
  2 for angles 455-911, 3 for 1137-1593, 4 for 1820-2276, 5 for 2503-2959, 6 for 3185-3641, 1 near 0 (below 228 or
  from 3868: the save pad's side), else 0; v65 = the distance self → player (xz).
- **@118** with v38 = v66: portal i = v66 − 2 (0-4); its pair in v84 is (level << 8, distance). It gives −1 while
  v65 < the distance (and on v67 = 5 while the level is locked: g[150] & c[411 + i] == 0 with g[21] bit 0 clear),
  else the level. A level → **state 3**.
- **State 3, the warp-out** (level numbers in decimal here, as the script compares them): on v67 = 5 g[131] = 1 for
  levels 14, 32, 22; game command 10 (80012E4C) with the level;
  the player gets event 78 with g[41] + 8 (Crash goes to state 67); entry command 1 loads two texture pages picked by
  the level (Ju1bT / Ju2bT for 30 and 31, Sn1eT / Sn4eT for 14, 17, 19, ...); after 36 frames g[4] |= 0x800000,
  g[106] = −1, and once g[106] stays −1: g[20] = the level and game command 9, g_nextLevelId = the level.
- Floor v67 = 0's table: portal 0 (sector 2) level 0x18 at 1177600 (4600 units), 1 → 0x1F at 1177600, 2 → 0x19 at
  1203200, 3 → 0x0E at 1177600, 4 (sector 6, the Turtle Woods door) → 0x1E at 870400 (3400 units).
- Other states: 5 / 6 the save pad's menu (section "Memory card"), 7 Cortex's hologram (from state 1 when @16F, which
  counts the bits of g[46], g[47], g[141], g[142], says so: the first visit; it ran in the browser, Crash in state 66
  until it ends, then the manager goes to state 2).

**The rings** (CHeOC state 17, at (0, 1200, 0), with children of subtype 7 in states 19 / 20): each frame it looks the
camera yaw g[41] up in c[390..] (three words each: below the first word, the next two are the portals to light, −256
none): below 128 none; 753 (none, 0); 1382 (1, 0); 2045 (2, 1); 2727 (3, 2); 3657 (4, 3); 4096 (none, 4). On v67 = 5
a locked level's portal is dropped (as in @118). A lit portal's pair in this object's own v84 (angle, distance: 722 /
174080, 1302 / 204800, 2048 / 51200, 2730 / 256000, 3413 / 102400) goes into v64 / v66 (and v65 / v69 for the
second); the children copy v64 from their creator and draw the wdr0D ring frames (anim +0x3D8) while it is not 0.
Until 2026-12-20 the engine left g[37]-g[42] at 0 (camera_setup_matrices' tail was not ported), so g[41] stayed 0
and no ring ever showed.

**The disc and the draw order (2026-12-22).** Behind the rings each lit portal has a disc: CHeOC state 22, model Wg1lV,
8 untextured solid triangles, white in the middle and nearly black at the rim, at the far end of the tunnel (9520 from
the centre). The five ring sprites (state 20, texture page Car1T, blend mode 1 = added to the picture) stand between
3600 and 9150 from the centre, fading toward black as they come nearer, and a see-through tunnel (state 24, Wp1lV) at
4150. The game sorts them all by ordering-table slot, so the rings are added over the disc. The engine drew one object
after the other, each with its solid and see-through texels: the rings came first, wrote no depth, and the disc covered
them. Now (`worldview.ts` render) the solid texels of the world and of all objects are drawn first, then the world's
see-through texels, then the objects' from the farthest slot to the nearest. Still simpler than the game: the world's
see-through polygons are not sorted among the objects'.

**Collision at the doors:** walkable floor (class 1, 0..112) runs out along each portal's angle past 4350 units;
the door frames on either side are solid ground cells (value 0, from 112 up to 2025). Crash pressed against the left
pillar (at angle 3636) is held there by those cells, as in the game.

**Checked:**
- Node: from the Turtle Woods door (angle 3413, 2600 out), the pad's up takes Crash past 3400 units in 20 frames; the
  manager goes to state 3, Crash to state 67, and 60 frames later g_nextLevelId = 0x1E. No faults.
- Browser: the swirl and the ring show in the doorways (Turtle Woods, from the save pad). With levels 02 and 1E given,
  Crash (put in front of the door before the save menu opened, a test shortcut) watched Cortex's hologram, then
  walked into the portal, and the page opened level 1E with Crash warping in.

**Not checked:** the other floors (v67 1-5) and their locks; which door each of 0x18, 0x1F, 0x19, 0x0E is (only
Turtle Woods = 0x1E was seen); command 10 (80012E4C); the real game in DuckStation.

**camera_update (80026CA0)**, with a player and `g_updateMask & 2`; target = player + 0x60:
camera_bounds_check, the look states (800237F8, below), the message queue (8002609C: 0 gates,
0x100 settings item, 0x200/0x300 gate mask 8005B9E4, 0x400 8005B99B, 0x500-0x800 not ported), then the mode:
- **0 / 3** (camera_mode0 / camera_mode3): camera_window_side measures the player along the view (mode 0:
  across, x·sin − z·cos of −yaw; mode 3: x·cos + z·sin; mode 8: height). Before the window: camera_chase pushes the
  camera back to its near edge; past it: pulls forward to the far edge. camera_chase searches the path (both
  directions), then each open link at the end it runs into (camera_links); camera_ease moves part of the way: the
  distance along the paths · 0xC9 >> 8, under 9 arrives, else a step of ((min(x, 0x7D000)·300 / 0x7D000 + 100) ·
  0x10000) / speed. Mode 3 also runs camera_sink; level 3 takes 5/8 of the player's x and yaw 0.
- **2** (camera_mode2_auto): moves by 0x160 (default 0x100, negative = backward) a frame, takes the first link at an
  end, continues there if that path is mode 2 too.
- 4, 8, 10 (80021A08, 800225C0, 80021F4C) and the follow modes 6/7/9 (gate types 3/1/5): see "The other camera
  modes" below.

**camera_turn (800231B0)**: angles_toward the player (yaw = atan2(−x, −z); pitch only within 90° of the path's
yaw), + 0x1AA on the pitch; turned toward the path's angles by 0x183 (halfway without it); + 0x16E on the pitch;
the mode-change blend; angle_approach(prev, new, 0x80, 0x2D) unless just reset (0x1001), 8005B99B or mode 2; clamped
by 0x119 around the path's angles (in levels 2 and 5 the yaw range is 0: the yaw is held to the path's).

**Background (frame_end 8001645C)**: 0x1FA of item 1; kind 1 one colour (r, g, b = bytes 0, 1, 2), kind 2 split at
line (H·sin(pitch)·0xAA >> 20) − (0x1F9 − 0x6C): the first colour above, the second below; none: black. Kind 1 is in
every level, kind 2 in 0E, 15, 17, 18, 1E, 1F, 24.

**View mapping**: as Crash 1, angles · π / 2048 for pitch, yaw, roll; focal length H / 192.

### The other camera modes (checked 2026-12-18 in Ghidra headless; ported in `gamecamera.ts`, run on every level by `test/camera.ts`)

**Where they are on the disc** (camera paths, property 0x29): mode 4 only in level 02 (the warp room, 24 paths), mode
10 only in level 08 (2 paths), mode 8 in 0E, 10, 11, 13, 1B and 26 (27 paths). Gates (property 0x1A8) of type 1 are
in most levels (3 to 8 each), type 3 in 0A-0F, 10, 11, 13, 16, 19, 1B, 1E, 20, 23, 24, 26, 27, type 5 in the boss
levels 03, 06, 08, 09.

**camera_update (80026CA0), the parts not described above.**
- First, when the zone flags 80062AD8 (FUN_80020A24's, from where the camera was last frame) have **0x400** and the
  pad's held word (80069948) has any of 0xE0, it posts message 0 with 0x8000 and broadcasts event 0x4300. The flag is
  on in the boss levels 03, 06, 08, 09 and in level 1C. After the messages it sets **g_gameMode** (8006CBB4) = 0x100,
  or 0 while flag 0x400 is on, every frame it runs.
- The target is the player's obj+0x60, or the vector at 8006CD70 while g_updateMask has 0x20000.
- **Follow mode** (byte 8005B994, 5 after camera_reset 800241A8): 6 runs FUN_80022A5C, 7 FUN_80022E74, 9 FUN_80022F58;
  while the byte is not 5 afterwards camera_update returns. When it became 5, the path's mode runs too, with a "just
  moved" argument of 1 (0 after mode 6): modes 0, 3, 8 then ease all the way (camera_ease's last argument 0x100
  instead of −1), modes 4 and 10 forget their last yaw (8005B9AC = 0x1001).
- Mode 8 (800225C0) is mode 0's code; FUN_800242F8 makes it measure the player by height.

**camera_ease (80023E60)**: its last argument, when 0 or more, replaces the speed rule: the step is distance × arg >> 8.

**The look states (FUN_800237F8, every frame between camera_bounds_check and the messages; ported 2026-12-24,
`gamecamera.ts` lookStates, `test/looks.ts`).** Property 0x142 has two distance windows, [near, far] and [near2, far2],
and 0x16E two pitches; two states blend between them by the way Crash goes.
- State 0 (8005BA28): right = 0, left = 1; for modes 3, 4, 10 (the window). State 1 (8005BA40): away from the camera
  = 0, toward it = 1; for mode 0's window and for 0x16E in every mode. Each is 6 words: the state in force, the wanted
  one, a counter, and at +0xC the animation words of camera_anim_step (800236DC): the blend 0..0x400, its speed.
  Tables 8005BB48 [34, 12, 3, 3] and 8005BB58 [170, 60, 13, 3]: about 90 and 25 frames for a whole swing.
- Nothing changes unless player + 0xAC has 0x80 (the blends go on). a = player + 0x70 (his yaw) − 80060914, folded:
  113..1934 right, −1934..−113 left; |a| ≤ 909 toward, |a| > 1137 away. These count once they have been the same for
  16 frames (8005B9BC the directions, 8005B9C0 the count; camera_reset clears both, not the states).
- The pad's held word (80069948) counts at once: up away, down toward, right, left; while the player's state flags
  (+0x100) have 0x4000000, cross is away and circle toward, and left and right do not count. The pad is read with the
  objects (8001C750), after the camera: it is the last frame's.
- Most levels use it: on nearly every mode 0 path the camera backs away when Crash runs toward it (Turtle Woods 1400 →
  2700), and on many mode 3 paths it runs 1200 ahead of him. **Level 16's death route needs it:** going left through
  zones 42 and 43 (window [−2, 2], [1198, 1202]) the camera reaches the end of its path before Crash turns onto the
  spinning pillars, and so takes the link onto 43 path 0. At rest it stayed behind and never followed him.
- A new level starts with both states 0 in the engine; the game keeps them from the level before.

**Gates (FUN_8002648C(gate, side), side 1 = the path's start, 2 = its end)**, handler = 80010468[type − 1]:
- 1 (8002655C) and 3 (8002657C): unless the follow mode is already 7 (6), set it; then link number gate[1] in the
  current path's property 0x109 at that end names the zone (a neighbour of the path's zone), the path and whether it is
  entered at its start: 8005BAD8 = the zone, 8005BADC = the path index, 8005BAE0 = 0 or (points − 1) << 8, 8005BAE4 =
  the side. Type 3 with gate[0] ≠ 0: 8005BA14 = 8005BA18 = 16 and 8005BA1C..24 = g_cameraPos (a timed move).
  Type 1: camera_path_events(that path, 8005BAE0) at once.
- 2 (80026518), 4 (800264E8), 6 (80026548): as above (link masks, settings item, 8005B99B = 1).
- 5 (8002671C): unless already 9, follow mode 9 and 800608F8 = the side.

**Follow mode 7 (FUN_80022E74)**: while 8005B99B is 0 the camera stays on its path (camera_set_path, camera_turn).
8005B99B is cleared each frame and set by message 0x400 (or a gate of type 6), so a script decides when: then
camera_set_path(the gate's zone and path, 8005BAE0), follow mode 5, and **g_player + 0x18 = g_currentZone**.

**Follow mode 6 (FUN_80022A5C)**: spots [the camera, side 8005BAE4] and [the gate's path at 8005BAE0, or at the
camera's progress once it is on that path; direction 1 if 8005BAE0 ≠ 0, else 2]. camera_window_side is measured on the
second spot.
- 8005BA14 = 0: unless the player is inside the window, camera_chase with count 2 searches only the second spot's
  path, in its direction. camera_ease (−1) goes from the camera through its side's end onto that path; camera_set_path,
  camera_turn; once the camera is on the gate's path, follow mode 5 and camera_path_events(path, 8005BAE0).
- 8005BA14 ≠ 0 (timed): camera_chase (count 1 when already on the gate's path, else 2), or the goal is the camera itself
  when the player is inside the window; camera_ease with 0x100 / 8005BA14 (the camera does not move when inside);
  camera_set_path; then g_cameraPos = start + (goal's place − start) × t >> 10, t = (8005BA18 − (8005BA14 − 1)) ×
  0x400 / 8005BA18; camera_turn; 8005BA14 − 1, and at 0 the mode ends as above.

**Follow mode 9 (FUN_80022F58)**: a loop in one frame: with exactly one open link at the end 800608F8 names,
camera_set_path onto it (the mode ends if its mode differs from g_cameraMode, which camera_set_path has just set to
it, so it never does); otherwise camera_set_path to the current path's end ((points − 1) << 8, whatever the side) and
the mode ends; camera_turn each time. The port stops after 64 links (linked paths that came back round would hang the
game).

**camera_path_events (80023084)**: property 0x198 of path item 0 at the progress (exact key): records [length in
words, event, arguments]; event < 0 calls FUN_80012DC0(0) (waits for loading; nothing in the port), else
gool_send_event(0, g_player, event, length − 2, the arguments). On the disc: 0x4700 (no arguments; 17 paths), 0x3200
and 0x4600 with three words (a position). Sent by mode 2 when it enters a path of another mode, by gate type 1 and at
the end of follow mode 6.

**Mode 4 (80021A08, the warp room)**: the centre (8005BB00 / 8005BB08) is never written, so it is the world origin.
- Animates three words with camera_anim_step (800236DC): 8005B9F4 (table 8005BB0C: [0x40, 0x40, 0x20, 3]), 8005BA08
  (8005BB1C: [0x18, 0x18, 8, 1]), 8005B99C (8005BB2C: the same). The step: dir state[2] > 0 aims at 0x400, < 0 at 0, 0
  leaves it; the wanted speed is the distance left (shifted down by table[3] within table[0], at least 1), at most
  table[1]; the speed state[1] moves toward it by table[2]; the value is held to 0..0x400.
- yaw = atan2(−x, −z) of the player; distance d = isqrt((x >> 8)² + (z >> 8)²) << 8. Near the centre (8005B99A): set
  when d < 82000, keeping the yaw in 8005B9A8; cleared when d > 0x209E0, starting 8005B99C at 0x400 going to 0. Near:
  the kept yaw; else turned toward it by 8005B99C >> 2 (and kept).
- With 8005BA08: yaw −= 8005BA04 × 8005BA08 >> 10. With 8005B9F4: turned toward 8005B9EC by 8005B9F4 >> 2. This is
  80060914 (the pad's steering yaw; camera_setup_matrices keeps it on mode-4 paths).
- Smoothed: turned halfway from 8005B9AC (unless 0x1001), kept there.
- d = yaw − atan2(path x, path z) folded to ±0x800: |d| ≤ 2 stays (800608F8 = 0); else 800608F8 = 1 (d < 0) or 2,
  and the camera moves along its path by |d| × 3536 >> 8 (camera_advance 80024268; past the end, onto the first open
  link, camera_link_first 80026764).
- camera_set_path; with 8005BA08 the camera's y −= 8005BA08 × 0x25800 >> 10; camera_turn.
- Then it backs away: b = the player's d, at most 0xEB1B8, minus 0x416E0 (not below 0); with 8005B9F4 and 8005B9F0 ≥
  0, b += (8005B9F0 − b) × 8005B9F4 >> 10. g_cameraPos += FUN_8002FF54(−b, pitch, yaw): y = (−b >> 8) × sin(pitch)
  >> 4, t = (−b >> 8) × cos(pitch) >> 12, x = t × sin(yaw) >> 4, z = t × cos(yaw) >> 4.

**Mode 10 (80021F4C, level 08)**: the centre 8005BB3C / 8005BB44, also never written. yaw = atan2(−x, −z) + 0x800,
held to 0xE00..0x200 (through 0); 80060914 = it (camera_setup_matrices overwrites it: mode-10 paths are not mode 4);
smoothed as mode 4; the camera moves by |d| × 3536 >> 12; camera_set_path, camera_turn. No backing away.

**The message words in camera_turn (800231B0)**: after the 0x183 weights, with 8005B9F4 the pitch turns toward
8005B9E8 by 8005B9F4 >> 2, with 8005BA08 it gets + 8005BA08 × 0xE6 >> 10; after the limits, with 8005BA08 the yaw
gets + 8005BA00 × 8005BA08 >> 10. The words: message 0x500 (index 0) sets 8005B9E8 and 8005B9EC, 0x600 starts
8005B9F4 toward 0x400 (and sets 8005B9F0) or back to 0, 0x700 sets 8005BA00 / 8005BA04 and starts 8005BA08, 0x800
ends it. Only mode 4 animates them, so elsewhere they keep their value.
camera_turn also has a branch on byte 8005B997 (1: the path's angles, else the angles toward the player, without the
blends), but nothing writes that byte.

**camera_reset (800241A8)** in full: 8005B994 = 5, 80060918 = 8005B9AC = 0x1001, g_cameraMode = 5, 800608F8 = 0, the
queue count 8005B9E0 and gate mask 8005B9E4 = 0, the blend 8005B9C4 = 0, 8005B99A = 0, 8005B9BC = 8005B9C0 = 0,
8005B9F4..FC = 0, 8005BA08..10 = 0, 8006CD98 = 0x100, camera_select_settings(1). 8005B9E8..F0, 8005BA00 / 04, the
mode 4 near-centre words and 8005BA14 are kept.

## World geometry (checked 2026-12-15 in Ghidra and on all 696 WGEO entries, `engine/test/scenery.ts`)

Read by `engine/src/scenery.ts`; drawn by `engine/src/worldmesh.ts` + `worldview.ts`. Each WGEO entry has 7 items,
each padded to 4 bytes.

- **Item 0, header (0x4C bytes):** +0/+4/+8 origin x/y/z in world units (positions are x.8: world = position >> 8);
  +0xC flags (1 = sky dome: drawn around the camera, origin not used; 23 on the disc); +0x10 vertex count,
  +0x14 triangle count, +0x18 quad count, +0x1C texture record count, +0x20 colour count, +0x24 animation word count;
  +0x28 texture page count, +0x2C eight TPAG EIDs (the page slots).
- **Item 1, vertices:** `count` xy words stored backwards (vertex i is the word at base − 4(i+1)), then `count` z
  halfwords forwards (vertex i at base + 2i), base = item + 4·count. x = s16(word & 0xFFF0), y = s16((word >> 16) &
  0xFFF0), z = s16(half & 0xFFF0). The low bits are the vertex's colour index: (y bits 0-1) << 8 | (x bits 0-3) << 4 |
  (z bits 0-3). y bits 2-3 are flags the default renderer does not use.
- **Item 2, triangles:** the same split layout (word w backwards, halfword h forwards): A = w >> 20, B = (w >> 8) &
  0xFFF, C = h >> 4; texture word = (w & 0xFF) << 4 | (h & 0xF).
- **Item 3, quads (8 bytes):** A = w0 >> 20, B = (w0 >> 8) & 0xFFF, C = w1 >> 20, D = (w1 >> 8) & 0xFFF; texture
  word = (w0 & 0xFF) << 4 | (w1 & 0xF). Drawn as one POLY_GT4 (triangles A B C and B C D). Draw-list kinds:
  0 triangle, 0x800 quad half A B C, 0x1000 quad half B C D, 0x1800 whole quad.
- **Item 4, texture records (12 bytes = 6 halfwords):** uvA, CLUT, uvB, tpage, uvC, uvD in GPU format, relative to
  the record's 64 KB page. tpage bits 0-1 = 64-halfword column in the page, bits 5-6 = blend mode (3 = opaque, code
  0x34/0x3C; else semi-transparent 0x36/0x3E), bits 7-8 = colour mode (4/8/15-bit; no 15-bit records on the disc),
  bits 10-12 = page slot. CLUT: x/16 in bits 0-5, row in bits 6-12 within the page. At load,
  texture_records_patch (80018474) adds the page's VRAM place: tpage bits 2-4 = desc & 0x1C, bit 9 = patched, bit 7
  of each v |= desc & 0x80, CLUT |= (desc >> 4) & 0x6030. On the disc none of those bits is set yet.
- **Item 5, colours:** 4 bytes each, RGB: Gouraud vertex colours; they modulate the texture (0x80 = unchanged, as in
  Crash 1). Untextured polygons are POLY_G3/G4, opaque.
- **Item 6, animation words.** A polygon's texture word 0 means untextured. Otherwise index = t & 0x7FF, and
  (world_tri_emit_default 80042548 / world_quad_emit_default 80042818):
  - bit 11 clear: texture record index − 1.
  - bit 11 set: w = anim[index]. If w bit 31 is set it is a **level-of-detail** word: index = (w & 0x7FF) +
    ((w >> shift) & 3). Otherwise it is **animated**: frame = ((g_gameTimer >> ((w >> 26) & 31)) + (w >> 19)) &
    ((w >> 12) & 0x7F); index = (w + frame) & 0x7FF; if w bit 11 is set, apply the level-of-detail rule to
    anim[index]. Then record index − 1.
  - shift: the byte of table 8005C724 (copied to scratch 1F8000D0) at (sz0 + sz1 + sz2) >> 11, the polygon's last
    three screen depths (A B C for a triangle, B C D for a quad): 1d 1d 1d 1d 1b 1b 19 19 17 17 15 15 13 13 13 13,
    then 11 ×8, 0f ×8. Nearer polygons take higher bit pairs.
  - Most textured polygons go through level-of-detail words (785,729 on the disc, against 133,623 direct).
    Animated words are used in 22 levels (level 11 has none; 0A and 0D have the most, their water).
- **End markers:** in some worlds the last triangle or the last quad is odd: a vertex past the vertex count (54) or a
  texture word that can lead out of range (13); 67 polygons on the disc. Never anywhere else. The engine leaves them
  out (`oddPolygon`). The game's draw lists (SLST) never name them (`engine/test/slst.ts`).
- **Zone world records:** zone item 0 is a u32 count then 0x30-byte records from +4: +0 WGEO EID. At load
  zone_worlds_resolve (80018290) fills the rest: +4/+8/+C = header origin − (globals 800607F4/F8/FC >> 8) (zero for
  skies); +0x10 header, +0x14 item 2, +0x18 item 3, +0x1C item 1, +0x20 item 5, +0x24 item 6, +0x28 item 4,
  +0x2C header + 0x2C. main_loop copies 8 words per world to scratch 1F800280 + 0x20·i (packed xy origin, z,
  triangle, quad and vertex bases, colours, animations, textures) for world_render.
- **world_render (80041E5C)**(g_worldDrawList, frame, &80062A18, g_gameTimer): draw-list ids are u16, bits 13-15
  world, bits 11-12 kind, bits 0-10 polygon. Render mode struct: +0x10 setup, +0x14 triangle, +0x18 quad, +0x1C
  triangle emit, +0x20 quad emit (defaults from world_render_set_default_handlers 80011E24; other modes from
  80020A24 by zone flags). Ordering-table slot = 1904 − (sum of depths >> 5), but **never nearer than a polygon later in
  the list** (corrected 2026-12-24): the list is walked from its end, scratch t4 keeps the lowest slot so far, and a
  polygon with a higher one is linked in front of the chain at t4 (80042948-80042980). So the world's polygons are
  always drawn in the list's order; the slots only place them among the objects.

**The world draw gate (2026-12-18).** main_loop draws no world while `g_updateMask` (8006CB94) lacks bit 0 (80011B70:
then only `ot_clear` 8003BC5C). Scripts clear it through g[4] (`g_updateMaskNext`, copied by frame_end): the title
level's TitOC state 0 (`g[4] &= 0xFF7FFFFE`; the mask stays 2C01FFFE through the intro) and the display script DispC
before a full-screen screen (`& 0xF7FBDFFE`). Level 3C's world is a placeholder (WGEO 0__YW: one untextured grey
triangle and one quad, colour B9B9B9; its two SLST lists 010YS / 011YS name triangle 0 and quad 0: an id's bits 11-12
zero is a triangle, else a quad, world_render 80041FD0), so the game never shows it. The engine's game camera follows
the gate (`player.ts` drawsWorld); the orbit and free cameras still draw every world. Its stand-in marker for Crash
now only shows with no scripts running or objects switched off, so an object the scripts leave undrawn shows nothing.

What the engine does (and does not do yet):
- Depth-buffered (CLAUDE.md), not in the draw lists' order. The game camera draws only the polygons of the current
  zone that the draw list names; the orbit and free cameras draw every world of the level. Skies first around the camera, then the depth buffer is cleared. The free camera starts at the level's first spawn record.
- Textures are resolved per vertex on the GPU from a table of animation words and texture records, with the game
  timer (30 per second) and the distance shift from the polygon's B C D / A B C depth point, so animation and level of
  detail follow the game's rules. Pages are the raw 64 KB chunks; colour 0 is see-through; texels with bit 15 set are
  blended in the record's mode (only those texels, as on the GPU).
- Not yet: 15-bit textures (none in the WGEO records anyway), and the zone renderers listed as
  not ported in "Zone render flags".
- The game timer was wrongly 8005F180 in `runtime.ts` before 2026-12-15: that is g_paused. g_gameTimer is 80060944
  (+1 per frame in frame_end, 800164AC).

### World draw lists (SLST; 2026-12-22, gaps 2026-12-24, from the disassembly; `engine/src/slst.ts`, `engine/test/slst.ts`)

The game never draws a whole zone: each camera path has an SLST entry (property 0x103) with the polygons to draw from
each of its points. camera_set_path (800203C0-80020530) steps the list point by point to progress >> 8, between two
buffers (allocated at 80029768: 8005F390 = g_worldDrawList, 8005F3D0, 0xBE4 bytes each), with 80029800; world_render
(80041E5C) draws those ids and no others. There is no other test for polygons near or behind the camera, only one for
polygons wholly off the screen (800424A8-800424E0).

- **Entry:** points + 1 items. Item 0 = the whole list of point 0, item i = the changes from point i − 1 to i, the last
  item = the whole list of the last point (used when starting from the end). List: u16 count, u16 type (bit 0 =
  changes), u16 ids. Id: bits 13-15 world (the zone's record), 11-12 kind (0 triangle, 1 quad half A B C, 2 half B C D,
  3 whole quad), 0-10 index.
- **Changes** (8003AE54 toward the end, 8003B24C back): Crash 1's format (length, type, end of removals, end of
  additions; records (count − 1) << 12 | place), but bit 15 of an id no longer steps the place, and the exchanges have
  a new kind: 001k kiii iiii iiii xors the kind bits of id i.
- **Filler:** some lists repeat polygon 0 of world 0, sometimes with its kind bits changed.
- **Checked** on all 1,990 paths (63,950 points): the walk from the first point ends on the stored last list, and every
  id names a polygon that can be drawn. A list has 584 ids on average, 16% of the zone's polygons.
- **The waving water is drawn in the list's order** (2026-12-24; `worldview.ts` drawWaves, zone flag 0x200, game camera).
  In Hang Eight's falls the foam (y 0) lies 32 units over see-through water sheets and the waves lift vertices by up to
  127, so in the depth buffer the lower sheets cut through the foam in patches that changed every frame. The waved
  polygons are now tested against the depths of the rest, not each other's, and written to the depth buffer after.
  Against a picture of all the world's polygons in the list's order with no depth test, at 89 places of 19 20 21 1D 22:
  at most 0.35% of the pixels differ (before: up to 2.5%). The orbit and free cameras have no list and keep the old way.
- **The lists leave gaps** (2026-12-24; `slst.ts` under, `worldview.ts` FAR_GAPS). They were made for the 512 x 240
  picture: far ground that shows there as less than a pixel or two is not listed, often one half of a quad (kinds 1 and
  2; world_render draws just that half, 80042190-8004238C). On our larger picture the same gaps are several lines high,
  and as they change at every point of the path the background flickered through the snow ahead of the polar bear (1D,
  22). With the PS1's size and rounding a typical point of 1D has a gap of some 20 pixels; at 1480 x 1000 it had 306
  (19 with the fix).
  Not in the game: the engine also draws the other halves of quads listed in part, and the polygons the lists of the 6
  points before and after name (whole quads), first under everything listed, then by depth from screen depth 4000 on. Nearer ones stay
  under, as the game leaves out what would stand in the camera's way. The moving water (zone flag 0x200) gets the other
  halves in its list's order. With the camera held at 253 places of 1D and the list moved one point, the pixels that
  change went from 1,311 to about 80 (median). Compared on and off in 31 levels; in play from the start of eight of them it
  changes 0.4% of the picture at most.
- **In the engine:** the lists choose which polygons are drawn (`worldview.ts` keepListed, an index buffer rebuilt
  when the point changes); the depth buffer still orders them. Before, the game camera drew the whole zone, and in the
  warp room (02), where the camera circles close to the walls, the wall behind it covered up to 93% of the picture. In
  0C 11 1E 1F the picture changes by 1% at most.

- **Depth ranges** (2026-12-24, not in the game; `worldview.ts` render). The sky is a dome around the camera, nearer
  than far scenery (in 16 it runs through depths of some 6500 to 8500). The engine used to draw it and what goes under
  the lists' gaps with real depths and clear the depth buffer after each. Now the buffer is cleared once a frame and
  each has its own part of the range (`gl.depthRange`: sky 0.75-1, under the gaps 0.5-0.75, everything else 0-0.5). The
  user saw the far building behind the pause menu of 16 flicker (zone 28) and the mouths of the stone faces (FiFaC, model
  Fa1f). Leaving the clears out gave the user's picture exactly, and took the glow out of the mouths in zones 04, 22 and
  36. What made the clears fail on the user's screen was not found: 22 s of pausing and unpausing with them showed no
  fault here. The mouth itself has no holes and no polygons in one plane.

## Zone render flags (checked 2026-12-17 in Ghidra headless; `engine/src/gamecamera.ts` renderSettings, `worldview.ts`)

FUN_80020A24, called by camera_setup_matrices (80017BC4) every frame, fills the render struct 80062A18 that
world_render (80041E5C) gets: +0 &g_cameraPos, +4 80060824, +8 80060924, +0xC 80060774, +0x10 setup, +0x14 triangle,
+0x18 quad, +0x1C triangle emit, +0x20 quad emit. It starts from the defaults (world_render_set_default_handlers
80011E24: 80042420 / 800426A0 / 80042548 / 80042818, setup LAB_8003DD0C = `jr ra`; 80062ACC = 1 object render mode,
80062AE0 = 4, 80062AE4 = 3, 80062ADC = 3). The **zone render flags** 80062AD8 (also 8006CD4C) are property 0x185 of
the camera settings item (800608DC) at g_cameraProgress, 0 when absent. Then, in this order (a later one replaces the
handlers of an earlier one):

| Flag | Reads | Setup / tri / quad / tri emit / quad emit | Levels | Ported |
|---|---|---|---|---|
| 0x1 | prop 0x186: 80062ACC = 6 (object render mode), a3c = p0 << 4, a40 = p2, a44 = p1, ad0 = p3, ad4 = p4, 8006CD48 = p0 (else 0x80000000, ad0 = ad4 = 0) | objects only (gool_object_render 8001B490-8001B6BC) | 02 0A 0D 19 1D 1E 20 21 22 23 25 | yes (2026-12-18): render mode 6 |
| 0x1000 | prop 0x297: ad0 = p1, ad4 = p2, 8006CCE4 = p0 (read at 8001B550) | objects only | 0E 11 13 1D 22 | the values (2026-12-18), read by mode 12 for Crash |
| 0x400000 | prop 0x2AA: 80062A94..AA0 (AA0 read by main_loop 80011D40) | none (dots, 80045218) | 02 07 28 29 | yes (2026-12-22) |
| 0x10 | prop 0x1B5 (scroll offsets a6c..a78, a88, a8c, a90 = 8006CCD0, read by main_loop 80011CFC), 0x1B6 (a7c..a84) | none (streaks, 80044F54) | 0E 0F 1D 1E 25 3C | yes (2026-12-22) |
| 0x800004 | ACC = 10, ADC = 0x12, light points 80062A58..A64 from 8006CC48 / 8006CD50 | 80044A70 / 80042420 / 80042698 / 80044E48 / 80044EC0 | 07 0C 25 27 (bit 4) | yes (2026-12-18) |
| 0x200 | | 80043B5C / 80043B74 / 80043C48 / 80043C2C / 80043D34 | 19 1D 20 21 22 | yes (2026-12-20) |
| 0x100 | a50 = 8006CC38 << 4, a54 = 8006CC3C, ac0 = g[136] << 4, ac4 = g[137], light points from 8006CD50 / 8006CC48 (the latter only while 8006CC4C >> 8 ≠ 0) | 80042C70 / 80042420 / 80042698 / 80042E84 / 80042F08 | 02 1C | yes (2026-12-20) |
| 0x8000 | ac0 = g[136] << 4, ac4 = g[137] | 80044980 / default / default / 800449B0 / 80044A04 | 02 | yes |
| 0x8 | prop 0x1B8: a48 = p0, a4c = p1; ac0 = g[136] | 8004299C / 80042AB8 / 80042B7C / 80042B44 / 80042C2C | 02 0A 0D 1E 23 | yes |
| 0x20 | prop 0x1DE: ab4 = p0, ab8 = p1, abc = p2; AE4 = 8, AE0 = 0xC | 8004399C / default / default / 800439D4 / 80043A84 | 07 16 | yes |
| 0x200000 | g[149] (8006CDC4) == 0: as 0x20; else a54 = g[149] | 8004599C / default / default / 800459A8 / 80045AB4 | 0F | yes (2026-12-24) |
| 0x40 | | 80043D54 / default / default / 80043D84 / 80043EA0 | 12 1A | yes (2026-12-20) |
| g_updateMask 0x1000000 | "DirnD", g[144], Crash's x and z | 80045C18 / 80045D88 / 80045F40 / default emits | 15 24 | yes (2026-12-24) |

(0x20000, in 15 17 18 19 1B 20 21 24, is the channel of the collision code, not a renderer.) g[136] / g[137] /
g[149] are the GOOL globals 8006CB70 + 4·i; g[136] is set by the sewer script SeweC (0 or 0x8080). Without flags the
default renderer does RTPT and uses the vertex colours as they are: no fog in most levels.

The eel (SeweC subtype 8, state 10; levels 0A, 0D, 23) pulses g[136] = 0x8080 while it shocks: the water's marked
vertices take that colour, so the water turns yellow. Until 2026-12-24 `Player.renderGlobals` read 0 for all three
globals: `Ram` took an address written as a positive number (0x8006CD90 without `| 0`) for unmapped memory. `Ram` now
accepts both forms; operand immediates through `ref36` (8005F294) had the same slip.

**Lightning (0x200000 while g[149] is set; 800459A8 / 80045AB4).** LighC runs g[149] through a table of flash strengths.
Every vertex does DPCS with IR0 = g[149] toward grey 4080 (white) when its y bit 2 is set, else 512 (dark).

World vertices: y bits 2-3 of the xy word (word bits 18-19) are the marks these renderers read; the default renderer
ignores them. `worldmesh.ts` keeps them in the colour's fourth byte (bit 0 = word bit 18, bit 1 = word bit 19).

**Water (flag 8).** Setup 8004299C: scratch 240 = a48 (timer shift), 96 = a4c (size shift), 424 = ac0 & 0xFFFFFF,
204 = scratch 192 + 200 (the camera's x and z >> 8, written by world_render from param_3[0]). Triangles 80042AB8 /
quads 80042B7C: for each vertex with word bit 18 set, 800429D0 moves the GTE vertex (VXY in s3, VZ in gp, camera
relative: zone world record origin − camera, so adding scratch 204 back makes the phase world-fixed):
sum = VZ + scratch204 + VXY; a = sum >> 4; flip = a & 0x20; a += g_gameTimer >> a48; if flip, a = −a. Then with
i = a & 15, s = sin(64·i), c = sin(1024 − 64·i) (table 8005BCB0), each << 16 >> a4c, by bits 4-5 of a: 0 x += s,
z += c; 1 x += c, z −= s; 2 x −= s, z −= c; 3 x −= c, z += s. (x is added into the packed word, so a carry out of x
can move y by one; ignored.) On the disc a48 = 0 or 1 and a4c = 21 or 22 (moves of up to 128 or 64). Emitters 80042B44
/ 80042C2C: when scratch 424 is non-zero, vertices with word bit 19 set take it as their colour (0x00BBGGRR).

**Depth cue (0x20; 0x200000 while g[149] is 0).** Setup 8004399C: far colour RFC/GFC/BFC = (ab4 >> 16) & 0xFF0,
(ab4 >> 8) & 0xFF0, ab4 & 0xFF0 (so colour bytes from bits 20-27, 12-19, 4-11), scratch 8 = ab8 (shift), scratch 16 =
abc (start). Emitters 800439D4 / 80043A84: for each vertex, d = SZ − start; if d >= 0, IR0 = d << shift, RGBC = the
vertex colour, DPCS (0x780010, sf = 1): colour + (far − colour)·IR0 / 4096, held to 0-255 (IR0 is a 16-bit register:
past 0x7FFF it wraps negative and the colour brightens again). If all three colours end at 0 the triangle is drawn as
a flat black POLY_F3 (0x20000000) instead (see-through texels filled; the engine keeps the texture). On the disc
0x1DE is [0, 1, 18000] in 07 and [0, 1, 8000] in 0F and 16: black from depth 8000 / 18000, fully black 2048 further.

**Objects fade with the world** (2026-12-24, from the disassembly; `objmesh.ts` depthFade, `gamecamera.ts`
objectSettings, `test/fade.ts`). FUN_80020A24 starts every frame with the default draw kinds 3 for models (80062AE4) and
4 for sprites (80062AE0) (80020A78-80020A98); under flag 0x20 (800214D8-8002153C), and under 0x200000 while g[149] is 0
(80021628-8002168C), it sets 8 and 12. Objects whose obj+0x120 is 0 or 1 take those; one that names its kind (3, 4 ...)
does not fade. Kinds 8 (80044468) and 12 (800444E0) build the matrices of 3 and 4, then: d = TRZ − 80062ABC; if d >= 0
the flash amount (record +0x40, a sprite's +0x20) += d << 80062AB8, 4096 at most, and the flash colour is replaced by the
word at 80062AB8, which is the shift, not the colour (a slip of the game's; 1 & 0xFF0 = black, as the zones' own colour
is). Kind 15 (800447DC, lit models) adds the amount but keeps the object's colour. The depth is the object's place, so
an object darkens as a whole. Before, fruit, crates, enemies and the gate stayed bright over platforms already black.
The engine takes the depth from the camera in use, so the orbit and free cameras fade objects as they do the world.

**Raised ground (g_updateMask 0x1000000; 2026-12-24, `engine/src/ground.ts`).** The mound that shows where Crash is while
he digs. Until then nothing was drawn for him there. His script (WilnC) sets the bit in g[4] in state 116 (digging in),
keeps it in 117 (moving) and 118 (spinning), and clears it in 119 (coming out); on the way it steps g[144] (8006CDB0),
the frame: 0 to 7 going in (a crater, then a heap), 7 while he moves, 3 to 6 coming out. He digs with square, standing or
walking, on ground with status bits 0x4000001 (levels 0x15 and 0x24 only).
- FUN_80020A24 (80021710-800217E4), at the camera step, so with Crash's place of the frame before: 80062AA4 / AA8 = his x
  and z − the camera's, >> 8 (every frame, 80020AA8-80020B1C); FUN_8002FC78(DirnD, g[144] >> 8, 0 / 1) = the entry's items
  1 + 2·frame (heights) and 2 + 2·frame (shades), past a 3-byte header: 16 × 16 bytes each. These handlers replace
  whatever the zone's flags asked for.
- Setup 80045C18: far colour black; the maps' corner = Crash + 512 on both axes. A cell is 64 units: column (corner z −
  z) >> 6, row (corner x − x) >> 6.
- Triangles 80045D88 / quads 80045F40: a polygon with a vertex marked by word bit 18, and one of its first three within
  the 1024 units on each axis, goes to 800461E0 (a quad as B C D, then A B C); the others to the default handlers. On the
  disc the marked ground is tiles of 512 units, so eighths of a side fall on the cells.
- 800461E0: 45 points, eighths along the two sides; place, colour and texture place go in eighths, the cell in whole
  steps (difference >> 3). Off the maps, or height 255 (a hole): no point. Else y += height (the low bit lost), colour =
  DCPL with IR1-3 = shade × 32 (128 = as it is). IR0 is what the RTPS before left: libgte's InitGeom values (8004EC84:
  DQA −4194, DQB 0x1400000) are never changed, so with H = 288 it darkens past depth 3775. Triangles by the strip table
  8005C6D0, in the slot of their depth − 5; then the flat polygon itself, 40 slots further back (80046870).
- The engine builds the same points each frame and draws them over the flat ground with a small depth offset.
  `test/ground.ts` runs 800461E0 itself (the R3000 core with the two GTE instructions it uses) beside the port on every
  marked polygon of both levels and all nine frames: 448,928 points, none differ on the screen, in depth, colour or
  texture place.

**Tint (0x8000).** Setup 80044980: far colour from g[136] << 4 as above, scratch 532 = g[137]. Emitters 800449B0 /
80044A04: vertices with word bit 19 set get DPCS with IR0 = g[137].

**Waves and the near fade (0x200).** Vertices (80043B74 triangles, 80043C48 quads) with word bit 18 move up: y +=
the byte at scratch 256 + (((VXY y + VXY x + scratch 204) >> 4) & 15), scratch 204 = scratch 192 + 196 (the camera's x
and y >> 8, set by the setup 80043B5C), so the index is ((world x + world y) >> 4) & 15. The 16 bytes come from
`world_wave_phases_update?` (8002FB84), which main_loop calls right before world_render (80011C88; only when the world
is drawn and the zone has worlds): 16 phases at 8005F4AC, each += 8005F210 (10) a frame unless paused and back to
1 − 8005F214 (−126) past 8005F214 (127); the table is |phase|. FUN_8002F228 resets them (8002F30C, argument 1): phase
i = ((127 + 1) / 8)·i − 127. Emitters 80043C2C / 80043D34: a polygon whose vertices **all** have word bit 19 goes to
the near fade at 80043DA0 / 80043EC0 with reach 928; others the default emitters. On the disc these zones move the
water surfaces (19, 20, 21: tens of thousands of vertices); 0x200 is the last renderer flag in 19 20 21 (0xA0201), 1D
and 22 (0xA11, 0xA01).

**The near fade** (80043DA0 triangles, 80043EC0 quads; reach t9 = 928 for 0x200, 728 for 0x40): per vertex, z = SZ −
600; when reach − z ≥ 0 the colour becomes 0 if z ≤ 0, else DPCS toward the far colour with IR0 = (reach − z) << 5;
farther vertices keep their colour. If every vertex's colour is then 0 the polygon is not drawn at all (80042390, the
next polygon). The far colour is the zone's (camera_setup_matrices: header +0x2B4..2B6 through SetFarColor 8004EFC8,
<< 4) for 0x200, black for 0x40 (its setup); every such zone on the disc has a black far colour.

**Pulse (0x40).** Setup 80043D54: far colour 0 (ctc2 zero), scratch 132 = t = (scratch 28 << 7) & 0xFFF, 4096 − t past
2048 (scratch 28 = world_render's fourth argument, g_gameTimer: 0 to 2048 and back every 32 frames). Emitters 80043D84
/ 80043EA0: if **any** vertex has word bit 19, the vertices with it get DPCS toward black with IR0 = scratch 132 (they
pulse darker); else if the **first** vertex has word bit 18, the near fade with reach 728; else the default emitter.
Levels 12 and 1A (0x40 and 0x4040).

**Light from two objects (0x100).** Setup 80042C70: scratch 496/500/504 = g[50] (8006CC38) << 4 split as bytes 2, 1, 0
× 16 (light A, IR units); scratch 144 = g[51] (8006CC3C) as a colour word (light B: byte 0 red); 520/524/528 = g[51]'s
bytes 0, 1, 2 × 16; 508/512/516 = g[136] << 4 split as A; 532 = g[137]; the light points 80062A58..A64 (as 0x800004's:
8006CC48, used only while 8006CC4C >> 8 ≠ 0, and 8006CD50, camera-relative world units). Per vertex (80042D10, called by
the emitters 80042E84 / 80042F08 for each vertex): word bit 19: DPCS of the vertex colour toward the g[136] colour by
g[137] (as 0x8000); else word bit 18: nothing is computed and the vertex takes the GTE's last colour (the vertex before,
or the polygon drawn before; the engine keeps the vertex colour, as it does not keep the draw order); else s = Σ max(0,
4096 − (|dz| + |dy| + |dx|)) over the two points (x and y from the packed words' difference), light = A when s = 0, B
(× 16) when s ≥ 4096, else DPCS from B toward A by 4096 − s (the IR registers), and the colour = vertex colour × light
(DCPL with IR0 = 0: c·L >> 12, L = light byte × 16). In the intro (1C, zone Ib_sZ, flags 0x500) IntOC sets 8006CC48 and
raises g[50] and g[51] together from frame 294 on: Cortex's cave fades in lit from it. In the warp room (02) 0x100 is
on in parts of 0__2Z, 10_2Z, 30_2Z, 40_2Z (not looked at yet).

Engine: `GameCamera.renderSettings` does the property part each frame (the last renderer flag set wins; 0x1B8 and
0x1DE values persist like the game's globals), `Player.renderGlobals` reads g[136], g[137], g[149], and the world
vertex shader does the wave, the colour and DPCS per vertex (screen depth = clip w, world units). Objects and the
stand-in marker are left alone. The page's "Fog and light" box turns the zone renderers off. 0x200, 0x40 and 0x100
(2026-12-20): `worldmesh.ts` keeps each polygon's marks and'd (vertex byte bits 4-5) and its first vertex's (bits 6-7)
beside the or'd ones, `GoolRuntime.wavePhases` is 8002FB84 (stepped by `Player.frame` before the objects, as main_loop
does), and the shader does the wave, the near fade (an all-black polygon: its fragments are discarded; the engine draws
quads as two triangles, so each half is tested on its own), the pulse and the two-object light. Checked in the
browser: the water in 19 bobs, 12's ceiling near the camera fades and its marked structure pulses darker by up to half,
1C's cave starts dark and brightens with g[50] / g[51]. Not compared with the real game.

## Object models and drawing (checked 2026-12-16 in Ghidra; `engine/src/objmodel.ts`, `objmesh.ts`, every SVTX frame and every level's draws by `engine/test/objects.ts`)

**Which objects draw.** gool_object_update's draw half (8001CA0C-8001CBE4) runs gool_object_transform (8001AA80) and,
when the object passes its gate, gool_object_render (8001ABF8). The gate (`runtime.ts` drawable): an animation
(obj+0xE8), draw kind (u8 obj+0x120) not 1, obj+0xAC bit 0x100 clear, g_updateMask & 4; then by category: 0x100 needs
mask 0x10 and (odd timer, paused, or obj+0x108 != 4); 0x200 mask 0x200; 0x300/0x500/0x600 mask 0x40; 0x400/0x900 mask
0x800; obj+0xAC & 0x2000000 or category flag 0x20000 with mask 0x4000 draws anyway; an object that did not run this
frame draws only with mask 0x8000000 or obj+0x100 & 0x100000. Animation kind 1 (SVTX models) is drawn
here; kinds 2, 4, 5 (sprites, text) in section "Sprites and text".

**The matrix** (gool_object_transform 8001AA80). The builder comes from table 8005B650 by draw kind (obj+0x120; a
kind with 8005B690[kind] == 0 takes the default, 80062AE4 = 3 for models, 80062AE0 = 4 for sprites, set by the zone
setup FUN_80020A24). Rotation r = obj+0x6C.., sin/cos from 80043270 (table 8005BCB0):
- 8004400C (kind 2): Rz(r.z)·Rx(r.x)
- 80044178 (kinds 3, 8-10, 15): Ry(r.z)·Rx(r.x)·Ry(r.y − r.z)
- 8004427C (kinds 4-7, 11, 12): Ry(r.y)·Rx(r.x)·Rz(r.z)
- 80044334 (kinds 13, 14): Rz(r.z)·Rx(r.x)·Ry(r.y)
with Ry = [[c,0,s],[0,1,0],[−s,0,c]], Rx = [[1,0,0],[0,c,−s],[0,s,c]], Rz = [[c,s,0],[−s,c,0],[0,0,1]].
Scale (8004408C): s[i] = (obj scale[i] × TGEO header scale[i]) >>> 12 (unsigned), stored at data+0x14..0x1C, the
columns multiplied in the GTE's packed form (the high halves leak into m12/m23 as on the hardware); skipped when all
three are 0x1000. The packed matrix goes to data+0..0x10. At draw time (8003DB94, record[1] from 8005B690, kind 3 =
80044410) the GTE gets R = camera·object and TR = camera·((obj.pos >> 8) − camera pos) >> 12.

**Draw records** (gool_object_render 8001ABF8, on g_nextFrame+0x2088): [1] transform, [2]/[3] prep/draw by render
mode (obj+0x121, else 80062ACC = 1): table 8005B75C, and 8005B708 (same frame) or 8005B70C (between frames); [4]
object, [5] data block, [7] visibility test (80041D14 projects the 8 box corners; 80041E50 = always), [8]/[9] kind
setup / emitter (8005B6D0 / 8005B6EC by obj+0x122), [10]/[11] frame / next frame, [0xC..0xF] TGEO items 1-4,
[0x18] item 5 when there are 6 items, [0x10] flash amount obj+0x26 (bit 31 set when scale.x < 0, which turns the
face test over), [0x11] flash colour obj+0x3A/3C/3E.
Render modes seen on the disc: 1 (8003E360 / 8003F410; 116,399 draws in the test), 19 (8003E118 / 8003F1C8, per
polygon emitter 800454A4), 12 (80040168 / 800417B0), 8 (8003E128), 6 (8003FF14 / 80040FC4). Emitter kinds: 0 =
8003EBC4; 1-5 = 80040B44, 8003FB84, 80041B80, 8004075C, 80040948. **Only mode 1 with emitter 0 is ported**; the
others are drawn the same way for now (the test counts them).

**TGEO (model) entries:** item 0 header: +0/4/8 scale, +0xC..0x28 up to 8 TPAG EIDs (page count +0x40; patched by
texture_records_patch through FUN_800171E8), +0x2C polygon command words, +0x34 texture records, +0x38 vertices,
+0x3C colours, +0x48 animation words (probably). Item 1 polygon commands, item 2 colours (u32 RGB), item 3 texture
records (12 bytes, as WGEO's; a command names record + 1), item 4 animation words (never level-of-detail or chained in
models), item 5 the bit-width table of compressed frames.

**SVTX frames** (one per item of an animation entry): s16 x, y, z offsets; +8 vertex count (sometimes more than the
commands read; the rest are never drawn); +0xC collision box count; +0x10 TGEO EID; +0x14 header size, where the
vertices start; 0x28-byte collision boxes from +0x18. Vertices (svtx_vertices_decode 8003DD14): packed, 3 bytes x, z,
y; or compressed: per vertex a width word w, x with ((w >> 6) & 7) + 1 bits and delta (w >> 25) << 1, y with ((w >> 3)
& 7) + 1 bits and delta (w << 7) >> 24, z with (w & 7) + 1 bits and delta (w << 15) >> 24, read MSB first and signed
from little-endian words; 8 bits stand alone, fewer are added to the delta and the previous byte. The byte word x | z
<< 8 | y << 16 becomes xy = (((word << 2) & 0x03FC03FC) + offset word 0) & 0xFFFEFFFF, z = (((word << 2) >> 8) & 0x3FC)
+ offset word 1. Between frames (8003EF24): the two frames' bytes summed and shifted one less, with the averaged
offsets (8004370C).

**Polygon commands** (model_draw_frame 8003E360): word 0 = n, colours 0..n go to the colour cache (+320). Then per
word: 0xFFFFFFFF ends; (cmd >>> 16) == 0 is a colour command (c1 from bits 9-15, c2 from bits 2-8, each from the
cache when bit 0 / bit 1 is set); bit 31 starts a strip (that word and the next two make the first triangle), bit 30
is a fan; bits 16-23 the vertex cache slot, bit 26 = take the vertex from the cache; bits 9-15 the colour index
(bit 27 = from the cache); bits 0-7 texture record + 1 (0 = untextured), bit 8 = through an animation word (WGEO's
rule); bit 24 = no flash; bit 28 = one-sided; bit 29 = winding swapped. Emitter 0 (8003EBC4) drops a one-sided
polygon whose NCLIP says it faces away, darkens toward the flash colour by DPCT when the amount is nonzero and bit 24
is clear (setup 80043554: IR0 = obj+0x26, far colour = colour bytes << 4), and sends GPU 0x30 (untextured), 0x34, or
0x36 when the record's blend bits are not 3.

**In the engine:** `objmodel.ts` decodes a frame (or an in-between frame) into triangles in model units;
`objmesh.ts` finds what the runtime queued this frame (`objectDraws`), builds the mesh once per frame/model and
keeps up to 600 (`worldview.ts`), with the world's vertex format and shader (uModel, uFlash, uFlip). After bit 29 the
front side of a one-sided polygon comes out clockwise in GL, so the shader drops GL's front-facing side (the first
version had it the other way round and drew every crate inside out). The camera's position and angles go to
g_cameraPos / g_cameraRot (800607F4 / 80060800) each frame, as camera_setup_matrices (80017BC4) has them.

**Found on the way:** entities of the start zone's neighbours must point back at their zone (+4 of each property
list), as `GoolRuntime.zone()` does: before 2026-12-16 the page and the collision test took those zones straight from
`resolve()`, so entity_path_eval found no zone origin and their objects (fireflies, the warp-in gate) started near
(0, 0, 0). With that fixed, the level start plays Crash's warp-in.

**Not yet:** render modes 6, 8 and 10 and emitter kind 1 (section "Object render modes and emitters"), the
box screen test 80041D14 (everything queued is drawn). (Sprites and text: done 2026-12-19.) (An earlier note
here said FUN_800214D0 sets modes 8 / 0xC: 800214D0 is inside FUN_80020A24, its flag 0x20 branch, and the 8 / 0xC go
to 80062AE4 / 80062AE0, not to the object render mode.)

## Object render modes and emitters (2026-12-18)

Checked with `engine/test/objects.ts` on every level (now run with the game camera, so the zone's object settings are
in memory) and in the browser (levels 0F, 02, 09, 11).

**Tables** (all indexed by the mode obj+0x121, else the zone default 80062ACC): draw routine 8005B708[mode] (same
frame) and 8005B70C[mode] (between frames), prep 8005B75C[mode] / 8005B760[mode] (the tables overlap by one word, so
neighbouring modes share entries). Modes on the disc: 1 (default), 6 (zone flag 1), 10 (flag 0x800004), 12, 19, 8
(the warp room's holograms). Prep: 1 → `jr ra`; 6 → 800432F4 (record words 0x15 / 0x16 / 0x17 to scratch 292 / 300 / 304); 8 and 19 →
80043310 (0x15 → 292, 0x16 → 300); 12 → 800434EC (record word 0x14 & 0xFFFE << 16 to 116); 10 → 80043324.
gool_object_render (8001ABF8, 8001B5F0-8001B6C4) fills record words 0x15-0x17 for modes 6, 8 and 19 from the object
when obj+0xAC bit 31 is set (obj+0x9C << 4, obj+0xA0, obj+0xA4), else from the zone (80062A3C / A40 / A44, property
0x186 under flag 1); for mode 12 word 0x14 (below). Emitter kinds 4 and 5 force mode 1 (8001AFF4).

**Mode 19 (and 8): a cut at a height** (8003E118 / 8003F1C8 store the per-polygon routine 800454A4 in scratch 304;
mode 8's 8003E128 / 8003F1D8 store 8003E4FC, below). 800437D8: level = (scratch 292 − obj.y·16) / scale y
(data block +0x18; 32-bit subtract, signed divide), in model units. Per vertex d = level − y (the decoded vertex's
high half). 800454A4 sorts the triangle by the signs of the three d's; a triangle across the height is split at it
(8003E940 places the new vertex at y = level, x/z/UV interpolated in 16.16), and each piece is sent to the kind's
emitter by 80045878 only when d (of an original corner of that piece) xor scratch 300 is >= 0. So the kept part is
where level − y has the sign of record word 0x16. Used by Crash's warp-in (Cwa0V, obj+0x121 = 19, obj+0xAC bit 31,
obj+0x9C the rising height, obj+0xA0 = 0): he is drawn from the feet up (level 0F: from 127 to 435 against a model
0-450 high, over about 60 frames). The two new corners of a split are white (8003EA08-8003EA18), so the cut's edge
glows (mode 19 forgets to load that colour for the first piece when corner A is alone, 8004555C: it keeps C's).

**Mode 8: Cortex's holograms** (8003E4FC, 2026-12-22): the same split, but every piece is drawn. 8003EA1C: a piece
where d xor scratch 300 is >= 0 gets 3/4 of its colours (c/2 + c/4) and its three screen x + 3 pixels; the others go as
they are. The scripts sweep the height up and down the head, so a white line runs over it with the picture shifted on
one side. Used by CHeOC state 11 in the warp room. In the engine both modes are split when the mesh is built
(`objmesh.ts` cutTriangles; the height is in the mesh's key, new corners' texture coordinates come from aFirst).

**Mode 12: reflections** (80040168 / 800417B0). Every triangle is sent twice: first with each vertex's y replaced by
H − y (scratch 116 = H << 16, from record word 0x14 & 0xFFFE), the facing bit 238(v1) ^ 0x8000 and the depth base 248
(deeper than the object's 244), then as it is. gool_object_render: H = (floor − obj.y) · 32 / the model's scale y
(TGEO header +4, not the object's scale), floor = obj+0xFC; for Crash (g_player 8005F38C) the zone's ice height
8006CCE4 under flag 0x1000 when the zone's +0x29C lacks 0x800 and both obj.y and obj+0x13C are within 0x3200 of it,
else Crash is drawn in mode 1; record word 0x13 = obj+0x118 − 200. Seen: level 11's penguins and seals (H = 0, mirrored
at their feet) and one object in 1C. In the engine: ObjectDraw.mirror; the view draws the mirrored copies after the
sky and before the world (`worldview.ts` drawObjects), so the ice's solid texels hide them and its see-through texels
blend over them, as the deeper depth slot does in the game.

**Emitter kind 3** (80041B80): kind 0 plus a cull of polygons whose three screen corners are all off one edge (x
outside 0-511 or y outside 0-216, the test against 0x00D90200 at 80041BF0). Nothing visible changes; drawn as kind 0.

**Emitter kinds 4 and 5: lit polygons** (8004075C / 80040948; setup 8004351C: RGBC = 0, far colour = the flash colour
<< 4, scratch 236 = record word 0x10). One colour per polygon from the normal in its first corner's colour word
(signed bytes << 5): IR1 = light row 1 · n, IR3 = row 3 · n (MVMVA sf = 1 on the light matrix); brightness = ((IR1 +
4096) · 7 + 8192) >> 4, >> 1 more from behind, less record word 0x10 & 0xFFFF (obj+0x26), held at 0; DPCS from black
toward the flash colour by it; plus highlight table 8005C650[|IR3 >> 3| − 384] (0 below 384, entry 127 past it; >> 3
from behind), each byte held to 255. Front/back is the sign of NCLIP xor bit 31 of word 0x10 (mirrored) xor command bit
29, the same test as kind 0. GPU: kind 4 sends 0x26 (semi, blend mode 1 additive) for front faces whose texture's
blend bits (record word 1 bits 21-22) are 0, else 0x24 (no blending); it never culls. Kind 5: blend bits 0 → front
additive, back subtractive (mode 2); other bits → 0x24, and one-sided (command bit 28) back faces dropped. These
emitters read the texture record without checking the polygon has one: an untextured polygon (one in level 09's
NGb9G) gets the 4 bytes before the model's records; the engine draws it untextured.
The light rows: gool_object_render (8001B014-8001B47C) puts light obj+0x2E/30/32 in record words 0x14/0x15 and a half
vector in 0x16/0x17. Eye: for draw kinds 0x0A and 0x0F the direction to the camera ((g_cameraPos − obj.pos) >> 8,
normalised to 4096 by isqrt 80041A78; 0 when at the camera), else (−0xB50, 0, 0xB50). Kind 5 turns both through the
matrix at obj+0x84..0xA4: (x·[90] + y·[94] + z·[98], x·[9C] + y·[A0] + z·[A4], x·[84] + y·[88] + z·[8C]) >> 18. Half
= (eye.x + light.x, eye.y + light.y + light.z, eye.z): the game adds the light's z to y and leaves z the eye's
(8001B384-8001B394), kept. Normalised to 4096 (0 when zero). The draw-time transform (table 8005B690 by draw kind
obj+0x120) turns both into model space with MVMVA through a rotation built by 80043270 (cos/sin from the quarter table
8005BCB0) and 80042FD0 (R × M by columns): 800446F0 (draw kinds 11, 14) Ry(−obj+0x70); 800445B8 (10; 15 through
800447DC, which also fades word 0x10 by depth) Ry(−obj+0x74) · Rx(−obj+0x6C) · Ry(obj+0x74 − obj+0x70). Row 1 = the
first vector (L11-L13; L21 gets IR3's sign), row 3 = the half vector (L31-L33). Seen: gems and crystals (kind 4, draw
kinds 10 and 14), N. Gin's mech in level 09 (kind 5, draw kind 10). Before this port the mech was drawn with its
normals as colours (green, pink and cyan). In the engine: ObjectDraw.light (`objmesh.ts` modelLight), lit meshes carry
the first corner's colour word in every corner and sit in the "mixed" group (drawn in every pass), and the shader
picks the side's colour and blending (`uKind`, `uLightRow1/3`, `uLightFar`, `uLightAmount`, `uSpec`).

**Zone object settings** (FUN_80020A24's object side, now written into the runtime's memory each frame before the
objects run, `gamecamera.ts` objectSettings via `player.ts` frame): 80062AD8 / 8006CD4C flags; 80062ACC = 1, 6 under
flag 1 with property 0x186, 10 under 0x800004; property 0x186: 80062A3C = p0 << 4, A40 = p2, A44 = p1, AD0 = p3, AD4 =
p4, 8006CD48 = p0 (without it 8006CD48 = 0x80000000, AD0 = AD4 = 0); flag 0x1000: property 0x297 → AD0 = p1, AD4 =
p2, 8006CCE4 = p0.

**Screen-space objects** (2026-12-18). The draw-time transform (table 8005B690 by draw kind obj+0x120) of kinds 6 and
13 (80044558) and 11 and 14 (800446F0, which first turns the light vectors) takes the object's matrix (the data block
at obj+8, already in the GTE's rotation registers) through 80043090 as the whole rotation, with no camera: row 0 as
it is, row 1 × 160 >> 8 and negated, row 2 negated (an earlier note here said row 2 is scaled too: it is not). The
translation is (x >> 8, −(y >> 8), H) (CFC2 H, CTC2 TRX / TRY / TRZ): the object sits at the projection plane and its x
and y are screen pixels from the centre (OFX / OFY). The game camera's matrix scales y by the same −5/8
(FUN_80017AF8), which the view's projection already takes out, so in the engine these draws go through the
projection alone with camera-space (x, −GTE y × 8 / 5, GTE z) (`objmesh.ts` screen, `worldview.ts` projection()).
Draw kind 7 (80044594: the same matrix, positioned in the world by 80043110) is seen nowhere on the disc, not ported.
Seen: the title screen's logos (level 3C: UI1YV Universal, NE1YV the backdrop of the Naughty Dog intro, kind 6) now
drawn centred on the screen; the warp room's gem and crystal icons (level 02: Ge10V, Cry1V, Cry2V, kind 14), placed
by their scripts at the screen points of the portals (vector sub-op 1's projection), seen during Crash's warp-in.

**Ordering-table offset obj+0x118.** The emitters put each polygon in OT slot (obj+0x118 + 1904) − (SZ1 + SZ2 +
SZ3) / 32, held to 0-2047 (8003DC88 → scratch 240, 8003EBEC..8003EC64; modes that use 8004379C take record words
0x12 / 0x13 = obj+0x118 + 80062AD0 / AD4 instead). A larger offset sorts the object nearer. Offsets are used
everywhere: Crash +24 to +40, the warp-in rings −10 / −50, crates and enemies +24, the shadow −2 or +24..40, Cry2V −80,
the title backdrop −2048 (always slot 0, the back). The engine keeps the depth buffer, and every object takes its offset
as a camera depth 32 · offset / 3 nearer (three SZ per slot / 32), held within the view's near and far planes
(`worldview.ts` uDepthShift; world-space objects since 2026-12-23, see below). For screen-space objects that alone loses the order when several are held at the near plane, so since 2026-12-22 the screen-space
objects are also drawn after the others, sorted by their slot (`screenOrder`; models and sprites from 1904, text from
0x800 − H / 2, 80018900), in the order the game links them within a slot. Seen on the save menu's ENTER NAME screen
(CardC, H = 491): the grid's letters have offset 200 (slot 1957), the selected letter 600 (slot 2357, held to 2047), so
it is in front; before, both ended at the near plane and the grid was drawn over it. The world's polygons use the same
base: 1904 − ΣSZ / 32 (triangles 800424E4..8004252C, quads 800427A4: the last three vertices), held at 0.

**World-space objects take the offset too (2026-12-23).** Until then they were drawn at their real depth, so what the
game lifts over a surface by its offset alone fought with it or sank into it:
- Turtle Woods' rat pits (zones 26, 31, 34_uZ): the holes (SwarC subtype 2 → state 9, flat sprites, offset 0x30) lie
  exactly in the floor's plane. In the pits of 31 and 34 the visible part of a hole jumped between 11,000 and 234
  pixels from one frame to the next while the camera moved; now it is whole in every frame.
- The warp room's signs: the crystal (Cry1V) and gems (Ge10V) are FruiC objects in the world, offset +40, half sunk in
  the sign. Now they are in front of it. The crystal's glow (Cry2V, PartC, offset −40) is hidden by the sign, as in the
  game: its polygons' slots are 1389-1403, the sign's there 1421-1459, the crystal's 1471-1482.
- Also: Crash's shadow (+24) no longer disappears in uneven ground (1E, 21, 23), Ripper Roo's floor marks (06) show.
Modes 6 and 12 have two offsets (8001B488 → record words 0x12 / 0x13, 8004379C → scratch 240 / 244 / 248): obj+0x118 +
80062AD0 for the object, and + 80062AD4 for the part under the water (8003F59C: 244 where level − y < 0, else 248) or
for the reflection; mode 12 on another object than Crash: the reflection takes obj+0x118 − 200 (8001B64C). On the disc
AD0 / AD4 are 50 / −1000 in 1E (what is in the mud goes behind everything), 40 / −200 in 0A and 0D, 30 to 60 / −120 in
19, 20 and 21, 40 / −100 in 1D and 22, 0 / −100 on the ice (0E, 11, 13, 1D, 22). `ObjectDraw.order` / `under`; the
engine draws a mode 6 object in two halves (`uSplitPart`), each at its own depth. `test/mud.ts` checks Crash's two.
The game compares whole polygons by their average depth, the engine every pixel, so edges can still differ a little.

**Mode 6: objects in water** (8003FF14 same frame / 80040FC4 between frames; prep 800432F4 puts record words 0x15 /
0x16 / 0x17 in scratch 292 / 300 / 304: the water height (<< 4), a shift and a colour mask, from the object when
obj+0xAC bit 31 is set (obj+0x9C << 4, obj+0xA0, obj+0xA4), else from the zone's property 0x186 (80062A3C / A40 /
A44)). Each triangle is split at the water level like mode 19's cut, and both parts are drawn; the corners of the part
where level − y >= 0 have their colour words turned into (colour >> shift) & mask before the emitter (so before the
flash colour), by 8003FB24 / 80041784. Two ways to the level:
- obj+0x6C (the x turn) is 0: in model space (8003DEDC / 8003EF8C). Level = (scratch 292 − obj.y·16) / scale y
  (800437BC; scratch 252 is obj.y, written by 80043110), against the decoded vertices' y (8003DD14). When the level is
  under the frame's y offset (frame +2; between frames the two offsets averaged, 800436F4) the object is drawn as in
  mode 1 (the jump to 8003E36C / 8003F41C).
- obj+0x6C is not 0: in world units. Level = (scratch 292 − obj.y·16) >> 12 (800437F4), against the vertex's y after
  the object's matrix (8003FD14 decodes the vertex and turns it with the matrix of the data block, loaded as the GTE
  light matrix (8003FF78), then the camera's rotation is set again (80043074 / 80043110)). Drawn as in mode 1 when
  level + 362 < 0. Per triangle 80041218 (splits with 80041600 / 8004164C), the same as 8003F59C.
On the disc the zone values are shift 0 and mask FFFFFF (no change) except the sewers 0A and 23: shift 1, mask
7F7F7F, so what is under the water is drawn at half brightness (Crash wading in the sewer water). In the engine:
ObjectDraw.water (`objmesh.ts`), the shader picks the shifted colour where (level − y) >= 0 (`uSplit`, `uSplitRow`);
that is the same as the game's split, the colours being interpolated linearly either way. In `test/objects.ts`' 300
frames on the water levels, 1,934 draws took the model-space level and none the world-space one (the turned
objects in 0A, 0D and 23 were above the water then), so the world-space way is not checked against a real draw.

**Wading: mud and sewer water** (2026-12-22). The draw also tells the scripts who is in the water: 8004378C sets
status bit 0x800000 (obj+0xA8; $gp is the object in the draw code) for modes 8, 19 and mode 6 cut by the level, and
80043778 clears it for modes 1, 10, 12, 14 and mode 6 above the level. The draw queue is flushed after all objects
updated (8003DB94), so scripts see the bit a frame later. PartC state 25 (subtype 7, spawned by WillC while g[0] = 30
and others) waits for it on Crash, with zone flag 2 (g[119] = 8006CD4C), puts itself at the water level g[118]
(8006CD48) and, when Crash stands under it and the zone has flag 0x100000, sends him event 0x12: WilaC's states 7
(stand), 8 (step in), 9 (walk) and 10 (crouch), whose state flag 0x8000000 picks speed table 8005B8DC (top speed 300000
instead of 700000). Without the bit for 3 frames it sets his status 0x1000000 and he leaves the state. In Turtle Woods
(1E) the mud is in zones 06, 19, 32 and 33_uZ (flags 0x10001B); 0A, 0D and 23 have the same states. Ported in
`src/gool/water.ts` (`markInWater`, run before frame_end); before, nothing set the bit and Crash ran through mud at full
speed. `test/mud.ts` runs into 1E's first mud and out. 1E's demo, which runs through mud,
plays exactly as the original with it (section "Demos").

**Mode 10 and world renderer 0x800004: the dark levels** (zone flag 0x800004 (on the disc bit 4): levels 07, 0C, 25,
27). FUN_80020A24 sets the object default mode 80062ACC = 10, the world renderer 80044A70 and two light points from the
objects in 8006CC48 and 8006CD50 (GOOL globals; in 0C the first is the firefly, JuFcV): 80062A58 = (((y − camera y) >>
8) & 0xFFFE) << 16 | ((x − camera x) >> 8) & 0xFFFF, 80062A5C = (z − camera z) >> 8; 80062A60 / A64 the same for the
second; 0x80008000 / −0x8000 (far away) when the global is 0. The distance to a point is |dz| + |dy| + |dx|, dy and dx
from the packed words' difference (so y takes x's borrow), camera-relative in world units (the camera matrix's
translation, 80060788.., is g_cameraPos >> 8: camera_setup_matrices 80017BC4 → FUN_8004EDC8).
- Objects, mode 10 = mode 1's draw (8003E360 / 8003F410) with prep 80043324 (800433A4): per point 8000 − distance
  from the object, held at 0; amount = 4096 − both, held at 0, plus record word 0x10's amount (obj+0x26), held to
  4096, and to 3072 for g_player (8005F38C); the flash colour (record word 0x11) set to 0. So objects go toward black
  away from the lights, Crash never past three quarters. (Mode 18's prep 80043374 is the same without the cap.)
- World, 80044A70 (far colour 0, the points to scratch 124 / 128 / 136 / 140), per polygon 80044E48 (triangles) /
  80044EC0 (quads), per vertex 80044BB4: the polygon's first vertex picks the lights, one being used only when it is
  within 5600 of that vertex (the routine for the other vertices, t2, is 80044B00 both, 80044AA8 one (with the other
  point swapped in, 80044D48), 80044AA0 none). Each vertex then takes 4800 − its distance from each light used,
  held at 0. When no light reaches the first vertex and no vertex has y bit 2 or 3 (80044D68 tests them or'd), the
  polygon is sent as a flat black one without its texture (GPU 0x20 / 0x28, 80044D98 / 80044DFC). Per vertex
  (80044C88): y bit 3 adds 1227 (409, and the branch's delay slot adds 818 whatever bit 2 is); y bit 2 alone keeps
  the vertex's colour; then light 0 is black, 4096 or more the colour as it is, else DPCS toward black by 4096 −
  light. Skies are measured from the camera (no zone offset).
In the engine: `player.ts` writes the points before the objects run, `objmesh.ts` darkAmount, the world shader
(`uDarkLights`, `uDarkCam`, `vFlatBlack`), the world vertex format now carrying the polygon's first vertex and its
or'd flags (`worldmesh.ts`, WORLD_STRIDE 44). Checked in the browser on level 0C: the start's warp room (its vertices
have y bit 2) stays lit while Crash is darkened; in the jungle the ground around the firefly is lit and the rest fades
to black, and with "Fog and light" off everything is lit. `test/objects.ts`: 4,115 mode 10 draws in 07 0C 25 27.
Not compared with the real game.

**Emitter kind 2: additive** (8003FB84, 2026-12-23): kind 0 (same culls, flash and slot), but every polygon is added to
the picture: a textured one gets blend bits 1 in its record's word 1 (& ~0x600000 | 0x200000) and always GPU 0x36, an
untextured one GPU 0x32 followed by a texture page word (0xE1000A20, the same blend mode). Seen: the crate hologram
with the box count at the end of a level (0E: Bp10V at 55198, 9999, 54597, obj+0x122 = 2). Its script raises obj+0x26
toward black as Crash comes near, so it fades away and leaves the numbers; drawn as kind 0 it turned into a black
block over them. In the engine: `objmesh.ts` ADDITIVE_KIND (all polygons in the mesh's group 1), `worldview.ts`
uAdditive.

**Not yet:** emitter kind 1 (80040B44), not seen: kind 0 unless command bit 24, then the near fade of zone flag 0x40
(reach 728 from depth 600, toward black, skipped when all black) and always GPU 0x36.

## Ice walls and g[30] (2026-12-23)

camera_set_path's FUN_80020998 (called at 80020608 when the zone changed, after g_currentZone is stored and before
the last spawn queue run at 80020820) copies the zone's word +0x29C to 8006CBE8, the GOOL global g[30]. Scripts of 26
kinds read it, for two bits: 0x800 (side-view zones) and 0x400000 (WillC only). It is `runtime.ts` enterZone; before,
g[30] was always 0. (GOOL immediates are << 8, so `and pop, #8` in a listing tests 0x800.)

**The ice walls** (0E Snow Go's side-view part, 13): there the enemies and crates (PengC, SealC, PorcC, SmasC, BoxsC) do not take
render mode 12, the floor reflection, but spawn PartC subtype 28 (state 36), as WillC does for Crash. Each
frame, while g[30] & 0x800 and g[119] (the zone render flags) & 0x1000, it copies its parent's animation, place, turn
and scale with scale x negated, the yaw turned over and z = 2 · g[93] − z; g[93] (8006CCE4) is property 0x297's first
value, which is the ice height on floors and the wall's z here (−102400 = −400 in 0E). So the reflection is an ordinary
object behind the wall, seen through the wall's see-through polygons. `test/snowgo.ts` checks both this and the crate
hologram. Still not compared with the real game.

## Sprites and text (2026-12-19; Ghidra headless; `engine/src/sprites.ts`)

gool_object_render (8001ABF8) handles the other animation kinds (byte 0 of the record at obj+0xE8; the frame is
obj+0xEC >> 8). All three take their size shift from gool_object_transform: |scale x| / 0x6A8F; the quads are
`<< shift` larger and the matrix's scale `>> shift` smaller.

**Kind 2, a sprite.** Record: u8 2, u8 0, u16 frames, TPAG EID, then 16 bytes a frame: the colour word (RGB and the
GPU command byte: bit 1 semi-transparent, bit 0 raw texture) and a 12-byte texture record (as the models' item 4).
gool_object_render patches the frame's record (texture_records_patch 80018474) and queues a draw record of 0xB words:
[1] the transform setup, [2] / [3] the prep and draw for render mode m = obj+0x121, else 3 for draw kinds 6 / 13, else
80062ADC (3) (tables 8005B75C / 8005B708: mode 3 is 8003DD0C `jr ra` / 80044830), [4] obj, [5] its data block, [7]
the frame (rec + 8 + 16·f), [8] the flash amount obj+0x26, [9] the size shift, [10] the flash colour (obj+0x3A/3C/3E
packed << 20, << 12, << 4). The draw 80044830 makes one POLY_FT4 at z 0: corners (−s, s), (s, s), (−s, −s), (s, −s),
s = 200 << shift, taking uvA..uvD; when the flash amount's low half is not 0 the colour goes DPCS toward the flash
colour (as models). Every sprite on the disc is drawn in mode 3.

The matrix is the object's (gool_object_transform; sprites get the default draw kind 80062AE0 = 4 when 8005B690 has
none for theirs), but the transform setup decides the space: 800443EC (kind 2), 800444BC (4), 80044594 (7) and
800444E0 (12) put 80043090 on the object's matrix (row 2 × −160 >> 8, row 3 negated) as the whole rotation, with no
camera rotation, and 80043110's camera-relative translation: the sprite faces the screen, turned only by its own
rotation. 80044558 (6, 13) and 800446F0 (11, 14) do the same in screen space (as models). The others multiply the
camera's matrix by the object's (a sprite in the world's axes). 800444E0, and 80044468 / 800447DC for models, also add
a depth fade to the flash amount (TRZ less 16(v1), << 8(v1), held to 4096) toward the colour 4(v1): "Objects fade with
the world" under "Depth cue" above.

**Kind 5, a sprite of pieces.** Record: u8 5, u8 0, u16 frames, TPAG EID, u32 pieces, then frames × pieces × 0x18:
colour word, texture record, s16 x0, y0, x1, y1. The draw record (0xC words: [2] 8005B770 = 8003DD0C, [3] 8005B71C =
8004380C, [7] the record, [0xB] the frame) draws each piece as a POLY_FT4 (x0, y1), (x1, y1), (x0, y0), (x1, y0),
uvA..uvD, with no shift on the corners. Seen in no level during the tests.

**Kind 4, text** (text_draw 8001BD84, called with an alignment: 0 centred if obj+0xAC & 0x400, else −1 right-aligned if
& 0x200000, else 1 from the left). Record: u8 4, u8 0, u16 strings, u32 ?, u32 the default font, then the NUL-separated
printf strings; the frame picks one. The font is item 5 of the object's animation entry (obj+0xC) at word offset
obj+0x108 >> 8, else the record's. sprintf (80049254) takes the four words under the GOOL stack top (obj+0xBC − 8,
−0xC, −0x10, −0x14); trailing spaces go (the first character stays). Font record: u8 3, u8 0, u16 glyphs (0x5A), TPAG
EID, then 0x14 bytes a character from the space: colour word (0: not drawn), texture record, s16 advance, s16 offset
up. The space's offset (font+0x1A) is the line height (420); the '&' glyph (font+0x80) is the box.

text_layout (8001B83C) walks the string from x = x0, y = 0 (y up): each character's quad is w × h (400 × 400 unless set)
`<< shift`, its top at y + offset `<< shift`, then x moves by the advance `<< shift`. Markup after '~': `n` or `%` new
line (x back, y down a line), `l` down a line, `pN` plural (skips the next character when stack word N, at obj+0xBC −
(N − '.')·4, is 1), `sxN~` / `syN~` this glyph's size, `xN~` / `yN~` move the pen (not shifted), `c0` / `c1` colours
off / on; any other pair is skipped. '\n' is a new line, '&' ends the string. Centred and right-aligned text is laid out
once without drawing for its width (x0 = −width / 2 or −width). text_glyph_draw (800186D8) queues a POLY_GT4 (command
| 0x3C) with corners (x0, top), (x1, top), (x0, bottom), (x1, bottom) taking uvA..uvD; with colours on (the default)
corner i is the glyph's RGB × obj+0x28 + 6i (three s16) >> 7, cut to a byte (so 400 gives 0x90 and 511 gives 0xFF),
else the glyph's colour word on all four. Ordering-table slot: obj+0x118 + 0x800 − H / 2 − (SZ1 + SZ2 + SZ3) / 32.
With obj+0xAC & 0x4000000, text_box_draw (8001856C) adds the '&' glyph's POLY_FT4 (its own colour; on the disc grey
0x14, subtractive) over the drawn glyphs' bounds widened by 100 each side, 10 slots behind.

text_matrix (8003D3CC) builds the matrix itself: angles x, y, z = obj+0x6C, +0x70, +0x74, scale obj+0x78.. >> shift;
rows 1 and 2 of Rz·Rx·Ry-like products (worked out step by step in sprites.ts textGteMatrix), row 2 × −5/8, row 3
zero (the text is flat at its place's depth). Draw kinds 6 and 7 are screen space: translation (x >> 8, −y >> 8, H).
Otherwise the place is camera-relative through the camera matrix (800607D4; position at 8006083C), x and y angles less
the camera's (held to ±2000), z angle less the camera's, and it is drawn only between z = 80060884 and 12000. In the
engine the camera angles come from g_cameraRot (80060800): **unverified**, and no text in world space was seen in the
tests (counted).

In the engine: `sprites.ts` builds each sprite, piece set or string as flat quads with their own texture records
(`flatMesh`: a quad whose command lacks the semi-transparency bit gets blend bits 3, as the GPU only blends with the
bit); `objmesh.ts` objectDraws hands kinds 2, 4, 5 to it; `worldview.ts` draws the facing ones (ObjectDraw.facing) with
the rotation in camera axes and the translation turned by the view, screen ones as the screen-space models. Checked:
`test/objects.ts` (63,497 sprite and text draws over every level, all with their TPAG in the level), and in the browser
the title (3C: the Sony, Universal and Naughty Dog screens, NEW GAME / LOAD GAME), the warp room's memory card menu
(02: LOAD GAME, the four slots, CANCEL, the boxes; its "ICON 1-4" boxes are the TPAG's own placeholders, which the
game overwrites with each slot's level picture: section "Picture streams"), the intro's ONE YEAR LATER (1C) and the wumpa fruit (1A).
Not compared with the real game. (The faint lighter rectangle once noted around the Universal logo, 3C, is not seen
since its seams were fixed on 2026-12-22.)

## Sound (2026-12-19; Ghidra headless; `engine/src/audio/gamesound.ts`, run on every level by `engine/test/sound.ts`)

Crash 2 keeps Crash 1's libsnd setup (a VAB per level, SEP sequences, the SPU's 24 voices) but has its own sound effect
code, rewritten around 0x50-byte voice records. The engine plays it on Crash 1's software SPU and sequencer
(`audio/spu.ts`, `music.ts`, `host.ts`, `worklet.ts`, unchanged); `gamesound.ts` is the game's side, run inside the GOOL
runtime even with no browser audio (the Node tests), so the handles and "is it playing" answers the scripts read are the
same everywhere.

**Entries** (checked on every level, 0 mismatches):
- ADIO (type 12): one item of PS-ADPCM (the first 16-byte block zero), kept in SPU memory while the level is open.
  Handlers: slot 0 sound_system_init 800324A8, slot 4 close 80032588.
- SDIO (type 20): one 64304-byte item, one per chunk of type 5 (99 in level 02, 12 in 1C); no handlers, the game streams
  them into SPU memory before the key-on (voice flags 0x7000: 1 waiting for the entry, 2 for its page, 3 ready). Here every
  entry is in memory, so a streamed sound starts at the next sound_update (latency not emulated).
- MIDI (type 13): item 0 = [u32 sequence count, the EID of the entry whose item 1 is the VH, 7 INST EIDs]; item 2 the SEP.
  The second sequence (1806 bytes, the same in every level) is Aku Aku's tune. Handlers: slot 0 music_init 80033D10, slot
  4 close 80034394.
- INST: item 0 = [u32 index, size], item 1 a part of the VAB body; the VH's body size equals the parts' total.
- Zone header +0x2A4: the zone's MIDI EID (the null EID in some 1C and 3B zones).

**Voice records** at 8005F4EC + 0x50 n (n from 8005F304, the first effect voice: 0x12 in levels 2, 5-9, 0x10, 0x12,
0x19, 0x1A, 0x20, 0x26; 0xC in 0xF; 0x11 in 0x17, 0x18, 0x1B; else 0x10; the voices below are the music's), template at
8005FC80 (FUN_800323AC resets it). +0 handle, +4 flags (1 stop, 2 stop when the fades end, 4 the next value is a fade
target, 8 playing, 0x10 delayed, 0x40 / 0x80 volume / pitch fades, 0x200 follow the object, 0x400 / 0x800 voice modes,
0x7000 stream state, 0x8000 waiting, bits 16-21 the voice), +8 object, +0xC sample, +0x10 the sample to play next,
+0x14 page, +0x18 times to play, +0x19 priority, +0x1A volume (s16), +0x1C delay, +0x1E pitch (0x1000 = 44100 Hz),
+0x20 the place in camera space, +0x2C in the world, +0x38 / +0x3A fade targets, +0x3C / +0x40 volume fade frames and
step, +0x44 / +0x48 the pitch's.

**sound_play 80032B7C** (opcode 0x41; handle to obj+0x12C): 0 when the effects option (8006CBF8) is 0, or when neither
g_updateMask has 0x1000 nor the object has state flag 0x100000 (it runs through a pause). The voice picker 800328D4 takes
a free voice, else the quietest of the lowest priority (none if that is above the new sound's); the sample lookup FUN_80032A98 (−14: not in the level, play returns −1). Volume
× 8005F2E8 >> 14; objects drawn on screen (obj+0x120 byte 6 or 7) are not panned; pitch × 8006CD2C >> 12 (0x1000, set
at boot by 80015770; 0x1016 on some consoles). Key-on unless flags & 0x8010; handles count from 8005F2E0.

**sound_control 80032F18** (opcode 0x42; switch table 80010590): target 0 the template, −1 every sound of the object,
else a handle (−1 back when it is gone: scripts test this). Ops 0 volume, 1 pitch, 2 world place (turned into camera
space over the operand), 3 camera-space place, 4 times to play, 5 object, 6 fade frames (8005F244), 7 delay, 8 / 9
follow on / off, 10 / 11 voice modes, 12 priority, 13 the next sample (no operand: is there one), 14 with 0x100: has it
started; op bit 31 stop, 30 stop when the fades end, 29 fade to the value.

**Release** FUN_80032808 (an object removed, from FUN_80019BBC): fade frames 60, control(handle, stop after the fades,
volume 0), then object 0 and priority 0. The op is 0x40000000 without 0x20000000, so the volume goes to 0 at once, with
no fade: a box's break sound (brk0A, about 20 frames) stops with the box, 14 frames in. That is the game's own doing.

**Panning** 8003264C: the camera-space place (FUN_8001EC2C(p, out, 1): matrix 800607D4 and position 8006083C, copies of
80060774 and g_cameraPos but in zones with flag 0x1000; out x<<8, −y<<8, z<<8); x = p.x/32, z = (p.z − 0x4B000)/32,
d = (x² + z²) >> 13 (64-bit, FUN_8003BEA8). Full volume below d = 0x8000; else c = cos(atan2(z, x)), v = vol × 0x8000 / d,
left (v + v(0x1000 − c)) >> 11, right (v + v(c + 0x1000)) >> 11, each at most vol. Mono (8006CBF4) skips the split.

**sound_update 800334A0** (frame_end, 80016790): the options' volume changes; music_update (zone header +0x2A4); the master
fade (8005F2FC level, 8005F300 step, s16; SsSetMVol(level >> 7)); main_loop's pause signal 8005F18C (1: step −0x222, and
Aku Aku's tune pauses if it plays; −1: step +0x667, replay); then each voice: delay, repeats, the next sample, fades,
following its object, stopping (FUN_80033448). The SPU key status (SpuGetAllKeysStatus) is worked out from the sample
lengths: a voice ends once it has played to its end block (1470 samples × pitch a frame).

**Music**: camera_set_path's FUN_80020998 calls FUN_80034238 when the zone changed (unless the path's flags have 4):
state 0 → 1. music_update 80034254: 1 load, 2 loading, 3 playing, 4 fading out (decrescendo, 30 ticks) before the next
zone's music. music_load 80033EE0 waits 3 frames, opens the VAB once per level (the first music's), opens the SEP and
plays sequence 0; later music fades in (crescendo, 30 ticks). SsSetTickMode(1): 60 ticks a second. FUN_800343CC sets a
sequence's volume (sequence 1, Aku Aku's, at 8005F308). Game command 6 (FUN_80033DE0, the word at the operand): Aku Aku's
tune on (the level's sequence pauses, sequence 1 plays at full volume) or off (sequence 1 stops, sequence 0 replays).
Command 5 (FUN_80033DD0): 8005F300 = −0x2AA, the master fading out. Reverb is never turned on (no write sets the SPU
control register's reverb bit); FUN_80031578 is the random number (seed 8005F224 × 0x41C64E6D + 0x3039).

**Checked:** `test/sound.ts` plays 20 seconds of each level (Crash walking, jumping, spinning): 36 of 38 load their music
(1C and 3B start in zones with none), all play sound effects, no key-on without its sample, 0 problems. The other tests'
counts are unchanged but one: 0F draws 56 fewer sprites in 300 frames, as LighC's lightning asks sound_control 13 whether
its thunder still plays and now hears −1 when it ended. In the browser (0A) the music plays, the pause fades it to
silence and unpausing brings it back. Command 6 checked by calling it in Node on 0A. Not compared with the real game:
how it sounds, the panning against hardware, the streamed sounds' delay.

**A SEP's meta events have no length byte** (2026-12-25). libsnd's event reader 80055C58 reads FF, the type, and for
anything but 2F (the end) calls 80054030, which takes three bytes as the tempo; the running status (slot +0x16) covers
FF too. Only two tunes have tempo changes: So0iM (levels 12 and 1A, three) and So01M (the title, one). The sequencer read
a length as in a MIDI file, skipped five bytes too many in So0iM and lost its place: almost no new notes for about 75 s
and those on held, the "frozen" music of Rock It. `engine/test/music.ts` reads every sequence to its end mark and plays
each 12 minutes: 33 entries, 57 sequences, at most 0.7 s without a new note.

**Sounds cut off before their end** (2026-12-25, fixed). frame_end calls sound_update (80016790) before it waits for the
drawing, so a sound started in a frame has hardly played when its voice's status is first read. The engine counted that
frame as played, and a key-off then cut every effect one frame early (a click at the end of the spin, spn0A and !sp0A),
or up to three when the page runs several game frames at once to catch up. Now the first update counts nothing, and a
sample that is over by the count gets an "end" message: `Spu.playOut` plays what is left of it beside the voices.
`engine/test/soundends.ts` checks it with one, two and three game frames at a time.

**Level 12 and 1A have six effect voices** (0x12-0x17) and the space scenes fill them: the wind SBLEA and the engine JstTA
(priority 255; an engine sound told to stop keeps its voice while any earlier voice still fades, as 80033C18 skips the
stop), SGuTA 200, the spin 160, !sp0A 144. A box's 160 is refused when all six are above it, and half the time when the
quietest of its equals is louder than 0x7FF (800328D4). In 16 simulated flights (7000 frames each) all 25 boxes broken
were heard; one con0A was refused. The limit is the original's, kept as it is.

## Jetpack (2026-12-25; GOOL scripts; `engine/src/jetpack.ts`, `engine/test/jetpack.ts`)

Levels 12, 1A and 07 have the jetpack script WiliC (WillC's states 78 on). Its up and down go through v102, set each
frame at code 18C from bit 0 of g[32] (8006CBF0): clear 8, set -8; the movement and the choice of animation both use
it. The bit is the game's own option, "PAD: FLIGHT" (clear, the default: up dives) or "PAD: DIRECT" (set: up climbs),
which DispC states 14 / 15 show in the pause menu's Options only in those three levels (g[0] = 18, 26, 7) and flip with
X. CardC keeps the whole word in a save slot (word 166); a new game clears it.

**Departure from the original, asked for by the user:** the engine starts on DIRECT. The Jetpack list in play.html's menu
and on the developer page picks one (kept in localStorage `crash2-engine.jetpack`); `Player.jetpackDirect` writes the
bit, a change made while the game is paused (its own Options) becomes the setting, and any other change (new game,
loaded save) gives way to it. Without a setting (the Node tests) the game's bit is left alone.

## Memory card (2026-12-20; Ghidra headless; `engine/src/gool/cardmanager.ts`, `memcard.ts` CardPort)

Crash 2 keeps one card manager struct, 0x11F4 bytes, pointed to by 8005F264 (gp+232). Only the warp room has one:
nsf_open's graphics setup FUN_800161F8 calls FUN_80036368 when the level is 2 (allocate, g[94] 8006CCE8 = struct +
0x6F4, flags |= 0x10 "new card" from 8005F268, reset(4), clear the game slots), and the close FUN_800162FC calls
FUN_800363D0 (8005F268 = (flags >> 4) & 1, pointer = 0). The first 0x6F4 bytes are laid out like Crash 1's card driver:
+0 state, +4 flags, +8 slot count, +0xC target, +0x10 time limit, +0x14 tries, +0x18 probe, +0x1C directory retries,
+0x20 directory size, +0x24 next file, +0x28 slot records (0x4C bytes each), +0x49C the directory (0x28-byte entries,
a 20-byte name). +0x6F4: four game slots of 0x2A4 bytes ({+4 1 when empty, +0xC the name "EMPTY", +0x20 99, +0x2C 5,
+0x58 / +0x5C 0xFF, +0x60 0x200 bytes of progress copied from 80069718}); slot 0's +0x24 keeps a checksum (0x12345678 +
the sum of the 0x2A4 words, +0x718 taken as 0) and +0x260 a random key; FUN_80036A84 ("encrypt") is empty.

Each frame frame_end runs FUN_800345C8 after sound_update while g_updateMask has 0x200000 (CardC's state 0 sets it in
g[4]). It steps the state: 0 idle FUN_800346E8 (polls the card, a swap sets 0x10), 1 FUN_80034898 (reads the
directory), 3 FUN_800359F0 (format), 4 FUN_80034810, 5 FUN_80034BB8 (reads one file a frame; only the last game file
counts: its 22 frames go into +0x6F4 and FUN_800369F4 checks them), 6-8 FUN_80035444 (save). Then g[59] (8006CC5C) =
flags and g[61] (8006CC64) = slot count. Flags: 1 busy, 2 failed, 4 no card, 8 unformatted, 0x10 new card, 0x20 kept
by reset, 0x40 full with no game file (FUN_80035E7C), 0x80 the game's file was damaged. Helpers: FUN_80036084 set /
FUN_800360AC clear, FUN_800360CC set state (0 clears busy, others set it; 0, 1, 4 set the probe), FUN_80035A7C timer,
FUN_80035A94 timed out (limit <= tries++), FUN_80036324 reset(x), FUN_80035FD8 read directory, FUN_80035D48 sorts the
game's files last by name, FUN_80036850 writes the slot names into strings 0-3 of the text record g[80] (8006CCB0)
through FUN_800175D8 (characters below 0x20 → space, { → (, } → ), ~ → {, % → }, & → _, padded with spaces). The waits
on the card's events (FUN_80035AB8, FUN_80035BB8) draw rand(999) (FUN_80031578, seed 8005F224 = seed·0x41C64E6D +
12345) each time they poll.

GOOL misc 15 calls FUN_8003670C(kind, value) and keeps the result in obj+0xD4: 2 clear 0x80; 3 save (needs flags &
0xD = 0, else flag 2; target the game's slot or the slot count; state 6, timer 0x20); 5 format (from state 0 only);
7 / 8 card / no-card checks; 10 reset((flags & 0x10) | 4), 1 with no manager; 12 write sector 0 as FF FF and zeros
(unformats; only CardC state 8); 13 progress → slot p, then the names; 14 slot p → progress and its name → 8005C500,
g[23] (8006CBCC) = 8005C500; 15 clear slot p, then the names; 16 slot p's name → 8005C500; 17 8005C500 → slot p's
name, then the names; 18 compares the two names; anything else 1.

The save file is "BASCUS-94154" + %02d (the last game file's number + 1, at most 99) + %06d (rand(999999), kept at
8005F31C): a title frame ("SC", 0x13 (three icon frames), 1 save block, "Crash Bandicoot 2" in Shift-JIS, palette at +0x60), three icon
frames from the sprite record g[81] (8006CCB4, frames 0, 0, 1, through FUN_800176DC mode 2 and FUN_80017380), then the
22 frames from +0x6F4. 8005F314 / 8005F318 mark created / writing; FUN_80034AC4 handles a failed save.

CardC (level 02): state 1 calls kind 10, waits 4 frames and picks by g[59]: 2 → state 2, 4 → state 4 (no card), 8 →
state 5 (unformatted; state 6 asks, the cursor on "no" 503, its pad ignored for 60 frames; "yes" 502 → state 7,
format), 1 → state 9 (busy, waits), else state 14 (the four slots and CANCEL). A slot → state 11 (LOAD GAME / SAVE
GAME / DELETE GAME / EXIT, only SAVE and EXIT for an empty slot); SAVE → 12 → 15, the name screen: the typed name is
kept four characters to a word in v77-v81 and drawn with %s; DONE (v66 = 7) → state 10, which saves. LOAD reopens
level 02 with the slot's progress. The slot boxes' "ICON 1-4" are placeholders: CardC opens a stream per slot (opcode
0x4A) and draws the slot's level picture over them (0x4D; section "Picture streams").

Engine: `CardManager` keeps the struct in the runtime's RAM and runs the same states; `CardPort` stands for the card
slot (results 2 frames after a request with a card in it, TIMEOUT after 8 without, NEWCARD after a swap). The text
draw's %s now reads the string its argument points at (`sprites.ts`), which the name screen needs. Checked in Node
(`test/_probe`, removed) and in the browser: no card (state 4, X closes it, Crash free), an unformatted card (format,
then the empty slot list), a blank card (the slot list, the name screen, a save "TEST", read back after a page reload
and loaded: level 02 reopens with no switch loop). Not checked: DELETE GAME, a full card, a damaged save, a card
pulled out mid-save, the real game in DuckStation, and the save file read by another emulator.

## Picture streams (2026-12-20; Ghidra headless; `engine/src/gool/streams.ts`, every VIDO entry by `engine/test/streams.ts`)

GOOL opcodes 0x4A-0x4D work on "streams": banks of small pictures in VIDO entries (type 21). There is no video: a
script seeks a stream to a frame and uploads that frame into VRAM.

**The pool.** The VIDO type's handler record (8005B42C) makes it at level open (slot 0, FUN_80027A38) and frees it at
close (slot 4, FUN_80027B9C). Only levels 2 and 0x3C (g_levelId 8005F3EC) get one: 5 stream records of 0x54 bytes
(80069338, count 80069334) and one block of 5 × 0x1600 + 0x4210 bytes (raw pointer 8006933C), 16-aligned: +0 the
LZSS window (80069350, 4 KB), +0x1000 / +0x2000 two unpack buffers (80069348 / 8006934C), +0x2200 a colour work
buffer (80069354), the rest for the streams' own buffers (next 80069344, free 80069340). 80069358 is the stream
decoded into VRAM for the full screen.

**The entry.** Item 0 is the header: byte 0 flags (1: full screen), u16 width, then 3 bits depth (byte 3 >> 5, × 4:
4 / 8 / 16 / 24) and 13 bits height, all big-endian. Then items with top bits 1, a palette (method in bits 0-2,
packed from +4), and top bits 2, a frame. Frame kind (bits 3-5) 0: the whole frame packed from +1 (method 0: the
frame is unchanged); kind 1: a change. In a change the new pixels are packed from +4 (method in byte 0) and a bit
mask at the offset in bytes 2-3 (method in byte 1 bits 0-2; byte 1 bit 3: the mask is stored column by column). Each
mask byte covers 8 pixels in a row, high bit first; a set bit takes the next new pixel (FUN_80027500).

**Unpack methods** (FUN_80027420): 1 raw (u16 length, the bytes); 2 run-length (FUN_80027C00: a signed count c,
c < 0 copy −c bytes, −128 with a u16 count; c > 0 repeat the next byte c + 1 times; 0 a u16 count, 0 ends); 3 LZSS
(FUN_80027CD0: u32 length of the flag bytes, the flags, then the data; flag bit 1 a literal, 0 a two-byte reference,
(high nibble) + 2 bytes from 12-bit window offset, 0 ends; the window is written from position 1 and kept between
calls).

**Opening.** FUN_80027664 (0x4A) finds the header and counts the frames. FUN_800277A8 takes a free record and room
for one frame: row bytes w × 2 (depth 16), w × 3 (24), w / 2 with a 0x20-byte palette (4), else w with a 0x200-byte
palette. The record: +0 frame decoded << 8 (−1 << 8 none), +4 frame count << 8, +8 used, +0xC closed, +0x10 size,
+0x14 next item, +0x18 w, +0x1C h, +0x20 depth, +0x24 full screen, +0x28 row, +0x2C frame bytes, +0x30 palette
bytes, +0x34 pixels, +0x38 palette, +0x3C..+0x48 the shared buffers, +0x4C the entry reference, +0x50 the entry.
A full-screen stream becomes 80069358, and FUN_80026EF4 decodes every frame at once into VRAM at (0, 256 + frame ×
h), colours through the frame's palette. It also holds VRAM slots 8, 9, 12, 13 (FUN_80013A54).

**Seek, close, draw.**
- FUN_800270C4 (0x4C): clamps the target to the frames, rewinds (FUN_8002719C) when it lies behind, and decodes
  forward (FUN_800271D8, item by item, FUN_800272A4 per item). It returns 0x100 (new pixels) | 0x200 (new palette),
  kept in obj+0xD4.
- FUN_800278F8 (0x4B): closes; FUN_80027980 frees closed records from the end of the pool, like a stack.
- FUN_80027600 (0x4D): pops the stream and an animation offset; the sprite record is the GOOL entry's animation items
  (entry +0x24) + offset >> 8 words. With flags 0x200 it uploads the palette and with 0x100 the pixels
  (FUN_800176DC mode 1, LoadImage), to the rectangles FUN_80017380 gives for the record's frame: the texels at the
  texture page's x + lowest u, lowest v; the palette at the CLUT word's x, y, 16 or 256 wide.

**frame_end**, with g_updateMask 0x40000 and once 800675AC (2 after a level switch) has counted down to 0, copies
VRAM (0, 264), the full-screen stream's width × 240, into the frame being drawn before DrawOTag (FUN_8002706C,
MoveImage). The picture then sits under everything else.

**On the disc:**
- **02:** ic12D / ic22D, 17 level pictures each (64 × 64, 8-bit, a palette per frame, RLE). CardC shows the slot's
  level (slot +8; ic22D from 17 on) in each save slot box: record 0's frames 0-3 in Car1T, over the "ICON 1-4"
  placeholders. wdr0D is a 33-frame warp ring (LZSS changes): CHeOC state 16 opens it in g[126] and its subtype-10
  children seek it each frame and draw it into record 0xF6 (Car1T rows 64-127). The rings that show it (CHeOC
  subtype 7, five depths, anim +0x3D8) stay hidden while their v64, copied from their parent, is 0; the parent
  picks the portals to light from the camera yaw g[41] (section "Warp room portals").
- **3C:** bwrnD, 512 × 8 × 32 frames, full screen: an anti-piracy warning. TitOC state 5 opens it and shows it for
  150 frames (X / Start after 60). Only subtype 24 starts in state 5, and no script spawns subtype 24, so the NTSC-U
  title never shows it.
- **15, 24:** DirnD, 19 frames of 16 × 16 raw; no script opens it: they are the raised ground's maps (section "Zone
  render flags").

**Engine.** `StreamPool` keeps the pool, the records and the buffers in the runtime's RAM and decodes as the game
does. The engine has no VRAM: a draw writes into the bytes of the texture page the sprite record names, at the
frame's place within the page, and the 3D view uploads that page again. The page bytes are put back when the level
closes. The full-screen picture goes into a 1024 × 512 VRAM copy, which the view draws under the frame while
frame_end would copy it.

**Checked:**
- `test/streams.ts`: every frame of the 6 VIDO entries decodes, seeks back and past the end work, and closing frees
  the pool. Level 02's scripts write Car1T every frame.
- The decoded banks, written out as pictures: clean level pictures, the warp ring, the warning screen.
- In the browser: the save slot boxes show the level pictures (the saved slot's level, ic12D frame 0 for the empty
  ones), on the slot list and on the LOAD/SAVE screen.
- The full-screen copy, forced once by spawning TitOC subtype 24 by hand (a check of the drawing, not game
  behaviour): the warning under the title's own text.

**Not checked:** the real game (DuckStation); the portal rings in view.

## Demos (2026-12-22; Ghidra headless; `engine/src/gool/runtime.ts` demoPick / demoStart / demoPad, `engine/test/demo.ts`)

Left alone, the title (3C, GamOC) asks for a level with g_gameMode (8006CBB4, g[17]) = 0x600. It goes round 1E, 21, 0E,
12, 23, 1D, 09 by g[114]; these are the seven levels with a PBAK entry.

- **Choosing:** zdat_level_start calls FUN_8002FE58, which finds the PBAK entry (type 0x13, name "pb" + digit + level
  character + "B") and puts it in g_pendingDemo 8005F388, with 800675AC = -1 and 8006CD14 = 3. The engine does this
  before preloadCommon, because the fade in there depends on g_gameMode.
- **Starting:** `demo_start` 8002FDCC and FUN_8002FCF8, the frame after the load: mode 2, the recorded checkpoint
  record, Crash's box, the random seed (8005F220) and g_gameTimer.
- **Playing:** pad_update 800158E0 takes the held buttons and the clock from the records. FUN_80016F04 turns the clock
  step into dt: 0x11, 0x22 or 0x33, longer steps as they are.
- **Ending:** on the last record or a button in 0x9F0: mode 4 (fade out), then event 0xE00 to the "DEMO" caption (DispC
  subtype 8, g[76] 8006CCA0), which goes back to 3C with g_gameMode 0x600 and g[10] = 6.

PBAK item: +0 record count, +4 seed, +8 level, +0xC g_gameTimer, +0x10 checkpoint record (0x1060 bytes), +0x1070 clock,
+0x1074 Crash's box (6 words), +0x108C first dt, +0x1090 the records (clock, held buttons).

**The same as the original, frame by frame (2026-12-26).** All seven were compared with the real game in DuckStation:
its GDB server stopped it at every pad_update (800158E0) of every demo, and the globals, the object pool (0x60 of 0x23C)
and Crash's object were set beside ours at the same point. Crash's place, state and speeds are the same on every frame;
the real demos themselves end with Crash's death in 09 (frame 547), 0E (1027), 12 (1036), 1E (618) and 23 (755).
`test/demo.ts` holds the real frame counts, deaths and end positions. What was wrong:

- **The four that drifted:** FUN_8002FCF8 clears 8006CC00 (deaths in a row) after the restore. The engine cleared
  8006CB84 (g[5], restores) instead. WillC's warp-in (state 69) looks at g[5], and with 0 it made one effect more, which
  took an object slot and random numbers; everything after that ran differently.
- **g[79] (8006CCAC) was never set.** gool_update_all copies g_gameTimer into it each frame (8001C2DC). Crates and
  platforms that swing or circle (BoxsC's sub @000, PlatC, RivOC) take their place from it, so in the engine they hung
  still, in normal play too (Plant Food 21: crates 39, 40, 43, 44).
- g[43] (8006CC1C, ticks since the frame began) is 0x11 in demos; scripts only use it to make fewer particles on slow
  frames. g[96] (8006CCF0) counts every frame, paused or not (80016480).
- **Camera:** its blends (8005B9C4 on, 0x155 ticks) run by the frame clock, which the recording replaces, so a blend
  ends at once when the clock jumps. A level's first camera turn starts from the angles the level before left
  (g_cameraRot 80060800).

What still differs, and why:

- Scripts that wait for the CD (0x44 cmd 3) go on some frames later in the real game: 09 frame 569 and 1D frame 1049,
  seen in the second random numbers (8005F29C, which the recordings do not hold) and three particles of 09.
- The loose pieces of a zone go when the camera leaves its neighbours, not when its page leaves memory (section on
  zones): 0E frame 198, one particle.
- Effects made during the load keep the title's g_frameCount as their start in the real game, because the demo sets the
  clock back: 1E frame 454 and 23 frame 242, a status bit of Crash (0x1000000).

## Stars, rain, snow, and the title's draw order (2026-12-22; machine code; `engine/src/effects.ts`, `worldview.ts`, `engine/test/effects.ts`)

main_loop (80011CDC-80011D78) draws two particle fields after the world and before gool_update_all, while g_updateMask
has 1 or 0x20000000 and the field's count is not 0. Both start the same random numbers again every frame (at =
0x30125400, s6 = 0x493583FE; each step gives eight new bits in the top byte) and loop count + 1 times.

**Streaks, 80044F54 (zone flag 0x10).** Semi-transparent lines (LINE_G2) from where a point was last frame to where it
is now, in a box of 0x2000 × 0x1000 × 0x2000 that repeats around the camera; a point that came round the box this frame
is not drawn. Settings (FUN_80020A24): property 0x1B5, s16, interpolated: step x, y, z (taken off the position
80062A74 / A76 / A78 each frame that is not paused; the last one is kept in A6C / A6E / A70), count, y offset (A88), OT
slot (A8C). The count goes through g[88] (8006CCD0): the 1E and 0F script LighC scales a sound's volume by it, which was silent
before. With g_updateMask 0x10000000 the step and the count are the scripts' g[85]-g[88]. Property 0x1B6: colour at the
old end, colour at the new end, draw mode word (its bits 5-6 are the blend mode).
- 3C: step (2, 80, 0), 1000, −4000, slot 10, additive: the stars. 0E, 1D: snow, additive; 25: averaged; 0F, 1E: rain,
  a quarter added. The levels' slot is 1904: in front of everything.
- The rotation is whatever the GTE holds: the camera matrix 80060774 with a world drawn (80011BB4); without one, what
  camera_setup_matrices left, 80060754 before its yaw product (roll and pitch only, no −5/8, z not negated).

**Dots, 80045218 (zone flag 0x400000).** 1×1 opaque greys (random byte | 0x40) in fixed directions. Property 0x2AA:
count (AA0), y offset (A94), OT slot (A9C), shift down of y (A98). 02: slot 575; 07: 0; 28: 1 and 900; 29: 900.

Engine: `Player.frame` steps the settings in RAM and makes both fields in the game's own pixels (512 × 216); the view draws
them one PS1 pixel wide. World and object polygons use slot 1904 − (SZ1 + SZ2 + SZ3) / 32, so a slot is the depth
(1904 − slot) · 32 / 3 for the depth test; slots 0 and 1 are drawn right after the sky, before the world.

**H in RAM.** camera_set_path's projection distance is now written to 80060884 each frame. Before, vector sub-op 1
(FUN_8001ED60) read whatever the executable starts with, also where property 0x130 gives another distance.

**The title's draw order.** With no world drawn (3C), the pictures are flat parts nearly in one plane, ordered by obj+0x118
alone (the Naughty Dog logo: −60 to +284), so the depth buffer hid the paws and made the parts flicker. `drawOrdered`
sorts these objects' polygons by OT slot, as the game does; levels with a world keep the depth buffer. Within a slot the
first polygon added ends on top. Order of adding: the fields, text (at once, with slot obj+0x118 + 0x800 − H / 2 −
ΣSZ / 32, 800186D8 / 8001856C), then the object queue from the last queued to the first (gool_object_render links each in
front at nextFrame + 0x2088; 8003DB94 walks it), each in its command list's order. A polygon with a vertex at SZ <= 0 is
dropped (8003EBD0-8003EBE4).

**The Universal logo's seams.** UI1YV's 60 triangles share exact corners. The view's picture is antialiased, and a pixel
whose middle lies outside a triangle read the texel past the tile's edge. The texture coordinates are now taken inside
the covered part (`centroid`), which holds for every textured polygon of the engine.

Seen in the browser: the title sequence from the Sony screen to NEW GAME / LOAD GAME, the rain in 1E, the snow in 0E, the
dots in 02, 07 and 28. Not compared with the real game. The thin lines in the flash over "DOG" are the models
DD1YV / DD2YV (light walls rising from the letters' outlines, seen edge on).

## Game page (2026-12-22; `engine/play.html`, `play.ts`, `session.ts` startLevel, `gamefiles.ts`)

- The page reads the disc image, keeps the files in IndexedDB "crash2-engine-game" (apart from the Crash 1 page's) and
  starts level 0x3C with nothing carried over, as `main` (800117BC) does. Both pages open levels through `startLevel`.
- Seen in the browser: boot screens, title, demos, NEW GAME → intro (1C) → skipped to the warp room (02), saving, a page
  reload, LOAD GAME, the Turtle Woods portal (1E).
- After the intro, played or skipped, the warp room opens on the first hologram (spawn record 3, "zdat_level_start").
- **The clock over a load:** IntOC (1C) stops category 0x200 updates (g[4] bit 0x100) on its first frames, while the HUD
  counters (DispC) still wait 5 frames before hiding. With a clock of one frame per step they stayed on screen over "ONE
  YEAR LATER". The console's clock runs on while the disc is read, so the first frame's step is long and the wait is
  over at once. The engine's step is `LOAD_STEP` = 2000 ticks: the length is an assumption, not measured. dt counts from
  g_prevFrame, which stays put while 800675AC counts the frames not drawn.
- No page uses these Crash 1 modules any more: `viewer.ts`, `vm.ts`, `camera.ts`, `collision.ts`, `atmosphere.ts`,
  `objects.ts`, `screens.ts`, `exe.ts`. They are still in the folder, with the Crash 1
  tests `test/memcard.ts`, `player.ts` and `vm.ts`, which are not run.

## Level files (NSD/NSF), checked 2026-12-13 on all 38 levels (`engine/test/levels.ts`)

- **NSF:** same 64 KB chunks as Crash 1 (0x1234 plain, 0x1235 compressed; the Crash 1 decompressor reads them all).
  Chunk types: 0 normal, 1 texture page (whole chunk, id word = page EID), 3 sound, 4 instruments, and new **5**:
  one SDIO entry per chunk (93 chunks in level 02; probably speech, **unverified**). Chunk n has id 2n + 1.
- **NSD** (nsf_open): `0x000` 256 hash buckets (index of the bucket's first entry; bucket = `(eid >> 15) & 0xFF`) ·
  `0x400` chunk count · `0x404` entry count · `0x408` an EID named `DAT` + level character + `L` (`DAT2L`, `DAThL`;
  not an entry; zdat_level_start skips the start when it is the null EID) · `0x40C`-`0x51F` zero · `0x520` entry
  table, entries × (location = chunk id, EID) · level header. **No loading banner** (Crash 1 had one after the
  header): nsf_open keeps exactly `0x714 + entries × 8 + (spawns - 1) × 0x18` bytes, and every file is that long.
- **Level header** (Crash 1's moved by 4 bytes): `+0x00` spawn count · `+0x04` 0 · `+0x08` level ID (must match the
  requested level, else zdat_level_start hangs) · `+0x0C` unknown (1 to 0x21B; 0x1EE in level 11) · `+0x10` GOOL
  map, 64 entry refs by object type (Crash 1: +0x14) · `+0x110` 0x5A in every level (Crash 1's projection value at
  +0x114; use in Crash 2 **unverified**) · `+0x114`-`+0x1DB` zero · `+0x1DC` spawn records, 0x18 bytes each:
  zone EID, camera path index in that zone, word 2 (small numbers, **unknown**), x, y, z (where the player starts, not used by
  zdat_level_start: entity_spawn puts the player there). Level 02 has 32 records (the warp room picks one by the level
  Crash came back from, table 8005B914, see "Zones and the game camera"), most levels 1-12.
- GOOL map: the common object types keep Crash 1's numbers: 0 WillC (Crash), 3 FruiC, 4 DispC, 5 DoctC (Aku Aku),
  9 PartC, 0x1D ShadC, 0x22 BoxsC; level 3C (boot level) maps 4 DispC, 9 PartC, 0x33 TitOC, 0x3E GamOC.
- **Entry types** (handler table 8005B1D8, 22 records × 0x1C: an 8-byte name, then five handlers at +8..+0x18; record
  0 is "NONE", whose handlers are 800161F8 / 800162FC; nsf_open runs slot 0 (8005B1E0 + 0x1C·i) and then slot 1
  (8005B1E4), nsf_close slot 4 (8005B1F0); TGEO slot 2 is 80017358, WGEO slot 2 wgeo_on_load 80017198, LDAT slot 1
  zdat_level_start 8001F9C4, ZDAT slots 2 / 3 8001FDDC / 8001FF30, OPAT slots 0 / 1 / 4 the GOOL object system
  8001EE64 / 8001F018 / 8001EFD8 (OPAT has no entries: its handlers run anyway), GOOL slot 2 800189C4. Corrected
  2026-12-19: earlier notes read the name as the record's end and called these slots 3 and ZDAT's): 1 SVTX,
  2 TGEO, 3 WGEO, 4 SLST, 5 TPAG, 6 LDAT, 7 ZDAT, 8 CPAT, 9 BINF, 10 OPAT, 11 GOOL, 12 ADIO, 13 MIDI, 14 INST,
  15 **VCOL** (Crash 1: IMAG), 16 LINK, 17 MDAT, 18 IPAL, 19 PBAK, 20 **SDIO** (Crash 1: CVTX), 21 **VIDO** (new), 22
  unnamed (has handlers, no entries). Used on the disc: SVTX 4018, TGEO 2156, WGEO 696, SLST 1990, TPAG 389, ZDAT
  1843, GOOL 453, ADIO 1580, MIDI 78, INST 148, VCOL 8, PBAK 7, SDIO 131, VIDO 6. No LDAT, CPAT, BINF, OPAT, LINK,
  MDAT, IPAL. Handlers per type are in the table; not yet named.
- Boot: `main` starts `main_loop(0x3C)`, so level 3C is the first level loaded (TitOC, GamOC: probably the title,
  **unverified**). Level 02 is the warp room level (spawn choice). Level names are not known yet (no banners).

## How the Crash 1 work was set up (redo for each game)

- **Extract the disc:** the files the game reads are the per-level NSD/NSF pairs in `S0`-`S3`-style folders, the
  executable and `SYSTEM.CNF`. Crash 1's engine reads them straight out of a `.bin` (`engine/src/disc.ts`, ISO 9660,
  2352- or 2048-byte sectors) and checks the serial; that check must change per game.
- **Ghidra 12.2** at `C:\Users\INTEL\Downloads\ghidra_12.2_PUBLIC_20261016\ghidra_12.2_PUBLIC`. Crash 1 was imported as
  **Raw Binary**, `MIPS:LE:32:default`, base = load address - 0x800 (the PS-X EXE header is 0x800 bytes), plus an
  uninitialised `bss` block for the rest of the 2 MB RAM, and `gp` set over the whole program (read it from the entry
  code). The load address, entry point and sizes are in the PS-X EXE header. Use a new Ghidra project per game
  (for example `C:\Users\INTEL\Documents\Crash2 Decompile`), outside the repository.
- **The Crash 1 Ghidra project** is `C:\Users\INTEL\Documents\Crash Decompile` (`Crash Decompile.gpr` + `.rep`),
  program `SCUS_949.00`, with hundreds of functions already named (the names are listed in the Crash 1 notes, "Named
  so far"). Open it read-only for comparison: the same routines (NSF paging, GOOL interpreter, object physics,
  collision, camera, model and world renderers, SPU code) should be recognisable in Crash 2 by their structure and
  constants, which speeds up naming. Don't modify it and don't copy it into this repository (it contains the Crash 1
  executable). The MCP works on the program open in Ghidra's CodeBrowser, so check which one it is
  (`get_program_info`) before renaming anything.
- **GhidraMCP** (`C:\Python314\Scripts\ghidra-mcp.exe`, server `http://127.0.0.1:8080/`) lets the session decompile
  and rename functions directly. Headless decompiling: `Crash\tools\ghidra_scripts\Decomp.java`.
- **GOOL jump tables:** Crash 1 needed `FixGoolJumpTables.java` so Ghidra followed the interpreter's switch; expect the
  same here.
- **DuckStation** (installer in Downloads, BIOS `SCPH1001.BIN`) with its GDB server (port 2345) was used to compare the
  engine with the real game frame by frame (breakpoint at the pad update, log the player's state).

## What should carry over from the Crash 1 engine

Expect to reuse with changes: the NSF page reader and decompression (`nsf.ts`), the flat PS1-style RAM with entries
copied in at their loaded layout (`ram.ts`), the GOOL object pool, lists and call frames (`vm.ts`), the WebGL2 viewer
with PS1 blend modes, palettes, fog and texture pages (`viewer.ts`, `mesh.ts`), the camera rig and the three camera
modes, the software SPU and the VAB/SEP sequencer (`audio/`), the memory card image code (`memcard.ts`), the disc
reader and IndexedDB game-file storage, the game page and its GitHub Pages workflow.

Expect to rewrite: anything tied to Crash 1's level and entity formats, the executable's tables and addresses
(`exe.ts`), Crash 1's GOOL opcode details, the player and collision ports, the title level / map / card screens, the
level ID table (`levels.ts`).

## Expected differences from Crash 1 (all unverified)

From community knowledge, to check one by one:

- **NSF/NSD:** same 64 KB pages (raw 0x1234, compressed 0x1235) and entry IDs, but the NSD header and level header
  differ (an ID lookup table at the start, different level info).
- **Entities:** Crash 1 zones hold fixed-layout entities; Crash 2/3 entities are property lists (key, type, values),
  read by the GOOL code through property lookups. This is probably the biggest format change.
- **World geometry (scenery):** a different, more packed vertex and polygon format, more scenery entries per zone, and
  a different sort list (SLST) format.
- **Models and animations:** new frame formats; Crash 3 compresses animation frames. Crash 2/3 Crash has many more
  animations and states (slide, crawl, belly flop, double jump in 3).
- **GOOL:** confirmed 2026-12-13, see "GOOL format": same entries, states, events and operands; opcodes renumbered
  (0x00-0x4E) with a few new ones, and native R3000 code blocks inside the bytecode. The Crash 1
  disassembler/decompiler needs the new opcode table and a way to show (and run) native blocks.
- **Other entry types** to identify: speech (Crash 3), images for the warp rooms and screens, new sound banks.
- **Game structure:** warp rooms instead of an island map, crystals/gems/relics (Crash 3 time trials), save/load and
  passwords that differ.

## Plan (first milestones)

1. Extract Crash 2, read `SYSTEM.CNF`, set up the Ghidra project and the MCP; record the executable facts here.
2. Make the engine list Crash 2's entries per level (types, counts) and confirm the NSD/level header layout.
3. Draw a level's world geometry with textures in the free camera. Done 2026-12-15.
3b. Zones and the game camera, with a stand-in for Crash. Done 2026-12-15.
3c. Object physics, world collision, Crash on the developer page, object drawing. Done 2026-12-16.
4. Zones, camera paths, entities; then objects with GOOL; then Crash himself, collision, the camera, sound.
5. Warp room, saving, the game page for Crash 2 (done 2026-12-22). Then the same steps for Crash 3.
