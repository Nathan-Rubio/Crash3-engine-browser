// The objects' side of the zone settings (src/gamecamera.ts objectSettings, Crash 3 80021E94) on every camera path: the
// default render modes and draw kinds the zone's flags ask for, and the water's height and colours where it has any.
// (Crash 2's fade of objects by depth, which this test was for, went with its world renderer 0x20.)
//   node test/fade.ts <extracted folder>
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
const trig = new Trig(exe);
let problems = 0;
const fail = (s: string) => {
  problems++;
  console.log(`  PROBLEM ${s}`);
};

for (const f of files.filter((x) => /\.NSF$/i.test(x)).sort()) {
  const level = f.slice(-6, -4);
  const zones = readZones(loadNsf(new Uint8Array(readFileSync(`${dir}/${f}`))));
  const cam = new GameCamera(zones, trig, levelId(new Uint8Array(readFileSync(`${dir}/${f.replace(/NSF$/i, "NSD")}`))));
  const seen = new Map<string, number>();
  for (const [eid, zone] of zones) for (let p = 0; p < zone.paths.length; p++) {
    if (!cam.start(eid, p, 0)) continue;
    const { flags, renderer, lodStep } = cam.renderSettings();
    const set = new Map(cam.objectSettings(() => 0));
    const get = (at: number) => set.get(at | 0);
    const water = get(0x800676e8) !== undefined;
    const mode = flags & 0x8800004 ? 8 : flags & 1 && water ? 10 : 6;
    if (get(0x80067a1c) !== mode || get(0x80067a2c) !== (flags & 0x8800004 ? 5 : 4)) fail(`${level}: modes under flags ${flags.toString(16)}`);
    if (get(0x80067a34) !== 3 || get(0x80067a30) !== 4) fail(`${level}: draw kinds under flags ${flags.toString(16)}`);
    if (!water && get(0x800690d0) !== (0x80000000 | 0)) fail(`${level}: a water height without property 0x186`);
    if (lodStep > 12) fail(`${level}: distance step ${lodStep}`);
    const key = `renderer ${renderer.toString(16)}, objects ${mode}${water ? ", water" : ""}, distance step ${lodStep}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  console.log(`${level}: ${[...seen].map(([k, n]) => `${k}: ${n} paths`).join("; ") || "no paths"}`);
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
