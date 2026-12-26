// Crash 2's pause (main_loop 80011800, the pause at its top; frame_end 8001645C holds g_gameTimer) on every level:
//   node test/pause.ts <extracted folder> [level hex ids...]
// Starts each level as the death test does, lets Crash warp in, then presses Start as the game reads it (pad 0's
// pressed buttons). Checks:
// - g_paused (8005F180) is set and g_pauseObject (8006CBA0, GOOL g[12]) holds a live DispC object of subtype 4 in
//   object list 7
// - while paused, Crash does not move, g_gameTimer stays, g_frameCount goes on, the pause screen's script runs
// - Start again closes the screen: it clears g_pauseObject itself, the next frame unpauses, g_frameCount is put back
//   to where the pause began, and g_gameTimer and Crash's script go on, without faults
// - the picture (FUN_80016C58): it shrinks to 8 steps with the world still drawn, then neither world nor background is
//   drawn over it; after the pause it is whole again
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";
import { knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/pause.ts <extracted folder> [level hex ids...]");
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

let problems = 0, levels = 0, paused = 0, closed = 0;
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
  if (!spawn || !zones.has(spawn.zone)) continue;
  const cam = new GameCamera(zones, trig, levelId(nsd));
  if (!cam.start(spawn.zone, spawn.path)) continue;
  const player = new Player(nsf, nsd, exe, cam);
  const rt = player.runtime, ram = rt.ram;
  const crash = player.object;
  if (!crash || entryName(rt.entryOf(crash)) !== "WillC") continue;
  levels++;
  // as the world view runs a frame: the pause, then camera_update unless paused, then the objects
  const frame = (held = 0) => {
    player.pauseCheck();
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget());
    player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
  };
  const faults = () => rt.faults.filter((x) => !knownFault(hex, x));
  for (let i = 0; i < 150; i++) frame();
  if (player.paused) bad("paused before Start");
  // a press: held for one frame (the pad read in Crash's update makes it "pressed"), seen by the next frame's check
  const press = () => {
    frame(PAD.start);
    frame();
  };
  const pos = () => [0x60, 0x64, 0x68].map((o) => ram.r32(crash + o)).join(",");
  press();
  const pauseObject = ram.r32(G.pauseObject);
  if (!player.paused || !pauseObject) {
    // the level's own conditions (a fade, a demo, 8006CC98 = 0: the intro's cutscenes, and the warp room while its
    // memory card menu is open over Crash) refuse it
    console.log(`${hex}: Start did not pause (g_player ${ram.r32(G.player) ? "set" : "0"}, fade ${ram.r32(0x800690a0 | 0)}, 8006CC98 ${ram.r32(0x80069020 | 0)})`);
    continue;
  }
  paused++;
  if (entryName(rt.entryOf(pauseObject)) !== "DispC" || ram.r32(pauseObject + 0xb4) !== 0x40004) {
    bad(`the pause object is ${entryName(rt.entryOf(pauseObject))} type and subtype ${ram.r32(pauseObject + 0xb4).toString(16)}`);
  }
  if (ram.r32(pauseObject + 0x44) !== (G.objectLists + 8 * 7 | 0)) bad("the pause object is not in object list 7");
  const before = pos(), timer = ram.r32(G.gameTimer), clock = ram.r32(G.frameCount);
  const state = ram.r32(pauseObject + 0x1c);
  let small = false;
  const world = player.drawsWorld; // (the sea levels have none)
  const fills = (ram.r32(G.updateMask) & 0x2000) !== 0; // (the sea and flying levels never fill the background)
  for (let i = 0; i < 60; i++) {
    frame(i % 2 ? PAD.right : 0);
    const { shift, filled } = player.picture;
    if (shift === 8 && (filled || !fills) && player.drawsWorld === world) small = true;
    if (fills && !filled && !small) bad("the background stops before the small picture is drawn");
    if (fills && !filled && player.drawsWorld) bad("the world is drawn over the kept picture");
    if (world && small && filled && !player.drawsWorld) bad("the background is drawn over the kept picture");
  }
  if (!small || player.picture.filled || player.picture.shift) bad(`the paused picture is ${JSON.stringify(player.picture)}`);
  if (!player.paused) bad("unpaused by itself");
  if (pos() !== before) bad(`Crash moved while paused (${before} -> ${pos()})`);
  if (ram.r32(G.gameTimer) !== timer) bad(`g_gameTimer moved while paused (${timer} -> ${ram.r32(G.gameTimer)})`);
  if (ram.r32(G.frameCount) - clock !== 60) bad(`g_frameCount went ${ram.r32(G.frameCount) - clock} in 60 paused frames`);
  if (ram.r32(pauseObject) === 0 || ram.r32(G.pauseObject) !== pauseObject) bad("the pause screen went away by itself");
  // Start again: event 0xC00, the screen fades out (DispC state 19) and clears g[12]; the frame after, the game runs
  press();
  let n = 0;
  while (player.paused && n++ < 120) frame();
  if (player.paused) {
    bad(`still paused 120 frames after Start (g_pauseObject ${(ram.r32(G.pauseObject) >>> 0).toString(16)}, state ${state} -> ${ram.r32(pauseObject + 0x1c)})`);
    continue;
  }
  closed++;
  if (ram.r32(G.pauseObject) !== 0) bad("g_pauseObject is still set after the pause");
  if (ram.r32(G.frameCount) - clock > 1) bad(`g_frameCount was not put back (${ram.r32(G.frameCount) - clock} on)`);
  const t = ram.r32(G.gameTimer);
  for (let i = 0; i < 30; i++) frame();
  if (player.picture.filled !== fills || player.picture.shift || player.picture.cover) bad(`the picture after the pause is ${JSON.stringify(player.picture)}`);
  if (ram.r32(G.gameTimer) === t && ram.r32(G.updateMask) & 0x1000) bad("g_gameTimer stands after the pause");
  for (const x of faults()) bad(`script fault: ${x}`);
}
console.log(`${levels} levels with Crash, ${paused} paused by Start, ${closed} unpaused by Start again`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
