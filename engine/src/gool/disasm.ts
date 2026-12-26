// Crash 2 GOOL disassembler. Every instruction format here comes from the game's own handlers (gool_interpret
// 8003A014 and the functions its opcode table 8005C514 points at); CRASH2_RE_NOTES.md, "GOOL format" and
// "GOOL disassembler", gives the addresses. A name ending in "?" is a guess; opcodes whose meaning is not worked out
// yet show their operands as they are (`raw` counts them).
import { PROP } from "../entity.ts";
import { goolHeader, goolStateMap, goolStates, nativeBlock, OP_NATIVE } from "../goolformat.ts";
import { entryName, view } from "../nsf.ts";
import { mipsInstruction } from "./mips.ts";

const sx = (v: number, bits: number) => (v << (32 - bits)) >> (32 - bits);
const hex = (v: number, pad = 0) => (v >>> 0).toString(16).padStart(pad, "0");
const at = (t: number) => `@${hex(t, 3)}`;

export const LINKS = ["self", "parent", "sibling", "child", "creator", "player", "collider", "sender"];
/** Vectors at obj + 0x60 + 12n (gool_op_vector 8003817C, gool_op_collision 80038700). */
export const VECTORS = ["pos", "rot", "scale", "vel", "vec4", "vec5", "vec6", "vec7"];
/** Object variable n is at obj + 0x40 + 4n. Only fields checked in Crash 2's code are named (see the notes). */
export const VARS: Record<number, string> = {
  0: "self", 1: "parent", 2: "sibling", 3: "child", 4: "creator", 5: "player", 6: "collider", 7: "sender",
  8: "pos.x", 9: "pos.y", 10: "pos.z", 11: "rot.x", 12: "rot.y", 13: "rot.z", 14: "scale.x", 15: "scale.y",
  16: "scale.z", 17: "vel.x", 18: "vel.y", 19: "vel.z", 21: "heading", 26: "status", 27: "mode", 28: "state_mask",
  29: "subtype", 30: "entity_id", 31: "sp", 32: "pc", 33: "fp", 34: "trans_pc", 35: "event_pc", 36: "pending_pc",
  37: "result", 40: "frame_entered", 42: "anim", 43: "anim_frame", 44: "entity", 46: "path_len", 48: "state_flags",
  49: "speed", 59: "sound",
};
export const varName = (n: number) => VARS[n] ?? `v${n}`;

/** Entity property IDs with a known meaning (src/entity.ts; 0x287 from gool_op_misc 80037698 command 0x12). */
const PROP_NAMES: Record<number, string> = {
  [PROP.name]: "name", [PROP.path]: "path", [PROP.id]: "id", [PROP.args]: "args", [PROP.type]: "type",
  [PROP.subtype]: "subtype", 0x287: "trigger_list",
};

const BINARY: Record<number, string> = {
  0x00: "add", 0x01: "sub", 0x02: "mul", 0x03: "div", 0x04: "eq", 0x05: "andl", 0x06: "or", 0x07: "and", 0x08: "or",
  0x09: "lt", 0x0a: "le", 0x0b: "gt", 0x0c: "ge", 0x0d: "mod", 0x0e: "xor", 0x0f: "tst", 0x10: "rand",
  0x13: "approach", 0x15: "shift", 0x1b: "speed", 0x1d: "trig", 0x1e: "timemod", 0x21: "angf21", 0x22: "approach2",
  0x25: "angf25", 0x2d: "atan2",
};
const UNARY: Record<number, string> = { 0x11: "mov", 0x12: "notl", 0x14: "lea", 0x17: "not", 0x19: "abs", 0x2b: "sin", 0x2c: "cos" };

const BUTTONS = ["L2", "R2", "L1", "R1", "Tri", "Circle", "X", "Square", "Select", "L3", "R3", "Start"];

