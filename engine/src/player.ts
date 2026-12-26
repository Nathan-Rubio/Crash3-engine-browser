// Crash himself on the developer page: the level's GOOL runtime (gool/runtime.ts), stepped once per game frame with
// the pad held from the keyboard. Entities spawn and go through the game's spawn queue (gool/spawnqueue.ts) as the
// game camera passes the points of its paths; without a game camera only the start zone and its neighbours spawn. Each
// frame the game camera's zone becomes g_currentZone (800608CC: the camera keeps it in the game, and collision works
// from its neighbours), its path yaw becomes 80060914 (the pad steers relative to it), and its position and angles
// g_cameraPos / g_cameraRot, as main_loop has them.
// The objects the runtime queued for drawing each frame come out of draws() (objmesh.ts) for the view.
import { SPAWN_SIZE, SPAWNS } from "./nsd.ts";
import { entryName, type Nsf } from "./nsf.ts";
import { G, GoolRuntime, type LevelCarry } from "./gool/runtime.ts";
import { SpawnQueue } from "./gool/spawnqueue.ts";
import type { GameCamera } from "./gamecamera.ts";
import type { AudioMessage } from "./audio/host.ts";
import type { CardPort } from "./memcard.ts";
import { objectDraws, type ObjectDraw } from "./objmesh.ts";
import { groundMaps, type GroundMaps } from "./ground.ts";
import { objectLines, particleFields, stepEffects, type EffectSettings, type ParticleField } from "./effects.ts";

/** The pad's held-word bits (pad_update 800158E0). */
export const PAD = {
  up: 0x1000, right: 0x2000, down: 0x4000, left: 0x8000,
  cross: 0x40, square: 0x80, circle: 0x20, triangle: 0x10,
  l1: 0x04, r1: 0x08, l2: 0x01, r2: 0x02, start: 0x0800, select: 0x0100,
};

/** FUN_80016C58: the projection distance with the picture `n` steps (0-8, g[73]) shrunk; 2/3 of it at 8. */
export function shrunkProjection(h: number, n: number): number {
  return h - Math.trunc(h / 24) * n;
}

export class Player {
  private readonly nsf: Nsf;
  private readonly nsd: Uint8Array;
  private readonly exe: Uint8Array;
  private readonly camera: GameCamera | null;
  private rt!: GoolRuntime;
  private queue!: SpawnQueue;
  private obj = 0;
  private zones = new Map<number, number>();
  /** What the previous level left (a level switch); null: the game booted on this level. */
  private readonly carry: LevelCarry | null;
  /** Where the level's sound goes (the page's audio output); null: silent. */
  private readonly audio: ((m: AudioMessage) => void) | null;
  /** Memory card slot 1 (the page's); null: no card. */
  private readonly card: CardPort | null;

  constructor(nsf: Nsf, nsd: Uint8Array, exe: Uint8Array, camera: GameCamera | null = null, carry: LevelCarry | null = null,
    audio: ((m: AudioMessage) => void) | null = null, card: CardPort | null = null) {
    this.nsf = nsf;
    this.nsd = nsd;
    this.exe = exe;
    this.camera = camera;
    this.carry = carry;
    this.audio = audio;
    this.card = card;
    this.dirt = [...nsf.entries.values()].find((e) => entryName(e.eid) === "DirnD")?.items ?? null;
    this.restart();
  }

  /** Whether the level has a player entity (the title and some special levels have other player objects). */
  get alive(): boolean {
    return this.obj !== 0 && this.rt.ram.r32(G.player) === this.obj && this.rt.ram.r32(this.obj + 4) === 3;
  }

  /** The jetpack's up and down (jetpack.ts): true direct, false the original's; null leaves the game's option alone. */
  private direct: boolean | null = null;

  get jetpackDirect(): boolean | null {
    return this.direct;
  }

  set jetpackDirect(on: boolean | null) {
    this.direct = on;
    this.writeJetpack();
  }

  /** The game's option word g[32] (8006CBF0): bit 0 = "PAD: DIRECT". */
  private writeJetpack(): void {
    const ram = this.rt.ram;
    if (this.direct !== null) ram.w32(0x80068f78 | 0, (ram.r32(0x80068f78 | 0) & ~1) | (this.direct ? 1 : 0));
  }

