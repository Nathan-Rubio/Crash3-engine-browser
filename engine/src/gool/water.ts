// The render mode of an object (Crash 3 gool_object_render 8001B7A0), where a water level cuts it (modes 10, 12, 14,
// 16, 30 and 32), and the status bit the draw leaves on the object for the scripts. Addresses are Crash 3's.
//
// Modes are even; the draw table 8005C270 has the in-between frame's drawer at mode + 1. By pairs, the second one with
// the zone renderer's flash (prep 8003E370):
//   6, 8    plain (8003FC50)
//   10, 12  in water (8003E6D0): the part under the level has its colours shifted and masked
//   14, 16  mirrored in the water (8003D954): the part above it, and the same upside down with those colours
//   18, 20  cut at a height, one side dimmed and moved (8003F36C)
//   22, 24  cut at a height, one side only (80040BBC)
//   26, 28  cut at a plane just before the camera (8003DA2C): plain here, where the picture is clipped anyway
//   30, 32  mirrored, always whole (8003D32C)
import type { Ram } from "../ram.ts";

/** Status bit (obj+0xA8) of an object the last frame drew cut by a height (8003F770 sets it, 8003F754 clears it). */
export const IN_WATER = 0x800000;
const PLAYER = 0x80060a90 | 0;

/** A mode without its zone flash: 6, 10, 14, 18, 22, 26 or 30. */
export const modeFamily = (mode: number): number => (mode % 4 === 0 ? mode - 2 : mode);

/** The render mode an object's model is drawn in (8001B7A0): emitter kinds 3 and 4 always in mode 6. */
export function renderMode(ram: Ram, obj: number): number {
  const kind = ram.u8at(obj + 0x122);
  if (kind === 3 || kind === 4) return 6;
  const mode = ram.u8at(obj + 0x121) || ram.r32(0x80067a1c | 0);
  if (mode !== 14 && mode !== 30) return mode;
  // mirrored only in zones with flag 0x1000; Crash and what he rides (type 0x3001E) only with 0x2000000 too, and
  // Crash only up to 0x64000 above the water
  const flags = ram.r32(0x80067a28 | 0);
  const crash = obj === (ram.r32(PLAYER) | 0);
  if (!(flags & 0x1000)) return 6;
  if ((crash || ram.r32(obj + 0xb4) === 0x3001e) && !(flags & 0x2000000)) return 6;
  if (crash && ram.r32(obj + 0x64) - (ram.r32(0x800676e4 | 0) >> 4) > 0x64000) return 6;
  return mode;
}

/** What the modes 10 to 24 take from the zone (property 0x186), or from obj+0x134 with status bit 31 of obj+0xAC. */
export interface CutSettings {
  /** The height, x.12. */
  height: number;
  /** Modes 10-16: the colour shift; 18-24: the side. */
  shift: number;
  mask: number;
  /** Added to obj+0x118 for the parts above and below. */
  order: [number, number];
  /** Pointers to angles: a turn of the model in its own space, and the height's plane. 0: none. */
  turn: number;
  tilt: number;
}
export function cutSettings(ram: Ram, obj: number): CutSettings {
  if (ram.r32(obj + 0xac) < 0) {
    const p = ram.r32(obj + 0x134);
    const w = (i: number) => ram.r32(p + 4 * i) | 0;
    return { height: w(0) << 4, shift: w(1), mask: w(2), order: [w(5), w(6)], turn: w(3), tilt: w(4) };
  }
  const w = (at: number) => ram.r32(at | 0) | 0;
  return { height: w(0x800676e4), shift: w(0x800676e8), mask: w(0x800676ec), order: [w(0x80067a20), w(0x80067a24)], turn: 0, tilt: 0 };
}

/**
 * Where a model is (80042060): obj+0x60 plus the frame's own offset (+8 x, +0xA y, +0xC z; two frames' averaged) by the
 * object's scale (obj+0x78) times the model's.
 */
export function modelPlace(ram: Ram, obj: number): [number, number, number] {
  const data = ram.r32(obj + 8);
  const out: [number, number, number] = [ram.r32(obj + 0x60), ram.r32(obj + 0x64), ram.r32(obj + 0x68)];
  const frame = ram.r32(data + 0x20), next = ram.r32(data + 0x24), model = ram.r32(data + 0x28);
  if (!frame) return out;
  const of = (f: number) => [ram.s16(f + 8), ram.s16(f + 10), ram.r32(f + 12)];
  let o = of(frame);
  if (next && next !== frame) o = of(next).map((v, a) => (v + o[a]) >> 1);
  if (!o[0] && !o[1] && !o[2]) return out;
  const scale = ram.r32(model + 0x10);
  for (let a = 0; a < 3; a++) out[a] = (out[a] + (Math.imul(o[a], Math.imul(ram.r32(obj + 0x78 + 4 * a), ram.r32(scale + 4 * a)) >> 12) >> 4)) | 0;
  return out;
}

/**
 * The height a model is cut at: [1, level in model units], or [2, level in world units from the object's place] when
 * the object has an x turn (obj+0x6C) or its settings a turn or a tilt (8003F7B4). Null: a mode 10 draw wholly above
 * it (under the frame's y offset, or 362 below the place).
 */
export function waterLevel(ram: Ram, obj: number, family = 10): [number, number] | null {
  const data = ram.r32(obj + 8);
  const { height, turn, tilt } = cutSettings(ram, obj);
  const clips = family === 18 || family === 22;
  if (!clips && (ram.r32(obj + 0x6c) || turn || tilt)) {
    const level = (height - (ram.r32(obj + 0x64) << 4)) >> 12;
    return family === 10 && level + 362 < 0 ? null : [2, level];
  }
  const scaleY = ram.r32(data + 0x18) | 0;
  if (!scaleY) return null;
  const level = Math.trunc(((height - (modelPlace(ram, obj)[1] << 4)) | 0) / scaleY);
  if (family !== 10) return [1, level];
  const frame = ram.r32(data + 0x20), next = ram.r32(data + 0x24);
  const offsetY = (ram.s16(frame + 2) + ram.s16(next + 2)) >> 1;
  return level - offsetY >= 0 ? [1, level] : null;
}

/**
 * The status bit object_draw_queue_flush (8003F3AC) leaves on each model it draws, which the scripts see on the next
 * frame: set where the height cuts the object (always in modes 18-28), cleared where it is drawn whole.
 */
export function markInWater(ram: Ram, drawn: number[]): void {
  for (const obj of drawn) {
    const anim = ram.r32(obj + 0xe8);
    const data = ram.r32(obj + 8);
    if (!anim || ram.u8at(anim) !== 1 || !ram.r32(data + 0x20) || !ram.r32(data + 0x24)) continue;
    const family = modeFamily(renderMode(ram, obj));
    let wet: boolean;
    if (family === 6 || family === 30) wet = false;
    else if (family === 10) wet = waterLevel(ram, obj) !== null;
    else if (family === 14) {
      // 8003D2C0: cut like mode 10 without a turn, always with one
      const cut = waterLevel(ram, obj, 14);
      wet = cut !== null && (cut[0] === 2 || waterLevel(ram, obj) !== null);
    } else wet = true;
    const status = ram.r32(obj + 0xa8);
    ram.w32(obj + 0xa8, wet ? status | IN_WATER : status & ~IN_WATER);
  }
}
