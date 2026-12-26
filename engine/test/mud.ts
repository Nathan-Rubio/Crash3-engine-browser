// The mud of Turtle Woods (1E): drawing Crash cut by the water level sets status bit 0x800000 (water.ts, 8004378C),
// PartC's state 25 answers with event 0x12, and WilaC's wading states 7-10 hold him to a top speed of 300000:
//   node test/mud.ts <extracted folder>
// Runs from the level's start into the first mud, holding up and jumping, and checks that he wades, is slow, and gets
// out again at his usual speed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";
import { IN_WATER } from "../src/gool/water.ts";

const dir = process.argv[2];
if (!dir) {
  console.log("usage: node test/mud.ts <extracted folder>");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const nsf = loadNsf(new Uint8Array(readFileSync(join(dir, "S1/S000001E.NSF"))));
const nsd = new Uint8Array(readFileSync(join(dir, "S1/S000001E.NSD")));
const cam = new GameCamera(readZones(nsf), new Trig(exe), levelId(nsd));
const spawn = spawns(nsd)[0];
cam.start(spawn.zone, spawn.path);
const player = new Player(nsf, nsd, exe, cam);
const ram = player.runtime.ram, crash = player.object;
const frame = (held: number) => {
  player.pauseCheck();
  const runs = player.cameraFollows;
  if (runs) cam.update(player.cameraTarget(), held);
  player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
};
for (let i = 0; i < 150; i++) frame(0);
let waded = 0, fastest = 0, out = -1, dry = 0;
const slots = new Set<string>();
for (let i = 0; i < 400; i++) {
  frame(PAD.up | (i % 40 < 6 ? PAD.cross : 0));
  const state = ram.r32(crash + 0x1c), speed = ram.r32(crash + 0x104), wet = (ram.r32(crash + 0xa8) & IN_WATER) !== 0;
  if (state === 9 && wet) {
    waded++;
    // his ordering-table offsets above and under the mud: obj+0x118 (24) + the zone's 80062AD0 (50) / AD4 (-1000)
    for (const d of player.draws()) if (d.obj === crash && d.water) slots.add(`${d.order} ${d.under}`);
    fastest = Math.max(fastest, speed);
  }
  if (waded && !wet && state === 4 && speed === 700000 && out < 0) out = i;
  if (!waded && state === 4 && !wet) dry++;
}
let problems = 0;
const bad = (what: string) => (problems++, console.log(`PROBLEM: ${what}`));
if (!dry) bad("Crash never ran on dry ground first");
if (!waded) bad("Crash does not wade in the mud");
if (fastest > 300000) bad(`wading at speed ${fastest}`);
if ([...slots].join() !== "74 -976") bad(`Crash's slot offsets in the mud: ${[...slots].join(", ") || "none"}`);
if (out < 0) bad("Crash does not run again after the mud");
for (const f of player.runtime.faults) bad(`script fault: ${f}`);
console.log(`waded ${waded} frames at up to ${fastest}, running again at frame ${out}`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
