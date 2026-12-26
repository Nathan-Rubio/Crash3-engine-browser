// Crash 2's per-frame object physics and effects, ported from SCUS_941.54 (see CRASH2_RE_NOTES.md, "Object physics"):
// gool_object_effect (8001BFDC), gool_object_physics (8001D63C) with the player's steering (8001D2C4), the turning
// helpers (8001E3DC, 8001E544), the animation frame and player box (8001A4A4, 8001A90C), the rotation helpers
// (8001E780 / 8001E8E4, 8001EAD8) and the pad routine's D-pad part (800158E0). World collision is collision.ts.
// The drawing matrices: gool_object_transform (8001AA80) with the matrix builders of the table at 8005B650.
// Not ported yet (counted, as the runtime counts its other stubs): the analog stick.
import type { GoolRuntime } from "./runtime.ts";
import { WorldCollision } from "./collision.ts";

/** Addresses this code reads and writes. */
export const P = {
  prevFrame: 0x80061a7c | 0, // g_prevFrame: the previous frame's context; +0x18 its dt (clamped to 0x66 here)
  gameMode: 0x80068f3c | 0, // g_gameMode: 0x100 while playing
  padCount: 0x80065bc8 | 0, // pads read by 800158E0
  pads: 0x80065bcc | 0, // 0x50 bytes each (Crash 3): +0 status (0 = connected), +1 type, +2 raw buttons (u16, active low)
  /** The stick's x and y (-128 to 127, right and up positive) for the scripts, g[161] and g[162]; the second pad's. */
  stick: [0x8006917c | 0, 0x80069198 | 0],
  padDirTable: 0x8005bf00 | 0, // 16 bytes per D-pad combination (Crash 3): direction, angle, magnitude, stick x and y (s8)
  steerYaw: 0x80065da4 | 0, // the camera path's yaw (camera_setup_matrices 800180C4): pad angles are relative to it
  cameraRoll: 0x80065d04 | 0,
  lastPlayerPos: 0x8006aed8 | 0, // the player's position at the end of the previous physics step
  steerTable: 0x80060924 | 0,
  pad0Magnitude: 0x800690e8 | 0,
  pad0Angle: 0x800690ec | 0,
  pad1Held: 0x800690f4 | 0,
  demoMode: 0x8006909c | 0,
  matrixBuilders: 0x8005c1b0 | 0, // object matrix builder by draw kind (obj+0x120)
  drawFunctions: 0x8005c1f0 | 0, // the draw record's transform function by draw kind (0 = use the zone default)
  defaultSpriteKind: 0x80067a30 | 0, // zone render defaults (FUN_80020A24 sets 4 / 3; FUN_800214D0's set 0xC / 8)
  defaultModelKind: 0x80067a34 | 0,
  defaultRenderMode: 0x80067a1c | 0, // model render mode when obj+0x121 is 0 (FUN_80020A24: 1)
};
const PAD_SIZE = 0x50;
// pad record fields (from 80069920): pressed 80069944, held 48, previous held 4C, previous pressed 50, held two
// frames ago 54, stick angle 58, magnitude 5C, direction 60 (0-7, 8 = none), 64 cleared each frame
const PAD = { status: 0, type: 1, raw: 2, pressed: 0x24, held: 0x28, prevHeld: 0x2c, prevPressed: 0x30, held2: 0x34, angle: 0x38, magnitude: 0x3c, dir: 0x40, clear: 0x44 };

const sext12 = (v: number) => (v << 20) >> 20;
/** C division by 0x3FC, 30 frames of 0x22 ticks (Crash 3 8001E78C and 8001FAC8; Crash 2 divided by 1024). */
const div1020 = (x: number) => (x / 0x3fc) | 0;
const clampAbs = (v: number, lim: number) => (v < lim ? (v < -lim ? -lim : v) : lim);

export class ObjectPhysics {
  private readonly rt: GoolRuntime;
  /** object_world_collide? (80029884) and what it calls. */
  readonly collision: WorldCollision;

  constructor(rt: GoolRuntime) {
    this.rt = rt;
    this.collision = new WorldCollision(rt);
    const ram = rt.ram;
    // the frame context gool_object_physics reads dt from (the game's previous frame; 0x22 at 30 frames a second)
    const frame = ram.alloc(0x40);
    ram.w32(frame + 0x18, 0x22);
    ram.w32(P.prevFrame, frame);
    // (0x600, the title's request for a demo, is read when the level starts)
    if (ram.r32(P.gameMode) !== 0x600) ram.w32(P.gameMode, 0x100);
    // two pads, the first one a connected digital pad with nothing pressed, the second one absent
    ram.w32(P.padCount, 2);
    for (let i = 0; i < 2; i++) {
      const p = P.pads + PAD_SIZE * i;
      ram.w8(p + PAD.status, i === 0 ? 0 : 0xff);
      ram.w8(p + PAD.type, 0x41);
      ram.w16(p + PAD.raw, -1);
      ram.w32(p + PAD.dir, 8);
    }
  }

  /** The buttons held on the first pad, in the game's held-word bits (0x1000 up, 0x2000 right, 0x4000 down, 0x8000 left, 0x40 cross...). */
  setPad(held: number): void {
    const raw = ~(((held >> 8) & 0xff) | ((held & 0xff) << 8)) & 0xffff;
    this.rt.ram.w16(P.pads + PAD.raw, raw);
  }