  /**
   * After a frame: a change made while the game is paused is the player's, in the pause menu's Options, and becomes the
   * setting; any other (a new game clears the word, a loaded save brings its own) gives way to the setting.
   */
  private followJetpack(): void {
    if (this.direct === null) return;
    const now = (this.rt.ram.r32(0x80068f78 | 0) & 1) !== 0;
    if (now === this.direct) return;
    if (this.rt.paused) this.direct = now;
    else this.writeJetpack();
  }

  /**
   * A fresh runtime. With the game camera: the camera starts again on the level's spawn record, and its path's spawn
   * lists bring the entities (camera_set_path 800200A8 → entity_spawn_queue_run 8001A23C), Crash among them when the
   * list has his entity. Otherwise, or when no list has him: Crash from his entity (the first zone that has it), then
   * without a camera his zone's and its neighbours' entities.
   */
  restart(): void {
    const rt = new GoolRuntime(this.nsf, this.nsd, this.exe, this.carry ?? undefined, this.audio, this.card);
    const ram = rt.ram;
    this.rt = rt;
    this.writeJetpack();
    this.queue = new SpawnQueue(rt);
    this.obj = 0;
    this.zones.clear();
    if (this.camera) {
      const queue = this.queue;
      this.camera.spawns = {
        add: (request, keys) => queue.add(request, keys),
        killAll: () => queue.killAll(),
        leave: (zoneEid) => rt.leaveZone(this.zone(zoneEid)),
        enter: (zoneEid) => {
          const z = this.zone(zoneEid);
          rt.enterZone(z);
          rt.activateZones(z);
        },
        run: (zoneEid, only) => {
          const z = this.zone(zoneEid);
          // camera_set_path sets g_currentZone before it runs the queue
          if (only === -1) rt.enterZone(z);
          queue.run(z, only);
        },
      };
      const camera = this.camera;
      rt.cameraMessage = (kind, args) => {
        if (kind === 0xb00) this.cameraNow(camera);
        else camera.post(kind, args);
      };
      camera.player = {
        // FUN_80023084: gool_send_event(0, g_player, event, argc, argv), argv in the camera path's item in memory
        event: (path, offset, event, argc) => {
          const p = ram.r32(G.player);
          if (!p) return;
          const z = this.zone(path.zone.eid);
          const item = ram.r32(z + 0x10 + 4 * (ram.r32(ram.r32(z + 0x10) + 0x184) + 3 * path.index));
          rt.sendEvent(0, p, event, argc, item + offset);
        },
        broadcast: (event) => rt.broadcast(0, event, 0, 0, 0),
        setZone: (eid) => {
          const p = ram.r32(G.player);
          if (p) ram.w32(p + 0x18, this.zone(eid));
        },
        look: () => {
          const p = ram.r32(G.player);
          const how = p ? ram.r32(p + 0x100) >>> 28 : 0;
          return p ? { free: (ram.r32(p + 0xac) & 0x80) !== 0 && how !== 1 && how !== 8, facing: ram.r32(p + 0x70), held: ram.r32(0x80065bf4 | 0) } : null;
        },
        object: (at) => ({ position: [0x60, 0x64, 0x68].map((o) => ram.r32(at + o)), rotation: [0x6c, 0x70, 0x74].map((o) => ram.r32(at + o)) }),
        skipLocked: () => ram.r32(0x800690a0 | 0) !== 0,
        musicStart: () => rt.sound.musicStart(),
      };
      rt.checkpointCamera = {
        where: () => camera.located(),
        killQueued: () => {
          queue.killAll();
          queue.run(ram.r32(G.currentZone), -1);
        },
        place: (zone, path, progress, flags) => {
          camera.place(zone, path, progress, flags);
        },
      };
      // zdat_level_start (8001F9C4): the spawn record (in the warp room, by the level Crash came from)
      const { index, progress } = rt.levelStart();
      const header = ram.r32(G.levelHeader);
      const record = header + SPAWNS + index * SPAWN_SIZE;
      const zoneEid = ram.r32(record) >>> 0;
      // camera_set_path eases from the angles g_cameraRot (80060800) the level before left
      if (this.carry?.looks) this.camera.looks = this.carry.looks;
      if (this.carry) for (let a = 0; a < 3; a++) this.camera.rotation[a] = ram.r32((0x80065cfc + 4 * a) | 0);
      if (!this.camera.start(zoneEid, ram.r32(record + 4), progress)) this.camera.restart();
      // the load outlasts the camera's blend from the level before
      this.camera.tick(rt.loadedClock);
      // main_loop after a reload (g_nextLevelId −2): level_restore_checkpoint (8002F6C8) of record 0
      if (this.carry?.reload) rt.checkpointRestore(0x80065dd8 | 0);
      const p = ram.r32(G.player);
      if (p && ram.r32(p + 4) === 3) {
        this.obj = p;
        return;
      }
    }
    const entities = (z: number) => ram.r32(ram.r32(z + 0x10) + 0x18c);
    let start = 0;
    for (const e of this.nsf.entries.values()) {
      if (e.type !== 7) continue;
      const z = this.zone(e.eid);
      for (let n = 0; n < entities(z) && !this.obj; n++) {
        const r = rt.spawnEntity(z, n);
        if (r < -0xfe && r === ram.r32(G.player)) {
          this.obj = r;
          start = z;
        } else if (r < -0xfe) rt.kill(r, false);
      }
      if (this.obj) break;
    }
    if (!start || this.camera) return;
    rt.enterZone(start);
    // the start zone and its neighbours (header +0x194, the first 8), which the game's spawn queue (8001A23C) draws from
    const near = [start];
    const h = ram.r32(start + 0x10);
    for (let i = 0; i < Math.min(8, ram.r32(h + 0x190)); i++) {
      const r = rt.resolve(h + 0x194 + 4 * i);
      // through zone() so the entities point back at their zone (entity_path_eval reads the origin from it)
      const z = r < -0xff ? this.zone(ram.r32(r + 4)) : 0;
      if (z && !near.includes(z)) near.push(z);
    }
    for (const z of near) for (let n = 0; n < entities(z); n++) rt.spawnEntity(z, n);
  }

