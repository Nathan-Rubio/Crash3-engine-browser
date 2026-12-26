// Objects in water: where the zone's or the object's own water level cuts an object drawn in render mode 6 (8003FF14
// same frame / 80040FC4 between frames), and the status bit the draw leaves on the object for the scripts.
import type { Ram } from "../ram.ts";

/** Status bit (obj+0xA8) of an object the last frame drew cut by the water (8004378C sets it, 80043778 clears it). */
export const IN_WATER = 0x800000;

/** The render mode an object is drawn in (8001AF88-8001B074): emitter kinds 4 and 5 always in mode 1. */
export function renderMode(ram: Ram, obj: number): number {
  const kind = ram.u8at(obj + 0x122);
  return kind === 4 || kind === 5 ? 1 : ram.u8at(obj + 0x121) || ram.r32(0x80062acc | 0);
}

/**
 * Where the water cuts an object of mode 6: [1, level in model units] with no x turn (obj+0x6C, 8003DEDC / 8003EF8C),
 * [2, level in world units] with one (800437F4); null when it is drawn whole, as in mode 1 (the level is under the
 * frame's y offset, two frames' averaged between frames, 800436C8 / 800436F4; or level + 362 < 0).
 */
export function waterLevel(ram: Ram, obj: number): [number, number] | null {
  const data = ram.r32(obj + 8);
  const own = ram.r32(obj + 0xac) < 0;
  const height = own ? ram.r32(obj + 0x9c) << 4 : ram.r32(0x80062a3c | 0) | 0;
  const below = (height - (ram.r32(obj + 0x64) << 4)) | 0;
  if (ram.r32(obj + 0x6c)) {
    const level = below >> 12;
    return level + 362 >= 0 ? [2, level] : null;
  }
  const scaleY = ram.r32(data + 0x18) | 0;
  if (!scaleY) return null;
  const frame = ram.r32(data + 0x20), next = ram.r32(data + 0x24);
  const offsetY = next === frame ? ram.r32(frame) >> 16 : ((ram.r32(frame) + ram.r32(next)) | 0) >> 17;
  const level = Math.trunc(below / scaleY);
  return level - offsetY >= 0 ? [1, level] : null;
}

/**
 * The status bit object_draw_queue_flush (8003DB94) leaves on each model it draws, which the scripts see on the next
 * frame: set for modes 8 and 19 and for mode 6 when the water cuts the object, cleared for mode 6 above it and for
 * modes 1, 10, 12 and 14 (the draw table 8005B708). PartC's state 25 waits for it on Crash to put him in the mud.
 */
export function markInWater(ram: Ram, drawn: number[]): void {
  for (const obj of drawn) {
    const anim = ram.r32(obj + 0xe8);
    const data = ram.r32(obj + 8);
    if (!anim || ram.u8at(anim) !== 1 || !ram.r32(data + 0x20) || !ram.r32(data + 0x24)) continue;
    const mode = renderMode(ram, obj);
    let wet: boolean;
    if (mode === 6) wet = waterLevel(ram, obj) !== null;
    else if (mode === 8 || mode === 19) wet = true;
    else if (mode === 1 || mode === 10 || mode === 12 || mode === 14) wet = false;
    else continue;
    const status = ram.r32(obj + 0xa8);
    ram.w32(obj + 0xa8, wet ? status | IN_WATER : status & ~IN_WATER);
  }
}