  private dt(): number {
    const ram = this.rt.ram;
    const dt = ram.r32(ram.r32(P.prevFrame) + 0x18) >>> 0;
    return dt > 0x66 ? 0x66 : dt;
  }
  /** v · dt / 1024 (toward zero), the per-frame step of a per-second rate. */
  private perFrame(v: number): number {
    return div1020(Math.imul(v, this.dt()));
  }

  // ---- the pad (FUN_800158E0, the D-pad part) ----

  /** Called for the player at the start of gool_object_update. */
  input(): void {
    const ram = this.rt.ram;
    const n = ram.r32(P.padCount);
    // the stick's place: a pad that isn't connected leaves the one before it (the game's registers keep them)
    let x = 0, y = 0;
    for (let i = 0; i < n; i++) {
      const p = P.pads + PAD_SIZE * i;
      const w = (f: number, v: number) => ram.w32(p + f, v);
      const r = (f: number) => ram.r32(p + f);
      w(PAD.clear, 0);
      w(PAD.held2, r(PAD.prevHeld));
      w(PAD.prevHeld, r(PAD.held));
      w(PAD.prevPressed, r(PAD.pressed));
      if (ram.u8at(p + PAD.status) === 0) {
        const type = ram.u8at(p + PAD.type);
        if (type === 0x53 || type === 0x73) this.rt.count("pad: analog stick (800158E0)");
        // a digital pad (or an analog one read as digital here): no stick, held = the buttons, bytes swapped
        x = y = 0;
        w(PAD.magnitude, 0);
        w(PAD.dir, 8);
        const raw = ram.u16(p + PAD.raw);
        w(PAD.held, ~((raw >> 8) | ((raw & 0xff) << 8)) & 0xffff);
      }
      if (i === 0 && ram.r32(P.demoMode) !== 0) w(PAD.held, this.rt.demoPad(r(PAD.held), ram.u8at(p + PAD.status) === 0));
      if (i === 1) {
        ram.w32(P.pad1Held, r(PAD.held));
        w(PAD.magnitude, 0);
        w(PAD.dir, 8);
        w(PAD.held, 0);
      }
      const mask = ram.r32((0x80068f1c | 0));
      if ((!(mask & 0x10000) && ram.r32((0x8006087c | 0)) === 0) || (ram.u8at(p + PAD.status) !== 0 && ram.r32(P.demoMode) === 0)) {
        w(PAD.magnitude, 0);
        w(PAD.dir, 8);
        w(PAD.held, r(PAD.held) & 0xffff0f13);
      }
      // up wins over down, left over right
      if (r(PAD.held) & 0x1000) w(PAD.held, r(PAD.held) & ~0x4000);
      if (r(PAD.held) & 0x8000) w(PAD.held, r(PAD.held) & ~0x2000);
      const dpad = (r(PAD.held) & 0xf000) >>> 12;
      if (dpad === 0) {
        // the stick's direction sets the D-pad bits
        const bits = [0x1000, 0x3000, 0x2000, 0x6000, 0x4000, 0xc000, 0x8000, 0x9000][r(PAD.dir)];
        if (bits !== undefined) w(PAD.held, r(PAD.held) | bits);
      } else {
        const t = P.padDirTable + dpad * 16;
        w(PAD.dir, ram.r32(t));
        w(PAD.angle, ram.r32(t + 4));
        w(PAD.magnitude, ram.r32(t + 8));
        // the scripts of the vehicles steer by the stick's place, which the D-pad stands in for
        x = (ram.u8at(t + 12) << 24) >> 24;
        y = (ram.u8at(t + 13) << 24) >> 24;
      }
      if (i < 2) {
        ram.w32(P.stick[i], x);
        ram.w32(P.stick[i] + 4, y);
      }
      if (i === 0) {
        ram.w32(P.pad0Magnitude, r(PAD.magnitude));
        ram.w32(P.pad0Angle, r(PAD.angle));
      }
      w(PAD.pressed, r(PAD.held) & ~r(PAD.prevHeld) & 0xffff);
    }
  }

  // ---- gool_object_effect (8001BFDC) ----

