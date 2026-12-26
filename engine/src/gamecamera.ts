// Crash 3's game camera, ported from SCUS_942.44 on top of Crash 2's. See CRASH3_RE_NOTES.md, "Camera modes", and
// CRASH2_RE_NOTES.md, "Zones and the game camera". Function addresses here are Crash 3's where a comment says so, else
// Crash 2's.
//
// A camera path is three property lists in a zone (camera items 3i, 3i+1, 3i+2): item 0 has the mode (0x29, a bit), the
// points (0x4B, zone-relative world units; 0x27F has as many values), the SLST entry (0x103), the links to other paths
// (0x109) and more; item 1 has two angle triples per point (0x4B: the camera's angles and one more triple) and the
// per-progress settings (distance window 0x142, look weights 0x183, limits 0x119, background 0x1FA...); item 2 a few more.
// The camera keeps the player inside a distance window along its view by pulling forward or pushing back along its
// path and across linked paths, eases there, then turns toward the player.
//
// Ported: camera_update (Crash 3 80028A78) with every mode on the disc: 1 (800247DC), 2 (80024918), 4 (8002444C),
// 8 (800233DC, the warp room), 0x80 (800246A0), 0x200 (80023EBC), 0x400 (80023A94), 0x800 (80024124) and 0x1000
// (80022EB4, the paths without points, a grid); the follow modes 0x20, 0x40 and 0x100 (80024AD4, 80024E80, 80024F54);
// the paths' events to the player (property 0x198, 80025070); camera_set_path (800215E8) with its walk over the path's
// spawn and kill lists (to `spawns`, gool/spawnqueue.ts) but without its SLST and chunk work, and everything they call
// for the position and rotation, with the look states (800256D4) that move the camera ahead of Crash by the way he goes.
import { crash2 } from "./addr.ts";
import { entryName, type Nsf } from "./nsf.ts";
import { propertyCount, propertyFind, propertyGet, propertyInt, propertyList, type PropertyList } from "./entity.ts";
import { isqrt, type Trig } from "./trig.ts";
import type { Look } from "./gool/runtime.ts";
import type { EffectSettings } from "./effects.ts";

export interface Item {
  bytes: Uint8Array;
  list: PropertyList;
}

export interface CamZone {
  eid: number;
  name: string;
  header: Uint8Array;
  /** item 1 +0: world units */
  origin: [number, number, number];
  /** header +0 count, then 0x30-byte records from +4: WGEO EIDs, in draw-list world order */
  worlds: number[];
  /** header +0x190 count, +0x194 zone EIDs (links name them by index) */
  neighbours: number[];
  /** header +0x29C */
  flags: number;
  /** header +0x2B4..+0x2B6: the GTE far colour (camera_setup_matrices) */
  fog: [number, number, number];
  paths: CamPath[];
}

export interface CamPath {
  zone: CamZone;
  index: number;
  items: [Item, Item, Item];
  /** the number of points (the count of property 0x27F); a grid path has none in 0x4B, only its cells' count here */
  points: number;
}

/** A place on a path: zone, path, progress (x.8 points) and direction (2 = toward the end, 1 = toward the start). */
interface Spot {
  zone: CamZone;
  path: CamPath;
  progress: number;
  dir: number;
}

export function readZones(nsf: Nsf): Map<number, CamZone> {
  const zones = new Map<number, CamZone>();
  for (const e of nsf.entries.values()) {
    if (e.type !== 7) continue;
    const h = e.items[0];
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    const i1 = new DataView(e.items[1].buffer, e.items[1].byteOffset, e.items[1].byteLength);
    const worldCount = dv.getUint32(0, true);
    const neighbourCount = dv.getUint32(0x190, true);
    const zone: CamZone = {
      eid: e.eid,
      name: entryName(e.eid),
      header: h,
      origin: [i1.getInt32(0, true), i1.getInt32(4, true), i1.getInt32(8, true)],
      worlds: Array.from({ length: worldCount }, (_, i) => dv.getUint32(4 + 0x30 * i, true)),
      neighbours: Array.from({ length: neighbourCount }, (_, i) => dv.getUint32(0x194 + 4 * i, true)),
      flags: dv.getUint32(0x2dc, true),
      fog: [dv.getUint8(0x2f4), dv.getUint8(0x2f5), dv.getUint8(0x2f6)],
      paths: [],
    };
    const first = dv.getUint32(0x184, true);
    const cameraItems = dv.getUint32(0x188, true);
    for (let i = 0; i + 2 < cameraItems; i += 3) {
      const items = [0, 1, 2].map((k) => {
        const bytes = e.items[first + i + k];
        return { bytes, list: propertyList(bytes) };
      }) as [Item, Item, Item];
      zone.paths.push({ zone, index: i / 3, items, points: propertyCount(items[0].bytes, items[0].list, 0x27f, 0, 2) });
    }
    zones.set(e.eid, zone);
  }
  return zones;
}

const find = (it: Item, id: number, at: number, elem: number, mode: number, n = 0) => propertyFind(it.bytes, it.list, id, at, elem, mode, n);
const get = (it: Item, id: number, at: number, elem: number, mode: number, fallback: number) => propertyGet(it.bytes, it.list, id, at, elem, mode, fallback);
const pointCount = (p: CamPath) => p.points;
const modeOf = (p: CamPath) => get(p.items[0], 0x29, 0, 0, 2, 0);

/** FUN_80026A08's position: the zone's origin plus the path's point at a progress, between points by its fraction (x.8). */
function placeOf(path: CamPath, progress: number): number[] {
  const i = progress >> 8;
  const o = path.zone.origin;
  const p = find(path.items[0], 0x4b, 0, i, 2)?.values;
  if (!p) return [0, 0, 0];
  const at = [0, 1, 2].map((a) => (o[a] + p[a]) * 256);
  const f = progress & 0xff;
  if (f && i + 1 < path.points) for (let a = 0; a < 3; a++) at[a] += ((o[a] + p[3 + a]) * 256 - at[a]) * f >> 8;
  return at;
}

/** Crash 3 80026140: how a mode measures the player: 1 (mode 4: sideways), 2 (mode 0x80: by height), 4 (along the view), 0. */
function measureKind(mode: number): number {
  return mode & 0x3e01 ? 4 : mode & 4 ? 1 : (mode >> 6) & 2;
}

/** FUN_800312CC: angle a turned toward b by t/256 of the shorter way. */
const lerpAngle = (a: number, b: number, t: number) => (a + ((t * ((((b - a) << 20) >> 20))) >> 8)) & 0xfff;
/** FUN_8003145C: halfway. */
const halfAngle = (a: number, b: number) => (a + (((b - a) << 20) >> 21)) & 0xfff;
/** FUN_800312F0: a toward b at rate/256 of the difference, at most `max` × rate/256. */
function approachAngle(a: number, b: number, rate: number, max: number): number {
  const d = ((b - a) << 20) >> 20;
  let step = rate * d;
  if ((d > 0 && max < d) || (d < 0 && d < -max)) step = rate * (d > 0 ? max : -max);
  return (a + (step >> 8)) & 0xfff;
}
/** Signed angle difference folded into -0x800..0x800 (as 800231B0 does it). */
function fold(d: number): number {
  if (d > 0x800) return d - 0x1000;
  if (d < -0x800) return d + 0x1000;
  return d;
}

/** Where camera_set_path sends the entities it passes (gool/spawnqueue.ts). */
/** What the camera does to the player and the scripts (the view's Player provides it). */
export interface CameraPlayerSink {
  /** gool_send_event(0, g_player, event, argc, argv) with argv at byte `offset` of the path's item 0 (FUN_80023084). */
  event(path: CamPath, offset: number, event: number, argc: number): void;
  /** gool_broadcast_event(0, event, 0, 0, 0). */
  broadcast(event: number): void;
  /** g_player + 0x18 = the zone (follow mode 7, FUN_80022E74). */
  setZone(zoneEid: number): void;
  /**
   * What the look states (Crash 3 800256D4) read of g_player: `free` is bit 7 of the word at +0xAC, but not in states
   * of class 1 and 8 (+0x100 >> 28); `facing` its yaw (rot.y, +0x70); `held` the pad's held word (80065BF4): the
   * last frame's, as the pad is read with the objects, after the camera; in a demo the recorded one.
   */
  look(): { free: boolean; facing: number; held: number } | null;
  /** Position (+0x60, x.8) and angles (+0x6C) of the object the camera rides on (message 0xA00, 8005C640). */
  object(at: number): { position: number[]; rotation: number[] };
  /** Whether g[104] (800690A0) keeps a level's opening from being skipped. */
  skipLocked?(): boolean;
  /** FUN_80034238: the level's music may start (state 0 → 1). */
  musicStart?(): void;
}

/**
 * FUN_800236DC(state, table, dir): moves state[0] (0..0x400) toward 0x400 while dir > 0, toward 0 while it is < 0; a
 * dir of 0 (the default here) takes state[2] instead
 * (0: left alone), at a speed state[1] that changes by table[2] a frame toward the wanted speed: the distance left,
 * shifted down by table[3] once within table[0] (at least 1), at most table[1].
 */
function animate(state: number[], at: number, table: readonly number[], dir = 0): void {
  dir ||= state[at + 2];
  if (dir === 0) return;
  const goal = dir >= 0 ? 0x400 : 0;
  let value = state[at];
  if (value === goal) {
    state[at + 1] = 0;
    return;
  }
  let want = goal - value;
  let size = Math.abs(want);
  if (size <= table[0]) {
    size = size >> table[3] || 1;
    want = want < 0 ? -size : size;
  }
  if (table[1] < size) want = want < 0 ? -table[1] : table[1];
  let speed = state[at + 1];
  if (speed < want) {
    speed += table[2];
    if (want < speed) speed = want;
  } else if (want < speed) {
    speed -= table[2];
    if (speed < want) speed = want;
  }
  value += speed;
  state[at] = value < 0 ? 0 : value > 0x400 ? 0x400 : value;
  state[at + 1] = speed;
}
/** The two tables mode 8 animates with (Crash 3 8005C794, 8005C7A4). */
const ANIM_LOOK = [0x40, 0x40, 0x20, 3] as const;
const ANIM_NEAR = [0x18, 0x18, 8, 1] as const;
/** 8005BB48 and 8005BB58: the two look states' (FUN_800237F8). */
const ANIM_WINDOW = [[34, 12, 3, 3], [170, 60, 13, 3]] as const;

