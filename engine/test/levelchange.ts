// Crash 2's level switches (main_loop 80011800, 80011A6C): a level asks for another one through g_nextLevelId
// (8005F3F0), the engine opens it with the program's memory carried over, as the game keeps its globals.
//   node test/levelchange.ts <extracted folder> [script]
// Runs a script of steps: `boot XX` opens level XX as the game's first level (game_globals_init), `run N` runs N
// frames, `press B N` holds pad bits B for N frames; whenever the level asks for another one, it is opened at once
// with what the old one carries. The default script plays a new game's warp room (level 02, spawn record 3: the first
// hologram holds Crash in state 66, then lets him go), the title's LOAD GAME (level 3C to 02 at the save pad, record
// 4), its NEW GAME (Start after its intro opens the game's intro, level 1C, whose X skips to the warp room, record 3) and the intro played to its end (Crash at home, playing). `expect XX` checks the
// level by then, with Crash playing; `record N` the spawn record, `state N` Crash's GOOL state. Checks:
// - no script faults; each switch opens a level that exists, with g_nextLevelId −1 after it
// - the lasting globals survive a switch (the GOOL globals g[0]..g[160] other than the ones nsf_open / zdat_level_start
//   / FUN_8002F228 set), and the box records (80069718)
// - the switched-to level has Crash (or the title's own objects) running
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf, type Nsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player, PAD } from "../src/player.ts";
import { G, type LevelCarry } from "../src/gool/runtime.ts";
import { knownFault } from "./known.ts";

const [dir, script] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/levelchange.ts <extracted folder> [script]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
const files = new Map<number, string>();
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else {
      const m = /^S0*([0-9A-F]+)\.NSF$/i.exec(e.name);
      if (m) files.set(parseInt(m[1], 16), join(d, e.name));
    }
  }
};
walk(dir);

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
let problems = 0;
const say = console.log;
const bad = (what: string) => {
  problems++;
  if (problems < 20) say(`PROBLEM: ${what}`);
};

/** The spawn record of the level opened last (g_spawnIndex; the game sets it back to 0 once the level runs). */
let record = -1;

interface Level {
  id: number;
  nsf: Nsf;
  cam: GameCamera;
  player: Player;
}

function open(id: number, carry: LevelCarry | null): Level | null {
  const f = files.get(id);
  if (!f) {
    bad(`level ${hex(id)} asked for, but there is no such level file`);
    return null;
  }
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const spawn = spawns(nsd)[0];
  const cam = new GameCamera(readZones(nsf), trig, levelId(nsd));
  if (spawn) cam.start(spawn.zone, spawn.path);
  const player = new Player(nsf, nsd, exe, cam, carry);
  const ram = player.runtime.ram;
  if (ram.r32(G.nextLevelId) !== -1) bad(`level ${hex(id)}: g_nextLevelId ${ram.r32(G.nextLevelId)} after the switch`);
  const scripts = new Set(player.runtime.objects().map((o) => entryName(player.runtime.entryOf(o))));
  record = ram.r32(G.spawnIndex);
  console.log(`level ${hex(id)} opened${carry ? (carry.reload ? " (reload)" : " by a switch") : " at boot"}: spawn record ${ram.r32(G.spawnIndex)}, ${player.info()}; scripts ${[...scripts].join(" ")}`);
  return { id, nsf, cam, player };
}

// globals a level switch sets anew: the attempt state (FUN_8002F228(1)), g_updateMask and g_updateMaskNext and the
// spawn index (zdat_level_start), the level ID (g[0]), g_gameMode (the camera writes it each frame)
const F228 = [0x8006901c, 0x80068ff0, 0x800691ac, 0x80068f38, 0x800691a0, 0x8006907c, 0x800690b0, 0x800690c4, 0x800691e0, 0x80069028, 0x80069020, 0x800690f0, 0x80069118, 0x80069124, 0x80069128,
  0x80068f0c, 0x80068f88, 0x800690c8, 0x800690a8, 0x8006900c, 0x8006913c, 0x80069140, 0x800690a4, 0x800690a0];
const RESET = new Set([...F228.map((a) => (a - 0x80068ef8) / 4),
  0, // the level ID << 8 (the OPAT entry type's open handler 8001F018)
  4, 9, 131, // g_updateMaskNext (8006CB80), g_updateMask (8006CB94), g_spawnIndex (8006CD7C)
  17, // g_gameMode (8006CBB4): level 3B's GamOC sets it as it starts
  198, // 8006CDF0 (Crash 3 80069210): entity_spawn's last stacked box, set as the new level spawns its boxes
  6, 7, 12, 14, 29, // level_preload_common_gool (8002EE48): the HUD's DispC objects (8006CB88, 8006CB8C, 8006CBA8,
  // 8006CBE4), new at every level open, and g_pauseObject (8006CBA0) = 0
  30, // 8006CBE8: the current zone's word +0x29C (FUN_80020998)
]);
const GLOBALS = 0x80068ef8 | 0;

