// Records our engine frame by frame while a demo plays, in the format of tools/duckstation/record.py, so that
// tools/duckstation/compare.py can set it beside the real game:
//   node tools/dumpframes.ts <extracted folder> <output folder> <level hex id> [looks]
// `looks`: which way the camera looked when the level before ended, right/left and away/toward (0 or 1 each).
// Each frame is taken where the real one is: as the pad is read. The addresses are Crash 3's; keep them the same as in tools/duckstation/games.py. The output is game data.
import { createWriteStream, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXE_NAME } from "../src/disc.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import type { LevelCarry } from "../src/gool/runtime.ts";
import { levelId } from "../src/nsd.ts";
import { loadNsf } from "../src/nsf.ts";
import { Player } from "../src/player.ts";
import { BASE } from "../src/ram.ts";
import { Trig } from "../src/trig.ts";

const GLOBALS = 0x80058000 | 0, GLOBALS_SIZE = 0x18000, POOL_PTR = 0x80068e9c | 0, PLAYER_PTR = 0x80068e98 | 0;
const POOL = 0x60, OBJ = 0x23c, PLAYER = 0x33c, SCRIPT = 0x14, GAME_MODE = 0x80068f3c | 0, DEMO = 0x8006909c | 0;

const [dir, out, level, looks = "0,0"] = process.argv.slice(2);
if (!level) {
  console.log("usage: node tools/dumpframes.ts <extracted folder> <output folder> <level hex id> [looks]");
  process.exit(2);
}
const hex = level.toUpperCase().padStart(2, "0");
const exeName = readdirSync(dir).find((n) => /^SCUS_/.test(n)) ?? EXE_NAME;
const exe = new Uint8Array(readFileSync(join(dir, exeName)));
const trig = new Trig(exe);
const open = (id: string, carry: LevelCarry | null) => {
  const name = `S${id.padStart(7, "0")}`;
  const folder = readdirSync(dir).find((d) => /^S\d$/.test(d) && readdirSync(join(dir, d)).includes(`${name}.NSF`));
  if (!folder) throw new Error(`level ${id} is not in ${dir}`);
  const nsf = loadNsf(new Uint8Array(readFileSync(join(dir, folder, `${name}.NSF`))));
  const nsd = new Uint8Array(readFileSync(join(dir, folder, `${name}.NSD`)));
  const cam = new GameCamera(readZones(nsf), trig, levelId(nsd));
  return { cam, player: new Player(nsf, nsd, exe, cam, carry) };
};
const step = ({ cam, player }: ReturnType<typeof open>) => {
  player.pauseCheck();
  const runs = player.cameraFollows;
  if (runs) cam.update(player.cameraTarget(), 0);
  player.frame(0, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
};

const title = open("3C", null);
for (let i = 0; i < 700; i++) step(title); // the title's own objects take random numbers before the demo
title.player.runtime.ram.w32(GAME_MODE, 0x600);
const carry = title.player.runtime.leaveLevel(parseInt(hex, 16), false);
// what the camera kept from the level before the demo (8005C6BC, 8005C6D4), from the recording: "1,1" = both on
carry.looks = looks.split(",").map((on) => ({ on: +on, next: +on, wait: 1, blend: [+on * 0x400, 0, 0] }));
const game = open(hex, carry);
const runtime = game.player.runtime, ram = runtime.ram;
mkdirSync(out, { recursive: true });
const file = createWriteStream(join(out, `${hex}.bin`));
let frames = 0;
const dump = () => {
  if (ram.r32(DEMO) !== 2) return;
  const pool = ram.r32(POOL_PTR), player = ram.r32(PLAYER_PTR);
  if (!frames++) {
    writeFileSync(join(out, `${hex}.first`), ram.bytes(BASE, 16 << 20));
    file.write(Buffer.from(new Int32Array([pool, player]).buffer));
  }
  const names = new Int32Array(POOL + 1);
  for (let i = 0; i <= POOL; i++) {
    const o = i < POOL ? pool + i * OBJ : player, script = ram.r32(o + SCRIPT);
    if (ram.r32(o) && script < 0) names[i] = ram.r32(script + 4);
  }
  for (const part of [ram.bytes(GLOBALS, GLOBALS_SIZE), ram.bytes(pool, POOL * OBJ), ram.bytes(player, PLAYER)]) {
    file.write(Buffer.from(part)); // a copy: the memory changes before the file is written
  }
  file.write(Buffer.from(names.buffer));
};
const pad = runtime.demoPad.bind(runtime);
runtime.demoPad = (...args) => {
  dump();
  return pad(...args);
};
for (let n = 0; n < 2000; n++) {
  if (game.player.levelChange()) break;
  step(game);
}
file.end(() => console.log(`${hex}: ${frames} frames`));