export interface SpawnSink {
  /** FUN_8001A054: queue entity keys with a request (0x13C spawn, 0x13B kill). */
  add(request: number, keys: number[]): void;
  /** FUN_8001A014: mark everything queued for killing. */
  killAll(): void;
  /** entity_spawn_queue_run (8001A23C) with the zone's entry; `only` -1 or one request. */
  run(zoneEid: number, only: number): void;
  /** Before the zone changes: the old zone's neighbours that are not the new one's are deactivated. */
  leave(zoneEid: number): void;
  /** The new zone is g_currentZone: its neighbours are activated. */
  enter(zoneEid: number): void;
}

export class GameCamera {
  /** Where the path's spawn and kill lists go; without one, nothing spawns. */
  spawns: SpawnSink | null = null;
  // the game's globals
  zone: CamZone | null = null; // g_currentZone 800608CC
  path: CamPath | null = null; // g_cameraPath 800608D4
  progress = 0; // g_cameraProgress 800608E0
  mode = 0x10; // g_cameraMode (Crash 3 80065D80)
  private last = 0; // 800608E4: (points - 1) << 8
  private pointIndex = 0; // 800608E8
  private points = 0; // 800608EC
  private autoDir = 0; // 800608F8 (mode 2)
  private settingsItem = 1; // 800608FC: which item of the path supplies the settings
  private rot: Item | null = null; // 800608D8: item 1 of the current path
  private settings: Item | null = null; // 800608DC
  private linkStart = 0xffff; // 80060900: links open at the path's start (bits)
  private linkEnd = 0xffff; // 80060904
  /** g_cameraPos (800607F4): x.8 */
  readonly position = [0, 0, 0];
  /** g_cameraRot (80060800): x (pitch), y (yaw), z (roll), 12-bit */
  readonly rotation = [0, 0, 0];
  /** 80060818: the path's own position and angles at the progress (80026A08) */
  private readonly pathPos = [0, 0, 0];
  private readonly pathRot = [0, 0, 0];
  private readonly prevRot = [0x1001, 0, 0]; // 80060918
  private lookOffset = 0; // 80060888: property 0x1AA, added to the pitch toward the player
  /**
   * 80060914, set by camera_setup_matrices (80017BC4, after camera_update): the path's yaw (80060828 & 0xFFF), kept
   * on mode-4 paths (property 0x29 = 4: set by the mode-4 camera FUN_80021A08, not ported), 0 in level 3. The pad
   * steers relative to it (gool_object_physics, player_steer_velocity, opcode 0x2E).
   */
  steerYaw = 0;
  /** projection distance H (80060884, property 0x130, default 0x120) */
  projection = 0x120;
  private blend = { on: false, start: 0, from: [0, 0, 0] }; // 8005B9C4 / 8005B9C8 / 8005B9D0
  private vsync = 0; // g_vsyncTicks
  private ticked = false; // whether `tick` moved it since the last update
  /**
   * g_vsyncTicks as frame_end leaves it (a demo's recorded clock from its first frame on). A camera placed at the top
   * of the next frame (level_restore_checkpoint) and that frame's update read the same clock: the update starts from
   * the angles the camera had before and blends toward Crash.
   */
  tick(clock: number): void {
    this.vsync = clock;
    this.ticked = true;
  }
  private readonly requests: number[][] = []; // 8005BA58, at most 8
  private gateMask = 0; // 8005B9E4
  // the words messages 0x500 and 0x600 write: [0] pitch, [1] yaw, [2] distance to blend to, [3..5] the blend's animation
  private readonly extra = new Array<number>(6).fill(0); // Crash 3 8005C690..8005C6A4
  private flag99b = 0; // 8005B99B
  /**
   * The two look states (8005BA28 and 8005BA40): [0] Crash going right (0) or left (1), [1] away from the camera (0)
   * or toward it (1); `on` is the state in force, `next` the wanted one, `wait` a counter and `blend` its three
   * animation words (8005BA34 / 8005BA4C: 0..0x400, how much of the second distances the camera uses). Nothing in the
   * game resets them (Crash 3 8005C6BC and 8005C6D4): a level starts with those of the level before (LevelCarry).
   */
  looks: Look[] = [0, 1].map(() => ({ on: 0, next: 0, wait: 0, blend: [0, 0, 0] }));
  private lookWay = 0; // 8005B9BC: the directions Crash's yaw gave last frame
  private lookHeld = 0; // 8005B9C0: for how many frames, up to 15
  /** Crash 3 8005C634: the follow mode, 0x10 normally; gates of types 3, 1 and 5 start 0x20, 0x40 and 0x100 (800281F8). */
  followMode = 0x10;
  /**
   * The object modes 0x200, 0x800 and 0x1000 put the camera on (Crash 3 8005C640, message 0xA00); nothing clears it.
   */
  private rideOn = 0;
  /**
   * Where a follow mode goes (FUN_8002648C): the zone (8005BAD8, a neighbour of the gate's zone), the path index
   * (8005BADC), the progress it enters at (8005BAE0: its start or its end, by the link) and the gate's end of the
   * current path (8005BAE4: 1 the start, 2 the end).
   */
  private followTo = { zone: 0, path: 0, progress: 0, side: 0 };
  /** Follow mode 6's timed move: frames left (8005BA14), frames in all (8005BA18), where it started (8005BA1C..24). */
  private moveLeft = 0;
  private moveFrames = 0;
  private readonly moveFrom = [0, 0, 0];
  /** Mode 4: the player near the centre (8005B99A), the yaw kept meanwhile (8005B9A8), the blend back (8005B99C..A4). */
  private nearCentre = 0;
  private nearYaw = 0;
  private readonly nearBlend = [0, 0, 0];
  /** 8005B9AC: modes 4 and 10's yaw last frame (0x1001: none). */
  private lastYaw = 0x1001;
  /** g_gameMode (8006CBB4) as camera_update sets it every frame: 0x100, or 0 while the zone flags have 0x400. */
  gameMode = 0x100;
  /** Crash, for the events and zone the camera gives him; without one, nothing is sent. */
  player: CameraPlayerSink | null = null;

  private readonly zones: Map<number, CamZone>;
  private readonly trig: Trig;
  /** level ID: levels 2, 3 and 5 have special cases */
  private readonly level: number;

  constructor(zones: Map<number, CamZone>, trig: Trig, level: number) {
    this.zones = zones;
    this.trig = trig;
    this.level = level;
  }

  private startAt: [number, number, number] = [0, 0, 0];

  /** Starts again where start() last started. */
  restart(): void {
    this.start(...this.startAt);
  }

  /** FUN_800241A8 (camera reset) then zdat_level_start (8001F9C4): start on a spawn record's zone and path. */
  start(zoneEid: number, pathIndex: number, progress = 0): boolean {
    this.startAt = [zoneEid, pathIndex, progress];
    return this.place(zoneEid, pathIndex, progress, 0);
  }

  /**
   * FUN_800241A8, the camera reset (mode 5, 80060918 = 0x1001, the message queue, gates, blend and message words
   * cleared, camera_select_settings(1)), with g_currentZone and g_cameraPath 0; then camera_set_path(zone, its path
   * `pathIndex`, progress, flags). zdat_level_start uses it with progress and flags 0, level_restore_checkpoint
   * (8002F6C8) with the saved progress and flags 0x1B.
   */
  place(zoneEid: number, pathIndex: number, progress: number, flags: number): boolean {
    this.mode = 0x10;
    this.followMode = 0x10;
    this.prevRot[0] = 0x1001;
    this.lastYaw = 0x1001;
    this.autoDir = 0;
    this.requests.length = 0;
    this.gateMask = 0;
    this.blend.on = false;
    this.nearCentre = 0;
    // the animated message words (the targets they blend to are kept)
    for (const i of [3, 4, 5]) this.extra[i] = 0;
    this.lookWay = this.lookHeld = 0;
    this.zone = null;
    this.path = null;
    this.progress = 0;
    this.selectSettings(1);
    const zone = this.zones.get(zoneEid);
    const path = zone?.paths[pathIndex];
    if (!zone || !path) return false;
    this.setPath(zone, path, progress, flags);
    return true;
  }

  /** g_currentZone's EID, g_cameraPath's index in it and g_cameraProgress, for checkpoint_save (8002F34C). */
  located(): { zone: number; path: number; progress: number } | null {
    return this.zone && this.path ? { zone: this.zone.eid, path: this.path.index, progress: this.progress } : null;
  }

