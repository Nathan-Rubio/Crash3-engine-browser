// Lists every level's entries and checks the NSD layout against the NSF (Crash 2):
//   node test/levels.ts <extracted folder> [level hex ids...]
// Per level: entry types and counts, then checks that fail the run:
//   - the NSD is exactly as long as nsf_open (80014C68) keeps it: 0x520 + entries × 8 + 0x1DC + spawns × 0x18
//   - the header's level ID is the file's; the chunk count is the NSF's
//   - every EID in the entry table is found through its hash bucket (nsd_find_entry_checked, 80014B90)
//   - every entry-table EID was read from the NSF (an entry or a texture page), and every entry read is in the table
//   - each entry's location is its chunk (2 × chunk index + 1)
//   - spawn records start in zones (ZDAT) of this level, GOOL map slots name GOOL entries of this level
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  chunkCount, entryTable, expectedSize, findEntry, goolMap, levelEid, levelId, headerWord3, spawns,
} from "../src/nsd.ts";
import { entryName, iterChunks, loadNsf, NULL_EID, TYPES, view } from "../src/nsf.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/levels.ts <extracted folder> [level hex ids...]");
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

const totals = new Map<number, number>();
let failed = 0;
for (const id of ids) {
  const level = parseInt(id, 16);
  const base = `S${level.toString(16).toUpperCase().padStart(7, "0")}`;
  const nsd = new Uint8Array(readFileSync(files.get(`${base}.NSD`)!));
  const nsfData = new Uint8Array(readFileSync(files.get(`${base}.NSF`)!));
  const nsf = loadNsf(nsfData);
  const problems: string[] = [];
  const fail = (what: string) => problems.push(what);

  if (nsd.length !== expectedSize(nsd)) fail(`NSD is ${nsd.length} bytes, header says ${expectedSize(nsd)}`);
  if (levelId(nsd) !== level) fail(`header level ID ${levelId(nsd).toString(16)}`);

  // Chunks in file order: index n has id 2n + 1 (checked against the chunk's own id word for every chunk).
  const chunkOf = new Map<number, number>();
  let chunks = 0;
  for (const c of iterChunks(nsfData)) {
    const dv = view(c);
    const own = dv.getUint32(4, true);
    const type = dv.getUint16(2, true);
    if (type === 1) chunkOf.set(own, 2 * chunks + 1); // texture page: the id word is the page's EID
    else {
      if (own !== 2 * chunks + 1) fail(`chunk ${chunks} has id ${own.toString(16)}`);
      const count = dv.getUint32(8, true);
      for (let n = 0; n < count; n++) chunkOf.set(view(c).getUint32(dv.getUint32(16 + 4 * n, true) + 4, true), own);
    }
    chunks++;
  }
  if (chunks !== chunkCount(nsd)) fail(`NSF has ${chunks} chunks, NSD says ${chunkCount(nsd)}`);

  const table = entryTable(nsd);
  const listed = new Set(table.map((e) => e.eid));
  const unreachable = table.filter((e, i) => findEntry(nsd, e.eid) !== i);
  if (unreachable.length) fail(`${unreachable.length} EIDs not found through their hash bucket`);
  const missing = table.filter((e) => !nsf.entries.has(e.eid) && !nsf.textures.has(e.eid));
  if (missing.length) fail(`not in the NSF: ${missing.map((e) => entryName(e.eid)).join(" ")}`);
  const unlisted = [...nsf.entries.keys(), ...nsf.textures.keys()].filter((e) => !listed.has(e));
  if (unlisted.length) fail(`not in the NSD: ${unlisted.map(entryName).join(" ")}`);
  const misplaced = table.filter((e) => chunkOf.has(e.eid) && chunkOf.get(e.eid) !== e.location);
  if (misplaced.length) fail(`${misplaced.length} entries not in the chunk the NSD says (${misplaced.slice(0, 3).map((e) => entryName(e.eid)).join(" ")})`);

  const starts = spawns(nsd);
  for (const s of starts) if (nsf.entries.get(s.zone)?.type !== 7) fail(`spawn zone ${entryName(s.zone)} is not a ZDAT of this level`);
  const map = goolMap(nsd);
  const gool = map.flatMap((eid, t) => (eid === NULL_EID ? [] : [t]));
  for (const t of gool) if (nsf.entries.get(map[t])?.type !== 11) fail(`GOOL map slot ${t.toString(16)} ${entryName(map[t])} is not a GOOL entry here`);

  const types = new Map<number, number>();
  for (const e of nsf.entries.values()) types.set(e.type, (types.get(e.type) ?? 0) + 1);
  types.set(5, nsf.textures.size);
  for (const [t, n] of types) totals.set(t, (totals.get(t) ?? 0) + n);
  const counts = [...types].filter(([, n]) => n).sort((a, b) => a[0] - b[0]).map(([t, n]) => `${TYPES[t] ?? t} ${n}`).join(", ");
  const chunkTypes = [...nsf.chunkTypes].sort((a, b) => a[0] - b[0]).map(([t, n]) => `${t}:${n}`).join(" ");
  console.log(
    `${id}: ${table.length} entries (${counts}); chunks ${chunkTypes}; ${starts.length} spawn${starts.length === 1 ? "" : "s"}, first ` +
      `${starts[0] ? `${entryName(starts[0].zone)} path ${starts[0].path}` : "none"}; ${gool.length} GOOL types; +0x408 ${entryName(levelEid(nsd))}, word 3 ${headerWord3(nsd)}` +
      (problems.length ? `\n    PROBLEMS: ${problems.join("; ")}` : ""),
  );
  if (problems.length) failed++;
}
console.log(`\n${ids.length} levels, ${failed} with problems. Entries over all levels: ` +
  [...totals].sort((a, b) => a[0] - b[0]).map(([t, n]) => `${TYPES[t] ?? t} ${n}`).join(", "));
if (failed || !ids.length) process.exit(1);
