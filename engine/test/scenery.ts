// Checks Crash 2's world geometry reader (src/scenery.ts) on every WGEO entry of every level:
//   node test/scenery.ts <extracted folder> [level hex ids...]
// Fails the run on:
//   - a header that is not 0x4C bytes, or an item whose size is not its count (header +0x10..+0x24) times its record
//     size (vertices 6, triangles 6, quads 8, texture records 12, colours 4, animations 4)
//   - a vertex colour index past the colour count
//   - a texture word that leads past the texture records or animation words for any animation frame and any
//     distance shift of the table at 8005C724 (reachableRecords)
//   - a texture record whose page slot (bits 10-12 of its page halfword) is past the page count, whose page is not in
//     the level, or which already has the bits FUN_80018474 fills in at load time set (page bits 2-4 and 9, CLUT bits
//     4-5 and 13-14, bit 7 of each v), or whose colour mode is 3
//   - an odd polygon (a vertex past the vertex count, or a texture word out of range) that is not the last triangle or
//     the last quad of its world. Those last ones may be odd (67 in the 696 worlds): they are counted and
//     not drawn (end markers or padding, presumably never named by the draw lists; not checked against them yet)
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { decodeScenery, HEADER_SIZE, oddPolygon, reachableRecords } from "../src/scenery.ts";
import { entryName, loadNsf } from "../src/nsf.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/scenery.ts <extracted folder> [level hex ids...]");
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

const problems: string[] = [];
const skipped: string[] = [];
const totals = { worlds: 0, skies: 0, vertices: 0, triangles: 0, quads: 0, untextured: 0, textured: 0, animated: 0, records: 0 };
const flagsSeen = new Map<number, number>();
const modes = [0, 0, 0, 0];
const blends = [0, 0, 0, 0];
for (const id of ids) {
  const name = [...files.keys()].find((n) => new RegExp(`^S0*${id.replace(/^0/, "")}\\.NSF$`).test(n))!;
  const nsf = loadNsf(new Uint8Array(readFileSync(files.get(name)!)));
  let worlds = 0, polys = 0;
  for (const e of nsf.entries.values()) {
    if (e.type !== 3) continue;
    const where = `${id} ${entryName(e.eid)}`;
    const bad = (m: string) => problems.push(`${where}: ${m}`);
    const it = e.items;
    if (it.length !== 7) {
      bad(`${it.length} items`);
      continue;
    }
    if (it[0].length !== HEADER_SIZE) bad(`header is ${it[0].length} bytes`);
    const h = new DataView(it[0].buffer, it[0].byteOffset, it[0].length);
    const counts = [0x10, 0x14, 0x18, 0x1c, 0x20, 0x24].map((o) => h.getUint32(o, true));
    [6, 6, 8, 12, 4, 4].forEach((size, k) => {
      if (it[k + 1].length !== ((counts[k] * size + 3) & ~3)) bad(`item ${k + 1} is ${it[k + 1].length} bytes for ${counts[k]} x ${size}`);
    });
    const flags = h.getUint32(0xc, true);
    flagsSeen.set(flags, (flagsSeen.get(flags) ?? 0) + 1);
    const s = decodeScenery(it);
    const vertCount = s.positions.length / 3;
    const colorCount = s.colors.length / 4;
    s.colorIndex.forEach((c, i) => {
      if (c >= colorCount) bad(`vertex ${i} colour ${c} of ${colorCount}`);
    });
    if (s.texturePages.length > 8) bad(`${s.texturePages.length} texture pages`);
    for (const page of s.texturePages) if (!nsf.textures.has(page)) bad(`texture page ${entryName(page)} not in the level`);
    for (let r = 0; r < s.textures.length / 6; r++) {
      const [uvA, clut, uvB, page, uvC, uvD] = s.textures.subarray(6 * r, 6 * r + 6);
      if (((page >> 10) & 7) >= s.texturePages.length) bad(`texture record ${r}: page slot ${(page >> 10) & 7} of ${s.texturePages.length}`);
      if (page & 0xe21c || clut & 0x6030 || (uvA | uvB | uvC | uvD) & 0x8000) bad(`texture record ${r}: load-time bits already set (${page.toString(16)} ${clut.toString(16)})`);
      if (((page >> 7) & 3) === 3) bad(`texture record ${r}: colour mode 3`);
      modes[(page >> 7) & 3]++;
      blends[(page >> 5) & 3]++;
    }
    s.polys.forEach((p, i) => {
      const last = i === counts[1] - 1 || i === s.polys.length - 1;
      if (oddPolygon(s, p)) {
        if (last) skipped.push(`${where} polygon ${i} of ${s.polys.length}: ${p.verts.join(",")} texture ${p.texture.toString(16)}`);
        else bad(`polygon ${i}: odd (${p.verts.join(",")} texture ${p.texture.toString(16)})`);
        return;
      }
      const t = p.texture;
      if (t === 0) totals.untextured++;
      else if (t & 0x800) totals.animated++;
      else totals.textured++;
      if (t === 0) return;
      if (reachableRecords(s, t).includes(-2)) bad(`polygon ${i}: texture word ${t.toString(16)} out of range`);
    });
    worlds++;
    polys += s.polys.length;
    totals.worlds++;
    if (s.sky) totals.skies++;
    totals.vertices += vertCount;
    totals.triangles += counts[1];
    totals.quads += counts[2];
    totals.records += counts[3];
  }
  console.log(`${id}: ${worlds} worlds, ${polys} polygons`);
}
console.log(
  `\n${ids.length} levels: ${totals.worlds} worlds (${totals.skies} skies), ${totals.vertices} vertices, ${totals.triangles} triangles, ` +
    `${totals.quads} quads, ${totals.records} texture records; polygons untextured ${totals.untextured}, textured ${totals.textured}, ` +
    `animated ${totals.animated}`,
);
console.log(`header +0xC values: ${[...flagsSeen].map(([f, n]) => `${f}:${n}`).join(" ")}`);
console.log(`texture records by colour mode (4-bit, 8-bit, 15-bit): ${modes.slice(0, 3).join(" ")}; by blend bits 0-3: ${blends.join(" ")}`);
console.log(`odd last triangles / quads (not drawn): ${skipped.length} (SKIPPED=1 lists them)`);
if (process.env.SKIPPED) for (const x of skipped) console.log("  " + x);
for (const p of problems.slice(0, 40)) console.log("PROBLEM " + p);
console.log(problems.length ? `${problems.length} problems` : "no problems");
process.exit(problems.length ? 1 : 0);
