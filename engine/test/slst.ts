// Checks Crash 2's world draw lists (src/slst.ts) on every camera path of every level:
//   node test/slst.ts <extracted folder>
// For each path of a zone with worlds: its SLST entry (property 0x103) is in the level with points + 1 items; walking
// the changes from the first point ends on the whole list stored for the last one, removing the ids they name; every
// id names a world of the zone and a triangle or quad of it that can be drawn (scenery.ts oddPolygon); no polygon is
// listed twice, but for polygon 0 of world 0, which some lists repeat
// as filler (counted). And what the engine adds in a list's gaps (`under`): nothing the list has, polygons that can be
// drawn, and the other half of every quad listed by one half.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { readZones } from "../src/gamecamera.ts";
import { decodeScenery, oddPolygon, type Scenery } from "../src/scenery.ts";
import { applyChanges, DrawLists, wholeList } from "../src/slst.ts";
import { coveredIds, twinPolygons } from "../src/twins.ts";
import { propertyInt } from "../src/entity.ts";

const dir = process.argv[2];
if (!dir) {
  console.log("usage: node test/slst.ts <extracted folder>");
  process.exit(2);
}
const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /S0*[0-9A-F]+\.NSF$/i.test(f)).sort((a, b) => a.slice(-6).localeCompare(b.slice(-6)));
let zeros = 0, added = 0, both = 0;
let problems = 0, paths = 0, points = 0, ids = 0, share = 0;
const kinds = [0, 0, 0, 0];
const bad = (what: string) => {
  if (++problems <= 25) console.log(`PROBLEM ${what}`);
};
for (const f of files) {
  const nsf = loadNsf(new Uint8Array(readFileSync(join(dir, f))));
  const id = f.slice(-6, -4);
  const worlds = new Map<number, { s: Scenery; tris: number; odd: boolean[]; twins: Map<number, number[]> }>();
  for (const e of nsf.entries.values()) {
    if (e.type !== 3) continue;
    const s = decodeScenery(e.items);
    worlds.set(e.eid, { s, tris: s.polys.filter((p) => p.verts.length === 3).length, odd: s.polys.map((p) => oddPolygon(s, p)), twins: s.sky ? new Map() : twinPolygons(s) });
  }
  for (const zone of readZones(nsf).values()) {
    if (!zone.worlds.length) continue;
    const zw = zone.worlds.map((w) => worlds.get(w));
    const total = zw.reduce((n, w) => n + (w?.s.polys.length ?? 0), 0);
    for (const path of zone.paths) {
      const where = `${id} ${zone.name} path ${path.index}`;
      const eid = (propertyInt(path.items[0].bytes, path.items[0].list, 0x103) ?? 0) >>> 0;
      const entry = nsf.entries.get(eid);
      if (!entry || entry.type !== 4) {
        bad(`${where}: SLST ${entryName(eid)} not in the level`);
        continue;
      }
      paths++;
      if (entry.items.length !== path.points + 1) bad(`${where}: ${entry.items.length} items for ${path.points} points`);
      let list = wholeList(entry.items[0]);
      const said: string[] = [];
      for (let i = 0; i < path.points; i++) {
        if (i) list = entry.items[i][2] & 1 ? applyChanges(list, entry.items[i], said) : wholeList(entry.items[i]);
        points++;
        ids += list.length;
        share += list.length / total;
        const seen = new Set<number>();
        for (const v of list) {
          const w = zw[v >> 13], kind = (v >> 11) & 3;
          kinds[kind]++;
          const poly = (v & 0x7ff) + (kind ? w?.tris ?? 0 : 0);
          if (!w || poly >= w.s.polys.length || (!kind && poly >= w.tris)) said.push(`point ${i}: ${v.toString(16)} names no polygon`);
          else if (w.odd[poly]) said.push(`point ${i}: ${v.toString(16)} names an odd polygon`);
          const key = (v & 0xe7ff) | (kind ? 0x800 : 0);
          if (seen.has(key)) {
            if (v & 0xe7ff) said.push(`point ${i}: ${v.toString(16)} is listed twice`);
            else zeros++;
          }
          seen.add(key);
        }
      }
      const lists = new DrawLists(nsf);
      const parts = (v: number) => (v >> 11) & 3 || 1, polygon = (v: number) => (v & 0xe7ff) | (v & 0x1800 ? 0x10000 : 0);
      for (let i = 0; i < path.points; i++) {
        const drawn = new Map<number, number>();
        for (const v of lists.at(eid, i)!) drawn.set(polygon(v), (drawn.get(polygon(v)) ?? 0) | parts(v));
        const under = lists.under(eid, i);
        // the halves are what is left of quads listed in part, and nothing else
        const halves = lists.under(eid, i, true);
        if (halves.some((v) => !under.includes(v) || !drawn.has(polygon(v)))) said.push(`point ${i}: a half beside nothing listed`);
        // what is covered has another listed polygon in its place
        zw.forEach((w, k) => {
          const covered = w ? coveredIds(lists.at(eid, i)!, k, w.tris, w.twins) : [];
          both += covered.length;
          for (const v of covered) {
            const poly = (v & 0x7ff) + (v & 0x1800 ? w!.tris : 0);
            const top = w!.twins.get(poly)!.some((t) => drawn.has((k << 13) | (t < w!.tris ? t : (t - w!.tris) | 0x10000)));
            if (!top) said.push(`point ${i}: ${v.toString(16)} is covered by nothing`);
          }
        });
        added += under.length;
        for (const v of under) {
          const w = zw[v >> 13], poly = (v & 0x7ff) + (v & 0x1800 ? w?.tris ?? 0 : 0);
          if (!w || poly >= w.s.polys.length || w.odd[poly]) said.push(`point ${i}: ${v.toString(16)} under the list cannot be drawn`);
          if ((drawn.get(polygon(v)) ?? 0) & parts(v)) said.push(`point ${i}: ${v.toString(16)} is under the list and in it`);
          drawn.set(polygon(v), (drawn.get(polygon(v)) ?? 0) | parts(v));
        }
        for (const [p, have] of drawn) if (p & 0x10000 && have !== 3) said.push(`point ${i}: half of ${p.toString(16)} is missing`);
      }
      const end = wholeList(entry.items[entry.items.length - 1]);
      if (end.length !== list.length || end.some((v, i) => v !== list[i] && ((v | list[i]) & 0xe7ff)))
        said.push(`the walk does not end on the last list (${list.length} / ${end.length}): ${[...end].map((v, i) => [i, v, list[i]]).filter(([, v, w]) => v !== w).slice(0, 4).map((x) => x.map((n) => n?.toString(16)).join(" ")).join(", ")}`);
      // filler: id 0 may have had its kind changed by the time it is removed
      for (let i = said.length; i--; ) if (/^removes 0 where (800|1000|1800) is$/.test(said[i])) said.splice(i, 1);
      if (said.length) bad(`${where}: ${said[0]}${said.length > 1 ? ` (and ${said.length - 1} more)` : ""}`);
    }
  }
}
console.log(`${paths} paths, ${points} points, ${Math.round(ids / points)} ids a list, ${Math.round((100 * share) / points)}% of the zone's polygons on average`);
console.log(`triangles ${kinds[0]}, quad halves ${kinds[1]} and ${kinds[2]}, whole quads ${kinds[3]}; id 0 repeated ${zeros} times`);
console.log(`${Math.round(added / points)} polygons added in the gaps a point; ${both} times a listed polygon is under another in the same place`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
