// What Crash's broken crates leave behind is gone after he dies (zone_activate 8001FFCC / zone_deactivate 8002001C, run
// by camera_set_path and level_restore_checkpoint), on every level:
//   node test/leftovers.ts <extracted folder> [level hex ids...]
// Crash is put beside crates near the level's start and spins until a few have broken, then he dies (event 0x900). In
// the frame of the restore no fruit or piece from before (an object no entity spawned, +0xB8 = 0) may be left in the
// level's zones. --off runs without the activation (as the engine did before), to see the fruit stay.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";
import { G, GoolRuntime } from "../src/gool/runtime.ts";
import { knownFault } from "./known.ts";

const args = process.argv.slice(2);
if (args.includes("--off")) GoolRuntime.prototype.activateZones = () => {};
const [dir, ...wanted] = args.filter((a) => a !== "--off");
if (!dir) {
  console.log("usage: node test/leftovers.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
let problems = 0, tried = 0, fruitSeen = 0;
for (const d of ["S0", "S1", "S2", "S3"]) for (const f of readdirSync(join(dir, d)).filter((n) => /NSF$/i.test(n)).sort()) {
  const hex = f.slice(6, 8).toUpperCase();
  if (wanted.length && !wanted.includes(hex)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(join(dir, d, f))));
  const nsd = new Uint8Array(readFileSync(join(dir, d, f.replace(/NSF$/i, "NSD"))));
  const spawn = spawns(nsd)[0];
  const zones = readZones(nsf);
  if (!spawn || !zones.has(spawn.zone)) continue;
  const cam = new GameCamera(zones, trig, levelId(nsd));
  if (!cam.start(spawn.zone, spawn.path)) continue;
  const player = new Player(nsf, nsd, exe, cam);
  const rt = player.runtime, ram = rt.ram, crash = player.object;
  if (!crash || entryName(rt.entryOf(crash)) !== "WillC") continue;
  const bad = (what: string) => (problems++, console.log(`PROBLEM ${hex}: ${what}`));
  const frame = (held = 0) => {
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget(), held);
    player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
  };
  const objects = (type: string) => rt.objects().filter((o) => o !== crash && entryName(rt.entryOf(o)) === type);
  /** Objects no entity spawned, in a zone (the counters and Aku Aku have none), and those among them that are fruit. */
  const loose = () => rt.objects().filter((o) => o !== crash && ram.r32(o + 0xb8) === 0 && ram.r32(o + 0x18) !== 0);
  for (let i = 0; i < 150; i++) frame(i > 100 ? PAD.up : 0);
  let broken = 0;
  for (let n = 0; n < 6 && broken < 4; n++) {
    const boxes = objects("BoxsC").filter((o) => ram.r32(o + 0xb8) !== 0);
    const box = boxes[n % Math.max(1, boxes.length)];
    if (!box) {
      for (let i = 0; i < 40; i++) frame(PAD.up);
      continue;
    }
    for (let i = 0; i < 24 && ram.r32(box + 4) === 3; i++) {
      if (i % 12 === 0) for (const a of [0x60, 0x64, 0x68]) ram.w32(crash + a, ram.r32(box + a) + (a === 0x68 ? 30000 : 0));
      frame(i % 12 < 6 ? PAD.square : 0);
    }
    if (!rt.objects().includes(box) || ram.r32(box + 4) !== 3) broken++;
    if (objects("FruiC").length > 6) break;
  }
  const fruit = objects("FruiC").filter((o) => ram.r32(o + 0xb8) === 0).length;
  // a killed object's slot can be taken again in the same frame, so the kills are watched, not the slots
  const killed = new Set<number>();
  const kill = rt.kill.bind(rt);
  rt.kill = (o: number, event: boolean) => (killed.add(o), kill(o, event));
  const restores = ram.r32(0x80068f0c | 0);
  rt.sendEvent(0, crash, 0x900, 0, 0);
  let before = loose(), left = -1, leftFruit = 0, kinds = "";
  for (let i = 0; i < 500; i++) {
    before = loose();
    killed.clear();
    // (a level may not take the event at once, while he warps in or is being carried)
    if (i % 100 === 99 && ram.r32(0x800690a0 | 0) === 0) rt.sendEvent(0, crash, 0x900, 0, 0);
    frame();
    if (ram.r32(0x80068f0c | 0) === restores) continue;
    const stay = before.filter((o) => !killed.has(o) && ram.r32(o + 4) === 3);
    left = stay.length;
    // the only ones that may stay are flagged to (+0xAC & 0x1000000, +0x100 & 0x10000)
    for (const o of stay) {
      const kind = `${entryName(rt.entryOf(o))}/${ram.r32(o + 0xb4)}`;
      kinds += ` ${kind}`;
      if (!(ram.r32(o + 0xac) & 0x1000000) && !(ram.r32(o + 0x100) & 0x10000)) bad(`${kind} from before the death still there`);
    }
    leftFruit = stay.filter((o) => entryName(rt.entryOf(o)) === "FruiC" && !(ram.r32(o + 0x100) & 0x10000)).length;
    break;
  }
  if (left < 0) {
    console.log(`${hex}: he did not come back (state ${ram.r32(crash + 0x1c)}), not checked`);
    continue;
  }
  tried++;
  fruitSeen += fruit;
  for (let i = 0; i < 60; i++) frame();
  if (leftFruit) bad(`${leftFruit} fruit from before the death still there`);
  if (ram.r32(crash + 4) !== 3 || ram.r32(G.player) !== crash) bad("Crash is gone");
  for (const x of rt.faults.filter((x) => !knownFault(hex, x)).slice(0, 3)) bad(`fault: ${x}`);
  console.log(`${hex}: ${broken} crates broken, ${fruit} fruit out; loose objects before the restore ${before.length}, left ${left}${kinds}`);
}
console.log(`${tried} levels, ${fruitSeen} fruit`);
if (!fruitSeen) problems++;
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
