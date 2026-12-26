// Object physics (src/gool/physics.ts) on every level:  node test/physics.ts <extracted folder> [level hex ids...]
// Spawns the player, then each zone's entities, runs 30 frames per zone (as test/gool.ts), and after every
// gool_object_physics step checks what the game's code guarantees:
// - an object that stands on a floor (+0xAC & 0x4000) is not below it (+0x64 >= +0xFC);
// - angles it turned (+0x6C toward +0x98, +0x70 toward +0x94) are within 0..0xFFF or the goal itself (the turn
//   helpers 8001E3DC / 8001E544 return the goal unmasked once they reach it);
// - gravity never takes the vertical speed (+0x88) below -0x2EE000.
// Also checks the pad port against the game's D-pad table (8005B440). Prints which objects move, turn and fall.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { G, GoolRuntime } from "../src/gool/runtime.ts";
import { P } from "../src/gool/physics.ts";
import { cameraAtCrash, knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/physics.ts <extracted folder> [level hex ids...]");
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

let problems = 0;
const bad = (what: string) => {
  problems++;
  if (problems <= 30) console.log("PROBLEM " + what);
};
const kinds = new Map<string, { steps: number; moved: number; turned: number; fell: number }>();
let padChecked = false;
for (const f of files) {
  const id = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const rt = new GoolRuntime(nsf, new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD"))), exe);
  const ram = rt.ram;
  if (!padChecked) {
    // every D-pad combination gives the table's direction, angle and magnitude (up wins over down, left over right)
    padChecked = true;
    for (let bits = 0; bits < 16; bits++) {
      rt.physics.setPad(bits << 12);
      rt.physics.input();
      let b = bits;
      if (b & 1) b &= ~4;
      if (b & 8) b &= ~2;
      const t = P.padDirTable + 16 * b;
      const got = [ram.r32(P.pads + 0x40), ram.r32(P.pads + 0x38), ram.r32(P.pads + 0x3c)];
      const want = b ? [ram.r32(t), ram.r32(t + 4), ram.r32(t + 8)] : [8, got[1], 0];
      if (got.join() !== want.join()) bad(`pad ${(bits << 12).toString(16)}: ${got} instead of ${want}`);
    }
    rt.physics.setPad(0);
  }
  const physics = rt.physics.physics.bind(rt.physics);
  rt.physics.physics = (obj: number, prev: number[]) => {
    const ac = ram.r32(obj + 0xac);
    const before = [0x60, 0x64, 0x68, 0x6c, 0x70, 0x88].map((o) => ram.r32(obj + o));
    physics(obj, prev);
    const after = [0x60, 0x64, 0x68, 0x6c, 0x70, 0x88].map((o) => ram.r32(obj + o));
    const name = entryName(rt.entryOf(obj));
    if (ac & 0x40 && ac & 0x4000 && after[1] < ram.r32(obj + 0xfc)) bad(`${id} ${name}: below its floor`);
    const off = (v: number, goal: number) => (v < 0 || v > 0xfff) && v !== goal;
    if (ac & 0x80001 && off(after[4], ram.r32(obj + 0x94))) bad(`${id} ${name}: y angle ${after[4]}`);
    if (ac & 0x2000 && off(after[3], ram.r32(obj + 0x98))) bad(`${id} ${name}: x angle ${after[3]}`);
    // only with gravity on: crates keep an object's address in +0x88
    if (ac & 0x20 && after[5] < -0x2ee000) bad(`${id} ${name}: falling at ${after[5]}`);
    const k = name;
    const s = kinds.get(k) ?? { steps: 0, moved: 0, turned: 0, fell: 0 };
    s.steps++;
    if (before[0] !== after[0] || before[1] !== after[1] || before[2] !== after[2]) s.moved++;
    if (before[3] !== after[3] || before[4] !== after[4]) s.turned++;
    if (after[5] < before[5]) s.fell++;
    kinds.set(k, s);
  };
  const zones = [...nsf.entries.values()].filter((e) => e.type === 7).map((e) => e.eid);
  const entities = (z: number) => ram.r32(ram.r32(z + 0x10) + 0x18c);
  let player = 0;
  for (const eid of zones) {
    const z = rt.zone(eid);
    for (let n = 0; n < entities(z) && !player; n++) {
      const r = rt.spawnEntity(z, n);
      if (r < -0xfe && r === ram.r32(G.player)) player = r;
      else if (r < -0xfe) rt.kill(r, false);
    }
    if (player) break;
  }
  for (const eid of zones) {
    const z = rt.zone(eid);
    rt.enterZone(z);
    for (let n = 0; n < entities(z); n++) rt.spawnEntity(z, n);
    for (let i = 0; i < 30; i++) {
      cameraAtCrash(rt);
      rt.frame();
    }
    // remove the zone's objects, but not Crash's own (his Aku Aku mask DoctC, his shadow): the game's spawn queue
    // never kills those, and a killed Aku Aku would leave Crash's creator (obj+0x50, which DoctC sets to itself)
    // pointing at whatever object takes its place
    const crash = ram.r32(G.player);
    const his = (o: number) => {
      for (let p = ram.r32(o + 0x44); (p >>> 0) >= 0x80100000; p = ram.r32(p + 0x44)) if (p === crash) return true;
      return false;
    };
    for (const o of rt.objects()) if (o !== crash && ram.r32(o + 0x44) !== 0 && !his(o)) rt.kill(o, false);
  }
  const faults = rt.faults.filter((f) => !knownFault(id, f)); // test/known.ts
  if (faults.length) bad(`${id}: ${faults.length} script faults, first: ${faults[0]}`);
}
const rows = [...kinds].filter(([, s]) => s.moved || s.turned || s.fell).sort((a, b) => b[1].steps - a[1].steps);
console.log("objects the physics moved, turned or made fall (steps: moved / turned / fell):");
for (const [k, s] of rows) console.log(`  ${k.padEnd(6)} ${s.steps}: ${s.moved} / ${s.turned} / ${s.fell}`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