/** Opcode 0x1A argument (FUN_80036FAC, same layout as Crash 1's controller test). */
function padTest(v: number): string {
  const sel = (v >> 12) & 3, dmode = (v >> 14) & 3, dir = (v >> 16) & 0xf;
  const names = BUTTONS.filter((_, i) => v & (1 << i)).join("+") || "-";
  let s = sel ? `${["", "pressed ", "held ", "pressed* "][sel]}${names}` : "";
  if (dmode) s += `${s ? " & " : ""}dir${dir}(mode${dmode})`;
  if (!s) s = "always";
  return v & 0x100000 ? `!(${s})` : s;
}

export interface Context {
  /** this entry's constants (item 2) */ constants: number[];
  /** true: a 3-item code entry (it runs as obj+0x14, so x[] operands and 0x4000 offsets are its own) */ codeOnly: boolean;
  /** names an entry ID if it is one of the level's entries */ entry: (v: number) => string | undefined;
  /** object type → GOOL entry name (the NSD's GOOL map) */ typeName: (t: number) => string | undefined;
}

export interface Instruction {
  text: string;
  /** code word indexes in this entry the instruction may go to (branches, own calls) */ targets: number[];
  /** the opcode's meaning or some of its fields are not worked out yet */ raw?: boolean;
}

/** Operand value when it is fixed in the code: an immediate or one of this entry's own constants. */
function operandValue(o: number, ctx: Context): number | undefined {
  o &= 0xfff;
  if (!(o & 0x800)) {
    const own = ctx.codeOnly ? (o & 0x400) !== 0 : (o & 0x400) === 0;
    return own ? ctx.constants[o & 0x3ff] : undefined;
  }
  if ((o & 0xe00) === 0x800) return sx(o & 0x1ff, 9) << 8;
  if ((o & 0xf00) === 0xa00) return sx(o & 0xff, 8) << 4;
  return undefined;
}

function fixed(v: number): string {
  return v % 256 === 0 ? String(v / 256) : (v / 256).toFixed(3);
}

/** A 12-bit operand (gool_operand_get 80039E80 / gool_operand_ref 80039D2C, as Crash 1's). */
export function operand(o: number, ctx: Context, dest = false): string {
  o &= 0xfff;
  if (!(o & 0x800)) {
    // bit 10 clear: constants of the obj+0x10 entry (the object's type), set: of obj+0x14 (the state's code entry)
    const i = o & 0x3ff, name = o & 0x400 ? `x[${i}]` : `c[${i}]`;
    const v = operandValue(o, ctx);
    if (v === undefined) return name;
    const e = ctx.entry(v);
    return `${name}=${e ?? (Math.abs(v | 0) < 0x10000 ? String(v | 0) : "0x" + hex(v))}`;
  }
  if ((o & 0xe00) === 0x800) return "#" + fixed(sx(o & 0x1ff, 9) << 8);
  if ((o & 0xf00) === 0xa00) { const v = sx(o & 0xff, 8) << 4; return v < 0 ? `#-0x${hex(-v)}` : `#0x${hex(v)}`; }
  if ((o & 0xf80) === 0xb00) { const n = sx(o & 0x7f, 7); return `[fp${n < 0 ? "" : "+"}${n}]`; }
  if (o === 0xbe0) return "null";
  if (o === 0xbf0) return "pair";
  if ((o & 0xe00) === 0xc00) return `${LINKS[(o >> 6) & 7]}.${varName(o & 0x3f)}`;
  if ((o & 0xe00) === 0xe00) return o === 0xe1f ? (dest ? "push" : "pop") : varName(o & 0x1ff);
  return `?${hex(o, 3)}`;
}

/** 6-bit variable fields (gool_var_ref_pop 80039F74 / gool_var_ref_push 80039F9C): 0x1F is the stack. */
const varField = (v: number, dest = false) => (v === 0x1f ? (dest ? "push" : "pop") : varName(v));
const mn = (s: string) => s.padEnd(9);

