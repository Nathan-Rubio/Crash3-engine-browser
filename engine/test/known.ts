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