  /**
   * One frame of camera_update (80026CA0) for the player at `target` (x.8; obj+0x60, or 8006CD70 while g_updateMask
   * has 0x20000), with the pad's held buttons (80069948).
   */
  update(target: number[], held = 0): void {
    if (!this.ticked) this.vsync += 0x22; // no player, so no frame_end
    this.ticked = false;
    // the zone flags 80062AD8, which camera_setup_matrices (FUN_80020A24) set from where the camera was last frame:
    // with 0x400 (Crash 3: levels below 8 only) triangle sends message 0 with 0x8000 and event 0x4300
    const flags = this.zoneFlags();
    if (flags & 0x400 && this.level < 8 && held & 0x10 && !this.player?.skipLocked?.()) {
      this.post(0, [0x8000]);
      this.player?.broadcast(0x4300);
    }
    this.flag99b = 0;
    this.checkBounds(target);
    this.lookStates();
    this.processRequests();
    this.gameMode = flags & 0x400 ? 0 : 0x100;
    // a follow mode runs instead of the path's mode; on the frame it ends the mode runs too, told (but for mode 0x20)
    // that the camera has just been moved
    let moved = false;
    if (this.followMode !== 0x10) {
      if (this.followMode === 0x40) {
        this.followJump(target);
        moved = true;
      } else if (this.followMode === 0x20) this.followMove(target);
      else if (this.followMode === 0x100) {
        this.followLinks(target);
        moved = true;
      }
      if (this.followMode !== 0x10) {
        this.setSteerYaw();
        return;
      }
    }
    switch (this.mode) {
      case 1:
      case 0x80:
        this.follow(target, false, moved);
        break;
      case 4:
        this.follow(target, true, moved);
        break;
      case 2:
        this.auto(target);
        break;
      case 8:
        this.circle(target, moved);
        break;
      case 0x400:
        this.nearHub(target, moved);
        break;
      case 0x200:
      case 0x800:
        this.ride(target);
        break;
      case 0x1000:
        this.grid();
        break;
      default:
        if (this.zone && this.path) this.setPath(this.zone, this.path, this.progress, 0);
    }
    this.setSteerYaw();
  }

  /**
   * 80065DA4, which camera_setup_matrices (Crash 3 80018A54) sets after camera_update: the path's yaw, but on paths of
   * modes 8, 0x800 and 0x1000 the one the mode set.
   */
  private setSteerYaw(): void {
    if (this.path && ![8, 0x800, 0x1000].includes(modeOf(this.path))) this.steerYaw = this.pathRot[1] & 0xfff;
  }

  /** The world draw list of the camera's place (slst.ts): the path's SLST entry (0x103) and the point. */
  drawList(): { eid: number; point: number } | null {
    const item = this.path?.items[0];
    return item ? { eid: (propertyInt(item.bytes, item.list, 0x103) ?? 0) >>> 0, point: this.progress >> 8 } : null;
  }

  /** The zone render flags at the camera's place: property 0x185 of the settings item (FUN_80020A24). */
  private zoneFlags(): number {
    return this.settings ? (find(this.settings, 0x185, this.progress, 0, 0)?.values[0] ?? 0) >>> 0 : 0;
  }

  // ---- camera_set_path (Crash 3 800215E8) ----

  private setPath(zone: CamZone, path: CamPath, progress: number, flags: number): void {
    let changed = flags & 8 ? 7 : 0;
    if (zone !== this.zone) changed |= 1;
    let last: number, mode: number, points: number;
    if (path === this.path && !(flags & 8)) {
      last = this.last;
      mode = this.mode;
      points = this.points;
    } else {
      changed |= 2;
      points = pointCount(path);
      last = (points - 1) * 256;
      mode = modeOf(path);
    }
    const oldMode = this.mode;
    // unless the flags have 0x10, the old zone's neighbours that the new one does not have lose their loose objects
    if (zone !== this.zone && !(flags & 0x10)) this.spawns?.leave(zone.eid);
    const prog = progress < 0 ? 0 : Math.min(progress, last);
    if (prog !== this.progress) changed |= 4;
    for (let a = 0; a < 3; a++) this.prevRot[a] = this.rotation[a];
    // walk the points between the old and the new progress, queueing their lists
    if (changed && this.spawns) this.walkSpawns(path, prog >> 8, points, changed);
    if (changed) {
      this.zone = zone;
      this.path = path;
      this.pointIndex = prog >> 8;
      this.points = points;
      this.progress = prog;
      this.last = last;
      this.mode = mode;
      // changed & 1: FUN_80020998, the zone's visuals (the far colour is read in camera_setup_matrices), and unless
      // the flags have 4 the music may start (FUN_80034238)
      if (changed & 1 && !(flags & 4)) this.player?.musicStart?.();
      if (changed & 1) this.spawns?.enter(zone.eid);
      if (mode !== oldMode) {
        // Crash 3 80024330: a mode change, but for the first one, blends the rotation over 0x154 ticks (8002513C)
        this.autoDir = 0;
        if (this.flag99b) this.blend.on = false;
        else if (oldMode !== 0x10) this.startBlend();
      }
      this.selectSettings(this.settingsItem);
      this.pathPlace(path, prog);
      this.lookOffset = get(path.items[0], 0x1aa, prog, 0, 3, 0);
      if (changed & 3) {
        this.linkStart = find(path.items[0], 0x176, 0, 0, 1)?.values[0] ?? 0xffff;
        this.linkEnd = find(path.items[0], 0x176, this.last, 0, 1)?.values[0] ?? 0xffff;
      }
      this.spawns?.run(zone.eid, -1);
    }
    for (let a = 0; a < 3; a++) {
      this.position[a] = this.pathPos[a];
      this.rotation[a] = this.pathRot[a];
    }
    this.projection = get(path.items[0], 0x130, this.progress, 0, 3, 0x120); // FUN_80023D7C
  }

  /**
   * camera_set_path's walk: from the old point (80065D78) to the new one, a point at a time, queueing each point's
   * lists; a new path first marks everything for killing and starts from its nearer end. Then the kills run
   * (entity_spawn_queue_run(…, 0x13B)).
   */
  private walkSpawns(path: CamPath, to: number, points: number, changed: number): void {
    const sink = this.spawns!;
    let at = this.pointIndex;
    if (changed & 2) {
      sink.killAll();
      if (to < points >> 1) {
        at = 0;
        this.queuePoint(path, 0, 2);
      } else {
        at = points - 1;
        this.queuePoint(path, at * 256, 1);
      }
    }
    let steps = to - at;
    while (steps !== 0) {
      if (steps < 1) {
        at--;
        steps++;
        this.queuePoint(path, at * 256, 1);
      } else {
        at++;
        steps--;
        this.queuePoint(path, at * 256, 2);
      }
    }
    sink.run(path.zone.eid, 0x13b);
  }

  /**
   * FUN_8001A13C(path, progress, dir): arriving going toward the end (dir 2), the previous point's 0x13B list is
   * killed and this point's 0x13C list spawned; going back (dir 1), the next point's 0x13C list is killed and this
   * point's 0x13B list spawned again.
   */
  private queuePoint(path: CamPath, at: number, dir: number): void {
    const sink = this.spawns!;
    const kill = dir === 2 ? find(path.items[0], 0x13b, at - 256, 0, 1) : find(path.items[0], 0x13c, at + 256, 0, 1);
    if (kill && kill.count) sink.add(0x13b, kill.values.map((v) => v | 0));
    const spawn = find(path.items[0], dir === 2 ? 0x13c : 0x13b, at, 0, 1);
    if (spawn && spawn.count) sink.add(0x13c, spawn.values.map((v) => v | 0));
  }

  /** camera_rot_blend_start (Crash 3 8002513C). */
  private startBlend(): void {
    this.blend = { on: true, start: this.vsync, from: [...this.prevRot] };
  }

  /** FUN_80022224: 800608D8 = item 1 of the current path, 800608DC = its item `n` (1 or 2; 0 is the path itself). */
  private selectSettings(n: number): void {
    this.settingsItem = n;
    if (!this.path || !this.zone) return;
    const p = this.zone.paths[get(this.path.items[0], 0x173, 0, 0, 2, 0)] ?? this.path;
    this.rot = p.items[1];
    this.settings = p.items[n] ?? p.items[0];
  }

  /** FUN_80026A08: the path's position (zone origin + point, x.8) and angles (item 1's even points) at a progress. */
  private pathPlace(path: CamPath, progress: number): void {
    const i = progress >> 8;
    const points = find(path.items[0], 0x4b, 0, i, 2);
    const r = this.rot && points ? find(this.rot, 0x4b, 0, i * 2, 2)?.values : undefined;
    const at = placeOf(path, progress);
    for (let a = 0; a < 3; a++) {
      this.pathPos[a] = at[a];
      this.pathRot[a] = r ? r[a] : 0;
    }
    const f = progress & 0xff;
    if (r && f && i + 1 < path.points) for (let a = 0; a < 3; a++) this.pathRot[a] = lerpAngle(this.pathRot[a], r[6 + a], f);
  }

  // ---- the modes ----

  /**
   * Modes 1 (Crash 3 800247DC), 0x80 (800246A0, the same code; 80026140 has it measure by height) and 4
   * (8002444C, with 80024590). Just after a follow mode moved the camera (`moved`), it goes all the way.
   */
  private follow(target: number[], mode3: boolean, moved = false): void {
    if (!this.zone || !this.path) return;
    const spots: Spot[] = [{ zone: this.zone, path: this.path, progress: this.progress, dir: 0 }];
    const w = this.where(spots[0], target);
    let to: Spot = { ...spots[0] };
    const rate = moved ? 0x100 : -1;
    if (w.side > 0) to = this.ease(spots, this.chase(spots, target, w.hi, false, w.angle), rate);
    else if (w.side < 0) to = this.ease(spots, this.chase(spots, target, w.lo, true, w.angle), rate);
    this.setPath(to.zone, to.path, to.progress, 0);
    if (mode3) this.sink(target);
    this.turn(target);
  }

  /** Mode 2 (FUN_80022878): moves along the path by itself, 0x160 per frame (negative: backward). */
  private auto(target: number[]): void {
    if (!this.zone || !this.path || !this.settings) return;
    if (this.autoDir === 0) this.autoDir = this.points < this.pointIndex * 2 ? 1 : 2;
    let speed = get(this.settings, 0x160, this.progress, 0, 3, 0x100);
    if (speed < 0) {
      speed = -speed;
      this.autoDir = this.autoDir === 1 ? 2 : 1;
    }
    const here: Spot = { zone: this.zone, path: this.path, progress: this.progress, dir: this.autoDir };
    let { over, progress } = this.advance(here, speed);
    let zone = this.zone, path = this.path;
    const next = over ? this.links(here)[0] : undefined;
    if (next) {
      zone = next.zone;
      path = next.path;
      progress = next.progress;
      this.autoDir = next.dir;
      if (modeOf(next.path) === 2) progress = this.advance(next, over).progress;
      else this.pathEvents(next.path, next.progress);
    }
    this.setPath(zone, path, progress, 0);
    this.sink(target);
    this.turn(target);
  }