  /** Timed effects (obj+0x108 kind, +0x10C start frame) and the object's light colours (+0x20..+0x3E) for drawing. */
  effect(obj: number): void {
    const ram = this.rt.ram;
    const frames = () => (ram.r32((0x80068eec | 0)) - ram.r32(obj + 0x10c)) >>> 0;
    const pulse = () => {
      const t = ram.r32((0x80069034 | 0));
      ram.w16(obj + 0x34, 0x3c);
      ram.w16(obj + 0x36, 0x3c);
      ram.w16(obj + 0x38, 0x3c);
      ram.w16(obj + 0x24, (t - (Math.trunc(t / 4) * 4)) * 0x400);
    };
    const kind = ram.r32(obj + 0x108);
    switch (kind) {
      case 1:
        break;
      case 2:
        pulse();
        break;
      case 3:
      case 5: {
        if (kind === 3 && frames() > 0x1c2) ram.w32(obj + 0x108, 0);
        if (ram.r32(obj + 0x108) === 5 && (frames() > 600 || ram.r32(obj + 0x100) & 0x2000000)) ram.w32(obj + 0x108, 0);
        pulse();
        break;
      }
      case 4:
        if (frames() > 0x3c) ram.w32(obj + 0x108, 0);
        break;
      case 6:
        if (frames() < 0x10) break;
        ram.w32(obj + 0x108, 0);
        ram.w32(obj + 0xac, ram.r32(obj + 0xac) | 0x80);
        break;
      case 7:
        if (frames() < 0x10 && !(ram.r32(obj + 0xa8) & 1)) break;
        ram.w32(obj + 0x108, 0);
        ram.w32(obj + 0xac, ram.r32(obj + 0xac) | 0x80);
        break;
      default:
        ram.w16(obj + 0x24, 0); // FUN_8001BFD4
    }
    // (case 3's check for kind 4 touching a 0x300 object can never pass: the kind is 3 there)
    const anim = ram.r32(obj + 0xe8);
    if (anim && ram.u8at(anim) !== 4) {
      ram.w16(obj + 0x26, ram.s16(obj + 0x22));
      this.w32u(obj + 0x3a, this.r32u(obj + 0x2e));
      ram.w16(obj + 0x3e, ram.s16(obj + 0x32));
      if (ram.s16(obj + 0x20)) {
        ram.w16(obj + 0x26, ram.s16(obj + 0x20));
        this.w32u(obj + 0x3a, this.r32u(obj + 0x28));
        ram.w16(obj + 0x3e, ram.s16(obj + 0x2c));
      }
      if (ram.s16(obj + 0x24)) {
        ram.w16(obj + 0x26, ram.s16(obj + 0x24));
        this.w32u(obj + 0x3a, this.r32u(obj + 0x34));
        ram.w16(obj + 0x3e, ram.s16(obj + 0x38));
      }
    }
  }
  /** A word at a 2-aligned address (the light fields are halfword-aligned words). */
  private r32u(a: number): number {
    const ram = this.rt.ram;
    return (ram.u16(a) | (ram.u16(a + 2) << 16)) | 0;
  }
  private w32u(a: number, v: number): void {
    this.rt.ram.w16(a, v);
    this.rt.ram.w16(a + 2, v >> 16);
  }

  // ---- the jet ski (player state 10) in gool_object_physics ----

  /** 8001F250: moves it over the water, with the height and slope of the waves there to its script's variables. */
  private ride(obj: number, step: readonly number[]): void {
    const rt = this.rt, ram = rt.ram;
    const own = ram.r32(obj + 0x134), out = rt.scratch(3);
    rt.waves.move(obj, step);
    const height = rt.waves.heightAt(out, obj + 0x60, (v) => rt.sqrt(v));
    rt.waves.addWake((a) => rt.sin(a), (a) => rt.cos(a));
    if (own) rt.anglesOf(out, ram.r32(own + 0x10));
    rt.releaseScratch(3);
    // +0x13C: a higher floor than the water, for this frame
    ram.w32(obj + 0xfc, Math.max(height, ram.r32(obj + 0x13c)));
    ram.w32(obj + 0x13c, 0x80000000 | 0);
    if (own) ram.w32(own, ram.r32(obj + 0xfc));
  }

