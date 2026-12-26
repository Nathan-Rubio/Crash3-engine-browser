// Crash 2's entity spawn queue (src/gool/spawnqueue.ts, fed by camera_set_path in src/gamecamera.ts) on every level:
//   node test/spawns.ts <extracted folder> [level hex ids...]
// Starts each level as the developer page does (the game camera on spawn record 0, Crash and the first entities from
// its path's spawn lists), then walks a stand-in through every entity of the level as test/camera.ts does, 300 units
// a frame, running the objects every frame with Crash held at the stand-in. After every frame:
// - every queue entry is done (request 0): camera_set_path always ends with a full run of the queue
// - no entity is in the queue twice
// - an entry whose entity is out (g_entityFlags & 1) has its object, alive, spawned from that entity (or since let
//   go of it), or none when no object carries the entity any more; Crash's own entity is left out
// - the queue stays within the room the port gives it (0x80 entries)
// Fails on script faults other than the known ones (test/known.ts). Prints the spawns and kills per level.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { pathPoint, propertyList, zoneItems } from "../src/entity.ts";
import { GameCamera, readZones, type CamZone } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";
import { knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/spawns.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
const files: string[] = [];
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else if (/^S0+[0-9A-F]+\.NSF$/i.test(e.name)) files.push(join(d, e.name));
  }
};
walk(dir);
files.sort();

let problems = 0, frames = 0, totalSpawned = 0, totalKilled = 0;
for (const f of files) {
  const hex = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(hex)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const zones = readZones(nsf);
  const spawn = spawns(nsd)[0];
  let levelProblems = 0;
  const bad = (what: string) => {
    problems++;
    if (levelProblems++ < 5) console.log(`PROBLEM ${hex}: ${what}`);
  };
  if (!spawn || !zones.has(spawn.zone)) {
    console.log(`${hex}: no camera start`);
    continue;
  }
  const cam = new GameCamera(zones, trig, levelId(nsd));
  if (!cam.start(spawn.zone, spawn.path)) {
    console.log(`${hex}: no camera start`);
    continue;
  }
  const player = new Player(nsf, nsd, exe, cam);
  const rt = player.runtime, ram = rt.ram, queue = player.spawnQueue;
  const crash = player.object;
  const fromList = crash !== 0 &&
    Array.from({ length: queue.length }, (_, i) => queue.entry(i)[1]).includes(crash);
  if (!crash) {
    console.log(`${hex}: no Crash (${queue.length} entities from the start lists)`);
    continue;
  }

  // the same route as test/camera.ts: every entity, zone by zone in the order the zones' neighbours reach them
  const order: CamZone[] = [];
  const seen = new Set<number>();
  const pending = [zones.get(spawn.zone)!];
  while (pending.length) {
    const z = pending.shift()!;
    if (seen.has(z.eid)) continue;
    seen.add(z.eid);
    order.push(z);
    for (const n of z.neighbours) if (zones.has(n) && !seen.has(n)) pending.push(zones.get(n)!);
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

  let maxQueue = 0, maxObjects = 0;
  const kinds = new Set<string>();
  const target = [...route[0]];
  let stop = false;
  for (let k = 1; k < route.length && !stop; k++) {
    const goal = route[k];
    for (let guard = 0; guard < 400 && !stop; guard++) {
      const d = goal.map((v, a) => v - target[a]);
      const len = Math.hypot(...d);
      if (len < 1) break;
      const step = Math.min(len, 300 * 256);
      for (let a = 0; a < 3; a++) target[a] += Math.trunc((d[a] / len) * step);
      try {
        cam.update(target);
        // Crash held at the stand-in, so the objects see the player where the camera follows
        if (ram.r32(crash + 4) === 3) {
          for (let a = 0; a < 3; a++) {
            ram.w32(crash + 0x60 + 4 * a, target[a]);
            ram.w32(crash + 0x84 + 4 * a, 0);
          }
        }
        player.frame(0, cam.zone?.eid ?? null, cam.steerYaw, cam, cam.gameMode);
      } catch (err) {
        bad(`frame ${frames}: ${(err as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
        stop = true;
        break;
      }
      frames++;
      const n = queue.length;
      maxQueue = Math.max(maxQueue, n);
      const ids = new Set<number>();
      for (let i = 0; i < n; i++) {
        const [key, obj, request] = queue.entry(i);
        const id = key & 0xffff00;
        if (request !== 0) bad(`frame ${frames}: entry ${i} (entity ${id >>> 8}) still has request ${request.toString(16)}`);
        if (ids.has(id)) bad(`frame ${frames}: entity ${id >>> 8} twice in the queue`);
        ids.add(id);
        // (Crash's own entity can come up again in a spawn list: gool_find_by_entity 80019FA0 only searches lists 3
        // and 4, and he is in list 6, so the game leaves that entry without its object)
        const player = ram.r32(G.player);
        if (player && ram.r32(player + 0xb8) === id) continue;
        if (ram.r32(G.entityFlags + (id >>> 6)) & 1) {
          // A script may let go of its entity (FflOC in level 27 and DraFC in 0C clear their +0xB8): the entry keeps the
          // object it had, or, when it is queued again, finds none (gool_find_by_entity) and stays without one.
          if (obj) {
            if (ram.r32(obj + 4) !== 3 || (ram.r32(obj + 0xb8) !== id && ram.r32(obj + 0xb8) !== 0)) {
              bad(`frame ${frames}: entity ${id >>> 8} is out but its entry's object ${(obj >>> 0).toString(16)} is not it`);
            } else kinds.add(entryName(rt.entryOf(obj)));
          } else if (rt.findByEntity(id)) bad(`frame ${frames}: entity ${id >>> 8} has an object the queue entry lost`);
        }
      }
      if (n > 0x7f) bad(`frame ${frames}: the queue is full`);
      maxObjects = Math.max(maxObjects, rt.objects().length);
      if (levelProblems > 20) stop = true;
    }
  }
  const faults = rt.faults.filter((x) => !knownFault(hex, x));
  if (faults.length) bad(`${faults.length} script faults, first: ${faults[0]}`);
  totalSpawned += queue.spawned;
  totalKilled += queue.killed;
  console.log(
    `${hex}: Crash ${fromList ? "from the start list" : "from his entity"}; ${queue.spawned} spawns, ${queue.killed} kills, ` +
      `queue up to ${maxQueue}, up to ${maxObjects} objects; ${kinds.size} kinds (${[...kinds].sort().join(" ")})`,
  );
}
console.log(`\n${frames} frames, ${totalSpawned} spawns, ${totalKilled} kills`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