  /**
   * main_loop's level switch (80011A6C), at the start of a frame: when the level asks for another one, the level
   * and what it carries there (the level's objects get event 0x2900 first); else null.
   */
  levelChange(): { level: number; carry: LevelCarry } | null {
    const request = this.rt.levelRequest();
    if (!request) return null;
    const carry = this.rt.leaveLevel(request.level, request.reload);
    carry.looks = this.camera?.looks;
    return { level: request.level, carry };
  }

  private zone(eid: number): number {
    let z = this.zones.get(eid);
    if (z === undefined) {
      z = this.rt.zone(eid);
      this.zones.set(eid, z);
    }
    return z;
  }

  /** g_cameraPos and g_cameraRot, also g[37]-g[42]. */
  private writeCamera(camera: { position: number[]; rotation: number[] }): void {
    const ram = this.rt.ram;
    for (let a = 0; a < 3; a++) {
      for (const at of [0x80065cf0, 0x80068f8c]) ram.w32((at + 4 * a) | 0, camera.position[a]);
      for (const at of [0x80065cfc, 0x80068f98]) ram.w32((at + 4 * a) | 0, camera.rotation[a]);
    }
  }

  /**
   * New in Crash 3, camera_message_post 80027D6C kind 0xB00: with bit 0x40000000 of g_updateMask (flying and motorbike
   * levels) main_loop leaves the camera to Crash's script, which asks for it in the middle of his update, once he has
   * moved: camera_update (unless g_gameMode is over 0x100) and camera_setup_matrices.
   */
  private cameraNow(camera: GameCamera): void {
    const ram = this.rt.ram;
    if (ram.r32(0x80068f3c | 0) > 0x100) return;
    const runs = (ram.r32(G.updateMask) & 2) !== 0;
    if (runs) camera.update(this.cameraTarget(), this.held);
    this.setupCamera(camera.zone?.eid ?? null, camera.steerYaw, camera, runs ? camera.gameMode : null);
  }
  private held = 0;
  /** Whether Crash's script runs the camera (see cameraNow). */
  private get scriptCamera(): boolean {
    return (this.rt.ram.r32(G.updateMask) & 0x40000000) !== 0;
  }

