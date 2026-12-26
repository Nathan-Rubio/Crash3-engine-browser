// The jetpack's up and down (src/jetpack.ts) in the levels that have it, 12, 1A and 07:
//   node test/jetpack.ts <extracted folder>
// Crash walks to where the jetpack takes over (WillC's states 78 on), then holds up or down with the game's option left
// alone, set to the original's and set to direct: up must dive by default, as in the original, and climb with direct.
// Then the pause menu's Options ("PAD: FLIGHT" / "PAD: DIRECT") are opened with the pad and the option switched there:
// the setting must follow. Last, the option word cleared as a new game or a loaded save does must come back.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { loadNsf } from "../src/nsf.ts";
import { PAD, Player } from "../src/player.ts";
import { Trig } from "../src/trig.ts";

const dir = process.argv[2];
if (!dir) {
  console.log("usage: node test/jetpack.ts <extracted folder>");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
const OPTION = 0x80068f78 | 0;
let problems = 0;
const bad = (what: string) => {
  problems++;
  console.log(`PROBLEM ${what}`);
};

for (const hex of ["12", "1A", "07"]) {
  const base = join(dir, `S${hex[0]}`, `S00000${hex}`);
  const nsd = new Uint8Array(readFileSync(`${base}.NSD`));
  const start = (direct: boolean | null) => {
    const nsf = loadNsf(new Uint8Array(readFileSync(`${base}.NSF`)));
    const cam = new GameCamera(readZones(nsf), trig, levelId(nsd));
    const spawn = spawns(nsd)[0];
    cam.start(spawn.zone, spawn.path);
    const player = new Player(nsf, nsd, exe, cam);
    player.jetpackDirect = direct;
    const step = (held: number) => {
      player.pauseCheck();
      const runs = player.cameraFollows;
      if (runs) cam.update(player.cameraTarget(), held);
      player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
    };
    const flying = () => Number(/state (\d+)/.exec(player.info())?.[1] ?? 0) >= 78;
    let frames = 0;
    while (!flying() && frames < 1500) {
      frames++;
      step(frames > 100 ? PAD.up | (frames % 40 < 6 ? PAD.cross : 0) : 0);
    }
    if (!flying()) bad(`${hex}: no jetpack after ${frames} frames: ${player.info()}`);
    for (let i = 0; i < (hex === "07" ? 220 : 40); i++) step(0); // 07 opens with a scene
    return { player, step, frames };
  };

  const moves: string[] = [];
  for (const direct of [null, false, true]) {
    for (const [name, button] of [["up", PAD.up], ["down", PAD.down]] as const) {
      const { player, step, frames } = start(direct);
      const y = player.position()[1];
      for (let i = 0; i < 12; i++) step(button);
      const dy = (player.position()[1] - y) >> 8;
      moves.push(`${direct === null ? "game" : direct ? "direct" : "flight"} ${name} ${dy}`);
      if (Math.sign(dy) !== (name === "up" ? 1 : -1) * (direct ? 1 : -1)) bad(`${hex}: ${moves.at(-1)} (jetpack at frame ${frames})`);
    }
  }

  const { player, step } = start(true);
  const press = (button: number) => {
    step(button);
    for (let i = 0; i < 12; i++) step(0);
  };
  press(PAD.start);
  for (let i = 0; i < 30; i++) step(0);
  if (!player.paused) bad(`${hex}: not paused`);
  press(PAD.down); // Resume → Options
  press(PAD.cross);
  for (let i = 0; i < 30; i++) step(0);
  let presses = 0;
  while (player.jetpackDirect && presses < 6) {
    presses++;
    press(PAD.down);
    press(PAD.cross);
  }
  const followed = player.jetpackDirect === false;
  if (!followed) bad(`${hex}: the game's Options did not change the setting`);
  player.jetpackDirect = true; // the browser's menu, over the paused game
  if (!(player.runtime.ram.r32(OPTION) & 1)) bad(`${hex}: a change while paused is not written`);
  for (let i = 0; i < 10; i++) step(0);
  if (!player.jetpackDirect) bad(`${hex}: a change while paused does not hold`);
  const again = start(true);
  again.player.runtime.ram.w32(OPTION, 2);
  again.step(0);
  if (again.player.runtime.ram.r32(OPTION) !== 3) bad(`${hex}: a cleared option word does not come back`);
  console.log(`${hex}: ${moves.join(", ")}; the pause menu ${followed ? `switches it (${presses})` : "does nothing"}`);
}
console.log(problems ? `${problems} PROBLEMS` : "no problems");
process.exit(problems ? 1 : 0);