  /**
   * 8001F514-8001F738: the jet ski at or under the water. Coming down fast, it dives (speed +0x17C, depth +0x178) and is
   * pushed up again until it leaves the water; the nose's angle makes the dive deeper. Else it goes with the wave:
   * then the rest is as for any object on its floor (false).
   */
  private plunge(obj: number, frameCount: number): boolean {
    const ram = this.rt.ram;
    const r = (o: number) => ram.r32(obj + o);
    const w = (o: number, v: number) => ram.w32(obj + o, v);
    const dt = this.dt();
    const fast = Math.trunc((dt * 125 * 4096) / 34);
    if (r(0x17c) >= 0 && r(0x88) < -fast && (r(0xdc) - r(0x110)) >>> 0 >= 2) {
      const pitch = Math.max(-45, Math.min(113, Math.trunc(((r(0x6c) << 20) >> 20) / 4)));
      w(0x114, r(0x88));
      w(0x17c, Math.imul(r(0x88), Math.abs(pitch) + 128) >> 8);
      w(0x178, 0);
    } else {
      const under = (r(0xfc) - r(0x64)) | 0;
      if (under < Math.trunc(fast / 30)) {
        const rise = Math.imul(under, Math.trunc(Math.imul(r(0x104), 44) / 0x1f4000));
        w(0x17c, 0);
        w(0x88, this.perTick(Math.imul(rise, 34), dt));
        return false;
      }
    }
    w(0xa8, r(0xa8) | 1);
    w(0x17c, r(0x17c) + 0x1d292);
    w(0x110, frameCount);
    const step = Math.trunc(r(0x17c) / 30);
    w(0x178, Math.min(0, r(0x178) + step));
    w(0x64, Math.max(r(0x64), r(0xfc) + r(0x178)));
    if (r(0x17c) > 0) w(0x88, this.perTick(Math.imul(step, 748), dt));
    return true;
  }
  /** 8001F504-8001F808: an object at or under its floor (+0xFC). Public for test/waves.ts. */
  land(obj: number, frameCount: number): void {
    const ram = this.rt.ram;
    if (ram.r32(obj + 0x100) >>> 28 === 10 && this.plunge(obj, frameCount)) return;
    ram.w32(obj + 0x64, ram.r32(obj + 0xfc));
    ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 1);
    ram.w32(obj + 0x110, frameCount);
    const speed = ram.r32(obj + 0x88);
    if (speed < 0) {
      ram.w32(obj + 0x114, speed);
      ram.w32(obj + 0x88, 0);
    }
  }
  /** An unsigned division by the frame's time (the game stops at 0). */
  private perTick(v: number, dt: number): number {
    return dt ? Math.trunc((v >>> 0) / dt) | 0 : 0;
  }

  // ---- gool_object_physics (8001D63C) ----

  /** `prev` = position and rotation before this frame's code (6 words, saved by gool_object_update for +0xAC & 0x10). */
  physics(obj: number, prev: number[]): void {
    const rt = this.rt;
    const ram = rt.ram;
    const r = (o: number) => ram.r32(obj + o);
    const w = (o: number, v: number) => ram.w32(obj + o, v);
    const player = ram.r32((0x80060a90 | 0));
    const frameCount = ram.r32((0x80068eec | 0));
    let scale = ram.r32((0x80065c08 | 0)); // the pad's stick magnitude (0x100 = full)
    const entryFlags = r(0xa8);
    const rider = r(0x58);
    const flags = r(0x100);
    // the player's state (+0x100 >> 28): in 1, 8, 9 and 10 it does not walk
    const state = flags >>> 28;
    const walks = r(0xac) & 0x80 && !(obj === player && (state === 1 || (state > 7 && state < 0xb)));
    if (obj === player && (entryFlags & 0x2000000 || ((frameCount - r(0x170)) >>> 0 < 0xb && !(flags & 0x282000)))) {
      if (!(flags & 0x282000)) {
        ram.w32(P.steerTable, (0x8005c488 | 0));
        this.steer(obj, (0x8005c488 | 0), P.lastPlayerPos);
      } else {
        if (!(r(0xa8) & 0x2000000)) {
          w(0x84, Math.imul(r(0x84), 0xe6) >> 8);
          w(0x8c, Math.imul(r(0x8c), 0xe6) >> 8);
        }
        const lim = ram.r32((0x8005c4bc | 0));
        for (const o of [0x84, 0x88, 0x8c]) w(o, clampAbs(r(o), lim));
      }
    } else if (walks && ram.r32(P.gameMode) === 0x100) {
      this.walk(obj, (s) => (scale = s));
      const v = Math.imul(scale, r(0x104)) >> 8;
      w(0x84, Math.imul(rt.sin(r(0x94)) >> 4, v) >> 8);
      w(0x8c, Math.imul(rt.cos(r(0x94)) >> 4, v) >> 8);
    }
    // LAB_8001DC98
    if (obj === player) {
      ram.w32(P.lastPlayerPos, r(0x60));
      ram.w32(P.lastPlayerPos + 4, r(0x64));
      ram.w32(P.lastPlayerPos + 8, r(0x68));
      const data = r(8);
      for (let i = 7; i > 0; i--) ram.w32(data + 0x4c + 4 * i, ram.r32(data + 0x48 + 4 * i));
      ram.w32(data + 0x4c, entryFlags);
    }
    const keep = r(0xa8) & 1 && !(r(0x100) & 8) ? 0xf8ca0000 : 0xfaca0000;
    w(0xa8, r(0xa8) & (keep | 0x207e));
    if (r(0xac) & 1) w(0x70, this.turn(r(0x70), r(0x94), r(0x90), obj));
    if (r(0xac) & 0x80000) w(0x70, this.turnSigned(r(0x70), r(0x94), r(0x90), obj));
    if (r(0xac) & 0x2000) w(0x6c, this.turn(r(0x6c), r(0x98), r(0x124), 0));
    this.frameModel(obj);
    this.transform(obj);
    w(0x58, 0);
    if (r(0xac) & 0x40) {
      const before = [r(0x60), r(0x64), r(0x68)];
      const step = [this.perFrame(r(0x84)), this.perFrame(r(0x88)), this.perFrame(r(0x8c))];
      if (!(r(0xac) & 8)) {
        w(0x60, r(0x60) + step[0]);
        w(0x64, r(0x64) + step[1]);
        w(0x68, r(0x68) + step[2]);
      } else {
        w(0x11c, 0xff);
        if (r(0x100) >>> 28 === 10) this.ride(obj, step);
        // FUN_8002CAB8 points the wall map at the scratchpad and gool_scratchpad_setup puts GOOL's values back
        // afterwards; the port keeps its wall map outside RAM, so neither is needed
        else this.collision.collide(obj, step);
        if (r(0x100) >>> 28 !== 10 && entryFlags & 0x2000000 && !(r(0xa8) & 1) && entryFlags & 1) w(0xa8, r(0xa8) | 0x2000000);
      }
      if (r(0xac) & 0x8000) {
        // the floor under the object from its path, followed by position (entity_path_eval 8001F054)
        const out = rt.scratch(3);
        rt.pathEval(obj, 0, out);
        w(0xfc, ram.r32(out + 4));
        rt.releaseScratch(3);
        if (r(0xa8) & 0x200) {
          w(0x60, before[0]);
          w(0x64, before[1]);
          w(0x68, before[2]);
        }
      }
      if (r(0xac) & 0x1000) for (const o of [0x84, 0x88, 0x8c]) w(o, clampAbs(r(o), r(0x98)));
      if (r(0xac) & 0x4000 && r(0x64) <= r(0xfc)) this.land(obj, frameCount);
    }
    // a platform carries the object standing on it (+0x58), turning it with it
    if (r(0xac) & 0x200000 && rider && entryFlags & 0x4000) {
      for (let a = 0; a < 3; a++) ram.w32(rider + 0x60 + 4 * a, ram.r32(rider + 0x60 + 4 * a) + (r(0x60 + 4 * a) - prev[a]));
      const rel = [0, 1, 2].map((a) => ram.r32(rider + 0x60 + 4 * a) - r(0x60 + 4 * a));
      const turned = [sext12(r(0x6c) - prev[3]), sext12(r(0x70) - prev[4]), r(0x74)];
      if (turned[0] || turned[1]) {
        const out = this.localPoint(rel, [r(0x60), r(0x64), r(0x68)], turned, null);
        for (let a = 0; a < 3; a++) ram.w32(rider + 0x60 + 4 * a, out[a]);
        ram.w32(rider + 0x94, ram.r32(rider + 0x94) + turned[1]);
      }
    }
    if (r(0xac) & 0x20) {
      // gravity: dt * 0x3E8000 / 0x3FC (Crash 2's is dt * 4000)
      const vy = r(0x88) - this.perFrame(0x3e8000);
      w(0x88, vy < -0x2ee000 ? -0x2ee000 : vy);
    }
    if (r(0xac) & 0x10 && player && !this.far(obj, obj + 0x60, player + 0x60, ram.r32(0x8006921c | 0), ram.r32(0x80069220 | 0), ram.r32(0x80069224 | 0))) {
      // FUN_8002C324: the object's boxes go on the solid list for this frame: every box of its model frame, or one
      // around its position when its animation is not a model one
      const anim = r(0xe8);
      if (anim && ram.u8at(anim) === 1) {
        const n = ram.r32(ram.r32(r(8) + 0x20) + 0x14);
        for (let i = 0; i < n; i++) rt.solids.register(obj, i);
      } else rt.solids.register(obj, -1);
    }
  }

  /**
   * The speed table and steering of an object that walks with the pad (+0xAC & 0x80, the player), from Crash 3's
   * gool_object_physics (8001E78C). A table row is six words: acceleration, top speed, whether a sharp turn slows down
   * instead of stopping (as a drag in `steer`), the slowing of a sharp turn, the slowing with no direction held, and
   * the turning rate. The row depends on the player's state, obj+0x100 >> 28.
   */
  private walk(obj: number, setScale: (s: number) => void): void {
    const rt = this.rt;
    const ram = rt.ram;
    const r = (o: number) => ram.r32(obj + o);
    const w = (o: number, v: number) => ram.w32(obj + o, v);
    let f = r(0x100);
    const state = f >>> 28;
    const fast = r(0x108) === 5;
    let t = 0x8005c380;
    if (f & 4) {
      if (state === 2) t = fast ? 0x8005c3e0 : 0x8005c470;
      else if (state === 4) t = 0x8005c4e8;
      else if (f & 0x200000) t = 0x8005c458;
      else if (f & 0x80000) t = state === 3 || fast ? 0x8005c4d0 : 0x8005c428;
      else if (r(0xa8) & 0x2000) t = 0x8005c3f8;
      else if (state === 0xb) t = 0x8005c548;
      else if (state === 0xc) t = 0x8005c578;
      else if (state === 3) t = fast ? 0x8005c5a8 : 0x8005c518;
      else t = fast ? 0x8005c3e0 : 0x8005c398;
    }
    if (f & 8) {
      if (f & 0x80000) t = state === 3 || fast ? 0x8005c4d0 : 0x8005c440;
      else if (r(0xa8) & 0x2000) t = 0x8005c410;
      else if (state === 3) t = 0x8005c530;
      else if (state === 0xb) t = 0x8005c560;
      else if (state === 0xc) t = 0x8005c590;
      else t = fast && state !== 2 ? 0x8005c5c0 : 0x8005c3b0;
    }
    if (f & 0x10) t = 0x8005c3c8;
    const tbl = (i: number) => ram.r32((t + 4 * i) | 0);
    const slowDown = (rate: number) => {
      const s = r(0x104) - this.perFrame(rate);
      w(0x104, s < 0 ? 0 : s);
    };
    if (ram.r32((0x80065c0c | 0)) === 8) {
      // no direction held: the speed is kept whole and runs down (8001EEF4; the rate is divided before dt here)
      setScale(0x100);
      if (!(r(0xa8) & 0x2000000) && t !== 0x8005c428 && t !== 0x8005c4d0) {
        const s = r(0x104) - Math.imul(div1020(tbl(4)), this.dt());
        w(0x104, s < 0 ? 0 : s);
      }
      return;
    }
    const want = (ram.r32(P.steerYaw) + ram.r32((0x80065c04 | 0))) & 0xfff;
    const heading = r(0x94);
    w(0x16c, want);
    let diff = Math.abs(want - heading);
    if (diff > 0x800) diff = 0x1000 - diff;
    f = r(0x100);
    if (!(f & 8)) {
      if (r(0x104) < 0x101 || diff < 0x401) {
        w(0x94, f & 0x80000 ? this.turn(heading, want, tbl(5), 0) : want);
        w(0x104, r(0x104) + this.perFrame(tbl(0)));
      } else if (tbl(2) !== 0) slowDown(tbl(3));
      else w(0x104, 0);
    } else {
      const c = rt.cos(diff);
      const s = r(0x104) + (Math.imul(this.perFrame(tbl(0)), c >> 6) >> 6);
      w(0x104, s);
      if (s < 0x101 && !(f & 0x80000)) w(0x94, want);
      else if (diff < 0x7c8 || f & 0x80000) w(0x94, this.turn(r(0x94), want, tbl(5), 0));
      else slowDown(tbl(3));
    }
    if (tbl(1) < r(0x104)) w(0x104, tbl(1));
  }

  /** FUN_8001D2C4 (player_steer_velocity; Crash 3 8001E4BC): the pad pushes the player's velocity, camera-relative (used for +0xA8 & 0x2000000, or within 11 frames of +0x170; what those states are is not confirmed). */
  private steer(obj: number, t: number, last: number): void {
    const rt = this.rt;
    const ram = rt.ram;
    const r = (o: number) => ram.r32(obj + o);
    const w = (o: number, v: number) => ram.w32(obj + o, v);
    const tbl = (i: number) => ram.r32(t + 4 * i);
    let dir = ram.r32((0x80065c0c | 0)), mag = ram.r32((0x80065c08 | 0));
    const angle = ram.r32((0x80065c04 | 0));
    if (mag < 0x99 || !(r(0xac) & 0x80)) {
      dir = 8;
      mag = 0;
    } else w(0x94, this.turn(r(0x94), (ram.r32(P.steerYaw) + angle) & 0xfff, tbl(5), 0));
    const s = Math.imul(mag, this.perFrame(tbl(0))) >> 8;
    const push = this.cameraToWorld([Math.imul(rt.sin(angle) >> 4, s) >> 8, 0, Math.imul(rt.cos(angle) >> 4, s) >> 8]);
    w(0x84, r(0x84) + push[0]);
    w(0x8c, r(0x8c) + push[2]);
    if (dir === 8 || !(r(0xa8) & 0x2000000)) {
      const k = r(0xa8) & 0x2000000 ? tbl(2) : 199;
      w(0x84, Math.imul(r(0x84), k) >> 8);
      w(0x8c, Math.imul(r(0x8c), k) >> 8);
    }
    w(0x84, clampAbs(r(0x84), tbl(1)));
    w(0x8c, clampAbs(r(0x8c), tbl(1)));
    const dx = (r(0x60) - ram.r32(last)) >> 6, dz = (r(0x68) - ram.r32(last + 8)) >> 6;
    const speed = Math.imul(rt.sqrt((Math.imul(dx, dx) + Math.imul(dz, dz)) >>> 0), 0x1e00);
    w(0x104, speed);
    if (speed < 0x6400) {
      if (dir !== 8) w(0x104, 0x6400);
    } else if (tbl(1) < speed) w(0x104, tbl(1));
  }

  /**
   * FUN_8001E3DC: angle `a` turned toward `b` by `rate` per second (the step shrinks near the goal when the object
   * has +0xAC & 0x20000000); sets the object's +0xA8 flags 0x800 (arrived) and 8 (turning the negative way).
   */
  turn(a: number, b: number, rate: number, obj: number): number {
    const ram = this.rt.ram;
    const full = Math.imul(rate, this.dt());
    let step = div1020(full);
    const diff = sext12(b - a);
    const ad = Math.abs(diff);
    if (obj && ram.r32(obj + 0xac) & 0x20000000 && ad < step * 4) {
      if (ad < step * 2) step = ad < step ? Math.trunc(step / 8) : Math.trunc(step / 4);
      else step = ad < step * 3 ? Math.trunc(step / 2) : Math.trunc((step * 3) / 4);
    }
    if (ad < step) {
      if (obj) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x800);
      return b;
    }
    const d = ad === 0x800 && b > 0x7ff ? -diff : diff;
    if (d < 0) {
      if (obj) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 8);
      return (a - step) & 0xfff;
    }
    if (obj) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) & ~8);
    return (a + step) & 0xfff;
  }

  /** FUN_8001E544: angle `a` turned by a signed `rate` per second, stopping at `b` once it gets there (flag 0x800). */
  private turnSigned(a: number, b: number, rate: number, obj: number): number {
    const ram = this.rt.ram;
    const step = this.perFrame(rate);
    const diff = sext12(b - a);
    if (diff !== 0 && (Math.abs(step) <= Math.abs(diff) || (step ^ diff) < 0)) return (a + step) & 0xfff;
    if (obj) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x800);
    return b;
  }

  /** FUN_800310EC: true (and +0xA8 |= 0x8000) when `p` is outside the box of half-sizes x, y, z around `q`. */
  private far(obj: number, p: number, q: number, x: number, y: number, z: number): boolean {
    const ram = this.rt.ram;
    const d = [0, 1, 2].map((a) => ram.r32(p + 4 * a) - ram.r32(q + 4 * a));
    if (x < d[0] || d[0] < -x || y < d[1] || d[1] < -y || z < d[2] || d[2] < -z) {
      if (obj) ram.w32(obj + 0xa8, ram.r32(obj + 0xa8) | 0x8000);
      return true;
    }
    return false;
  }

  /**
   * FUN_8001A4A4: the model of the current animation frame (data +0x20 frame, +0x24 next frame, +0x28 model entry,
   * +0x2C frame number; obj+8 is the object's data block), and for the player its box from the frame's bounds and the
   * object's scale (+0x78) into data +0x30..+0x44.
   */
  frameModel(obj: number): void {
    const rt = this.rt;
    const ram = rt.ram;
    const data = ram.r32(obj + 8);
    ram.w32(data + 0x28, 0);
    const anim = ram.r32(obj + 0xe8);
    if (!anim) return;
    const kind = ram.u8at(anim);
    if (kind !== 4) {
      const at = anim + (kind === 1 ? 0x10 : 4);
      if ((at & 0xff800003) !== (0x80000000 | 0)) return;
      const e = rt.resolve(at);
      ram.w32(data + 0x28, e);
      if (-0xff < e) {
        ram.w32(data + 0x28, 0);
        return;
      }
    }
    if (kind !== 1) {
      ram.w32(data + 0x28, -0xe);
      return;
    }
    // Crash 3 8001B524: frame (obj+0xEC, x.8) of the animation, in the entry at +0x10; with interpolation (anim +4
    // bit 0) every other frame is halfway between two stored ones
    const entry = rt.resolve(anim + 0x10);
    const at = ram.r32(obj + 0xec) >>> 0;
    const index = at >>> 8;
    const item = (i: number) => ram.r32(entry + 0x10 + 4 * i);
    let frame: number, next: number;
    if (!(ram.r32(anim + 4) & 1)) frame = next = item(index);
    else if (index & 1 && index + 1 < ram.u16(anim + 2)) {
      frame = item(at >>> 9);
      next = item((at >>> 9) + 1);
    } else frame = next = item((index + 1) >> 1);
    ram.w32(data + 0x24, next);
    ram.w32(data + 0x2c, index);
    ram.w32(data + 0x20, frame);
    ram.w32(data + 0x28, rt.resolve(anim + 0xc)); // the model, no longer named by the frame
    if (obj !== ram.r32((0x80060a90 | 0))) return;
    const s = [Math.abs(ram.r32(obj + 0x78)), ram.r32(obj + 0x7c), ram.r32(obj + 0x80)];
    const f = (o: number) => ram.r32(frame + o);
    for (let a = 0; a < 3; a++) {
      ram.w32(data + 0x30 + 4 * a, Math.imul((f(0x20 + 4 * a) + f(0x2c + 4 * a)) >> 8, s[a]) >> 4);
      ram.w32(data + 0x3c + 4 * a, Math.imul((f(0x20 + 4 * a) + f(0x38 + 4 * a)) >> 8, s[a]) >> 4);
    }
  }

  /**
   * gool_object_transform (8001AA80): the object's matrix, built into its data block by the builder the draw kind
   * (obj+0x120, else the zone default 80062AE4 for models / 80062AE0 for sprites) names in the table at 8005B650:
   * data +0..+0x10 the 3x3 matrix packed as the GTE holds it (m11 | m12 << 16, m13 | m21 << 16, m22 | m23 << 16,
   * m31 | m32 << 16, m33), +0x14..+0x1C the scale (object scale times the model's, >> 12). The draw record's
   * transform function (table 8005B690) is the renderer's. Sprites (animation kinds 2 and 5) are built with no
   * model scale; their size shift (|scale.x| / 0x6A8F) is not kept here.
   */
  transform(obj: number): void {
    const rt = this.rt;
    const ram = rt.ram;
    const anim = ram.r32(obj + 0xe8);
    if (!anim) return;
    const kind = ram.u8at(anim);
    if (kind !== 1 && kind !== 2 && kind !== 5) return;
    const data = ram.r32(obj + 8);
    const builders = P.matrixBuilders;
    let draw = ram.u8at(obj + 0x120);
    if (!ram.r32(P.drawFunctions + 4 * draw)) draw = ram.r32(kind === 1 ? P.defaultModelKind : P.defaultSpriteKind);
    const builder = ram.r32(builders + 4 * draw) >>> 0;
    const header = kind === 1 ? ram.r32(ram.r32(data + 0x28) + 0x10) : 0;
    const r = [ram.r32(obj + 0x6c), ram.r32(obj + 0x70), ram.r32(obj + 0x74)];
    // 80043270: cos and sin of a 12-bit angle from the quarter-wave table
    const ry = (a: number) => { const s = rt.sin(a), c = rt.cos(a); return [[c, 0, s], [0, 0x1000, 0], [-s, 0, c]]; };
    const rx = (a: number) => { const s = rt.sin(a), c = rt.cos(a); return [[0x1000, 0, 0], [0, c, -s], [0, s, c]]; };
    const rz = (a: number) => { const s = rt.sin(a), c = rt.cos(a); return [[c, s, 0], [-s, c, 0], [0, 0, 0x1000]]; };
    const mul = ObjectPhysics.mul;
    let m: number[][];
    switch (builder) {
      case 0x8003e754: // Rz(r.z) · Rx(r.x)
        m = rz(r[2]);
        if (r[0]) m = mul(m, rx(r[0]));
        break;
      case 0x8003f044: // Ry(r.z) · Rx(r.x) · Ry(r.y − r.z)
        m = ry(r[2]);
        if (r[0]) m = mul(m, rx(r[0]));
        if (r[1] - r[2]) m = mul(m, ry(r[1] - r[2]));
        break;
      case 0x8003d470: // Ry(r.y) · Rx(r.x) · Rz(r.z)
        m = ry(r[1]);
        if (r[0]) m = mul(m, rx(r[0]));
        if (r[2]) m = mul(m, rz(r[2]));
        break;
      case 0x80040c20: // Rz(r.z) · Rx(r.x) · Ry(r.y)
        m = rz(r[2]);
        if (r[0]) m = mul(m, rx(r[0]));
        if (r[1]) m = mul(m, ry(r[1]));
        break;
      default:
        rt.count(`gool_object_transform: matrix builder ${builder.toString(16)} (draw kind ${draw})`);
        return;
    }
    // 8003E7D4: the scale, the low word of the product >> 12 with its sign (Crash 2 shifted it unsigned). The matrix
    // takes the low 16 bits of each, so a mirrored object's sign stays out of m12 and m23.
    const s = [0, 1, 2].map((a) => {
      const v = ram.r32(obj + 0x78 + 4 * a);
      return header ? Math.imul(ram.r32(header + 4 * a), v) >> 12 : v;
    });
    for (let a = 0; a < 3; a++) ram.w32(data + 0x14 + 4 * a, s[a]);
    if (((s[0] & 0xffff) | (s[1] & 0xffff) | s[2]) !== 0x1000) {
      const lo = (v: number) => (v << 16) >> 16;
      m = mul(m, [[lo(s[0]), 0, 0], [0, lo(s[1]), 0], [0, 0, lo(s[2])]]);
    }
    const pack = (a: number, b: number) => ((a & 0xffff) | (b << 16)) | 0;
    ram.w32(data, pack(m[0][0], m[0][1]));
    ram.w32(data + 4, pack(m[0][2], m[1][0]));
    ram.w32(data + 8, pack(m[1][1], m[1][2]));
    ram.w32(data + 12, pack(m[2][0], m[2][1]));
    ram.w32(data + 16, m[2][2]);
  }

  // ---- rotations ----

  /** MulMatrix (8004ECB8): a × b, 4.12, each element >> 12 and saturated to 16 bits (the GTE's IR registers). */
  private static mul(a: number[][], b: number[][]): number[][] {
    const sat = (v: number) => (v < -0x8000 ? -0x8000 : v > 0x7fff ? 0x7fff : v);
    return a.map((row) => [0, 1, 2].map((j) => sat(Math.floor((row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]) / 4096))));
  }
  /** mat3_apply (80018194): 32-bit products and sums >> 12. */
  private static apply(m: number[][], v: number[]): number[] {
    return m.map((row) => ((((Math.imul(row[0], v[0]) + Math.imul(row[1], v[1])) | 0) + Math.imul(row[2], v[2])) | 0) >> 12);
  }

  /** FUN_8001EAD8 (opcode 0x2E): a camera-relative vector into the world: (Rz(−roll) · Ry(−path yaw))ᵀ · v. */
  cameraToWorld(v: number[]): number[] {
    const rt = this.rt;
    const ram = rt.ram;
    const roll = -ram.r32(P.cameraRoll), yaw = -ram.r32(P.steerYaw);
    const [sr, cr] = [rt.sin(roll), rt.cos(roll)], [sy, cy] = [rt.sin(yaw), rt.cos(yaw)];
    const m = ObjectPhysics.mul([[cr, -sr, 0], [sr, cr, 0], [0, 0, 0x1000]], [[cy, 0, sy], [0, 0x1000, 0], [-sy, 0, cy]]);
    return ObjectPhysics.apply([0, 1, 2].map((i) => [m[0][i], m[1][i], m[2][i]]), v);
  }

  /**
   * FUN_8001E8E4: origin + Ry(r.z) · Rx(r.x) · Ry(−(r.z − r.y)) · (scale) · point (FUN_8001E780 builds the matrix,
   * ScaleMatrix 8004EDF8 scales its columns), the point / 16 toward zero, the result × 16.
   */
  localPoint(point: number[], origin: number[], r: number[], scale: number[] | null): number[] {
    const rt = this.rt;
    const ry = (a: number) => { const s = rt.sin(a), c = rt.cos(a); return [[c, 0, s], [0, 0x1000, 0], [-s, 0, c]]; };
    const rx = (a: number) => { const s = rt.sin(a), c = rt.cos(a); return [[0x1000, 0, 0], [0, c, -s], [0, s, c]]; };
    let m = ObjectPhysics.mul(ObjectPhysics.mul(ry(r[2] & 0xfff), rx(r[0])), ry(-((r[2] - r[1]) & 0xfff)));
    if (scale) m = m.map((row) => row.map((v, j) => ((Math.imul(v, scale[j]) >> 12) << 16) >> 16));
    const p = point.map((v) => v >> 4);
    return ObjectPhysics.apply(m, p).map((v, i) => (Math.imul(v, 16) + origin[i]) | 0);
  }
}