  /** One game frame: the pad, the camera's zone and yaw, then every object (gool_update_all). */
  frame(
    held: number,
    zoneEid: number | null,
    steerYaw: number,
    camera: { position: number[]; rotation: number[]; objectSettings?: (height: () => number) => [number, number][]; effectSettings?: () => EffectSettings; projection?: number; zone?: { worlds: number[] } | null } | null = null,
    gameMode: number | null = null,
  ): void {
    if (!this.obj) return;
    const rt = this.rt;
    this.held = held;
    if (!this.scriptCamera || rt.paused) this.setupCamera(zoneEid, steerYaw, camera, gameMode);
    rt.physics.setPad(held);
    rt.frame();
    if (rt.lines.length) this.fields = [...this.fields, ...objectLines(rt.ram, rt, rt.lines)];
    this.followJetpack();
    if (!rt.paused) this.camera?.tick(rt.clock);
  }

  /** What camera_update and camera_setup_matrices leave for the objects and the renderers. */
  private setupCamera(
    zoneEid: number | null,
    steerYaw: number,
    camera: { position: number[]; rotation: number[]; objectSettings?: (height: () => number) => [number, number][]; effectSettings?: () => EffectSettings; projection?: number; zone?: { worlds: number[] } | null } | null,
    gameMode: number | null,
  ): void {
    const rt = this.rt;
    if (zoneEid !== null) rt.enterZone(this.zone(zoneEid));
    // camera_update (80026CA0), when it ran this frame, set g_gameMode (8006CBB4) from the zone flags
    if (gameMode !== null) rt.ram.w32(0x80068f3c | 0, gameMode);
    rt.ram.w32(0x80065da4 | 0, steerYaw);
    if (camera) {
      // camera_setup_matrices (80017BC4): g_cameraPos (800607F4, x.8) and g_cameraRot (80060800); objects that sit
      // in front of the camera (the HUD counters, the warp-in light) place themselves from these
      this.writeCamera(camera);
      // camera_set_path's projection distance H (80060884, property 0x130), for what projects points itself: the
      // scripts' vector sub-op 1 (FUN_8001ED60), text, the stars
      // (FUN_80016C58 makes it smaller while the pause screen shrinks the picture)
      if (camera.projection !== undefined) rt.ram.w32(0x80065d54 | 0, shrunkProjection(camera.projection, rt.nextShift));
      // camera_setup_matrices goes on (80017F48-80018150):
      // - SetGeomOffset (8004EFE8) with the screen shake g[2] (8006CB78) >> 8 added down, kept for this frame's
      //   projections; then, unless paused, the shake swings to the other side one step smaller (n > 0: 1 − n, n < 0:
      //   ~n) until it is 0
      // - g[37]-g[42] (8006CC04-8006CC18) = g_cameraPos and g_cameraRot, for the scripts (the warp room's portal rings
      //   look up the yaw g[41], CHeOC state 17)
      // - g[15] (8006CBAC) = 80060914, and 80060930 / 80060934 / 80060938 = sin12 / 0 / cos12 of it, >> 4
      const shake = rt.ram.r32(0x80068f00 | 0) >> 8;
      rt.screenShake = shake;
      if (!rt.paused && shake) rt.ram.w32(0x80068f00 | 0, (shake < 1 ? ~shake : 1 - shake) << 8);
      else if (!rt.paused) rt.ram.w32(0x80068f00 | 0, 0);
      for (let a = 0; a < 3; a++) {
        rt.ram.w32((0x80068f8c | 0) + 4 * a, rt.ram.r32((0x80065cf0 | 0) + 4 * a));
        rt.ram.w32((0x80068f98 | 0) + 4 * a, rt.ram.r32((0x80065cfc | 0) + 4 * a));
      }
      const yaw = rt.ram.r32(0x80065da4 | 0);
      rt.ram.w32(0x80068f34 | 0, yaw);
      rt.ram.w32(0x80065dc0 | 0, rt.sin(yaw) >> 4);
      rt.ram.w32(0x80065dc4 | 0, 0);
      rt.ram.w32(0x80065dc8 | 0, rt.cos(yaw) >> 4);
      // FUN_80020A24 (from camera_setup_matrices): the zone's object render mode and values
      for (const [at, v] of camera.objectSettings?.(() => rt.ram.r32(0x800690d0 | 0)) ?? []) rt.ram.w32(at, v);
      if (camera.effectSettings) {
        stepEffects(rt.ram, rt.ram.r32(0x80067a28 | 0), camera.effectSettings(), rt.paused, rt.ram.r32(G.updateMask));
        this.fields = particleFields(rt.ram, rt, rt.ram.r32(G.updateMask));
      }
      // under g_updateMask 0x1000000 (80021710): the maps that raise the ground around Crash, by g[144] (8006CDB0)
      const crash = rt.ram.r32(G.player);
      this.ground = rt.ram.r32(G.updateMask) & 0x1000000 && crash && this.dirt
        ? groundMaps(this.dirt, rt.ram.r32(0x80069138 | 0), rt.ram.r32(crash + 0x60) >> 8, rt.ram.r32(crash + 0x68) >> 8) : null;
      // under flags 0x800004 and 0x100 the two light points: the objects in 8006CC48 (80062A58 / A5C) and 8006CD50
      // (80062A60 / A64), camera-relative in world units as (y & 0xFFFE) << 16 | x and z; far away (0x80008000,
      // −0x8000) without. 0x100's setup comes second and also leaves 8006CC48's far while 8006CC4C >> 8 is 0
      const zoneFlags = rt.ram.r32(0x80067a28 | 0);
      if (zoneFlags & 0x800104) {
        const cam = [0, 1, 2].map((a) => rt.ram.r32((0x80065cf0 + 4 * a) | 0));
        for (const [ptr, at] of [[0x80068fd0, 0x80067700], [0x800690d8, 0x80067708]]) {
          const o = rt.ram.r32(ptr | 0);
          const off = zoneFlags & 0x100 && ptr === 0x80068fd0 && rt.ram.r32(0x80068fd4 | 0) >> 8 === 0;
          const d = (a: number) => (rt.ram.r32((o + 0x60 + 4 * a) | 0) - cam[a]) >> 8;
          rt.ram.w32(at | 0, o && !off ? ((d(1) & 0xfffe) << 16) | (d(0) & 0xffff) : 0x80008000 | 0);
          rt.ram.w32((at + 4) | 0, o && !off ? d(2) : -0x8000);
        }
      }
      // main_loop (80011C88): the wave phases step right before world_render, when the world is drawn and the zone
      // has worlds
      if (rt.ram.r32(G.updateMask) & 1 && camera.zone?.worlds.length) rt.wavePhases(false);
    }
  }

