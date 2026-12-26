// The title's demos (demo_start 800308B8, pad_update 80015798): every level with a recording (a PBAK entry).
//   node test/demo.ts <extracted folder> [level hex ids...]
// Opens each one as the title does (level 3C asks for it with g_gameMode 0x600) and lets it play. Checks:
// - the demo starts (8006909C = 2, the caption in g[76]) and Crash moves; no script faults
// - it plays as in the original: the same number of frames, Crash dying at the same frame and ending at the same place
//   (REAL, read from the running game in DuckStation)
// - the caption then asks for the title (level 3C) with g_gameMode 0x600
// - the title fades in again after it (800690A0 above 0)
// - a button on the real pad ends the demo early, the same way
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { levelId } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";
import type { LevelCarry } from "../src/gool/runtime.ts";
import { knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/demo.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
const files = new Map<string, string>();
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else {
      const m = /^S0*([0-9A-F]+)\.NSF$/i.exec(e.name);
      if (m) files.set(m[1].toUpperCase().padStart(2, "0"), join(d, e.name));
    }
  }
};
walk(dir);
/**
 * What the original does in each demo, read from its memory each frame (at pad_update 80015798) in DuckStation: frames
 * played, the frame g_updateMask loses the camera (Crash's death; 0 = he lives), and Crash's place (obj+0x60..0x68) and
 * state (+0x1C) on the last frame.
 */
const REAL: Record<string, { frames: number; death: number; end: [number, number, number]; state: number }> = {
  "06": { frames: 767, death: 705, end: [49151, 7970, 233727], state: 141 },
  "0B": { frames: 1220, death: 0, end: [14662144, 1196328, 86503168], state: 124 },
  "0E": { frames: 1048, death: 1008, end: [4956160, -7266736, 2764544], state: 18 },
  "11": { frames: 1061, death: 0, end: [24820240, 4794041, 47392768], state: 156 },
  "13": { frames: 614, death: 0, end: [7499274, 3380716, 1190404], state: 40 },
  "18": { frames: 839, death: 767, end: [9916832, 637696, 62632992], state: 69 },
  "19": { frames: 1074, death: 0, end: [56786149, -1395257, 27070231], state: 64 },
};
const GAME_MODE = 0x80068f3c | 0, DEMO = 0x8006909c | 0, CAPTION = 0x80069028 | 0;

let problems = 0;
const bad = (what: string) => {
  problems++;
  console.log(`PROBLEM ${what}`);
};
const open = (hex: string, carry: LevelCarry | null) => {
  const f = files.get(hex)!;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const cam = new GameCamera(readZones(nsf), trig, levelId(nsd));
  return { cam, player: new Player(nsf, nsd, exe, cam, carry) };
};

function play(hex: string, pressAt: number): void {
  const title = open("3C", null).player.runtime;
  title.ram.w32(GAME_MODE, 0x600);
  const { cam, player } = open(hex, title.leaveLevel(parseInt(hex, 16), false));
  const ram = player.runtime.ram;
  const name = `${hex}${pressAt ? " (button)" : ""}`;
  let started = -1, ended = -1, death = 0, last = "", far = 0, asked: { level: number; carry: LevelCarry } | null = null;
  const from = player.position();
  let n = 0;
  for (; n < 2000 && !asked; n++) {
    player.pauseCheck();
    asked = player.levelChange();
    if (asked) break;
    const held = n === pressAt && pressAt ? PAD.cross : 0;
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget(), held);
    player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
    const mode = ram.r32(DEMO);
    if (mode === 2 && started < 0) {
      started = n;
      if (!ram.r32(CAPTION)) bad(`${name}: no caption object`);
    }
    if (mode !== 2 && started >= 0 && ended < 0) ended = n;
    if (mode === 2) {
      const p = player.position();
      far = Math.max(far, Math.hypot(p[0] - from[0], p[2] - from[2]) / 256);
      // the restore clears the camera's bit too, for the demo's second frame
      if (n > started + 1 && !(ram.r32(0x80068f1c | 0) & 2)) death ||= n - started + 1;
      const crash = ram.r32(0x80068e98 | 0);
      last = [0x60, 0x64, 0x68, 0x1c].map((a) => ram.r32(crash + a)).join(" ");
    }
  }
  if (started < 0) bad(`${name}: the demo did not start`);
  if (!pressAt && far < 1000) bad(`${name}: Crash went only ${far | 0} units`);
  if (!pressAt) {
    const real = REAL[hex];
    // the original was read at the start of its frames, so frame k there is what our k-1th leaves
    const frames = ended - started + 1, end = [...real.end, real.state].join(" ");
    if (frames !== real.frames) bad(`${name}: ${frames} frames, the original ${real.frames}`);
    if (death !== real.death) bad(`${name}: Crash's death at frame ${death}, the original's at ${real.death}`);
    if (last !== end) bad(`${name}: Crash ends at ${last}, the original at ${end}`);
  }
  if (!asked) bad(`${name}: the title was not asked for in ${n} frames`);
  else if (open("3C", asked.carry).player.runtime.ram.r32(0x800690a0 | 0) <= 0) bad(`${name}: the title does not fade in after it`);
  else if (asked.level !== 0x3c || ram.r32(GAME_MODE) !== 0x600) bad(`${name}: asked for level ${asked.level.toString(16)}, g_gameMode ${ram.r32(GAME_MODE).toString(16)}`);
  if (pressAt && (ended < pressAt || ended > pressAt + 2)) bad(`${name}: pressed at ${pressAt}, ended at ${ended}`);
  for (const f of player.runtime.faults) if (!knownFault(hex, f)) bad(`${name}: ${f}`);
  console.log(`level ${name}: started at frame ${started}, ended at ${ended}, title asked for at ${n}; Crash went ${far | 0} units, ${player.info()}`);
}

let demos = 0;
for (const hex of [...files.keys()].sort()) {
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(hex)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(files.get(hex)!)));
  const recordings = [...nsf.entries.values()].filter((e) => e.type === 0x13);
  if (!recordings.length) continue;
  demos++;
  console.log(`level ${hex}: ${recordings.map((e) => entryName(e.eid)).join(" ")}`);
  play(hex, 0);
  play(hex, 60);
}
console.log(problems ? `${problems} problems` : `${demos} demos, no problems`);