/** Disassembles one GOOL word at word index `pc` (not a native word). */
export function instruction(w: number, pc: number, ctx: Context): Instruction {
  w >>>= 0;
  const op = w >>> 24, A = (w >>> 12) & 0xfff, B = w & 0xfff;
  const a = () => operand(A, ctx), b = () => operand(B, ctx), bd = () => operand(B, ctx, true);
  const own = (t: number) => (ctx.codeOnly ? (t & 0x4000) !== 0 : (t & 0x4000) === 0); // offset into this entry?
  const codeRef = (t: number) => (t & 0x3fff) === 0x3fff ? "null" : `${t & 0x4000 ? "code" : "type"}${at(t & 0x3fff)}`;
  const done = (text: string, targets: number[] = [], raw = false): Instruction => ({ text, targets, raw });

  if (op in BINARY) return done(`${mn(BINARY[op])} ${b()}, ${a()}`); // B is the left operand, A the right
  if (op in UNARY) return done(`${mn(UNARY[op])} ${bd()} <- ${a()}`);
  switch (op) {
    case 0x16: return done(`${mn("push")} ${b()}${A === 0xbe0 ? "" : ", " + a()}`);
    case 0x26: return done(`${mn("pushaddr")} &${b()}${A === 0xbe0 ? "" : ", &" + a()}`);
    case 0x18: { // 8003A4A4
      const t = w & 0x7fff;
      return done(`${mn("codeaddr")} ${varField((w >>> 18) & 0x3f, true)} <- ${codeRef(t)}`, own(t) && (t & 0x3fff) !== 0x3fff ? [t & 0x3fff] : []);
    }
    case 0x1a: return done(`${mn("pad")} ${padTest(w & 0x1fffff)}`);
    case 0x1c: return misc(w, ctx);
    case 0x1f: return done(`${mn("gload")} ${global(B, ctx)}`);
    case 0x20: return done(`${mn("gstore")} ${global(B, ctx)} <- ${a()}`);
    case 0x23: return done(`${mn("loadh")} ${LINKS[(w >>> 12) & 7]}.h[${(w >>> 15) & 0x3f}]`); // halfword at obj+0x20
    case 0x24: return done(`${mn("storeh")} ${LINKS[(w >>> 12) & 7]}.h[${(w >>> 15) & 0x3f}] <- ${b()}`);
    case 0x27: return done(`${mn("animaddr")} ${bd()} <- anim[${a()}]`);
    case 0x28: return done(`${mn("epropx")} push entity.${prop(B, ctx)} at ${a()}`); // 80037448
    case 0x29: return done(`${mn("eprop")} ${bd()} <- entity.${prop(A, ctx)}`); // 8003756C
    case 0x2a: return done(`${mn("aload")} push ${b()}[${a()}]`);
    case 0x4e: return done(`${mn("astore")} ${b()}[${a()}] <- pop`);
    case 0x2e: return done(`${mn("op2e")} &${a()}, ${bd()}`, [], true); // copies a vector to 1F800020, calls 8001EAD8
    case 0x2f: case 0x30: return done("nop");
    case 0x31: return done("ret");
    case 0x32: case 0x33: case 0x34: { // 8003AC98 / 8003ACB4 / 8003ACE4
      const t = pc + 1 + sx(w & 0x3ff, 10), pops = (w >>> 10) & 0xf;
      const cond = op === 0x32 ? "" : ` if ${op === 0x34 ? "!" : ""}${varField((w >>> 14) & 0x3f)}`;
      return done(`bra ${at(t)}${pops ? ` (pop ${pops})` : ""}${cond}`, [t]);
    }
    case 0x35: case 0x36: case 0x37: { // gool_op_change_state 8003900C
      const cond = op === 0x35 ? "" : ` if ${op === 0x37 ? "!" : ""}${varField((w >>> 14) & 0x3f)}`;
      const argc = (w >>> 10) & 0xf;
      return done(`state ${w & 0x3ff}${argc ? ` argc=${argc}` : ""}${cond}`);
    }
    case 0x38: return done(`${mn("anim")} frame=${w & 0x7f} anim=+0x${hex((w >>> 5) & 0x7fc)} wait=${(w >>> 16) & 0x3f} dir=${(w >>> 22) & 3}`);
    case 0x39: return done(`${mn("animv")} frame=${b()} wait=${(w >>> 16) & 0x3f} dir=${(w >>> 22) & 3}`);
    case 0x3a: return vector(w, ctx);
    case 0x3b: { // 8003AAEC
      const t = w & 0x7fff, argc = (w >>> 20) & 0xf;
      return done(`${mn("call")} ${codeRef(t)}${argc ? ` argc=${argc}` : ""}`, own(t) && (t & 0x3fff) !== 0x3fff ? [t & 0x3fff] : []);
    }
    case 0x3c: case 0x44: case 0x45: { // gool_op_send_event 80039310, broadcast 80039684, send_event_ex 800394C4
      const c = (w >>> 12) & 0x3f, argc = (w >>> 18) & 7, x = (w >>> 21) & 7;
      const target = op === 0x44 ? `x=${x}` : op === 0x45 ? `${LINKS[x]} x=${x}` : LINKS[x];
      return done(`${mn({ 0x3c: "send", 0x44: "bcast", 0x45: "send2" }[op]!)} ${target} ev=${b()}${argc ? ` argc=${argc}` : ""}${c ? ` if ${varField(c)}` : ""}`);
    }
    case 0x3d: case 0x3e: return eventResult(w, pc, op === 0x3d ? "accept" : "reject");
    case 0x3f: case 0x46: { // gool_op_spawn 80038AFC
      const type = (w >>> 12) & 0xff, count = w & 0x3f, argc = (w >>> 20) & 0xf;
      return done(`${mn(op === 0x3f ? "spawn" : "spawn.r")} type=0x${hex(type, 2)} ${ctx.typeName(type) ?? "?"} sub=${(w >>> 6) & 0x3f} count=${count || "pop"}${argc ? ` argc=${argc}` : ""}`);
    }
    case 0x40: { // gool_op_entry 80038F00: A is the command (1/6 resolve, 2/3 load?, 4, 5 with B args)
      const cmd = operandValue(A, ctx);
      return done(`${mn("entry")} cmd=${cmd === undefined ? a() : cmd}, ${b()}`, [], true);
    }
    case 0x41: return done(`${mn("sound")} ${b()}, ${a()}`); // gool_op_play_sound 80038C14: FUN_80032B7C(obj, &B, A)
    case 0x42: { // gool_op_sound_control 80038D08: FUN_80032F18(voice, kind | flags, &B, obj)
      const v = (w >>> 12) & 0x3f, kind = (w >>> 20) & 0xf;
      const flags = `${w & 0x40000 ? "+40000000" : ""}${w & 0x80000 ? "+20000000" : ""}`;
      return done(`${mn("sndctl")} voice=${v === 0 ? "none" : varField(v)} kind=${kind === 0xf ? "all" : kind}${flags} <- ${b()}`, [], true);
    }
    case 0x43: return collision(w, ctx);
    case 0x47: return done(`${mn("callind")} [${b()}] argc=${a()}`); // 8003AB64: skips when the pointer is null
    case 0x48: return done(`${mn("op48")} ${b()}, &${a()}`, [], true); // gool_op_queue_request? 80038E14: FUN_80025FDC(B, &A)
    case 0x49: return done("native");
    // the picture streams (src/gool/streams.ts): 80039A14 / 80039AA4 / 80039B14 / 80039C08
    case 0x4a: return done(`${mn("stream_open")} push <- &${b()}`); // FUN_80027664 on the entry reference at C
    case 0x4b: return done(`${mn("stream_close")} ${b()}`); // FUN_800278F8
    case 0x4c: return done(`${mn("stream_seek")} ${b()} to ${a()}`); // FUN_800270C4; what changed in obj+0xD4
    // FUN_80027600: pops the stream and an animation offset (the sprite record), draws into frame C with flags A
    case 0x4d: return done(`${mn("stream_draw")} frame=${b()} flags=${a()}`);
  }
  return done(`.word 0x${hex(w, 8)}`, [], true);
}