  /**
   * camera_link_find_mode (Crash 3 80023B68): the first path of a mode linked to the current one's start (ends & 1) or
   * end (ends & 2) becomes the place follow mode 0x40 goes to.
   */
  private findLinked(mode: number, ends: number): boolean {
    if (!this.zone || !this.path) return false;
    for (const end of [1, 2]) {
      if (!(ends & end)) continue;
      const next = this.links({ zone: this.zone, path: this.path, progress: 0, dir: end }, true).find((s) => modeOf(s.path) === mode);
      if (next) {
        this.followTo = { zone: next.zone.eid, path: next.path.index, progress: next.progress, side: next.dir };
        return true;
      }
    }
    return false;
  }

  /** Mode 0x400 (Crash 3 80023A94, the warp room's arms): mode 1, until the player is near the centre and mode 8 takes over. */
  private nearHub(target: number[], moved: boolean): void {
    if (isqrt((Math.imul(-target[2] >> 8, -target[2] >> 8) + Math.imul(-target[0] >> 8, -target[0] >> 8)) >>> 0) << 8 < 0x12c001 && this.findLinked(8, 3)) {
      this.flag99b = 1;
      this.followJump(target);
      this.startBlend();
      this.circle(target, true);
    } else this.follow(target, false, moved);
  }

  /**
   * Mode 8 (Crash 3 800233DC, the warp room): the camera keeps on its path to the side of the world's origin the player
   * looks toward. The yaw from the player to the origin is the steering yaw, smoothed by half each frame; the camera
   * moves along the path toward where that yaw sees it from the origin, 18/256 of a point per unit of angle. It keeps the
   * yaw while the player is near the centre, blends toward what messages 0x500 and 0x600 ask for, and backs away from
   * the player as he goes out. Far out and in line with one of the six arms it blends into the arm's path (mode 0x400) and
   * then changes to it.
   */
  private circle(target: number[], moved: boolean): void {
    if (!this.zone || !this.path) return;
    if (moved) this.lastYaw = 0x1001;
    animate(this.extra, 3, ANIM_LOOK);
    animate(this.nearBlend, 0, ANIM_NEAR);
    const dx = -target[0], dz = -target[2];
    const toCentre = this.trig.atan2(dx, dz) & 0xfff;
    const d = isqrt((Math.imul(dz >> 8, dz >> 8) + Math.imul(dx >> 8, dx >> 8)) >>> 0) << 8;
    const inArm = 0xe2 < ((toCentre % 0x2aa) - 0xe4) >>> 0;
    if (0x138800 < d && inArm && this.findLinked(0x400, this.last >> 1 <= this.progress ? 2 : 1)) {
      this.flag99b = 1;
      this.followJump(target);
      this.startBlend();
      this.nearHub(target, true);
      return;
    }
    if (!this.nearCentre) {
      if (d < 82000) {
        this.nearCentre = 1;
        this.nearYaw = toCentre;
      }
    } else if (0x209e0 < d) {
      this.nearCentre = 0;
      this.nearBlend.splice(0, 3, 0x400, 0, -1);
    }
    let yaw = toCentre;
    if (this.nearCentre) yaw = this.nearYaw;
    else if (this.nearBlend[0] !== 0) yaw = this.nearYaw = lerpAngle(yaw, this.nearYaw, this.nearBlend[0] >> 2);
    if (this.extra[3] !== 0) yaw = lerpAngle(yaw, this.extra[1], this.extra[3] >> 2);
    this.steerYaw = yaw;
    if (this.lastYaw !== 0x1001) yaw = lerpAngle(this.lastYaw, yaw, 0x80);
    this.lastYaw = yaw;
    let turn = yaw - (this.trig.atan2(this.pathPos[0], this.pathPos[2]) & 0xfff);
    if (0x800 < turn) turn -= 0x1000;
    if (turn < -0x800) turn += 0x1000;
    this.autoDir = -2 <= turn && turn <= 2 ? 0 : turn < 0 ? 1 : 2;
    let zone = this.zone, path = this.path, progress = this.progress;
    if (this.autoDir !== 0) {
      const here: Spot = { zone, path, progress, dir: this.autoDir };
      const r = this.advance(here, (Math.abs(turn) * 9 * 0x200) >> 8);
      progress = r.progress;
      const next = r.over ? this.links(here)[0] : undefined;
      if (next) {
        zone = next.zone;
        path = next.path;
        this.autoDir = next.dir;
        progress = this.advance(next, r.over).progress;
      }
    }
    this.setPath(zone, path, progress, 0);
    if (this.extra[3] !== 0) this.position[1] -= (this.extra[3] * 0x194b0) >> 10;
    // Crash 3 80023DBC: the place on the arm's path with the player at its window's near edge
    let share = 0;
    let arm = [0, 0, 0], armRot = [0, 0, 0];
    if (0xc7fff < d && inArm && this.findLinked(0x400, this.last >> 1 <= this.progress ? 2 : 1)) {
      const z = this.zones.get(this.followTo.zone)!;
      const spot: Spot = { zone: z, path: z.paths[this.followTo.path], progress: this.followTo.progress, dir: this.followTo.side };
      const w = this.where(spot, target);
      const r = this.search(spot, target, w.lo, this.trig.cos(w.angle), this.trig.sin(w.angle), 4, false);
      if (r.r === 0) {
        arm = placeOf(spot.path, r.progress);
        armRot = this.anglesOf(spot.path, r.progress);
        share = Math.trunc((Math.min(d - 0xc8000, 0x64000) << 8) / 0x64000);
      }
    }
    if (share === 0) this.turn(target);
    else {
      const [x, y] = this.pathRot;
      this.pathRot[0] = lerpAngle(x, armRot[0], share);
      this.pathRot[1] = lerpAngle(y, armRot[1], share);
      this.turn(target);
      this.pathRot[0] = x;
      this.pathRot[1] = y;
    }
    let back = Math.max(0, Math.min(d, 0xeb1b8) - 0x416e0);
    if (this.extra[3] !== 0 && this.extra[2] >= 0) back += Math.imul(this.extra[2] - back, this.extra[3]) >> 10;
    // Crash 3 80030A34(out, -back, pitch, yaw): a step along the view, added to the position
    const len = -back >> 8;
    const t = Math.imul(len, this.trig.cos(this.rotation[0])) >> 12;
    this.position[0] += Math.imul(t, this.trig.sin(this.rotation[1])) >> 4;
    this.position[1] += Math.imul(len, this.trig.sin(this.rotation[0])) >> 4;
    this.position[2] += Math.imul(t, this.trig.cos(this.rotation[1])) >> 4;
    if (share !== 0) for (let a = 0; a < 3; a++) this.position[a] += Math.imul(arm[a] - this.position[a], share) >> 8;
  }

  /** The object's place and angles, the camera looking the way the object's back is (modes 0x200, 0x800, 0x1000). */
  private sitOn(o: { position: number[]; rotation: number[] }): void {
    for (let a = 0; a < 3; a++) this.position[a] = o.position[a];
    this.rotation[0] = o.rotation[0] & 0xfff;
    this.rotation[1] = (o.rotation[1] + 0x800) & 0xfff;
    this.rotation[2] = o.rotation[2] & 0xfff;
  }

  /**
   * Modes 0x200 (Crash 3 80023EBC) and 0x800 (80024124): the camera is on an object (message 0xA00); the path only
   * follows along, for what is drawn and spawned. 0x200 keeps the player 0xE1000-0xE5E20 from the path's place along its
   * yaw; 0x800 the object, 0x5DC000 further back, 0x7D000-0x83400 along z.
   */
  private ride(target: number[]): void {
    if (!this.zone || !this.path) return;
    const o = this.rideOn && this.player ? this.player.object(this.rideOn) : null;
    if (!o) {
      this.setPath(this.zone, this.path, this.progress, 0);
      return;
    }
    const byPlayer = this.mode === 0x200;
    const [lo, hi] = byPlayer ? [0xe1000, 0xe5e20] : [0x7d000, 0x83400];
    const at = byPlayer ? target : [o.position[0], o.position[1], (o.position[2] + 0x5dc000) | 0];
    const place = placeOf(this.path, this.progress);
    let angle = 0, m: number;
    if (byPlayer) {
      angle = -this.anglesOf(this.path, this.progress)[1];
      m = (((at[0] - place[0]) >> 8) * this.trig.sin(angle) >> 4) - (((at[2] - place[2]) >> 8) * this.trig.cos(angle) >> 4);
    } else m = place[2] - at[2];
    const spots: Spot[] = [{ zone: this.zone, path: this.path, progress: this.progress, dir: 0 }];
    let to: Spot = spots[0];
    if (hi < m) to = this.ease(spots, this.chase(spots, at, hi, false, angle), 0x100);
    else if (m < lo) to = this.ease(spots, this.chase(spots, at, lo, true, angle), 0x100);
    this.setPath(to.zone, to.path, to.progress, 0);
    this.sitOn(o);
    if (!byPlayer) this.steerYaw = this.rotation[1];
  }

  /**
   * Mode 0x1000 (Crash 3 80022EB4): the camera is on an object over a grid of paths without points. Property 0x309: cell
   * size x and z, cells in x and z, this path's block in x and row in z, the grid's origin x and z; a path holds a row
   * of as many cells as property 0x27F has values. At most one block and row further each frame.
   */
  private grid(): void {
    if (!this.zone || !this.path) return;
    const o = this.rideOn && this.player ? this.player.object(this.rideOn) : null;
    const g = find(this.path.items[0], 0x309, 0, 0, 2)?.values;
    if (!o || !g) {
      this.setPath(this.zone, this.path, this.progress, 0);
      return;
    }
    const cell = (v: number, size: number, n: number) => Math.min(Math.max(Math.trunc(v / size), 0), n - 1);
    const z = cell((o.position[2] >> 8) - g[7], g[1], g[3]);
    const x = cell((o.position[0] >> 8) - g[6], g[0], g[2]);
    const block = Math.trunc(x / this.path.points);
    let zone = this.zone, path = this.path;
    if (z !== g[5] || block !== g[4]) {
      const next = this.gridNeighbour(g[4] + Math.sign(block - g[4]), g[5] + Math.sign(z - g[5]));
      if (next) [zone, path] = [next.zone, next.path];
    }
    this.setPath(zone, path, (x % this.path.points) << 8, 0);
    this.sitOn(o);
    this.steerYaw = this.rotation[1];
  }

