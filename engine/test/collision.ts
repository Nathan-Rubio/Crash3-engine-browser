// World collision (src/gool/collision.ts) on every level:  node test/collision.ts <extracted folder> [level hex ids...]
// Spawns the player and the entities of its zone, then drives Crash with the pad for 600 frames: up, right, down and
// left for 150 frames each, pressing cross for 8 frames out of every 40 (jumps). g_currentZone follows the zone the
// collision gives Crash (+0x18), as the camera makes it follow him in the game. Checks:
// - no script faults;
// - Crash (WillC) lands on a floor (+0xA8 & 1) at least once, where the zones have any collision cell in the column
//   of his start (in levels 07, 09 and 1C they have none: WillC's start reads the level ID, g[0], and in 07 (CortC)
//   and 09 (NGinC) goes to states of its own (77/78 in WiliC, 123 in Wil9C), in the intro 1C waits in state 132
//   through the cutscenes, then the script puts him at home);
// The start is the spawn record zdat_level_start (8001F9C4) picks (rt.levelStart(): in the warp room, level 02, by the
// level Crash came from, not record 0).
// - his position stays a number.
// (Crash standing a little inside a cell is normal: the floor is the average top of the cells under him, FUN_8002B164.)
// The start zone's neighbours (header +0x194) spawn their entities too, as the game's spawn queue (8001A23C) does.
// Prints per level how far he got, how often he was on the ground, how many zones he went through, and how many frames
// a wall stopped him (+0xA8 & 0x100000).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { G, GoolRuntime } from "../src/gool/runtime.ts";
import { SPAWNS, SPAWN_SIZE } from "../src/nsd.ts";
import { cameraAtCrash, knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/collision.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const files: string[] = [];
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else if (/^S0+[0-9A-F]+\.NSF$/i.test(e.name)) files.push(join(d, e.name));
  }
};
walk(dir);
files.sort();

