// Runs Crash 2's game camera (src/gamecamera.ts) on every level:
//   node test/camera.ts <extracted folder> [level hex ids...]
// Starts it as zdat_level_start does (spawn record 0: its zone and camera path), then walks a stand-in for the player
// through every entity of the level, zone by zone in the order the camera paths' links reach the zones, 300 units a
// frame. Fails the run on a thrown error, a position, rotation or progress that is not a finite number, a camera
// without a path, or a progress outside its path. Prints how many zones and paths the camera passed through, and
// counts the frames by camera mode and by follow mode (6, 7, 9: started by the paths' gates). Follow mode 7 waits for
// a script's message 0x400; after 30 frames the test sends it, as the script would.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadNsf } from "../src/nsf.ts";
import { spawns } from "../src/nsd.ts";
import { pathPoint, propertyList, zoneItems } from "../src/entity.ts";
import { GameCamera, readZones, type CamZone } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/camera.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const trig = new Trig(new Uint8Array(readFileSync(join(dir, "SCUS_942.44"))));
const files: string[] = [];
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else if (/^S0+[0-9A-F]+\.NSF$/i.test(e.name)) files.push(join(d, e.name));
  }
};
walk(dir);
files.sort();

let problems = 0, levels = 0, frames = 0, modes = new Map<number, number>(), follows = new Map<number, number>();
for (const f of files) {
  const id = parseInt(/S0*([0-9A-F]+)\.NSF$/i.exec(f)![1], 16);
  const hex = id.toString(16).toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(hex)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const zones = readZones(nsf);
  const spawn = spawns(nsd)[0];
  const bad = (what: string) => {
    problems++;
    if (problems < 40) console.log(`PROBLEM ${hex}: ${what}`);
  };
  levels++;
  if (!spawn || !zones.has(spawn.zone)) {
    if (zones.size) bad("no spawn zone");
    continue;
  }
  const cam = new GameCamera(zones, trig, id);
  if (!cam.start(spawn.zone, spawn.path)) {
    bad(`spawn path ${spawn.path} missing in its zone`);
    continue;
  }
  // zones in the order the camera links reach them from the spawn zone
  const order: CamZone[] = [];
  const seen = new Set<number>();
  const queue = [zones.get(spawn.zone)!];
  while (queue.length) {
    const z = queue.shift()!;
    if (seen.has(z.eid)) continue;
    seen.add(z.eid);
    order.push(z);
    for (const n of z.neighbours) if (zones.has(n) && !seen.has(n)) queue.push(zones.get(n)!);
  }
  const route: number[][] = [[spawn.x, spawn.y, spawn.z]];
  for (const z of order) {
    const e = nsf.entries.get(z.eid)!;
    const items = zoneItems(e.items[0]);
    for (let i = 0; i < items.entities; i++) {
      const it = e.items[items.headerItems + items.cameraItems + i];
      const at = pathPoint(it, propertyList(it), z.origin);
      if (at) route.push(at);
    }
  }
  const visitedZones = new Set<number>(), visitedPaths = new Set<string>();
  const target = [...route[0]];
  let failed = false, waiting = 0;
  for (let k = 1; k < route.length && !failed; k++) {
    const goal = route[k];
    for (let guard = 0; guard < 400; guard++) {
      const d = goal.map((v, a) => v - target[a]);
      const len = Math.hypot(...d);
      if (len < 1) break;
      const step = Math.min(len, 300 * 256);
      for (let a = 0; a < 3; a++) target[a] += Math.trunc((d[a] / len) * step);
      try {
        if (cam.followMode === 0x40 && (waiting = waiting + 1) > 30) {
          cam.post(0x400, [0]);
          waiting = 0;
        }
        cam.update(target);
      } catch (err) {
        bad(`frame ${frames}: ${(err as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
        failed = true;
        break;
      }
      frames++;
      const values = [...cam.position, ...cam.rotation, cam.progress, cam.projection];
      if (values.some((v) => !Number.isFinite(v))) {
        bad(`frame ${frames}: not a number (${values.join(",")})`);
        failed = true;
        break;
      }
      if (!cam.path || !cam.zone) {
        bad(`frame ${frames}: no path`);
        failed = true;
        break;
      }
      if (cam.progress < 0 || cam.progress > (cam.path.points - 1) * 256) {
        bad(`frame ${frames}: progress ${cam.progress} outside ${cam.path.points} points`);
        failed = true;
        break;
      }
      visitedZones.add(cam.zone.eid);
      visitedPaths.add(`${cam.zone.eid}:${cam.path.index}`);
      modes.set(cam.mode, (modes.get(cam.mode) ?? 0) + 1);
      if (cam.followMode !== 0x10) follows.set(cam.followMode, (follows.get(cam.followMode) ?? 0) + 1);
    }
  }
  console.log(`${hex}: ${zones.size} zones, camera went through ${visitedZones.size} zones and ${visitedPaths.size} paths`);
}
const list = (m: Map<number, number>) => [...m].sort((a, b) => a[0] - b[0]).map(([k, n]) => `${k}:${n}`).join(" ");
console.log(`${levels} levels, ${frames} frames; frames by camera mode: ${list(modes)}; in a follow mode: ${list(follows) || "none"}`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