function global(o: number, ctx: Context): string {
  const v = operandValue(o, ctx); // globals at 8006CB70, index = value >> 8 (handlers 8003A618 / 8003A640)
  return v === undefined ? `g[${operand(o, ctx)}]` : `g[${v >> 8}]`;
}

function prop(o: number, ctx: Context): string {
  const v = operandValue(o, ctx);
  if (v === undefined) return `[${operand(o, ctx)}]`;
  const id = v >> 8;
  return `0x${hex(id)}${PROP_NAMES[id] ? `(${PROP_NAMES[id]})` : ""}`;
}

/** Opcodes 0x3D / 0x3E (gool_op_event_result 8003981C): condition bits 20-21 (0 always, 1 var, 2 !var) on var
 *  bits 14-19; action bits 22-23: 0 = branch when the condition fails, 1 = change state, 2 = return. */
function eventResult(w: number, pc: number, name: string): Instruction {
  const kind = (w >>> 20) & 3, v = varField((w >>> 14) & 0x3f), action = (w >>> 22) & 3;
  const cond = kind === 1 ? ` if ${v}` : kind === 2 ? ` if !${v}` : kind === 3 ? " if ?3" : "";
  if (action === 0) {
    const t = pc + 1 + sx(w & 0x3ff, 10), pops = (w >>> 10) & 0xf;
    return { text: `${name}${cond}${kind ? ` else bra ${at(t)}${pops ? ` (pop ${pops})` : ""}` : ""}`, targets: kind ? [t] : [] };
  }
  if (action === 1) {
    const argc = (w >>> 10) & 0xf;
    return { text: `${name} and state ${w & 0x3ff}${argc ? ` argc=${argc}` : ""}${cond}`, targets: [] };
  }
  return { text: `${name} and ${action === 2 ? "ret" : "?action3"}${cond}`, targets: [], raw: action === 3 };
}