  /**
   * Whether main_loop drew the world in the last frame (80011B70: g_updateMask & 1, else only ot_clear 8003BC5C). The title
   * level's script (TitOC state 0) clears the bit, so its two placeholder polygons are never seen.
   */
  get drawsWorld(): boolean {
    return this.rt.worldDrawn;
  }

  /**
   * Whether camera_update runs this frame (main_loop: not while paused, and with a player only while g_updateMask has
   * 2: Crash's deaths clear it; nor when his script runs it, see cameraNow).
   */
  get cameraFollows(): boolean {
    if (this.rt.paused || (this.obj && this.scriptCamera)) return false;
    return !this.obj || (this.rt.ram.r32(G.updateMask) & 2) !== 0;
  }

  /** main_loop's pause, at the top of the frame, then a waiting demo's start (see GoolRuntime). */
  pauseCheck(): void {
    if (this.obj) this.rt.pauseCheck();
    if (this.obj) this.rt.demoStart();
  }

  /** g_paused (8005F180): only the pause screen and objects flagged to run through it update. */
  get paused(): boolean {
    return this.rt.paused;
  }

  /**
   * The GOOL globals the zone renderers read (FUN_80020A24): g[136] (8006CD90, the water colour / far colour),
   * g[137] (8006CD94, how far toward it) and g[149] (8006CDC4: non-zero switches flag 0x200000's renderer).
   */
  get renderGlobals(): [number, number, number] {
    const r = this.rt.ram;
    return [r.r32(0x80069118 | 0) >>> 0, r.r32(0x8006911c | 0), r.r32(0x8006914c | 0)];
  }

