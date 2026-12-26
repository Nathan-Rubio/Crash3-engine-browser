// Snow Go (0E), two things its scripts draw:
//   node test/snowgo.ts <extracted folder>
// 1. The ice walls of the side-view part (zone word +0x29C & 0x800, copied to g[30] by FUN_80020998, and zone flag
//    0x1000): PartC state 36 draws a copy of Crash, and of each enemy, mirrored at the plane z = property 0x297's
//    first value (g[93]): z' = 2 · plane − z, scale x negated, the same animation frame.
// 2. The crate hologram with the box count at the level's end: emitter kind 2 (8003FB84), every polygon additive, and
//    a flash toward black that grows as Crash comes near, so that it fades away around the numbers.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";
import { ADDITIVE_KIND, objectMesh } from "../src/objmesh.ts";

const dir = process.argv[2];
if (!dir) {
  console.log("usage: node test/snowgo.ts <extracted folder>");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const nsf = loadNsf(new Uint8Array(readFileSync(join(dir, "S0/S000000E.NSF"))));
const nsd = new Uint8Array(readFileSync(join(dir, "S0/S000000E.NSD")));
const zones = readZones(nsf);
const cam = new GameCamera(zones, new Trig(exe), levelId(nsd));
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
const put = (x: number, y: number, z: number) => [x, y, z].forEach((v, i) => ram.w32(crash + 0x60 + 4 * i, v * 256));
const go = (name: string, dx: number, dy: number, dz: number) => {
  const zone = [...zones.values()].find((z) => z.name === name)!;
  cam.place(zone.eid, 0, 0, 0);
  put(zone.origin[0] + dx, zone.origin[1] + dy, zone.origin[2] + dz);
};
let problems = 0;
const bad = (what: string) => (problems++, console.log(`PROBLEM: ${what}`));

for (let i = 0; i < 160; i++) frame(0);
go("1c_eZ", 2400, 2000, 1300);
for (let i = 0; i < 60; i++) frame(0);
let copies = 0, others = 0;
for (let i = 0; i < 18; i++) {
  frame(PAD.right);
  const plane = ram.r32(0x8006906c | 0) >> 8;
  const draws = player.draws().filter((d) => !d.quads);
  for (const d of draws.filter((d) => d.matrix[14] < plane)) {
    const of = draws.find((o) => o.key === d.key && o.matrix[12] === d.matrix[12] && Math.abs(2 * plane - o.matrix[14] - d.matrix[14]) <= 1);
    if (!of) bad(`frame ${i}: ${d.key} behind the mirror without an original`);
    else if (of.mirrored === d.mirrored) bad(`frame ${i}: ${d.key}'s copy is not turned over`);
    else if (of.obj === crash) copies++;
    else others++;
  }
}
if (!copies) bad("Crash has no reflection in the ice wall");
if (!others) bad("the enemies have no reflection in the ice wall");

go("C1_eZ", 2300, 2500, 2400);
for (let i = 0; i < 10; i++) frame(0);
const seen: number[] = [];
for (let i = 0; i < 40; i++) {
  put(55242, 9900, 59000 - i * 80);
  frame(0);
  const box = player.draws().find((d) => d.kind === ADDITIVE_KIND);
  if (!box) continue;
  if (box.flash[0] || box.flash[1] || box.flash[2]) bad(`the hologram fades to ${box.flash}`);
  const mesh = objectMesh(box, new Map());
  if (mesh.groups.some(([, n], g) => (g === 1) !== n > 0)) bad(`the hologram's polygons are not all additive: ${mesh.groups.join(" / ")}`);
  seen.push(box.flash[3]);
}
for (let i = 0; i < 30; i++) frame(PAD.up | (i > 4 && i < 12 ? PAD.cross : 0));
const last = player.draws().find((d) => d.kind === ADDITIVE_KIND);
if (!seen.length || !last) bad("no box hologram at the level's end");
else if (!(last.flash[3] > seen[0])) bad(`the hologram does not fade: ${seen[0]} far, ${last.flash[3]} near`);
for (const f of player.runtime.faults) bad(`script fault: ${f}`);
console.log(`Crash mirrored in ${copies} frames, enemies ${others} times; the hologram faded ${(seen[0] ?? 0).toFixed(2)} far, ${(last?.flash[3] ?? 0).toFixed(2)} near`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
