// Checks the Crash 2 property lists (src/entity.ts) in every zone of every level:
//   node test/entities.ts <extracted folder> [level hex ids...]     (STATS=1 prints a table of every property ID)
// Fails the run on:
//   - zone header item0[0x184] + [0x188] + [0x18C] not equal to the zone's item count
//   - a camera or entity item whose length word is not its size, whose IDs are not in rising order, whose last
//     property is not the only one with type bit 0x80, or whose property data overlaps the next property or the end
//   - camera items not in triples of (path with 0x29 and 0x4B, a list with 0x131, a small list with 0x173)
//   - an entity without a type (0xA9) or ID (0x9F), or whose type is not a GOOL map slot holding a GOOL entry
// Prints per-level entity counts and duplicate entity IDs (the same ID in more than one zone).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PROP, PROP_LAST, propertyInt, propertyList, zoneItems } from "../src/entity.ts";
import { GOOL_TYPES, goolMap } from "../src/nsd.ts";
import { entryName, loadNsf, NULL_EID } from "../src/nsf.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/entities.ts <extracted folder> [level hex ids...]");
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

interface Stat { types: Set<string>; camera: number; entity: number; maxRows: number; maxCount: number }
const stats = new Map<number, Stat>();
const problems: string[] = [];
let zones = 0, cameraItems = 0, entities = 0;
const camerasPerZone = new Map<number, number>();

for (const id of ids) {
  const level = parseInt(id, 16);
  const base = `S${level.toString(16).toUpperCase().padStart(7, "0")}`;
  const nsf = loadNsf(new Uint8Array(readFileSync(files.get(`${base}.NSF`)!)));
  const map = goolMap(new Uint8Array(readFileSync(files.get(`${base}.NSD`)!)));
  const seenIds = new Map<number, string>();
  const dupes: string[] = [];
  let levelEntities = 0;
  for (const e of nsf.entries.values()) {
    if (e.type !== 7) continue;
    zones++;
    const zone = entryName(e.eid);
    const z = zoneItems(e.items[0]);
    camerasPerZone.set(z.cameraItems, (camerasPerZone.get(z.cameraItems) ?? 0) + 1);
    if (z.headerItems + z.cameraItems + z.entities !== e.items.length) {
      problems.push(`${id} ${zone}: header says ${z.headerItems}+${z.cameraItems}+${z.entities} items, has ${e.items.length}`);
      continue;
    }
    for (let k = z.headerItems; k < e.items.length; k++) {
      const item = e.items[k];
      const isCamera = k < z.headerItems + z.cameraItems;
      const where = `${id} ${zone} item ${k}`;
      const list = propertyList(item);
      if (list.length !== item.length) problems.push(`${where}: length word ${list.length}, item is ${item.length}`);
      list.props.forEach((p, i) => {
        const next = i + 1 < list.props.length ? list.props[i + 1].start : item.length;
        if (i && p.id <= list.props[i - 1].id) problems.push(`${where}: property ${p.id.toString(16)} out of order`);
        if (!!(p.type & PROP_LAST) !== (i === list.props.length - 1)) problems.push(`${where}: last-property bit on ${p.id.toString(16)}`);
        if (p.dataEnd > next) problems.push(`${where}: property ${p.id.toString(16)} data runs to ${p.dataEnd.toString(16)}, next starts ${next.toString(16)}`);
        const s = stats.get(p.id) ?? { types: new Set(), camera: 0, entity: 0, maxRows: 0, maxCount: 0 };
        s.types.add(`${(p.type & 0x7f).toString(16)}/${p.elementSize}`);
        if (isCamera) s.camera++; else s.entity++;
        s.maxRows = Math.max(s.maxRows, p.rows);
        s.maxCount = Math.max(s.maxCount, ...p.counts);
        stats.set(p.id, s);
      });
      if (isCamera) {
        cameraItems++;
        // camera paths are 3 items: the path (0x29, 0x4B, ...), a second list (0x131, ...), a small one (0x173/0x174, few more)
        const slot = (k - z.headerItems) % 3;
        const has = (pid: number) => list.props.some((p) => p.id === pid);
        const ok = slot === 0 ? has(0x29) && has(0x4b) : slot === 1 ? has(0x131) && !has(0x29) : has(0x173) && !has(0x29) && !has(0x131);
        if (!ok) problems.push(`${where}: camera item ${slot} of its triple has ${list.props.map((p) => p.id.toString(16)).join(" ")}`);
        continue;
      }
      entities++;
      levelEntities++;
      const type = propertyInt(item, list, PROP.type);
      const eid = propertyInt(item, list, PROP.id);
      if (type === undefined || eid === undefined) { problems.push(`${where}: no type or ID`); continue; }
      const gool = map[type];
      if (type >= GOOL_TYPES || gool === undefined || gool === NULL_EID) problems.push(`${where}: type ${type} has no GOOL map slot`);
      else if (nsf.entries.get(gool) && nsf.entries.get(gool)!.type !== 11) problems.push(`${where}: type ${type} slot is not GOOL`);
      if (seenIds.has(eid)) dupes.push(`${eid} (${seenIds.get(eid)}, ${zone})`);
      else seenIds.set(eid, zone);
    }
  }
  console.log(`${id}: ${levelEntities} entities, highest ID ${Math.max(0, ...seenIds.keys())}${dupes.length ? `, IDs in two zones: ${dupes.slice(0, 6).join(" ")}${dupes.length > 6 ? ` … ${dupes.length}` : ""}` : ""}`);
}

console.log(`${ids.length} levels, ${zones} zones, ${cameraItems} camera items, ${entities} entities; camera items per zone: ${[...camerasPerZone].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(" ")}`);
if (process.env.STATS) {
  for (const [pid, s] of [...stats].sort((a, b) => a[0] - b[0])) {
    console.log(`  ${pid.toString(16).padStart(3)}  type/size ${[...s.types].join(",").padEnd(18)} camera ${String(s.camera).padStart(5)} entity ${String(s.entity).padStart(5)}  rows ≤${s.maxRows} count ≤${s.maxCount}`);
  }
}
if (problems.length) {
  console.log(`${problems.length} problems:`);
  for (const p of problems.slice(0, 40)) console.log("  " + p);
  process.exit(1);
}
console.log("no problems");