/** Opcode 0x1C (gool_op_misc 80037698): sub-op bits 20-23, link bits 12-14, small number bits 15-19, operand B. */
function misc(w: number, ctx: Context): Instruction {
  const sub = (w >>> 20) & 0xf, n = (w >>> 15) & 0x1f, imm = sx(n, 5), link = LINKS[(w >>> 12) & 7];
  const b = operand(w & 0xfff, ctx);
  const r = (text: string, raw = false): Instruction => ({ text: `${mn("misc")} ${text}`, targets: [], raw });
  switch (sub) {
    case 1: return r(`push dist self -> ${link}${imm & 2 ? " (xz)" : ""}${imm & 1 ? " (alt 8003118C)" : ""}`);
    case 2: return r(`push angle ${link} -> ${b}`);
    case 3: return r(`push ${link}.var[${b}]`);
    case 4: return r(`${link}.var[${b}] <- pop`);
    case 5: return r(`push angle_diff heading -> ${link}`);
    case 6: return r(`push dist ${b} -> ${link}${imm & 2 ? " (xz)" : ""}${imm & 1 ? " (alt 8003118C)" : ""}`);
    case 7: return r(`push object of entity ${b}`);
    case 8: return r(`entity ${b} flag 0x2 ${imm === 0 ? "set" : "clear"}`);
    case 9: return r(`${link}.zone <- zone at ${b}`);
    case 10: { // jump table 80010878
      const what = ["clear 0x4", "set 0x4", "clear 0x8", "set 0x8", "clear 0x8 (+8001F94C)", "set 0x8 (+8001F8B4)",
        "nop", "nop", "clear 0x1", "set 0x1"][imm];
      return r(`entity ${b} flag ${what ?? `?${imm}`}`, what === undefined);
    }
    case 11: {
      const what = { 1: "not 0x2", 2: "0x4", 3: "0x8" }[imm];
      return r(`push entity ${b} flag ${what ?? `?${imm}`}`, what === undefined);
    }
    case 12: {
      const cmds: Record<number, string> = {
        0: `cmd0 8002F34C ${b}`, 1: `cmd1 8002F6C8 ${b}`, 2: `move self to list ${b}`, 3: `cmd3 800324A0 ${b}`,
        4: `${b}.zone <- 800608D0`, 5: "cmd5 80033DD0", 6: `cmd6 80033DE0 ${b}`, 7: "cmd7 80019E5C",
        8: `push pitch ${link} -> ${b}`, 9: `next level <- ${b}`, 10: `cmd10 80012E4C ${b}`, 11: "cmd11 8002F0DC(1)",
        12: `${b} <- vsync ticks`, 13: `vsync ticks <- ${b}`, 14: `${link}.code_entry <- ${b}`,
        15: `push ${b}.code_entry`, 16: `${link}.type_entry <- ${b}`, 17: `push ${b}.type_entry`,
        18: "trigger entity.0x287 list", 20: `push analog stick -> ${b}`, 21: "recompute transform",
      };
      const known = cmds[n];
      return r(`game ${known ?? `?${n} ${b}`}`, known === undefined || /^cmd/.test(known));
    }
    case 13: return r(`push nearest cats=${n} ev=${b} from ${link}`);
    case 14: return r(`push ${b} inside ${link}'s model?`, true);
    case 15: return r(`result <- 8003670C(${n}, ${b})`, true);
  }
  return r(`sub=${sub} link=${link} n=${n} ${b}`, true);
}

