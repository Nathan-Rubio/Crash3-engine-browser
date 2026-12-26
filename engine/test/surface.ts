// The sea, its buoys and the flying levels' ground (src/surface.ts):
//   node test/surface.ts <extracted folder>
// In every level that has one: made for camera places all over the map and beyond its edges, every draw must have a
// texture page of the level and finite corners. The sea's heights must be the ones the objects float at
// (waves_height_at 800450D4, src/gool/waves.ts, which test/waves.ts compares with the game's code).
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { GoolRuntime } from "../src/gool/runtime.ts";
import { Surface, SURFACE_STRIDE } from "../src/surface.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
const GROUND = 0x10000000, SEA = 0x1000000, POS = 0x80148000 | 0;
let problems = 0;
const differ = (what: string) => {
  if (problems++ < 10) console.log(what);
};
for (const [id, flag] of [["05", GROUND], ["13", GROUND], ["17", GROUND], ["1F", GROUND], ["0D", SEA], ["19", SEA], ["21", SEA], ["27", SEA], ["0E", SEA], ["1C", SEA]] as const) {
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`)));
  const rt = new GoolRuntime(nsf, new Uint8Array(readFileSync(`${dir}/${base}.NSD`)), exe);
  const surface = Surface.of(nsf, parseInt(id, 16));
  if (!surface) {
    differ(`${id}: nothing found`);
    continue;
  }
  if (surface.draws(0, 0, [0, 0, 0], [1, 0, 0], [0, 1, 0], 288).length) differ(`${id}: drawn without the zone's flag`);
  const kinds = new Map<string, number>();
  let heights = 0;
  for (let n = 0; n < 144; n++) {
    const eye = [-40000 + (n % 12) * 31013, 2500, -40000 + Math.floor(n / 12) * 31013];
    const timer = n * 37;
    rt.waves.step(timer);
    const draws = surface.draws(flag, timer, eye, [1, 0, 0], [0, 1, 0], 288);
    draws.forEach((d, index) => {
      const v = new DataView(d.data);
      kinds.set(String(d.pass), (kinds.get(String(d.pass)) ?? 0) + d.data.byteLength / SURFACE_STRIDE / 3);
      if (!nsf.textures.has(d.tpag)) differ(`${id}: no texture page`);
      for (let o = 0; o < d.data.byteLength; o += SURFACE_STRIDE) {
        const [x, y, z] = [0, 4, 8].map((a) => v.getFloat32(o + a, true));
        if (![x, y, z].every(Number.isFinite)) differ(`${id}: a corner at ${x} ${y} ${z}`);
        // the sea itself, not the buoys
        if (flag !== SEA || index || id === "0E" || id === "1C" || o % (SURFACE_STRIDE * 7)) continue;
        rt.ram.w32(POS, (x - 1024) * 256); // the game draws the sea a column to the right of its heights
        rt.ram.w32(POS + 8, z * 256);
        const floats = rt.waves.heightAt(0, POS, (q) => rt.sqrt(q)) / 256;
        heights++;
        if (Math.abs(floats - y) > 8) differ(`${id} at ${x} ${z}, tick ${timer}: drawn ${y}, floats at ${floats}`);
      }
    });
  }
  console.log(`${id}: ${[...kinds].map(([k, n]) => `${n} triangles ${k}`).join(", ")}${heights ? `; ${heights} heights` : ""}`);
}
console.log(problems ? `${problems} PROBLEMS` : "ok");
process.exit(problems ? 1 : 0);
