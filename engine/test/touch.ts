// Crash against solid objects and enemies, without a browser:  node test/touch.ts <extracted folder> [level ids...]
// (src/gool/solids.ts and the solid object parts of src/gool/collision.ts; CRASH2_RE_NOTES.md, "Solid objects and
// touches"). Per level, a fresh run for each case: the player and the entities of his start zone and its neighbours,
// 150 frames with no buttons (the warp-in), then Crash put somewhere:
//   land  - above one of the 4 crates (BoxsC) nearest the start, falling. He must not end up inside the crate's box,
//           and when he lands on it he stands on its top + 2 (collide_object_floors 8002A554 and the floor step's
//           + 1), the crate is his floor object (data +0x48) and his contact (+0x58).
//   push  - beside such a crate, walking into it. His box must never overlap the crate's (collide_object_walls
//           8002D6E4); counted when it stopped him (+0x58 the crate).
//   spin  - beside one of the 4 enemies (GOOL category 0x300) nearest the start, spinning (square).
// An object "reacts" when it dies or changes state. A crate Crash never reaches (another crate or the level in the
// way, nothing under it) is counted as out of reach, not as a failure. Script faults fail the run, except the known
// ones (test/known.ts).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { GoolRuntime, G } from "../src/gool/runtime.ts";
import { cameraAtCrash, knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/touch.ts <extracted folder> [level hex ids...]");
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

const PER_KIND = 4;
const WARM_UP = 150;
const SQUARE = 0x80, RIGHT = 0x2000;
let problems = 0;
const bad = (what: string) => {
  problems++;
  if (problems <= 40) console.log("PROBLEM " + what);
};
const totals = { land: [0, 0, 0, 0], push: [0, 0, 0], spin: [0, 0, 0] };

interface Run {
  rt: GoolRuntime;
  player: number;
  frame(pad: number): void;
}

/** A fresh run of level `f` past the warp-in, or null when the level has no Crash (WillC). */
function fresh(f: string): Run | null {
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const rt = new GoolRuntime(nsf, new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD"))), exe);
  const ram = rt.ram;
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
  if (!player || entryName(rt.entryOf(player)) !== "WillC") return null;
  rt.enterZone(start);
  const near = [start];
  const h = ram.r32(start + 0x10);
  for (let i = 0; i < Math.min(8, ram.r32(h + 0x190)); i++) {
    const r = rt.resolve(h + 0x194 + 4 * i);
    const z = r < -0xff ? rt.zone(ram.r32(r + 4)) : 0;
    if (z && !near.includes(z)) near.push(z);
  }
  for (const z of near) for (let n = 0; n < entities(z); n++) rt.spawnEntity(z, n);
  const run: Run = {
    rt,
    player,
    frame(pad: number) {
      rt.physics.setPad(pad);
      cameraAtCrash(rt);
      rt.frame();
      const z = ram.r32(player + 0x18);
      if (z) rt.enterZone(z);
    },
  };
  for (let i = 0; i < WARM_UP; i++) run.frame(0);
  return run;
}

const pos = (rt: GoolRuntime, o: number) => [0x60, 0x64, 0x68].map((a) => rt.ram.r32(o + a));
const alive = (rt: GoolRuntime, o: number) => rt.ram.r32(o + 4) === 3;
/** The objects of a kind nearest the player (by GOOL entry name, or by category). */
function nearest(run: Run, pick: (o: number) => boolean): number[] {
  const { rt, player } = run;
  const p = pos(rt, player);
  return rt
    .objects()
    .filter((o) => o !== player && alive(rt, o) && pick(o))
    .map((o) => ({ o, d: Math.hypot(...pos(rt, o).map((v, i) => (v - p[i]) / 256)) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, PER_KIND)
    .map((x) => x.o);
}
/** The object's boxes on the solid list this frame. */
function boxesOf(rt: GoolRuntime, o: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < rt.solids.count; i++) {
    const e = rt.solids.entry(i);
    if (rt.ram.r32(e + 4) === o) out.push(rt.solids.worldBox(e));
  }
  return out;
}
/** Crash's own box (data +0x30..+0x44 around his position). */
function crashBox(rt: GoolRuntime, player: number): number[] {
  const data = rt.ram.r32(player + 8);
  const p = pos(rt, player);
  return [0, 1, 2, 3, 4, 5].map((i) => p[i % 3] + rt.ram.r32(data + 0x30 + 4 * i));
}
const place = (rt: GoolRuntime, o: number, p: number[]) => {
  p.forEach((v, i) => rt.ram.w32(o + 0x60 + 4 * i, v));
  for (const a of [0x84, 0x88, 0x8c]) rt.ram.w32(o + a, 0);
};

for (const f of files) {
  const id = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const probe = fresh(f);
  if (!probe) {
    console.log(`${id}: no Crash`);
    continue;
  }
  const faults: string[] = [];
  const check = (run: Run, what: string) => {
    for (const x of run.rt.faults) if (!knownFault(id, x)) faults.push(`${what}: ${x}`);
  };
  const crates = nearest(probe, (o) => entryName(probe.rt.entryOf(o)) === "BoxsC").length;
  const enemies = nearest(probe, (o) => probe.rt.solids.category(o) === 0x300).length;
  const line: string[] = [];

  // land: Crash dropped onto a crate
  let landed = 0, reacted = 0, missed = 0;
  for (let k = 0; k < crates; k++) {
    const run = fresh(f)!;
    const { rt, player } = run;
    const ram = rt.ram;
    const crate = nearest(run, (o) => entryName(rt.entryOf(o)) === "BoxsC")[k];
    const c = pos(rt, crate);
    const state0 = ram.r32(crate + 0x1c);
    place(rt, player, [c[0], c[1] + 0x40000, c[2]]);
    let on = false, top = 0;
    for (let i = 0; i < 60 && alive(rt, player); i++) {
      run.frame(0);
      // the boxes the crate registered this frame (it updates before Crash: lists 0-5 come before his list 6)
      const boxes = alive(rt, crate) ? boxesOf(rt, crate) : [];
      const floorObj = ram.r32(ram.r32(player + 8) + 0x48);
      if (!on && ram.r32(player + 0xa8) & 0x200000 && floorObj === crate) {
        on = true;
        top = ram.r32(player + 0x64);
        const tops = boxes.map((b) => b[4] + 2);
        if (!tops.includes(top)) bad(`${id}: Crash landed on crate ${k} at y ${top}, its box tops + 2 are ${tops.join(", ")}`);
      }
      // never inside a crate that is a floor (+0xAC & 0x20000) while falling onto it with world collision (Crash's
      // +0xAC & 8; he loses it when he dies, and crates are not solid while he rides the bear in levels 1D and 22)
      const solidNow = alive(rt, crate) && ram.r32(crate + 0xac) & 0x20000 && ram.r32(player + 0xac) & 8;
      if (!on && solidNow && ram.r32(player + 0x88) <= 0) {
        for (const b of boxes) {
          const p = pos(rt, player);
          if (b[0] < p[0] && p[0] < b[3] && b[2] < p[2] && p[2] < b[5] && b[1] + 0x2000 < p[1] && p[1] < b[4] - 0x2000) {
            bad(`${id}: Crash fell into crate ${k} (y ${p[1]}, box ${b[1]}..${b[4]})`);
            break;
          }
        }
      }
      if (on && (!alive(rt, crate) || ram.r32(crate + 0x1c) !== state0)) break;
    }
    if (on) landed++;
    else missed++;
    if (!alive(rt, crate) || ram.r32(crate + 0x1c) !== state0) reacted++;
    check(run, `land ${k}`);
  }
  totals.land[0] += landed; totals.land[1] += reacted; totals.land[2] += missed; totals.land[3] += crates;
  line.push(`land ${landed}/${crates} (reacted ${reacted}, out of reach ${missed})`);

  // push: Crash walking into a crate from the -x side
  let stopped = 0, pushMissed = 0;
  for (let k = 0; k < crates; k++) {
    const run = fresh(f)!;
    const { rt, player } = run;
    const ram = rt.ram;
    const crate = nearest(run, (o) => entryName(rt.entryOf(o)) === "BoxsC")[k];
    const c = pos(rt, crate);
    place(rt, player, [c[0] - 0x20000, c[1], c[2]]);
    let hit = false;
    for (let i = 0; i < 40 && alive(rt, player) && alive(rt, crate); i++) {
      run.frame(RIGHT);
      if (ram.r32(player + 0x58) === crate) hit = true;
      const mine = crashBox(rt, player);
      // a crate that is a wall (+0xAC & 0x10000) goes into the wall map as its box minus its inset (+0x128), widened
      // by the footprint disc (16 cells of 0x800): while Crash has world collision and is level with it, his centre
      // stays that far out (less a cell or two of rounding). His own box may reach into the crate: it only makes the
      // contact.
      if (!(ram.r32(crate + 0xac) & 0x10000) || !(ram.r32(player + 0xac) & 8)) continue;
      for (const b of boxesOf(rt, crate)) {
        const inset = ram.r32(crate + 0x128);
        const p = pos(rt, player);
        const level = mine[1] < b[4] - 0x2000 && b[1] < mine[4];
        if (level && p[0] < b[0] && p[0] > b[0] + inset - 0x7000) {
          bad(`${id}: Crash walked into crate ${k} (x ${p[0]}, crate ${b[0]}..${b[3]})`);
          i = 99;
          break;
        }
      }
    }
    if (hit) stopped++;
    else pushMissed++;
    check(run, `push ${k}`);
  }
  totals.push[0] += stopped; totals.push[1] += pushMissed; totals.push[2] += crates;
  line.push(`push ${stopped}/${crates} (out of reach ${pushMissed})`);

  // spin: Crash spinning beside an enemy
  let hits = 0, spun = 0;
  for (let k = 0; k < enemies; k++) {
    const run = fresh(f)!;
    const { rt, player } = run;
    const ram = rt.ram;
    const enemy = nearest(run, (o) => rt.solids.category(o) === 0x300)[k];
    const e = pos(rt, enemy);
    const state0 = ram.r32(enemy + 0x1c);
    place(rt, player, [e[0] - 0xc000, e[1], e[2]]);
    for (let i = 0; i < 30 && alive(rt, player); i++) {
      run.frame(i < 4 ? SQUARE : 0);
      if (!alive(rt, enemy) || ram.r32(enemy + 0x1c) !== state0) {
        hits++;
        break;
      }
    }
    spun++;
    check(run, `spin ${k}`);
  }
  totals.spin[0] += hits; totals.spin[1] += spun;
  line.push(`spin ${hits}/${spun}`);

  if (faults.length) bad(`${id}: ${faults.length} script faults, first: ${faults[0]}`);
  console.log(`${id}: ${line.join(", ")}`);
}
const [l, r, m, n] = totals.land;
console.log(`\ncrates landed on ${l}/${n} (reacted ${r}, out of reach ${m}); stopped by ${totals.push[0]}/${totals.push[2]} (out of reach ${totals.push[1]}); enemies reacting to a spin ${totals.spin[0]}/${totals.spin[1]}`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
