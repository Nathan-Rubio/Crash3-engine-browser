// The motorbike races driven to their ends by an autopilot that only presses the pad's buttons:
//   node test/race.ts <extracted folder> [level ...]
// It presses X between the second light and the green one (the start boost), follows the road (the zones' camera
// paths) with the D-pad and steers for the arrow pads. Each level is driven twice: as it comes, and with the place
// counter set to first. First must end in WilkC's state 55 and the warp room, any other place in state 54; without a
// script fault or a call that is not ported. How the autopilot places is printed, not tested: a small change of the
// engine is enough to change it.
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf, entryName } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { propertyFind } from "../src/entity.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";

const [dir = "../extracted", ...only] = process.argv.slice(2);
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
const LEFT = 0x8000, RIGHT = 0x2000, CROSS = 0x40;
type Point = [number, number];
type Road = { points: Point[]; next?: Road };
/** level; how far ahead it aims, and by how much more for each unit of speed; pads: how far and how wide it sees them;
 * the angle it leaves alone, and the one at which it lets go of X */
const LEVELS: [string, number, number, number, number, number, number][] = [
  ["14", 3610, 4.9, 4792, 309, 13, 626],
  ["15", 4219, 3.9, 10290, 375, 51, 598],
  ["20", 5064, 3.3, 10594, 378, 20, 366],
  ["25", 5685, 0.3, 12347, 118, 21, 290],
];
const far = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
let problems = 0;
for (const [id, look, gain, padFar, padWide, still, lift] of LEVELS) {
  if (only.length && !only.includes(id)) continue;
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${base}.NSD`));
  const trig = new Trig(exe), start = spawns(nsd)[0];
  // the road: every zone's first camera path, each followed by the one that starts where it ends
  const roads: Road[] = [];
  for (const zone of readZones(nsf).values()) {
    const path = zone.paths[0], points: Point[] = [];
    for (let i = 0; path && i < path.points; i++) {
      const v = propertyFind(path.items[0].bytes, path.items[0].list, 0x4b, 0, i, 2, 0)?.values;
      if (v) points.push([v[0] + zone.origin[0], v[2] + zone.origin[2]]);
    }
    if (points.length > 1) roads.push({ points });
  }
  for (const road of roads) {
    let near = 3000;
    for (const other of roads) {
      const d = far(road.points.at(-1)!, other.points[0]);
      if (other !== road && d < near) (near = d), (road.next = other);
    }
  }
  for (const first of [false, true]) {
    const camera = new GameCamera(readZones(nsf), trig, levelId(nsd));
    camera.start(start.zone, start.path);
    const player = new Player(nsf, nsd, exe, camera);
    const rt = player.runtime, ram = rt.ram;
    let pad = 0, frame = 0, end = 0, place = 0, crashes = 0, last = 0, light = 0;
    for (; frame < 9000 && ram.r32(G.nextLevelId) === -1; frame++) {
      const follows = player.cameraFollows;
      if (follows) camera.update(player.cameraTarget());
      player.frame(pad, camera.zone?.eid ?? null, camera.steerYaw, camera, follows ? camera.gameMode : null);
      pad = 0;
      const me = ram.r32(G.player);
      if (!me) continue;
      const state = ram.r32(me + 0x1c), here: Point = [ram.r32(me + 0x60) / 256, ram.r32(me + 0x68) / 256];
      if (state !== last && (state === 52 || state === 53)) crashes++;
      last = state;
      const pads: Point[] = [];
      for (const o of rt.objects()) {
        const name = entryName(rt.entryOf(o)), its = ram.r32(o + 0x1c);
        if (name === "HRdOC" && its === 1 && !end) { // the race's own object: v64 is the place
          if (first) ram.w32(o + 0x140, 1);
          place = ram.r32(o + 0x140);
        }
        if (name === "RBrOC" && its === 3) light = Math.max(light, ram.r32(o + 0xec) >> 8);
        if (name === "BikOC" && its === 21) pads.push([ram.r32(o + 0x60) / 256, ram.r32(o + 0x68) / 256]);
      }
      if (state === 54 || state === 55) end = state;
      if (end) continue;
      if (state === 44) {
        if (light >= 2) pad = CROSS;
        continue;
      }
      let road: Road | undefined = roads[0], i = 0, near = Infinity;
      for (const r of roads) {
        for (let k = 0; k < r.points.length; k++) {
          const d = far(here, r.points[k]);
          if (d < near) (near = d), (road = r), (i = k);
        }
      }
      const speed = ram.r32(me + 0x104) / 4096;
      let target = road.points[i];
      for (let left = look + gain * speed; left > 0 && road; ) {
        const from: Point = target;
        if (++i >= road.points.length) (road = road.next), (i = 0);
        if (road) (target = road.points[i]), (left -= far(from, target));
      }
      const turn = (p: Point) => {
        const yaw = (Math.atan2(p[0] - here[0], p[1] - here[1]) * 2048) / Math.PI;
        return ((((yaw - ram.r32(me + 0x70) + 6144) % 4096) + 4096) % 4096) - 2048;
      };
      let seen = padFar;
      for (const p of pads) {
        const d = far(here, p);
        if (state !== 51 && d > 300 && d < seen && Math.abs(turn(p)) < padWide) (seen = d), (target = p);
      }
      const off = turn(target);
      if (Math.abs(off) <= lift || speed <= 500) pad |= CROSS;
      if (Math.abs(off) > still) pad |= off > 0 ? LEFT : RIGHT;
    }
    const next = ram.r32(G.nextLevelId);
    const bad = end !== (place === 1 ? 55 : 54) || next === -1 || (first && next !== 2) || rt.faults.length || rt.missing.size;
    if (bad) problems++;
    console.log(`${id}${first ? " given first place" : ""}: place ${place}, ${end === 55 ? "won" : end ? "lost" : "never finished"}, next level ${next === -1 ? "never asked for" : next.toString(16)} after ${frame} frames, ${crashes} crashes, ${rt.faults.length} faults, not ported: ${[...rt.missing.keys()].join(" ") || "nothing"}`);
  }
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