/** Opcode 0x3A (gool_op_vector 8003817C): vectors A bits 12-14, B bits 15-17, sub-op bits 18-20, link 21-23. */
function vector(w: number, ctx: Context): Instruction {
  const va = VECTORS[(w >>> 12) & 7], vb = VECTORS[(w >>> 15) & 7], sub = (w >>> 18) & 7, link = LINKS[(w >>> 21) & 7];
  const b = operand(w & 0xfff, ctx);
  const text = [
    `${va} <- path point at ${b}`,
    `${vb} <- screen(${va}), ${b} scaled by 0x118/z`,
    `${va} <- velocity(heading, speed ${b})`,
    `${va} <- vertex ${b} of ${link}'s model (8001E8E4)`,
    `${vb} <- ${va} + rotate(pop, pop, ${b}) by rot, scale`,
    `${vb} <- ${va} + rotate(pop, pop, ${b}) by vec4`,
    `${va} <- vertex ${b} of ${link}'s model (8001E9EC)`,
    `${vb} <- 8001EC2C(${va})`,
  ][sub];
  return { text: `${mn("vec")} ${text}`, targets: [], raw: sub === 7 };
}

/** Opcode 0x43 (gool_op_collision 80038700): vectors A bits 12-14, B bits 15-17, sub-op bits 18-20, output B. */
function collision(w: number, ctx: Context): Instruction {
  const va = VECTORS[(w >>> 12) & 7], vb = VECTORS[(w >>> 15) & 7], sub = (w >>> 18) & 7;
  const out = (w & 0xfff) === 0xbe0 ? "" : `, out ${operand(w & 0xfff, ctx, true)}`;
  const text = [
    `line test pos -> ${va} (80028750)`, "ground follow (80028A28)", "floor probe (80028FE0)", "floor probe, alt",
    "floor probe, mode 2", "floor probe, alt, mode 2", "800294B4", "?7",
  ][sub];
  return { text: `${mn("collide")} ${text} -> ${vb}${out}`, targets: [], raw: sub >= 6 };
}

// --- whole entries ---

