// Script faults the tests know about and that come from parts of the game not ported yet, by level.
//
// - Level 07: the level's start is not set up (the start column has no collision cell; code not ported yet), so
//   Crash spawns at (0, 0, 0) in state 69, where CortC also waits (its state 7 puts it at the origin). Its box touches
//   him (solid objects, FUN_8002C324 / 8001A710), its state 8 sends him event 0x1200, and his state 7 runs code entry
//   2009I, which is not in this level.
const KNOWN: Record<string, RegExp> = {
  "07": /pc is not a code address \(object entry 7492aacd, pc b4, state 7\)/,
};

/** Is this script fault of level `id` (two hex digits) a known one? */
export function knownFault(id: string, fault: string): boolean {
  return KNOWN[id]?.test(String(fault)) ?? false;
}

/**
 * For tests without a camera: puts the camera where Crash is, as the scripts see it (g[37]-g[39], set by the camera
 * each frame). Left at 0, objects that compare his place with the camera's never settle (WavOC, level 18).
 */
export function cameraAtCrash(rt: { ram: { r32(a: number): number; w32(a: number, v: number): void } }): void {
  const crash = rt.ram.r32(0x80060a90 | 0);
  if (crash) for (let i = 0; i < 12; i += 4) rt.ram.w32((0x80068f8c + i) | 0, rt.ram.r32(crash + 0x60 + i));
}