  /** camera_grid_find_path (Crash 3 80023170): the linked path with that block and row. */
  private gridNeighbour(block: number, row: number): Spot | undefined {
    for (const dir of [1, 2]) {
      for (const s of this.links({ zone: this.zone!, path: this.path!, progress: 0, dir }, true)) {
        const g = find(s.path.items[0], 0x309, 0, 0, 2)?.values;
        if (g && g[5] === row && g[4] === block) return s;
      }
    }
    return undefined;
  }

  /** The angles of a path of any zone at a progress (camera_path_place's second half, for a path not the camera's). */
  private anglesOf(path: CamPath, progress: number): number[] {
    if (path === this.path && progress === this.progress) return [...this.pathRot];
    const i = progress >> 8, f = progress & 0xff;
    const rot = path === this.path ? this.rot : (path.zone.paths[get(path.items[0], 0x173, 0, 0, 2, 0)] ?? path).items[1];
    const r = rot && find(rot, 0x4b, 0, i * 2, 2)?.values;
    if (!r) return [0, 0, 0];
    return [0, 1, 2].map((a) => (f && i + 1 < path.points ? lerpAngle(r[a], r[6 + a], f) : r[a]));
  }

  // ---- the follow modes (Crash 3 8005C634) ----

  /**
   * Follow mode 0x40 (Crash 3 80024E80, gates of type 1): the camera stays on its path until message 0x400 (or a gate of
   * type 6) sets 8005B99B; then it is put on the gate's path at once, and the player's zone (obj+0x18) becomes the
   * camera's.
   */
  private followJump(target: number[]): void {
    if (!this.flag99b) {
      if (this.zone && this.path) this.setPath(this.zone, this.path, this.progress, 0);
      this.turn(target);
      return;
    }
    const zone = this.zones.get(this.followTo.zone);
    const path = zone?.paths[this.followTo.path];
    if (zone && path) this.setPath(zone, path, this.followTo.progress, 0);
    this.followMode = 0x10;
    this.autoDir = 0;
    if (this.zone) this.player?.setZone(this.zone.eid);
  }

  /**
   * Follow mode 0x20 (Crash 3 80024AD4, gates of type 3): the camera goes through the gate's end of its path onto the gate's
   * path, toward where that path keeps the player in its window, and the mode ends once it is there. A gate whose
   * first byte is set instead moves it in 16 frames (8005BA14 / 8005BA18): each frame a 1/n of the way along the
   * paths, and the position drawn from where it started toward the goal's place. The gate's path's events go to the
   * player at the end.
   */
  private followMove(target: number[]): void {
    const zone = this.zones.get(this.followTo.zone);
    const path = zone?.paths[this.followTo.path];
    if (!this.zone || !this.path || !zone || !path) {
      this.followMode = 0x10;
      return;
    }
    const on = this.path === path;
    const spots: Spot[] = [
      { zone: this.zone, path: this.path, progress: this.progress, dir: this.followTo.side },
      { zone, path, progress: on ? this.progress : this.followTo.progress, dir: this.followTo.progress === 0 ? 2 : 1 },
    ];
    const w = this.where(spots[1], target);
    const edge = w.side > 0 ? w.hi : w.lo;
    if (this.moveLeft === 0) {
      if (w.side !== 0) this.chaseLinked(spots, target, edge, w.side < 0, w.angle);
      const to = this.ease(spots, 2);
      this.setPath(to.zone, to.path, to.progress, 0);
      this.turn(target);
      if (this.path !== path) return;
    } else {
      if (w.side === 0) spots[1] = { ...spots[0] };
      else if (on) this.chase(spots, target, edge, w.side < 0, w.angle);
      else this.chaseLinked(spots, target, edge, w.side < 0, w.angle);
      const goal = placeOf(spots[1].path, spots[1].progress);
      const to = w.side === 0 ? { ...spots[0] } : this.ease(spots, 2, Math.trunc(0x100 / this.moveLeft));
      this.setPath(to.zone, to.path, to.progress, 0);
      const t = Math.trunc(((this.moveFrames - (this.moveLeft - 1)) * 0x400) / this.moveFrames);
      for (let a = 0; a < 3; a++) this.position[a] = (Math.imul(goal[a] - this.moveFrom[a], t) >> 10) + this.moveFrom[a];
      this.turn(target);
      if (--this.moveLeft !== 0) return;
    }
    this.followMode = 0x10;
    this.pathEvents(this.path!, this.followTo.progress);
  }

  /**
   * Follow mode 0x100 (Crash 3 80024F54, gates of type 5, the boss levels): in one frame the camera follows the paths linked
   * at the gate's end, one after another while there is exactly one, and stops at the end of the last.
   */
  private followLinks(target: number[]): void {
    // the game loops for as long as it takes; linked paths that came back round would hang it
    for (let guard = 0; this.followMode !== 0x10 && this.zone && this.path; guard++) {
      const here: Spot = { zone: this.zone, path: this.path, progress: this.progress, dir: this.autoDir };
      const next = this.links(here, true);
      if (next.length === 1 && guard < 64) {
        if (modeOf(next[0].path) !== this.mode) this.followMode = 0x10;
        this.setPath(next[0].zone, next[0].path, next[0].progress, 0);
      } else {
        this.setPath(this.zone, this.path, (this.path.points - 1) * 256, 0);
        this.followMode = 0x10;
      }
      this.turn(target);
    }
  }

  /**
   * FUN_80023084(path, progress): the path's events at that point (property 0x198: records of [length in words,
   * event, arguments]) go to the player; a negative event waits for loading instead (FUN_80012DC0(0); nothing here).
   */
  private pathEvents(path: CamPath, progress: number): void {
    const it = path.items[0];
    const r = find(it, 0x198, progress, 0, 1);
    if (!r || !this.player) return;
    const dv = new DataView(it.bytes.buffer, it.bytes.byteOffset, it.bytes.byteLength);
    let o = r.offset;
    for (let n = r.count; n > 0 && o + 8 <= it.bytes.length; ) {
      const len = dv.getInt32(o, true), event = dv.getInt32(o + 4, true);
      if (len <= 0) break;
      if (event >= 0) this.player.event(path, o + 8, event, len - 2);
      o += 4 * len;
      n -= len;
    }
  }

  /** FUN_80024268: move a spot `by` along its direction; the part past the end is returned as `over`. */
  private advance(s: Spot, by: number): { over: number; progress: number } {
    if (s.dir === 2) {
      const end = (pointCount(s.path) - 1) * 256;
      const p = s.progress + by;
      return p - end > 0 ? { over: p - end, progress: end } : { over: 0, progress: p };
    }
    const p = s.progress - by;
    return p < 0 ? { over: -p, progress: 0 } : { over: 0, progress: p };
  }

  /** FUN_800224A0: properties 0x252/0x254 lower the camera toward the player's depth (mode 2 and 3 paths). */
  private sink(target: number[]): void {
    if (!this.rot || !find(this.rot, 0x252, this.progress, 0, 0)) return;
    const v = find(this.rot, 0x254, this.progress, 0, 3)?.values;
    if (!v) return;
    const rate = v[2]; // * 8006CD98 >> 8, which is 0x100 after the camera reset
    const dz = this.position[2] - target[2];
    let d = dz - v[0] * 256;
    if (v[1] * 256 < dz) d = v[1] * 256 - v[0] * 256;
    const by = d < 0 ? 0 : Math.imul(d, rate);
    this.position[2] -= by >> 8;
  }

  /**
   * FUN_800237F8: which way Crash goes, seen from the camera, picks between the two distance windows of property 0x142
   * and the two pitches of 0x16E. The directions are bits: 1 away, 2 right, 4 toward the camera, 8 left. They come
   * from Crash's yaw against the steering yaw once it has given the same ones for 16 frames, and from the pad's held
   * directions at once. A state's blend then glides over.
   */
  private lookStates(): void {
    const p = this.player?.look();
    let way = 0;
    if (p?.free) {
      const held = p.held;
      const a = ((p.facing - this.steerYaw) << 20) >> 20;
      if (a >= 113 && a < 1935) way = 2;
      else if (a >= -1934 && a < -112) way = 8;
      if (a >= -909 && a < 910) way |= 4;
      else if (a < -1137 || a >= 1138) way |= 1;
      if (way !== this.lookWay) {
        this.lookWay = way;
        this.lookHeld = 0;
        way = 0;
      } else if (++this.lookHeld < 16) way = 0;
      else this.lookHeld = 15;
      way |= (held & 0x1000 ? 1 : held & 0x4000 ? 4 : 0) | (held & 0x2000 ? 2 : held & 0x8000 ? 8 : 0);
    }
    this.looks.forEach((s, i) => {
      const [first, second] = i === 0 ? [2, 8] : [1, 4];
      const next = way & first ? 0 : way & second ? 1 : s.next;
      if (next !== s.next) {
        s.next = next;
        s.wait = 0;
      }
      if (s.next !== s.on && ++s.wait > 0) {
        s.on = s.next;
        s.blend[1] = 0;
      }
      animate(s.blend, 0, ANIM_WINDOW[i], s.on ? 1 : -1);
    });
  }

  // ---- where the player is (FUN_8002433C, FUN_80023B04) ----

