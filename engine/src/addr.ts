// Where the addresses in this engine come from while it moves from Crash 2 to Crash 3.
//
// - An address in the code is Crash 3's (SCUS_942.44). The full list, Crash 2 address by Crash 2 address, is in
//   CRASH3_RE_NOTES.md, "Addresses moved".
// - An address in a comment is Crash 2's (SCUS_941.54) unless the comment says Crash 3, until the function it
//   describes has been ported again from Crash 3's code.
// - `crash2(...)` marks an address with no known place in Crash 3.

const APART = 0x100000;

/**
 * An address of Crash 2 that has no known counterpart in Crash 3's program. The same place in Crash 3's memory holds
 * something else, so it is kept 1 MB higher (0x8015xxxx-0x8016xxxx): inside the memory a level switch keeps, past the
 * program and below the C stack, where nothing else is stored. It starts as 0, not as Crash 2's value.
 */
export const crash2 = (address: number): number => ((address | 0) + APART) | 0;