const FRAMES = 600;
const ARRIVAL = 200;
let problems = 0;
const bad = (what: string) => {
  problems++;
  if (problems <= 40) console.log("PROBLEM " + what);
};
const missing = new Map<string, number>();
for (const f of files) {
  const id = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const rt = new GoolRuntime(nsf, new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD"))), exe);
  const ram = rt.ram;
  const { index } = rt.levelStart();
  const zones = [...nsf.entries.values()].filter((e) => e.type === 7).map((e) => e.eid);
  const entities = (z: number) => ram.r32(ram.r32(z + 0x10) + 0x18c);
  let player = 0, start = 0;
  for (const eid of zones) {
    const z = rt.zone(eid);
    for (let n = 0; n < entities(z) && !player; n++) {
      const r = rt.spawnEntity(z, n);
      if (r < -0xfe && r === ram.r32(G.player)) {
        player = r;
        start = z;
      } else if (r < -0xfe) rt.kill(r, false);
    }
    if (player) break;
  }
  if (!player) {
    console.log(`${id}: no player`);
    continue;
  }
  const name = entryName(rt.entryOf(player));
  // (the camera starts in the spawn record's zone, which need not be the one that holds his entity)
  start = rt.zone(ram.r32(ram.r32(G.levelHeader) + SPAWNS + SPAWN_SIZE * index) >>> 0) || start;
  rt.enterZone(start);
  // the start zone and its neighbours (header +0x194), as the game's spawn queue (8001A23C) draws from them
  const near = [start];
  const h = ram.r32(start + 0x10);
  for (let i = 0; i < Math.min(8, ram.r32(h + 0x190)); i++) {
    const r = rt.resolve(h + 0x194 + 4 * i);
    const z = r < -0xff ? rt.zone(ram.r32(r + 4)) : 0;
    if (z && !near.includes(z)) near.push(z);
  }
  for (const z of near) for (let n = 0; n < entities(z); n++) rt.spawnEntity(z, n);
  const column = hasCells(nsf, ram.r32(player + 0x60), ram.r32(player + 0x68));
  const pos = () => [0x60, 0x64, 0x68].map((o) => ram.r32(player + o));
  const p0 = pos();
  let landed = 0, blocked = 0, maxDist = 0;
  const seen = new Set<number>();
  for (let i = -ARRIVAL; i < FRAMES && ram.r32(G.player) === player && ram.r32(player + 4) === 3; i++) {
    const dirBits = [0x1000, 0x2000, 0x4000, 0x8000][Math.floor(Math.max(0, i) / 150)];
    // (nothing held for the first frames, while he arrives)
    rt.physics.setPad(i < 0 ? 0 : dirBits | (i % 40 < 8 ? 0x40 : 0));
    cameraAtCrash(rt);
    rt.frame();
    if (ram.r32(G.player) !== player || ram.r32(player + 4) !== 3) break;
    const zone = ram.r32(player + 0x18);
    if (zone && i >= 0) rt.enterZone(zone); // (while he arrives the camera stays where it is)
    seen.add(zone);
    const flags = ram.r32(player + 0xa8);
    if (flags & 1) landed++;
    if (flags & 0x100000) blocked++;
    const p = pos();
    if (p.some((v) => !Number.isFinite(v))) bad(`${id}: position ${p}`);
    const d = Math.hypot(p[0] - p0[0], p[2] - p0[2]) / 256;
    if (d > maxDist) maxDist = d;
  }
  const rides = ram.r32(player + 0x100) >>> 28 !== 0; // (a state of his own: he swims in 0E)
  if (name === "WillC" && !landed && column && !rides) bad(`${id}: Crash never landed`);
  const faults = rt.faults.filter((f) => !knownFault(id, f));
  if (faults.length) bad(`${id}: ${faults.length} script faults, first: ${faults[0]}`);
  if (faults.length < rt.faults.length) console.log(`${id}: known script fault, not from collision: ${rt.faults[0]}`);
  for (const [k, v] of rt.missing) missing.set(k, (missing.get(k) ?? 0) + v);
  console.log(`${id}: player ${name}${column ? "" : " (no collision under the start)"}, ${landed} frames on the ground, went up to ${Math.round(maxDist)} from the start, through ${seen.size} zones, stuck ${blocked} frames`);
}
console.log("\nnot ported yet (calls):");
for (const [k, v] of [...missing].filter(([k]) => /collision|touch/.test(k)).sort((a, b) => b[1] - a[1])) console.log(`  ${v} x ${k}`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);

/** Does any zone of the level have a collision cell (an octree leaf that is not 0) in the column at x, z (x.8)? */
function hasCells(nsf: ReturnType<typeof loadNsf>, x: number, z: number): boolean {
  for (const e of nsf.entries.values()) {
    if (e.type !== 7) continue;
    const it = e.items[1];
    const dv = new DataView(it.buffer, it.byteOffset, it.byteLength);
    const box = [0, 4, 8, 12, 16, 20].map((k) => dv.getInt32(k, true) << 8);
    const max = [0x1e, 0x20, 0x22].map((k) => dv.getInt16(k, true));
    const walk = (child: number, depth: number, b: number[]): boolean => {
      if (!(b[0] <= x && x < b[0] + b[3] && b[2] <= z && z < b[2] + b[5])) return false;
      if (child === 0) return false;
      if (child & 1) return true;
      const split = max.map((m) => depth < m);
      const half = [0, 1, 2].map((a) => (split[a] ? Math.trunc(b[a + 3] / 2) : b[a + 3]));
      let i = 0;
      for (let ix = 0; ix < (split[0] ? 2 : 1); ix++)
        for (let iy = 0; iy < (split[1] ? 2 : 1); iy++)
          for (let iz = 0; iz < (split[2] ? 2 : 1); iz++) {
            const c = dv.getUint16(child + 2 * i++, true);
            if (walk(c, depth + 1, [b[0] + ix * half[0], b[1] + iy * half[1], b[2] + iz * half[2], ...half])) return true;
          }
      return false;
    };
    if (walk(dv.getUint16(0x1c, true), 0, box)) return true;
  }
  return false;
}