  /**
   * The picture frame_end copied under this frame (FUN_8002706C, g_updateMask 0x40000: the title's warning screen):
   * VRAM from x 0, y 264, `width` halfwords by 240 rows; null when there was none.
   */
  get screenPicture(): { vram: Uint16Array; width: number; version: number } | null {
    const s = this.rt.streams;
    return this.rt.screenCopy ? { vram: s.vram, width: s.screenWidth, version: s.vramVersion } : null;
  }

  /** The texture pages the picture streams wrote since the last call (opcode 0x4D). */
  changedPages(): number[] {
    return this.rt.streams.takeChangedPages();
  }

  /** The fade frame_end drew (FUN_80016B08): 0 none, else the level (0-255) subtracted, or added when `adds`. */
  get fade(): { shade: number; adds: boolean } {
    return { shade: this.rt.fadeShade, adds: this.rt.fadeAdds };
  }

  /** How the last frame's picture was drawn: the pause's shrink and whether the background was filled (GoolRuntime). */
  get picture(): { shift: number; cover: number; filled: boolean; fillsNext: boolean } {
    const rt = this.rt;
    return { shift: rt.pictureShift, cover: rt.pictureCover, filled: rt.backgroundFilled, fillsNext: rt.fillsNext };
  }

  /** The spawn queue (for the tests). */
  get spawnQueue(): SpawnQueue {
    return this.queue;
  }

  /** The level's GOOL runtime (for the tests). */
  get runtime(): GoolRuntime {
    return this.rt;
  }

  /** Crash's object (0 without one). */
  get object(): number {
    return this.obj;
  }

  /** The model objects the last frame drew (gool_object_render's records), with their matrices and frames. */
  draws(): ObjectDraw[] {
    return objectDraws(this.rt.ram, this.nsf, this.rt.drawn, (what) => this.rt.count(what));
  }

  /** The stars, rain, snow and dots of this frame (effects.ts), drawn by main_loop before the objects update. */
  fields: ParticleField[] = [];
  /** What raises the ground over Crash while he digs (ground.ts); null when he does not. */
  ground: GroundMaps | null = null;
  /** The entry DirnD's items (levels 15 and 24). */
  private dirt: Uint8Array[] | null = null;

  /** What camera_update follows (80026CA0): Crash's position, or 8006CD70 while g_updateMask has 0x20000. */
  cameraTarget(): number[] {
    const ram = this.rt.ram;
    if (this.obj && ram.r32(G.updateMask) & 0x20000) return [0, 4, 8].map((o) => ram.r32((0x800690f8 + o) | 0));
    return this.position();
  }

  /** Crash's position (x.8) and his box from the animation frame (data block +0x30..+0x44, relative). */
  position(): number[] {
    const ram = this.rt.ram;
    return [0x60, 0x64, 0x68].map((o) => ram.r32(this.obj + o));
  }
  box(): number[] {
    const ram = this.rt.ram;
    const data = ram.r32(this.obj + 8);
    return [0x30, 0x34, 0x38, 0x3c, 0x40, 0x44].map((o) => ram.r32(data + o));
  }

  /** A line for the status bar: Crash's state, position, and whether he stands on something. */
  info(): string {
    if (!this.obj) return "no player entity";
    const ram = this.rt.ram;
    const p = this.position().map((v) => v >> 8);
    const flags = ram.r32(this.obj + 0xa8);
    const faults = this.rt.faults.length ? `, ${this.rt.faults.length} script faults` : "";
    return `Crash: state ${ram.r32(this.obj + 0x1c)}, at ${p.join(", ")}${flags & 1 ? ", on the ground" : ""}${this.alive ? "" : " (gone)"}${faults}`;
  }
}
