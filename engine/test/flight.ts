// The flying levels played to their ends by an autopilot that only presses the pad's buttons:
//   node test/flight.ts <extracted folder> [level ...]
// 13 (seven blimps), 17 (five bombers), 1F (the race through the rings) and 05 (N. Gin's two ships): it steers at the
// next target with the D-pad, fires with Circle, and presses Triangle at the message after the boss. Each level must
// ask for the next one, without a script fault or a call that is not ported. The autopilot does not dodge, so its
// health (v41 of the player) is refilled in 05 and 17: how hard the levels are is not tested.
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf, entryName } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";

const [dir = "../extracted", ...only] = process.argv.slice(2);
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
const LEFT = 0x8000, DOWN = 0x4000, RIGHT = 0x2000, UP = 0x1000, CIRCLE = 0x20, TRIANGLE = 0x10;
// level, the targets' script and its states, how far it fires, whether the health is refilled, the level after it
const LEVELS: [string, string, number[], number, boolean, number][] = [
  ["13", "ZeppC", [1], 7000, false, 2],
  ["17", "BOMOC", [0, 1, 3, 9], 7000, true, 2],
  ["1F", "BaROC", [13, 14], 7000, false, 2],
  ["05", "NGinC", [27, 28, 29, 32, 33, 34, 35, 39, 40, 41, 42, 46, 47, 48], 1e9, true, 0x3a],
];
let problems = 0;
for (const [id, script, states, range, refill, after] of LEVELS) {
  if (only.length && !only.includes(id)) continue;
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${base}.NSD`));
  const start = spawns(nsd)[0];
  const camera = new GameCamera(readZones(nsf), new Trig(exe), levelId(nsd));
  camera.start(start.zone, start.path);
  const player = new Player(nsf, nsd, exe, camera);
  const rt = player.runtime, ram = rt.ram;
  let pad = 0, passing = false, health = 0, deaths = 0, last = 0, frame = 0;
  for (; frame < 20000 && ram.r32(G.nextLevelId) === -1; frame++) {
    const follows = player.cameraFollows;
    if (follows) camera.update(player.cameraTarget());
    player.frame(pad, camera.zone?.eid ?? null, camera.steerYaw, camera, follows ? camera.gameMode : null);
    pad = 0;
    const me = ram.r32(G.player);
    if (!me) continue;
    const state = ram.r32(me + 0x1c);
    if (state !== last && (state === 42 || state === 37)) deaths++;
    last = state;
    if (refill && (state === 40 || state === 36)) {
      health = Math.max(health, ram.r32(me + 0xe4));
      ram.w32(me + 0xe4, health);
    }
    let target = 0, near = Infinity;
    const to = (o: number) => [0x60, 0x64, 0x68].map((k) => (ram.r32(o + k) - ram.r32(me + k)) / 256);
    for (const o of rt.objects()) {
      if (entryName(rt.entryOf(o)) !== script || !states.includes(ram.r32(o + 0x1c))) continue;
      // a bomber's guns stay on its wreck: only those of one still flying
      if (script === "BOMOC" && ram.r32(o + 0x1c) === 9 && ram.r32(ram.r32(o + 0x48) + 0x1c) !== 1) continue;
      const far = Math.hypot(...to(o));
      if (far < near) (near = far), (target = o);
    }
    if (!target) {
      if (frame % 20 === 0) pad = TRIANGLE;
      continue;
    }
    const [x, y, z] = to(target);
    const yaw = (Math.atan2(x, z) * 2048) / Math.PI, pitch = (Math.atan2(y, Math.hypot(x, z)) * 2048) / Math.PI;
    const off = ((((yaw - ram.r32(me + 0x70) + 6144) % 4096) + 4096) % 4096) - 2048;
    if (near < 3500 && Math.abs(off) > 400) passing = true; // too close to turn at it: fly on first
    if (near > 6000 || Math.abs(off) < 250) passing = false;
    if (!passing && Math.abs(off) > 50) pad |= off > 0 ? LEFT : RIGHT;
    const climb = pitch + ((ram.r32(me + 0x6c) << 20) >> 20);
    if (Math.abs(climb) > 40) pad |= climb > 0 ? DOWN : UP;
    if (Math.abs(off) < 120 && near < range) pad |= CIRCLE;
  }
  const next = ram.r32(G.nextLevelId);
  const bad = next !== after || rt.faults.length || rt.missing.size;
  if (bad) problems++;
  console.log(`${id}: next level ${next === -1 ? "never asked for" : next.toString(16)} after ${frame} frames, ${deaths} deaths, ${rt.faults.length} faults, not ported: ${[...rt.missing.keys()].join(" ") || "nothing"}`);
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
