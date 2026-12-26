// Disassembles every GOOL entry of every level with src/gool/disasm.ts and checks the result:
//   node test/gooldis.ts <extracted folder> [level hex ids...]        (OUT=<folder> writes one listing per entry)
// Fails the run on branch or call targets outside the code, GOOL branches into native code, native branches out of
// native code, native blocks without an exit, and labels past the end of the code. Prints how many instructions
// per opcode still show raw fields (meaning not worked out yet).
// Listings are game data: write them under gool_listings/ (git-ignored), never into the repository.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { disassembleLevel } from "../src/gool/disasm.ts";
import { goolMap } from "../src/nsd.ts";
import { entryName, loadNsf } from "../src/nsf.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/gooldis.ts <extracted folder> [level hex ids...]   (OUT=folder writes listings)");
  process.exit(2);
}
const out = process.env.OUT;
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

const problems: string[] = [];
const raw = new Map<number, number>();
const seen = new Set<string>();
let entries = 0, lines = 0;
for (const id of ids) {
  const base = `S${parseInt(id, 16).toString(16).toUpperCase().padStart(7, "0")}`;
  const nsf = loadNsf(new Uint8Array(readFileSync(files.get(`${base}.NSF`)!)));
  const map = goolMap(new Uint8Array(readFileSync(files.get(`${base}.NSD`)!)));
  const gool = [...nsf.entries.values()].filter((e) => e.type === 11);
  const listings = disassembleLevel(gool, new Set([...nsf.entries.keys(), ...nsf.textures.keys()]), map);
  if (out) mkdirSync(join(out, id), { recursive: true });
  // the same entry appears in many levels: count it once (by items 0-4; item 5, the animations, may differ)
  const bytesKey = new Map(gool.map((e) => [entryName(e.eid), `${entryName(e.eid)}:${e.items.slice(0, 5).map((it) => Buffer.from(it).toString("base64")).join("|")}`]));
  for (const [name, l] of listings) {
    entries++;
    lines += l.lines.length;
    if (out) writeFileSync(join(out, id, `${name}.txt`), l.lines.join("\n") + "\n");
    const key = bytesKey.get(name)!;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const [op, n] of l.raw) raw.set(op, (raw.get(op) ?? 0) + n);
    problems.push(...l.problems.map((p) => `${id} ${p}`));
  }
}
console.log(`${ids.length} levels, ${entries} GOOL entries (${seen.size} distinct), ${lines} listing lines${out ? `, written to ${out}` : ""}`);
console.log(`raw instructions by opcode (distinct entries): ${[...raw].sort((a, b) => a[0] - b[0]).map(([op, n]) => `${op.toString(16).padStart(2, "0")}:${n}`).join(" ") || "none"}`);
if (problems.length) {
  console.log(`${problems.length} problems:`);
  for (const p of problems.slice(0, 40)) console.log("  " + p);
  process.exit(1);
}
console.log("no problems");