export interface Listing {
  lines: string[];
  /** instructions whose meaning is not fully worked out, by opcode */ raw: Map<number, number>;
  problems: string[];
}

export interface EntrySource { eid: number; items: Uint8Array[] }

const words = (b: Uint8Array | undefined) => {
  const out: number[] = [];
  if (!b) return out;
  const dv = view(b);
  for (let i = 0; i + 4 <= b.length; i += 4) out.push(dv.getUint32(i, true));
  return out;
};

/**
 * Disassembles one GOOL entry. `extraLabels` adds names at code offsets (the states of other entries that run code
 * from this one, see disassembleLevel).
 */
export function disassemble(e: EntrySource, ctxBase: Omit<Context, "constants" | "codeOnly">, extraLabels = new Map<number, string[]>()): Listing {
  const name = entryName(e.eid);
  const code = words(e.items[1]);
  const ctx: Context = { ...ctxBase, constants: words(e.items[2]), codeOnly: e.items.length < 6 };
  const lines: string[] = [];
  const raw = new Map<number, number>();
  const problems: string[] = [];
  const labels = new Map<number, string[]>();
  const label = (pc: number, s: string) => labels.set(pc, [...(labels.get(pc) ?? []), s]);
  for (const [pc, ls] of extraLabels) ls.forEach((s) => label(pc, s));

  const h = goolHeader(e.items[0]);
  lines.push(`; ${name}  (${e.items.length} items)  type 0x${hex(h.type, 2)}  category 0x${hex(h.category)}  word2 ${h.word2}` +
    `  stack at var ${h.stackStart}  event slots 0x${hex(h.eventSlots)}  word5 0x${hex(h.word5)}`);
  lines.push(`; ${code.length} code words, ${ctx.constants.length} constants`);
  if (!ctx.codeOnly) {
    const map = goolStateMap(e.items[3]);
    const events: string[] = [];
    map.slice(0, h.eventSlots).forEach((v, i) => {
      if (v === 0xff) return;
      if (v & 0x8000) {
        const t = v & 0x7fff;
        events.push(`${hex(i)}:${t & 0x4000 ? "code" : ""}${at(t & 0x3fff)}`);
        if (!(t & 0x4000)) label(t & 0x3fff, `event_${hex(i)}`);
      } else events.push(`${hex(i)}:s${v}`);
    });
    lines.push(`; events (slot: state or handler): ${events.join(" ") || "-"}`);
    const subs = map.slice(h.eventSlots).flatMap((v, i) => (v === 0xff ? [] : [`${i}:s${v}`]));
    lines.push(`; subtypes (subtype: initial state): ${subs.join(" ") || "-"}`);
    goolStates(e.items[4]).forEach((s, i) => {
      // gool_object_change_state (8001C340) resolves the code entry from the constants of obj+0x10 (the spawn type,
      // this entry). WillC keeps slots 1-11 for Crash's extra code entries; a level without one has a placeholder ID.
      const codeEid = ctx.constants[s.codeEntry];
      const where = (o: number) => (o === 0x3fff ? "-" : `${o & 0x4000 ? "code" : ""}${at(o & 0x3fff)}`);
      lines.push(`; state ${i}: flags 0x${hex(s.flags)} mask 0x${hex(s.mask)} code entry c[${s.codeEntry}]=${ctx.entry(codeEid) ?? `${entryName(codeEid >>> 0)} (not in this level)`}` +
        `  event ${where(s.event)} trans ${where(s.trans)} code ${where(s.code)}`);
      for (const [o, k] of [[s.event, "event"], [s.trans, "trans"], [s.code, "code"]] as const) {
        // 0x4000: in the state's code entry, which may be this entry itself
        if (o !== 0x3fff && (!(o & 0x4000) || codeEid === e.eid)) label(o & 0x3fff, `s${i}.${k}`);
      }
    });
  }

  // first pass: instructions, branch and call targets, native blocks
  const text: string[] = new Array(code.length);
  const nativeAt = new Set<number>();
  const nativeTargets: number[] = [];
  for (let pc = 0; pc < code.length; pc++) {
    const ins = instruction(code[pc], pc, ctx);
    text[pc] = ins.text;
    if (ins.raw) raw.set(code[pc] >>> 24, (raw.get(code[pc] >>> 24) ?? 0) + 1);
    for (const t of ins.targets) {
      if (t < 0 || t >= code.length) problems.push(`${name} ${hex(pc, 3)}: target ${hex(t, 3)} outside the code`);
      const op = code[pc] >>> 24;
      if (op === 0x3b) label(t, `sub_${hex(t, 3)}`);
      else if (op === 0x18) label(t, `code_${hex(t, 3)}`);
    }
    if (code[pc] >>> 24 === OP_NATIVE) {
      const block = nativeBlock(e.items[1], pc + 1);
      for (let i = block.start; i < block.end; i++) {
        nativeAt.add(i);
        const m = mipsInstruction(code[i], i, at, varName);
        text[i] = `  ${m.text}`;
        if (m.target !== undefined) nativeTargets.push(m.target);
      }
      if (block.exit === "none") problems.push(`${name} ${hex(pc, 3)}: native block without an exit`);
      pc = block.end - 1;
    }
  }
  for (const t of nativeTargets) {
    if (!nativeAt.has(t)) problems.push(`${name}: native branch to ${hex(t, 3)}, not native code`);
    else label(t, `n_${hex(t, 3)}`);
  }
  for (let pc = 0; pc < code.length; pc++) {
    const ins = !nativeAt.has(pc) ? instruction(code[pc], pc, ctx) : undefined;
    for (const t of ins?.targets ?? []) if (nativeAt.has(t)) problems.push(`${name} ${hex(pc, 3)}: GOOL branch into native code at ${hex(t, 3)}`);
  }
  for (const pc of labels.keys()) if (pc >= code.length) problems.push(`${name}: label ${labels.get(pc)!.join(",")} at ${hex(pc, 3)}, past the code`);

  lines.push("");
  for (let pc = 0; pc < code.length; pc++) {
    if (labels.has(pc)) lines.push(`${[...new Set(labels.get(pc))].join(", ")}:`);
    lines.push(`  ${hex(pc, 3)}  ${hex(code[pc], 8)}  ${text[pc]}`);
  }
  return { lines, raw, problems };
}

