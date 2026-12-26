// Checks the Crash 2 GOOL entry format (src/goolformat.ts) on every GOOL entry of every level:
//   node test/goolformat.ts <extracted folder> [level hex ids...]
// Per distinct entry (EID + item sizes) it checks, and fails the run on:
//   - 6 items (full entry) or 3 (code only: header, code, constants)
//   - full entries: item 3 holds item0[4] event slots and then at least one subtype slot, item 4 is whole 16-byte descriptors, every state-map
//     value is a state or 0xFF, every descriptor block offset in this entry's own code is inside item 1 and on a
//     GOOL word (not inside native code), and its code-entry index is inside item 2
//   - the GOOL map slot an entry sits in is its header type (item0[0])
//   - item 1 read in order (stepping over native blocks) has only opcodes 0x00-0x4E
//   - every native block ends in an exit, and its branches land inside native blocks of the same entry
// Then prints totals: opcode use, native blocks and the executable functions native code calls.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { goolMap } from "../src/nsd.ts";
import { goolHeader, goolStateMap, goolStates, scanGoolCode, GOOL_OPCODES } from "../src/goolformat.ts";
import { entryName, loadNsf, NULL_EID } from "../src/nsf.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/goolformat.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const files = new Map<string, string>();
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else files.set(e.name.toUpperCase(), join(d, e.name));
  }
};
walk(dir);
const ids = [...files.keys()]
  .flatMap((n) => /^S0*([0-9A-F]+)\.NSF$/.exec(n)?.[1] ?? [])
  .map((id) => id.padStart(2, "0"))
  .filter((id) => !wanted.length || wanted.map((w) => w.toUpperCase().padStart(2, "0")).includes(id))
  .sort();

const seen = new Set<string>();
const opTotals = new Array(256).fill(0);
const itemCounts = new Map<number, number>();
const calls = new Map<number, number>();
const word2 = new Map<number, number>();
const categories = new Map<number, number>();
let codeSlots = 0, entries = 0, gool = 0, natives = 0, nativeWords = 0, withNative = 0, returns = 0;
const problems: string[] = [];
const bump = (m: Map<number, number>, k: number) => m.set(k, (m.get(k) ?? 0) + 1);

for (const id of ids) {
  const level = parseInt(id, 16);
  const base = `S${level.toString(16).toUpperCase().padStart(7, "0")}`;
  const nsf = loadNsf(new Uint8Array(readFileSync(files.get(`${base}.NSF`)!)));
  const nsd = new Uint8Array(readFileSync(files.get(`${base}.NSD`)!));
  const map = goolMap(nsd);
  map.forEach((eid, slot) => {
    if (eid === NULL_EID) return;
    const e = nsf.entries.get(eid);
    if (e?.type === 11 && e.items.length === 6) {
      const t = goolHeader(e.items[0]).type;
      if (t !== slot) problems.push(`${id} ${entryName(eid)}: in GOOL map slot ${slot} but header type ${t}`);
    }
  });
  for (const e of nsf.entries.values()) {
    if (e.type !== 11) continue;
    const name = entryName(e.eid);
    const key = `${name}:${e.items.map((i) => i.length).join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries++;
    const where = `${id} ${name}`;
    bump(itemCounts, e.items.length);
    if (e.items.length !== 6 && e.items.length !== 3) { problems.push(`${where}: ${e.items.length} items`); continue; }
    const head = goolHeader(e.items[0]);
    bump(word2, head.word2);
    const code = e.items[1];
    const words = code.length >> 2;
    const scan = scanGoolCode(code);
    scan.opcodes.forEach((c, op) => (opTotals[op] += c));
    for (const b of scan.bad) problems.push(`${where}: word ${b.toString(16)} has opcode ${(new DataView(code.buffer, code.byteOffset).getUint32(b * 4, true) >>> 24).toString(16)}`);
    const inNative = (w: number) => scan.natives.some((n) => w >= n.start && w < n.end);
    if (scan.natives.length) withNative++;
    for (const n of scan.natives) {
      natives++;
      nativeWords += n.end - n.start;
      if (n.exit === "none") problems.push(`${where}: native block at ${n.start.toString(16)} has no exit`);
      if (n.exit === "return") returns++;
      for (const t of n.targets) if (!inNative(t)) problems.push(`${where}: native branch at block ${n.start.toString(16)} to ${t.toString(16)}, not native code`);
      for (const c of n.calls) bump(calls, c);
    }
    gool += words - scan.natives.reduce((s, n) => s + n.end - n.start, 0);
    if (e.items.length !== 6) continue;
    bump(categories, head.category);
    const states = goolStates(e.items[4]);
    if (e.items[4].length % 16) problems.push(`${where}: item 4 is ${e.items[4].length} bytes`);
    const smap = goolStateMap(e.items[3]);
    if (smap.length <= head.eventSlots) problems.push(`${where}: item 3 has ${smap.length} slots, no subtype after ${head.eventSlots} events`);
    smap.forEach((s, i) => {
      if (s & 0x8000) {
        const off = s & 0x3fff;
        if (i >= head.eventSlots) problems.push(`${where}: subtype slot ${i} is a code offset`);
        if (!(s & 0x4000) && (off >= words || inNative(off))) problems.push(`${where}: event slot ${i} code ${off.toString(16)} is not GOOL code`);
        codeSlots++;
      } else if (s !== 0xff && s >= states.length) problems.push(`${where}: state map slot ${i} = ${s}, only ${states.length} states`);
    });
    const consts = e.items[2].length >> 2;
    states.forEach((s, i) => {
      if (s.codeEntry >= consts) problems.push(`${where}: state ${i} code entry index ${s.codeEntry} past item 2 (${consts})`);
      for (const [what, off] of [["event", s.event], ["trans", s.trans], ["code", s.code]] as const) {
        if (off === 0x3fff || off & 0x4000) continue;
        if (off >= words) problems.push(`${where}: state ${i} ${what} offset ${off.toString(16)} past item 1 (${words.toString(16)})`);
        else if (inNative(off)) problems.push(`${where}: state ${i} ${what} offset ${off.toString(16)} is inside native code`);
      }
    });
  }
}

const fmt = (m: Map<number, number>, hex = true) =>
  [...m].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${hex ? k.toString(16) : k}:${v}`).join(" ");
console.log(`${ids.length} levels, ${entries} distinct GOOL entries (item counts ${fmt(itemCounts, false)})`);
console.log(`header word 2: ${fmt(word2)}; categories: ${fmt(categories)}; ${codeSlots} event slots run code`);
console.log(`${gool} GOOL words; ${natives} native blocks (${nativeWords} words, ${returns} end with jr ra) in ${withNative} entries`);
const unused = [...Array(GOOL_OPCODES).keys()].filter((op) => !opTotals[op]);
console.log(`opcode use: ${opTotals.slice(0, GOOL_OPCODES).map((c, op) => `${op.toString(16)}:${c}`).join(" ")}`);
console.log(`opcodes never used: ${unused.map((o) => o.toString(16)).join(" ") || "none"}`);
console.log(`native code calls: ${fmt(calls)}`);
if (problems.length) {
  console.log(`${problems.length} problems:`);
  for (const p of problems.slice(0, Number(process.env.SHOW ?? 40))) console.log("  " + p);
  process.exit(1);
}
console.log("no problems");