  /** FUN_80023B04: the distance window (property 0x142) at a spot: near and far edge, x.8. */
  private windowAt(s: Spot): [number, number] {
    let mode: number, settings: Item | null, rot: Item | null;
    if (s.path === this.path) {
      mode = this.mode;
      settings = this.settings;
      rot = this.rot;
    } else {
      mode = modeOf(s.path);
      const p = s.zone.paths[get(s.path.items[0], 0x173, 0, 0, 2, 0)] ?? s.path;
      settings = p.items[this.settingsItem] ?? p.items[0];
      rot = p.items[1];
    }
    const look = this.looks[mode & 0x2401 ? 1 : 0].blend[0];
    let v = settings ? find(settings, 0x142, s.progress, 0, 3)?.values : undefined;
    if (!v && rot) v = find(rot, 0x142, s.progress, 0, 3)?.values;
    if (!v) return [0, 0];
    if (mode & 0x240d) {
      let lo = v[0] * 256, hi = v[1] * 256;
      if (look !== 0) {
        const lo2 = v[2] * 256, hi2 = v[3] * 256;
        if (look === 0x400) [lo, hi] = [lo2, hi2];
        else [lo, hi] = [lo + ((lo2 - lo) * look >> 10), hi + ((hi2 - hi) * look >> 10)];
      }
      return [lo, hi];
    }
    return [v[0] << 8, v[1] << 8];
  }

  /** FUN_8002433C: -1 if the player is nearer than the window, 1 if farther, else 0; with the window and the view angle. */
  private where(s: Spot, target: number[]): { side: number; lo: number; hi: number; angle: number } {
    const [lo, hi] = this.windowAt(s);
    const kind = measureKind(modeOf(s.path));
    let d: number[];
    let yaw = 0;
    if (s.path === this.path) {
      d = [0, 1, 2].map((a) => target[a] - this.position[a]);
      yaw = this.pathRot[1];
    } else {
      const p = find(s.path.items[0], 0x4b, 0, s.progress >> 8, 2)!.values;
      d = [0, 1, 2].map((a) => target[a] - (s.path.zone.origin[a] + p[a]) * 256);
      if (kind !== 2) {
        const owner = s.zone.paths[get(s.path.items[0], 0x173, 0, 0, 2, 0)] ?? s.path;
        yaw = find(owner.items[1], 0x4b, 0, (s.progress >> 8) * 2, 2)?.values[1] ?? 0;
      }
    }
    let m: number;
    let angle = 0;
    if (kind === 2) m = -d[1];
    else {
      angle = -yaw;
      const c = this.trig.cos(angle), sn = this.trig.sin(angle);
      if (kind === 1) m = (((d[2] >> 8) * sn) >> 4) + (((d[0] >> 8) * c) >> 4);
      else m = (((d[0] >> 8) * sn) >> 4) - (((d[2] >> 8) * c) >> 4);
    }
    return { side: hi < m ? 1 : m < lo ? -1 : 0, lo, hi, angle };
  }

  // ---- moving along paths (FUN_80024658 and the four searches) ----

  /** How far a point is along the measuring direction, as the searches compute it (x.8). */
  private measure(kind: number, t: number[], p: number[], c: number, sn: number): number {
    if ((kind & 5) === 0) return (p[1] - t[1]) * 256;
    const dx = t[0] - p[0], dz = t[2] - p[2];
    if (kind === 1) return ((dz * sn) >> 4) + ((dx * c) >> 4);
    return ((dx * sn) >> 4) - ((dz * c) >> 4);
  }

  /**
   * FUN_80024B6C (pull forward: the measure must come down to `edge`) and FUN_800254D4 (push back: up to it): walk the
   * spot's path in its direction until the player's measure reaches the edge. Returns 0 when it does (progress set
   * there), the distance still missing when the path ends, or -1 when it gets no closer for three points.
   */
  private search(s: Spot, target: number[], edge: number, c: number, sn: number, kind: number, push: boolean): { r: number; progress: number } {
    const path = s.path;
    const o = path.zone.origin;
    const t = target.map((v) => v >> 8);
    const n = pointCount(path);
    const pt = (i: number) => {
      const v = find(path.items[0], 0x4b, 0, i, 2)!.values;
      return [v[0] + o[0], v[1] + o[1], v[2] + o[2]];
    };
    // how far the measure still is from the edge (> 0: not there yet)
    const excess = (d: number) => (push ? edge - d : d - edge);
    const step = (e0: number, e1: number) => Math.trunc((e0 * 256) / (e0 - e1));
    let progress = s.progress;
    const i0 = progress >> 8;
    const a = pt(i0);
    const next = i0 < n - 1 ? i0 + 1 : i0;
    const b = next !== i0 ? pt(next) : a;
    const f = progress & 0xff;
    const here = [0, 1, 2].map((k) => a[k] + (((b[k] - a[k]) * f) >> 8));
    let ex = excess(this.measure(kind, t, here, c, sn));
    if (ex <= 0) return { r: -ex, progress };
    const forward = s.dir === 2;
    const firstIndex = forward ? next : i0;
    const firstEx = excess(this.measure(kind, t, forward ? b : a, c, sn));
    if (firstEx <= 0) {
      // the edge lies between here and that point
      const k = step(ex, firstEx);
      return { r: 0, progress: forward ? progress + (((next * 256 - progress) * k) >> 8) : progress - (((progress - i0 * 256) * k) >> 8) };
    }
    // walk point by point; give up after three points that get no closer
    let tries = 0;
    let lastEx = firstEx;
    let idx = firstIndex;
    if (!(ex <= firstEx)) {
      progress = firstIndex << 8;
      ex = firstEx;
    }
    for (;;) {
      if (forward ? idx === n - 1 : idx === 0) return { r: ex, progress };
      const j = forward ? idx + 1 : idx - 1;
      const exJ = excess(this.measure(kind, t, pt(j), c, sn));
      if (exJ <= 0) {
        const k = step(lastEx, exJ);
        return { r: 0, progress: forward ? idx * 256 + k : idx * 256 - k };
      }
      tries++;
      // (pushing toward the end the game also takes an equal distance as closer)
      if (forward && push ? exJ <= ex : exJ < ex) {
        progress = j << 8;
        tries = 0;
        ex = exJ;
      } else if (tries > 2) return { r: -1, progress };
      lastEx = exJ;
      idx = j;
    }
  }

  /** FUN_80024A48 / FUN_800253B0: search toward the end first, then toward the start; keep the better (sets s.dir). */
  private searchBoth(s: Spot, target: number[], edge: number, c: number, sn: number, kind: number, push: boolean): { r: number; progress: number } {
    s.dir = 2;
    let best = this.search(s, target, edge, c, sn, kind, push);
    let dir = 2;
    if (best.r !== 0) {
      s.dir = 1;
      const back = this.search(s, target, edge, c, sn, kind, push);
      if (back.r >= 0 && (best.r < 0 || back.r < best.r)) {
        best = back;
        dir = 1;
      }
    }
    s.dir = dir;
    return best;
  }

  /**
   * FUN_80024658 (with count 1): find where the camera has to be on its path, or on a path linked to the end it
   * runs into, so the player's measure meets `edge`. spots[0] is the camera; spots[1] becomes the goal. Returns 2.
   */
  private chase(spots: Spot[], target: number[], edge: number, push: boolean, angle: number): number {
    const kind = measureKind(modeOf(spots[0].path));
    let c = 0, sn = 0;
    if (kind !== 2) {
      c = this.trig.cos(angle);
      sn = this.trig.sin(angle);
    }
    const first = this.searchBoth(spots[0], target, edge, c, sn, kind, push);
    let best = first.r;
    spots[1] = { ...spots[0], progress: first.progress };
    if (best === 0) return 2;
    let pushing = push;
    for (const link of this.links(spots[0])) {
      const k2 = measureKind(modeOf(link.path));
      if (k2 === kind) {
        const r = this.search(link, target, edge, c, sn, k2, pushing);
        if (best < 0 || (r.r >= 0 && r.r < best)) {
          spots[1] = { ...link, progress: r.progress };
          best = r.r;
        }
      } else if (k2 !== 0) {
        const w = this.where(link, target);
        if (w.side === 0) {
          spots[1] = { ...link };
          return 2;
        }
        // the game reuses its push-back flag for the rest of the links here, and passes the window's near edge
        // when the player is past the far one (and the far edge otherwise): kept as it is
        pushing = w.side !== 0;
        if (k2 !== 2) {
          c = this.trig.cos(w.angle);
          sn = this.trig.sin(w.angle);
        }
        const r = w.side >= 0 ? this.search(link, target, w.lo, c, sn, k2, false) : this.search(link, target, w.hi, c, sn, k2, true);
        if (best < 0 || (r.r >= 0 && r.r < best)) {
          spots[1] = { ...link, progress: r.progress };
          best = r.r;
        }
      }
    }
    return 2;
  }

  /**
   * FUN_80024658 with count 2 (follow mode 6): spots[1] is already on the path to search; only it is searched, in its
   * direction, and its progress set to where the player's measure meets `edge`.
   */
  private chaseLinked(spots: Spot[], target: number[], edge: number, push: boolean, angle: number): void {
    const kind = measureKind(modeOf(spots[1].path));
    let c = 0, sn = 0;
    if (kind !== 2) {
      c = this.trig.cos(angle);
      sn = this.trig.sin(angle);
    }
    spots[1].progress = this.search(spots[1], target, edge, c, sn, kind, push).progress;
  }