/**
 * Disassembles every GOOL entry of a level. States whose code is in another entry (offset bit 0x4000, the entry
 * named by the state's code entry constant) label that entry's listing as `<Type>.s<n>.<block>`.
 */
export function disassembleLevel(entries: EntrySource[], allEids: Set<number>, goolMap: number[]): Map<string, Listing> {
  const named = (v: number) => (allEids.has(v >>> 0) ? entryName(v >>> 0) : undefined);
  const base = {
    entry: named,
    typeName: (t: number) => (goolMap[t] !== undefined && allEids.has(goolMap[t]) ? entryName(goolMap[t]) : undefined),
  };
  const extra = new Map<number, Map<number, string[]>>();
  for (const e of entries) {
    if (e.items.length < 6) continue;
    const constants = words(e.items[2]);
    goolStates(e.items[4]).forEach((s, i) => {
      const target = constants[s.codeEntry] >>> 0;
      for (const [o, k] of [[s.event, "event"], [s.trans, "trans"], [s.code, "code"]] as const) {
        if (o === 0x3fff || !(o & 0x4000) || target === e.eid) continue;
        const m = extra.get(target) ?? new Map<number, string[]>();
        m.set(o & 0x3fff, [...(m.get(o & 0x3fff) ?? []), `${entryName(e.eid)}.s${i}.${k}`]);
        extra.set(target, m);
      }
    });
  }
  const out = new Map<string, Listing>();
  for (const e of entries) out.set(entryName(e.eid), disassemble(e, base, extra.get(e.eid)));
  return out;
}
