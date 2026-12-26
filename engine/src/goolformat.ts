// Crash 2 GOOL entry format (type 11), as gool_interpret (8003A014) and gool_object_change_state (8001C340) use it.
// See CRASH2_RE_NOTES.md, "GOOL format". Items: 0 header, 1 code, 2 constants, 3 state map (u16: event slots,
// then the initial state of each subtype),
// 4 state descriptors (16 bytes), 5 animations. Code-only entries have items 0-2.
//
// Code (item 1) is 32-bit words with the opcode in bits 24-31 (0x00-0x4E: the handler table g_goolOpcodeTable,
// 8005C514, has 0x4F entries). Opcode 0x49 (handler 8003AAD4, `jalr s5`) jumps into native R3000 code that starts at
// the next word; the native block returns to the interpreter with `jalr s5,ra` (0x03E0A809), so GOOL resumes at the
// word after that instruction's delay slot. `jr ra` with `ori s5,zero,0` in its delay slot ends the GOOL routine
// instead (the interpreter then runs the return handler, 8003ABE8). Native branches may jump into other native
// blocks of the same entry, across GOOL words; a block is read in order up to its first exit that nothing in the
// block branches past.
import { view } from "./nsf.ts";

export const GOOL_OPCODES = 0x4f;
/** The GOOL opcode that runs native code (handler 8003AAD4). */
export const OP_NATIVE = 0x49;
/** `jalr s5,ra`: a native block's way back into the interpreter. */
export const NATIVE_EXIT = 0x03e0a809;
const JR_RA = 0x03e00008;

export interface GoolHeader {
  /** [0] object type (the GOOL map slot) */ type: number;
  /** [1] category 0x100..0x900 (gool_object_update gates update/draw on it) */ category: number;
  /** [2] */ word2: number;
  /** [3] words before the stack: the stack starts at obj + 0x40 + 4 × this (gool_object_change_state) */ stackStart: number;
  /** [4] event slots: item3 = event → state first, then subtype → state */ eventSlots: number;
  /** [5] unknown: 1-0xDC, not the item 3 size (Crash 1 has 2 in every entry) */ word5: number;
}

export interface GoolState {
  /** +0 flags (stored at obj+0x100) */ flags: number;
  /** +4 mask (obj+0xB0): blocks a state change whose descriptor flags overlap it */ mask: number;
  /** +8 index into the constants (item 2) of the code entry to run */ codeEntry: number;
  /** +A event block, +C trans block, +E code block: word offsets, 0x3FFF = none, 0x4000 = in the code entry */
  event: number; trans: number; code: number;
}

export interface NativeBlock {
  /** first native word (the word after the 0x49 instruction) */ start: number;
  /** one past the last native word */ end: number;
  /** "resume": `jalr s5,ra`, GOOL goes on at `end`; "return": `jr ra` (s5 set in the delay slot, 0 = return) */
  exit: "resume" | "return" | "none";
  /** word indexes the block's branches go to (-1 = an absolute `j`) */ targets: number[];
  /** executable functions called with `jal` */ calls: number[];
}

export interface GoolCode {
  /** opcode → count, over the GOOL words only */ opcodes: number[];
  natives: NativeBlock[];
  /** GOOL words whose opcode is not 0x00-0x4E (should be none) */ bad: number[];
}

const u32 = (b: Uint8Array, i: number) => view(b).getUint32(i * 4, true);

export function goolHeader(item0: Uint8Array): GoolHeader {
  const w = (i: number) => (item0.length >= (i + 1) * 4 ? u32(item0, i) : 0);
  return { type: w(0), category: w(1), word2: w(2), stackStart: w(3), eventSlots: w(4), word5: w(5) };
}

export function goolStates(item4: Uint8Array): GoolState[] {
  const dv = view(item4);
  const states: GoolState[] = [];
  for (let o = 0; o + 16 <= item4.length; o += 16) {
    states.push({
      flags: dv.getUint32(o, true), mask: dv.getUint32(o + 4, true), codeEntry: dv.getUint16(o + 8, true),
      event: dv.getUint16(o + 10, true), trans: dv.getUint16(o + 12, true), code: dv.getUint16(o + 14, true),
    });
  }
  return states;
}

/** Item 3 slots: a state index, 0xFF = none, or with bit 0x8000 a code offset run as a subroutine (events only,
 *  gool_send_event 8001CC10; bit 0x4000 = in the code entry, as for descriptor offsets). */
export function goolStateMap(item3: Uint8Array): number[] {
  const dv = view(item3);
  return Array.from({ length: item3.length >> 1 }, (_, i) => dv.getUint16(i * 2, true));
}

/** Reads a native block from `start` to its first exit and that exit's delay slot, unless one of the block's own
 *  branches goes to the word after the delay slot (a conditional exit: PartC, CHeOC). Other branches may go to
 *  native blocks elsewhere in the entry (across GOOL words): `targets` lists them for checking. */
export function nativeBlock(code: Uint8Array, start: number): NativeBlock {
  const n = code.length >> 2;
  const calls = new Set<number>();
  const targets: number[] = [];
  let exit: NativeBlock["exit"] = "none";
  let i = start;
  for (; i < n; i++) {
    const w = u32(code, i);
    const op = w >>> 26;
    if (op === 1 || (op >= 4 && op <= 7)) targets.push(i + 1 + ((w << 16) >> 16));
    if (op === 2) targets.push(-1); // absolute jump: not expected in GOOL code
    if (op === 3) calls.add(0x80000000 | ((w & 0x3ffffff) << 2));
    if (w === NATIVE_EXIT || w === JR_RA) {
      exit = w === NATIVE_EXIT ? "resume" : "return";
      i++; // delay slot
      if (!targets.includes(i + 1)) { i++; break; } // a branch of this block to the next word keeps it native
    }
  }
  return { start, end: Math.min(i, n), exit, targets, calls: [...calls].sort((a, b) => a - b) };
}

/** Walks item 1 in order, stepping over native blocks. */
export function scanGoolCode(code: Uint8Array): GoolCode {
  const n = code.length >> 2;
  const opcodes = new Array(256).fill(0);
  const natives: NativeBlock[] = [];
  const bad: number[] = [];
  for (let i = 0; i < n; i++) {
    const op = u32(code, i) >>> 24;
    opcodes[op]++;
    if (op >= GOOL_OPCODES) bad.push(i);
    if (op === OP_NATIVE) {
      const block = nativeBlock(code, i + 1);
      natives.push(block);
      i = block.end - 1;
    }
  }
  return { opcodes, natives, bad };
}