let level: Level | null = null;
let frames = 0;
const step = (held: number) => {
  if (!level) return;
  const change = level.player.levelChange();
  if (change) {
    const before = level.player.runtime.ram;
    const kept = Array.from({ length: 161 }, (_, i) => before.r32(GLOBALS + 4 * i));
    const boxes = Array.from({ length: 0x80 }, (_, i) => before.r32((0x8006c2d8 | 0) + 4 * i));
    console.log(`  frame ${frames}: level ${hex(level.id)} asks for level ${hex(change.level)}${change.carry.reload ? " (reload)" : ""}`);
    level = open(change.level, change.carry);
    if (!level) return;
    const ram = level.player.runtime.ram;
    for (let i = 0; i < 161; i++) {
      if (RESET.has(i)) continue;
      // nsf_open's FUN_800161F8 in the warp room: the card manager's flags (g[59], 8006CC5C) and its game slots
      // (g[94], 8006CCE8) are new
      if (level.id === 2 && (i === 59 || i === 94)) continue;
      const now = ram.r32(GLOBALS + 4 * i);
      if (now !== kept[i]) bad(`g[${i}] was ${kept[i]} before the switch, ${now} after`);
    }
    for (let i = 0; i < 0x80; i++) {
      if (ram.r32((0x8006c2d8 | 0) + 4 * i) !== boxes[i]) bad(`box record word ${i} changed over the switch`);
    }
    return;
  }
  const { cam, player } = level;
  const runs = player.cameraFollows;
  if (runs) cam.update(player.cameraTarget(), held);
  player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
  frames++;
};

const steps = (script ?? "boot 02; record 3; run 200; state 66; run 1000; state 1; expect 02; " +
  "boot 3C; run 860; press start 3; run 60; press down 2; run 20; press cross 3; run 160; expect 02; record 4; " +
  "boot 3C; run 1500; press start 3; run 200; press cross 3; run 30; expect 02; record 3; run 200; state 66; boot 1C; run 2400; expect 1C")
  .split(";").map((s) => s.trim().split(/\s+/));
for (const [what, a, b] of steps) {
  if (what === "boot") {
    level = open(parseInt(a, 16), null);
    frames = 0;
  } else if (what === "run") for (let i = 0; i < Number(a); i++) step(0);
  else if (what === "expect") {
    // the level it should be in by now, with Crash playing (alive, his script out of the intro's state 132)
    if (!level || level.id !== parseInt(a, 16)) bad(`expected level ${a}, in ${level ? hex(level.id) : "none"}`);
    else if (level.player.object && (!level.player.alive || level.player.runtime.ram.r32(level.player.object + 0x1c) === 132))
      bad(`level ${a}: Crash not playing (${level.player.info()})`);
  } else if (what === "record" || what === "state") {
    const ram = level?.player.runtime.ram;
    const got = !ram ? -1 : what === "record" ? record : ram.r32(level!.player.object + 0x1c);
    if (got !== Number(a)) bad(`expected ${what} ${a}, got ${got}`);
  } else if (what === "press") {
    const bits = a.split("+").reduce((m, k) => m | (PAD[k as keyof typeof PAD] ?? Number(k)), 0);
    for (let i = 0; i < Number(b); i++) step(bits);
  }
  if (level && what !== "boot") {
    console.log(`  after "${[what, a, b].filter(Boolean).join(" ")}": level ${hex(level.id)}, ${level.player.info()}`);
    for (const f of level.player.runtime.faults) if (!knownFault(hex(level.id), f)) bad(`level ${hex(level.id)}: ${f}`);
    level.player.runtime.faults.length = 0;
  }
}
// every level: boot it, then ask for it again (g_nextLevelId = its ID): it must open again, with Crash back if he
// was there, and run without faults
if (!script) {
  let swept = 0, withCrash = 0;
  for (const id of [...files.keys()].sort((a, b) => a - b)) {
    const quiet = console.log;
    console.log = () => {};
    level = open(id, null);
    if (!level) {
      console.log = quiet;
      continue;
    }
    for (let i = 0; i < 60; i++) step(0);
    const had = level.player.alive;
    level.player.runtime.ram.w32(G.nextLevelId, id);
    step(0);
    for (let i = 0; i < 60; i++) step(0);
    console.log = quiet;
    swept++;
    if (level.id !== id) bad(`level ${hex(id)}: asked for itself, ended in level ${hex(level.id)}`);
    if (had && !level.player.alive) bad(`level ${hex(id)}: Crash not back after the switch`);
    withCrash += Number(had && level.player.alive);
    for (const f of level.player.runtime.faults) if (!knownFault(hex(id), f)) bad(`level ${hex(id)} after the switch: ${f}`);
  }
  console.log(`${swept} levels opened again by a switch, Crash back in ${withCrash}`);
}
console.log(problems ? `${problems} problems` : "no problems");