  /**
   * FUN_800267C4: the paths linked to the end of a spot's path it is heading for (dir 1: the start, else the end),
   * from property 0x109 (4 bytes each: 1 = enter at the start (else the end), path index, neighbour index), open
   * ones only (80060900 / 80060904 bits), or `all`.
   */
  private links(s: Spot, all = false): Spot[] {
    const it = s.path.items[0];
    const atStart = s.dir === 1;
    const r = find(it, 0x109, atStart ? 0 : (pointCount(s.path) - 1) * 256, 0, 1);
    if (!r) return [];
    const mask = all ? 0xffff : atStart ? this.linkStart : this.linkEnd;
    const out: Spot[] = [];
    for (let i = 0; i < r.count; i++) {
      if (!(mask & (1 << i))) continue;
      const b = r.offset + 4 * i;
      const kind = it.bytes[b], index = it.bytes[b + 1], neighbour = it.bytes[b + 2];
      const zone = this.zones.get(s.zone.neighbours[neighbour]);
      const path = zone?.paths[index];
      if (!zone || !path) continue;
      out.push(kind === 1 ? { zone, path, progress: 0, dir: 2 } : { zone, path, progress: (pointCount(path) - 1) * 256, dir: 1 });
    }
    return out;
  }

  /**
   * FUN_80023E60: ease from spots[0] toward spots[n-1]: the step grows with the distance (property 0xC9 sets the
   * speed); under 9 units it arrives. With a `rate` (0 or more) the step is that many 256ths of the distance instead.
   */
  private ease(spots: Spot[], n: number, rate = -1): Spot {
    const from = spots[0], goal = spots[n - 1];
    let dist: number;
    if (from.path === goal.path) dist = Math.abs(goal.progress - from.progress);
    else {
      dist = from.dir === 2 ? (pointCount(from.path) - 1) * 256 - from.progress : from.progress;
      dist += goal.dir === 1 ? (pointCount(goal.path) - 1) * 256 - goal.progress : goal.progress;
    }
    if (rate >= 0) dist = Math.imul(dist, rate) >> 8;
    else {
      const speed = get(from.path.items[0], 0xc9, 0, 0, 2, 0);
      const scaled = Math.imul(dist, speed) >> 8;
      if (scaled < 9) return { ...goal };
      const capped = Math.min(scaled, 0x7d000);
      const step = speed ? Math.trunc(((Math.trunc((capped * 300) / 0x7d000) + 100) * 0x10000) / speed) : dist;
      if (step < dist) dist = step;
    }
    // walk that far from spots[0], onto spots[1] past its end
    let cur = from;
    let end = from.dir === 2 ? (pointCount(from.path) - 1) * 256 : 0;
    let p = from.progress;
    for (let k = 1; ; k++) {
      if (cur.dir === 2) {
        const room = end - p;
        if (dist <= room) return { zone: cur.zone, path: cur.path, progress: p + dist, dir: cur.dir };
        dist -= room;
      } else {
        if (dist <= p) return { zone: cur.zone, path: cur.path, progress: p - dist, dir: cur.dir };
        dist -= p;
      }
      const next = spots[k];
      if (!next) return { ...goal };
      const last = (pointCount(next.path) - 1) * 256;
      if (next.dir === 2) {
        p = 1;
        end = last;
      } else {
        end = 0;
        p = last - 1;
      }
      cur = next;
    }
  }

  // ---- turning toward the player (FUN_800231B0) ----

  private turn(target: number[]): void {
    if (!this.rot) return;
    const v = [0, 1, 2].map((a) => target[a] - this.position[a]);
    // FUN_80031340: yaw toward the player, and the pitch if the player is within 90 degrees of the path's yaw
    const yaw = this.trig.atan2(-v[0], -v[2]) & 0xfff;
    let pitch: number;
    if (((fold(yaw - (this.pathRot[1] & 0xfff)) + 0x400) >>> 0) < 0x801) {
      const a = -yaw;
      const c = this.trig.cos(a), sn = this.trig.sin(a);
      pitch = this.trig.atan2(v[1], (((-v[2] >> 8) * c) >> 4) - (((-v[0] >> 8) * sn) >> 4)) & 0xfff;
    } else pitch = 0xfffffc00 | 0;
    const toward = [(pitch + this.lookOffset) & 0xfff, yaw, 0];
    const w = (this.settings && find(this.settings, 0x183, this.progress, 0, 3)?.values) || find(this.rot, 0x183, this.progress, 0, 3)?.values;
    let r = w
      ? [0, 1, 2].map((a) => lerpAngle(toward[a], this.pathRot[a], w[a]))
      : [0, 1, 2].map((a) => halfAngle(toward[a], this.pathRot[a]));
    // the words messages 0x500 and 0x600 set and mode 8 animates turn the pitch
    if (this.extra[3] !== 0) r[0] = lerpAngle(r[0], this.extra[0], this.extra[3] >> 2);
    r[0] = (r[0] + this.pitchOffset()) & 0xfff;
    if (this.blend.on) {
      const into = (this.vsync - this.blend.start) >>> 0;
      if (into < 0x154) {
        const t = Math.trunc((into * 256) / 0x154);
        r = r.map((v2, a) => lerpAngle(this.blend.from[a], v2, t));
      } else this.blend.on = false;
    }
    if (!this.flag99b && this.prevRot[0] !== 0x1001 && this.mode !== 2) r = r.map((v2, a) => approachAngle(this.prevRot[a], v2, 0x80, 0x2d));
    const lim = find(this.rot, 0x119, this.progress, 0, 3)?.values;
    if (lim) {
      let d = fold((r[0] & 0xfff) - (this.pathRot[0] & 0xfff));
      d = Math.max(-lim[3], Math.min(lim[2], d));
      r[0] = ((this.pathRot[0] & 0xfff) + d) & 0xfff;
      let e = fold((r[1] & 0xfff) - (this.pathRot[1] & 0xfff));
      e = Math.max(-lim[1], Math.min(lim[0], e));
      r[1] = ((this.pathRot[1] & 0xfff) + e) & 0xfff;
      r[2] &= 0xfff;
    }
    for (let a = 0; a < 3; a++) this.rotation[a] = r[a];
  }

  /** FUN_80023DC4: property 0x16E of the settings item, a pitch offset (blended by the second look state). */
  private pitchOffset(): number {
    const v = this.settings ? find(this.settings, 0x16e, this.progress, 0, 3)?.values : undefined;
    if (!v) return 0;
    const look = this.looks[1].blend[0];
    if (look === 0) return v[0];
    return look === 0x400 ? v[1] : lerpAngle(v[0], v[1], look >> 2);
  }

  // ---- camera messages (FUN_80025D18, FUN_80025FDC, FUN_800260F4) ----

  /** FUN_80025D18: properties 0x1E2-0x1E4 of item 1 are boxes; the player leaving one sends message 0 (gates). */
  private checkBounds(target: number[]): void {
    if (!this.rot) return;
    const box = find(this.rot, 0x1e3, this.progress, 0, 0)?.values;
    if (box && box[0] <= box[1]) {
      const dy = target[1] - this.position[1];
      if (dy < box[0] << 8 || box[1] << 8 < dy) this.post(0, [box[2] << 8]);
    }
    let x = find(this.rot, 0x1e2, this.progress, 0, 0)?.values;
    if (x && x[1] < x[0]) x = undefined;
    let z = find(this.rot, 0x1e4, this.progress, 0, 0)?.values;
    if (z && z[1] < z[0]) z = undefined;
    if (!x && !z) return;
    const dx = (target[0] - this.position[0]) >> 8, dz = (target[2] - this.position[2]) >> 8;
    const a = -this.pathRot[1];
    const c = this.trig.cos(a), sn = this.trig.sin(a);
    const side = ((dz * sn) >> 4) + ((dx * c) >> 4);
    const ahead = ((dx * sn) >> 4) - ((dz * c) >> 4);
    if (x && (side < x[0] << 8 || x[1] << 8 < side)) this.post(0, [x[2] << 8]);
    if (z && (ahead < z[0] << 8 || z[1] << 8 < ahead)) this.post(0, [z[2] << 8]);
  }

  /** camera_message_post (Crash 3 80027D6C): queue a camera message (at most 8 a frame); GOOL sends them with opcode 0x48. Kind 0xB00 is Player.cameraNow. */
  post(kind: number, args: number[]): void {
    if (this.requests.length < 8) this.requests.push([kind, ...args]);
  }

  /**
   * FUN_8002609C / FUN_800260F4: run the queued messages. 0x500 and 0x600 set the camera's state words
   * (Crash 3 8005C690..A4) that camera_turn and mode 8 read: 0x500 the look target, 0x600 starts (or ends) the blend
   * toward it; 0xA00 names the object the camera rides on.
   */
  private processRequests(): void {
    for (const [kind, arg, arg2, arg3] of this.requests) {
      if (kind === 0x500) {
        this.extra[arg * 3] = arg2;
        this.extra[arg * 3 + 1] = arg3;
      } else if (kind === 0x600) {
        if (arg2 === 0) {
          this.extra[arg * 3 + 5] = -1;
          this.extra[arg * 3 + 4] = 0;
        } else {
          this.extra[arg * 3 + 5] = 1;
          this.extra[arg * 3 + 2] = arg3;
          this.extra[arg * 3 + 4] = 0;
        }
      } else if (kind === 0xa00) this.rideOn = arg;
      if (kind === 0) this.gates(arg >> 8);
      else if (kind === 0x100) {
        if (this.settingsItem !== arg >> 8) {
          this.selectSettings(arg >> 8);
          this.blend = { on: true, start: this.vsync, from: [...this.prevRot] };
        }
      } else if (kind === 0x200) this.gateMask |= arg >> 8;
      else if (kind === 0x300) this.gateMask &= ~(arg >> 8);
      else if (kind === 0x400) this.flag99b = 1;
    }
    this.requests.length = 0;
  }

