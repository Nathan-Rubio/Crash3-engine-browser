// A small R3000 disassembler for the native code inside Crash 2 GOOL (opcode 0x49, see CRASH2_RE_NOTES.md,
// "Native code"). The interpreter enters a block with s0 = the object, s5 = the GOOL pc, s6 = the GOOL stack pointer,
// s7 = the GOOL frame pointer and fp (s8) = the scratchpad 1F800000 (gool_interpret 8003A014): `notes` names the
// object variables reached through s0, so the listing reads like the GOOL around it.

export const REGS = [
  "zero", "at", "v0", "v1", "a0", "a1", "a2", "a3", "t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7",
  "s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "t8", "t9", "k0", "k1", "gp", "sp", "fp", "ra",
];

const SPECIAL: Record<number, string> = {
  0x20: "add", 0x21: "addu", 0x22: "sub", 0x23: "subu", 0x24: "and", 0x25: "or", 0x26: "xor", 0x27: "nor",
  0x2a: "slt", 0x2b: "sltu",
};
const SHIFT: Record<number, string> = { 0: "sll", 2: "srl", 3: "sra" };
const SHIFTV: Record<number, string> = { 4: "sllv", 6: "srlv", 7: "srav" };
const MULDIV: Record<number, string> = { 0x18: "mult", 0x19: "multu", 0x1a: "div", 0x1b: "divu" };
const IMM: Record<number, string> = { 8: "addi", 9: "addiu", 10: "slti", 11: "sltiu" };
const LOGIC: Record<number, string> = { 12: "andi", 13: "ori", 14: "xori" };
const MEM: Record<number, string> = {
  0x20: "lb", 0x21: "lh", 0x22: "lwl", 0x23: "lw", 0x24: "lbu", 0x25: "lhu", 0x26: "lwr",
  0x28: "sb", 0x29: "sh", 0x2a: "swl", 0x2b: "sw", 0x2e: "swr",
};

export interface MipsInstruction {
  text: string;
  /** word index a branch goes to (relative branches only) */ target?: number;
}

/**
 * Disassembles one word at word index `i` (branch targets are word indexes in the same code item). `label` turns a
 * target into text; `varName` names object variable n (s0-relative words at 0x40 + 4n).
 */
export function mipsInstruction(w: number, i: number, label: (t: number) => string, varName?: (n: number) => string): MipsInstruction {
  w >>>= 0;
  if (w === 0) return { text: "nop" };
  const op = w >>> 26, rs = REGS[(w >>> 21) & 31], rt = REGS[(w >>> 16) & 31], rd = REGS[(w >>> 11) & 31];
  const sh = (w >>> 6) & 31, f = w & 63, imm = w & 0xffff, s = (w << 16) >> 16;
  const branch = (name: string, args: string): MipsInstruction => {
    const target = i + 1 + s;
    return { text: `${name.padEnd(6)} ${args}${args ? "," : ""}${label(target)}`, target };
  };
  if (op === 0) {
    if (SHIFT[f]) return { text: `${SHIFT[f].padEnd(6)} ${rd},${rt},${sh}` };
    if (SHIFTV[f]) return { text: `${SHIFTV[f].padEnd(6)} ${rd},${rt},${rs}` };
    if (f === 8) return { text: `jr     ${rs}` };
    if (f === 9) return { text: `jalr   ${rd},${rs}` };
    if (f === 0x10 || f === 0x12) return { text: `${f === 0x10 ? "mfhi" : "mflo"}   ${rd}` };
    if (f === 0x11 || f === 0x13) return { text: `${f === 0x11 ? "mthi" : "mtlo"}   ${rs}` };
    if (MULDIV[f]) return { text: `${MULDIV[f].padEnd(6)} ${rs},${rt}` };
    if (SPECIAL[f]) return { text: `${SPECIAL[f].padEnd(6)} ${rd},${rs},${rt}` };
    if (f === 0x0c) return { text: "syscall" };
    if (f === 0x0d) return { text: "break" };
    return { text: `.word  0x${w.toString(16).padStart(8, "0")}` };
  }
  if (op === 1) {
    const n = { 0: "bltz", 1: "bgez", 0x10: "bltzal", 0x11: "bgezal" }[(w >>> 16) & 31];
    return n ? branch(n, rs) : { text: `.word  0x${w.toString(16).padStart(8, "0")}` };
  }
  if (op === 2 || op === 3) return { text: `${op === 2 ? "j  " : "jal"}    0x${((0x80000000 | ((w & 0x3ffffff) << 2)) >>> 0).toString(16)}` };
  if (op === 4 && rs === "zero" && rt === "zero") return branch("b", "");
  if (op === 4 || op === 5) return branch(op === 4 ? "beq" : "bne", `${rs},${rt}`);
  if (op === 6 || op === 7) return branch(op === 6 ? "blez" : "bgtz", rs);
  if (IMM[op]) return { text: `${IMM[op].padEnd(6)} ${rt},${rs},${s}` };
  if (LOGIC[op]) return { text: `${LOGIC[op].padEnd(6)} ${rt},${rs},0x${imm.toString(16)}` };
  if (op === 15) return { text: `lui    ${rt},0x${imm.toString(16)}` };
  if (MEM[op]) {
    let note = "";
    // s0 is the object: words from +0x40 are the GOOL object variables
    if (rs === "s0" && varName && s >= 0x40 && (s & 3) === 0) note = `   ; ${varName((s - 0x40) >> 2)}`;
    return { text: `${MEM[op].padEnd(6)} ${rt},${s}(${rs})${note}` };
  }
  if (op === 0x12) return { text: `cop2   0x${(w & 0x1ffffff).toString(16)}` };
  if (op === 0x32 || op === 0x3a) return { text: `${op === 0x32 ? "lwc2" : "swc2"}   ${(w >>> 16) & 31},${s}(${rs})` };
  return { text: `.word  0x${w.toString(16).padStart(8, "0")}` };
}