  /**
   * FUN_80026334: the current path's gates (property 0x1A8 at its end, then at its start) whose bits match fire
   * (FUN_8002648C). Gate records: +1 argument, +2 type, +3 record length, +4 bits. Types: 2 opens links (80060900 or
   * 80060904 = argument), 4 switches the settings item, 6 sets 8005B99B; 1, 3, 5 start the follow modes 0x40, 0x20, 0x100
   * toward the path the gate's argument picks from the links at that end (types 1 and 3; type 1 sends that path's
   * events at once) or along the links (type 5).
   */
  private gates(bits: number): void {
    bits &= ~this.gateMask;
    if (!bits || !this.path) return;
    const it = this.path.items[0];
    for (const [at, end] of [[this.last, 2], [0, 1]] as const) {
      const r = find(it, 0x1a8, at, 0, 1);
      if (!r) continue;
      let o = r.offset;
      const dv = new DataView(it.bytes.buffer, it.bytes.byteOffset, it.bytes.byteLength);
      while (o + 4 <= it.bytes.length && dv.getInt8(o + 3) !== 0) {
        if (dv.getUint32(o + 4, true) === bits) {
          const type = dv.getUint8(o + 2), arg = dv.getUint8(o + 1);
          if (type === 2) {
            if (end === 1) this.linkStart = arg;
            else this.linkEnd = arg;
          } else if (type === 4) {
            if (this.settingsItem !== dv.getInt8(o + 1)) {
              this.selectSettings(dv.getInt8(o + 1));
              this.startBlend();
            }
          } else if (type === 6) this.flag99b = 1;
          else if (type === 1 || type === 3) {
            const mode = type === 1 ? 0x40 : 0x20;
            if (this.followMode !== mode) {
              this.followMode = mode;
              this.followStart(dv.getInt8(o + 1), end, type, dv.getInt8(o) !== 0);
            }
          } else if (type === 5 && this.followMode !== 0x100) {
            this.followMode = 0x100;
            this.autoDir = end;
          }
        }
        o += dv.getInt8(o + 3);
      }
    }
  }

  /**
   * The rest of FUN_8002648C for gates of types 1 and 3: link `index` at the gate's end of the current path (property
   * 0x109) names the zone (a neighbour), the path and whether it is entered at its start; type 3 with its first byte
   * set times the move (16 frames from the camera's position); type 1 sends the path's events now.
   */
  private followStart(index: number, side: number, type: number, timed: boolean): void {
    if (!this.path) return;
    const it = this.path.items[0];
    const row = find(it, 0x109, side === 1 ? 0 : this.last, 0, 1);
    if (!row) return;
    const b = row.offset + 4 * index;
    const zoneEid = this.path.zone.neighbours[it.bytes[b + 2]];
    const path = this.zones.get(zoneEid)?.paths[it.bytes[b + 1]];
    if (!path) return;
    const progress = it.bytes[b] === 1 ? 0 : (path.points - 1) * 256;
    this.followTo = { zone: zoneEid, path: it.bytes[b + 1], progress, side };
    if (type === 3) {
      if (timed) {
        this.moveFrames = this.moveLeft = 16;
        for (let a = 0; a < 3; a++) this.moveFrom[a] = this.position[a];
      }
    } else this.pathEvents(path, progress);
  }

  // ---- what camera_setup_matrices (80017BC4) and frame_end (8001645C) take from the camera ----

  /**
   * The screen's background (frame_end): property 0x1FA of item 1 = [kind, colour, colour 2]; kind 2 splits the screen
   * at the line from 0x1F9, moved by the camera's pitch and projection; with none the screen is cleared black.
   * Returns the colour above the split, the colour below and the split line (0-216, screen lines from the top).
   */
  /**
   * world_render_mode_from_zone (Crash 3 80021E94, called by camera_setup_matrices every frame): the zone render flags
   * 80067A28 are property 0x185 of the settings item (80065D6C) at the progress (0 when absent), and they pick the world
   * renderer: the last of 0x800004 (dark), 8 (water), 0x8000000 (moving light) and 0x40 that is set wins. `water` is
   * property 0x1B8 [timer shift, size shift] (800676F0 / F4, for flags 8 and 0x8000000); it keeps the last values found,
   * as the game's globals do.
   */
  renderSettings(): { flags: number; renderer: number; water: [number, number]; lodStep: number } {
    const at = this.progress;
    const flags = this.settings ? (find(this.settings, 0x185, at, 0, 0)?.values[0] ?? 0) >>> 0 : 0;
    let renderer = 0;
    for (const bit of [0x800004, 8, 0x8000000, 0x40]) if (flags & bit) renderer = bit;
    const read = (id: number, n: number) => {
      const v = this.settings ? find(this.settings, id, at, 0, 0)?.values : undefined;
      return v && v.length >= n ? v : null;
    };
    if (flags & 0x8000008) this.waterArgs = (read(0x1b8, 2)?.slice(0, 2) as [number, number]) ?? this.waterArgs;
    return { flags, renderer, water: this.waterArgs, lodStep: (read(0x307, 1)?.[0] ?? 6) & 31 };
  }
  private waterArgs: [number, number] = [0, 0];

  /**
   * The objects' side of 80021E94, written to the runtime's memory before the objects run (camera_setup_matrices comes
   * before gool_update_all in main_loop): the zone flags (80067A28, also 800690D4); the default object render mode
   * 80067A1C = 6, 10 under flag 1 with property 0x186, 8 under 0x800004 and 0x8000000 (sprites then 5, 80067A2C);
   * property 0x186 under flags 1 and 0x1000 (800676E4 = p0 << 4, 8006906C = 800690D0 = p0, but with flag 0x40000000 the
   * height stays the scripts' own, 800690D0; 800676E8 = p2, EC = p1, 80067A20 = p3, A24 = p4; without it 800690D0 =
   * 0x80000000 and A20 = A24 = 0, the others kept); property 0x1B8 and the colour of the moving light (80067A10).
   * The draw kinds of objects that name none are 3 for models (80067A34) and 4 for sprites (80067A30).
   * Returns [address, value] pairs; `height` reads 800690D0.
   */
  objectSettings(height: () => number = () => 0): [number, number][] {
    const at = this.progress;
    const read = (id: number) => (this.settings ? find(this.settings, id, at, 0, 0)?.values ?? null : null);
    const flags = (read(0x185)?.[0] ?? 0) | 0;
    const out: [number, number][] = [[0x80067a28 | 0, flags], [0x800690d4 | 0, flags], [0x80067a34 | 0, 3], [0x80067a30 | 0, 4]];
    let mode = 6, sprites = 4;
    const p = flags & 0x1001 ? read(0x186) : null;
    if (p && p.length >= 5) {
      if (flags & 1) mode = 10;
      out.push([0x800676e8 | 0, p[2] | 0], [0x800676ec | 0, p[1] | 0], [0x80067a20 | 0, p[3] | 0], [0x80067a24 | 0, p[4] | 0]);
      out.push([0x80069208 | 0, p[3] | 0], [0x8006920c | 0, p[4] | 0]);
      if (!(flags & 0x40000000)) out.push([0x800676e4 | 0, p[0] << 4], [0x8006906c | 0, p[0] | 0], [0x800690d0 | 0, p[0] | 0]);
      else out.push([0x800676e4 | 0, height() << 4]);
    } else out.push([0x800690d0 | 0, 0x80000000 | 0], [0x80067a20 | 0, 0], [0x80067a24 | 0, 0]);
    if (flags & 0x8000008) this.renderSettings().water.forEach((v, i) => out.push([(0x800676f0 + 4 * i) | 0, v | 0]));
    if (flags & 0x8800004) (mode = 8), (sprites = 5);
    if (flags & 0x8000000) out.push([0x80067a10 | 0, 0x282c300]);
    out.push([0x80067a1c | 0, mode], [0x80067a2c | 0, sprites]);
    // new in Crash 3 (80021E94): under flag 0x4000000 the four values of property 0x2F9 of the path's item 1 (80065D68),
    // << 8, in g[164]-g[167]; property 0x345 of the settings item (80065D6C; 0 without) in g[192], which the particles
    // of PartC add to their v54
    const selected = (id: number) => (this.settings ? find(this.settings, id, at, 0, 3)?.values ?? null : null);
    const own = (id: number) => (this.rot ? find(this.rot, id, at, 0, 3)?.values ?? null : null);
    out.push([0x800691f8 | 0, (selected(0x345)?.[0] ?? 0) | 0]);
    if (flags & 0x4000000) own(0x2f9)?.slice(0, 4).forEach((v, i) => out.push([(0x80069188 + 4 * i) | 0, v << 8]));
    return out;
  }

  /** What FUN_80020A24 reads for the streaks (zone flag 0x10) and the dots (0x400000): see effects.ts. */
  effectSettings(): EffectSettings {
    const read = (id: number, mode: number) => (this.settings ? find(this.settings, id, this.progress, 0, mode)?.values ?? null : null);
    return { streaks: read(0x1b5, 3), colors: read(0x1b6, 0), dots: read(0x2aa, 3) };
  }

  /** The game's sine (table 8005BCB0) at 0, 64, ..., 1024: the 16 steps of a quarter turn the water wave uses. */
  waveSines(): number[] {
    return Array.from({ length: 17 }, (_, i) => this.trig.sin(64 * i));
  }

  /** `cover`: g[73] (8006CC94), the pause's shrinking picture, which moves the line up; `h`: this frame's H. */
  background(cover = 0, h = this.projection): { top: [number, number, number]; bottom: [number, number, number]; split: number } {
    const rgb = (c: number): [number, number, number] => [c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff];
    const v = this.rot ? find(this.rot, 0x1fa, this.progress, 0, 0)?.values : undefined;
    if (!v || v[0] !== 2) {
      const c = v && v[0] === 1 ? rgb(v[1]) : rgb(0);
      return { top: c, bottom: c, split: 216 };
    }
    const at = this.rot ? find(this.rot, 0x1f9, this.progress, 0, 3)?.values[0] ?? 0 : 0;
    const line = ((Math.imul(Math.imul(h, this.trig.sin(this.rotation[0])), 0xaa) >> 20) - (at - 0x6c)) - 15 * cover;
    if (line < 0) return { top: rgb(v[2]), bottom: rgb(v[2]), split: 0 };
    if (line >= 0xd7) return { top: rgb(v[1]), bottom: rgb(v[1]), split: 216 };
    return { top: rgb(v[1]), bottom: rgb(v[2]), split: line + 1 };
  }
}
