// Crash against turned (kind 1) solid boxes, without a browser:  node test/turned.ts <extracted folder> [level ids...]
// (src/gool/solids.ts turnedHeight / sliceBox and collision.ts turnedWalls; CRASH2_RE_NOTES.md, "Solid objects and
// touches"). Only 6 animations on the disc have such boxes: TazOC's platforms in level 03 (Tiny), PlatC (0A, 0D, 23),
// SmasC (0E, 11, 13) and RivOC (19, 20, 21). Per level, every entity whose object registers a kind 1 box (at most 4)
// gets two fresh runs (the player spawned and warped in as in test/touch.ts, then that entity spawned where the level
// puts it, Crash moved to its zone):
//   land - Crash dropped from above the middle of the box. When he lands on it (it is his floor object, data +0x48)
//          he must stand on the turned face under him + 2 (solid_box_height 8002A8D0 for kind 1, then the floor
//          step's + 1; + 0x19000 more on a +0xAC & 0x400000 platform) and never fall into the box.
//   push - Crash walking into the box at its own height from 0x20000 before its -x side. His centre must never get
//          inside the turned box (less 0x1000) while he has world collision and the object is a wall
//          (collide_object_walls_turned 8002CC50); counted when it becomes his contact (+0x58).
// Objects whose box Crash never reaches (the level in the way, nothing to stand on before it) count as out of reach.
// Script faults fail the run, except the known ones (test/known.ts).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { GoolRuntime, G } from "../src/gool/runtime.ts";
import { NONE } from "../src/gool/solids.ts";
import { knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/turned.ts <extracted folder> [level hex ids...]");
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

const TYPES = ["TazOC", "PlatC", "SmasC", "RivOC"];
const PER_LEVEL = 4;
const WARM_UP = 150;
const RIGHT = 0x2000;
let problems = 0;
const bad = (what: string) => {
  problems++;
  if (problems <= 40) console.log("PROBLEM " + what);
};
const totals = { objects: 0, landed: 0, landMissed: 0, stopped: 0, pushMissed: 0, kind1Frames: 0 };

interface Run {
  rt: GoolRuntime;
  player: number;
  frame(pad: number): void;
}

/** A fresh run of level `f` past the warp-in (the player and his start zone only), or null without Crash. */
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
  const run: Run = {
    rt,
    player,
    frame(pad: number) {
      rt.physics.setPad(pad);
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
const place = (rt: GoolRuntime, o: number, p: number[]) => {
  p.forEach((v, i) => rt.ram.w32(o + 0x60 + 4 * i, v));
  for (const a of [0x84, 0x88, 0x8c]) rt.ram.w32(o + a, 0);
};
/** The object's kind 1 entry on the solid list this frame, or 0. */
function turnedEntry(rt: GoolRuntime, o: number): number {
  for (let i = 0; i < rt.solids.count; i++) {
    const e = rt.solids.entry(i);
    if (rt.ram.r32(e + 4) === o && (rt.ram.r32(e) & 7) === 1) return e;
  }
  return 0;
}
/** Is point p inside entry e's turned box, less `margin` on every side? (corner = matrix · local / 0x1000 + position) */
function insideTurned(rt: GoolRuntime, e: number, p: number[], margin: number): boolean {
  const ram = rt.ram;
  const b = rt.solids.box8(e);
  const at = [0, 1, 2].map((i) => ram.r32(e + 0x20 + 4 * i));
  const data = ram.r32(ram.r32(e + 4) + 8);
  const m = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ram.s16(data + 2 * i));
  const d = [0, 1, 2].map((i) => p[i] - at[i]);
  // the matrix may carry the object's scale: invert it
  const [a, b1, c, e1, f1, g, h, i1, j] = m;
  const det = a * (f1 * j - g * i1) - b1 * (e1 * j - g * h) + c * (e1 * i1 - f1 * h);
  if (!det) return false;
  const inv = [
    f1 * j - g * i1, c * i1 - b1 * j, b1 * g - c * f1,
    g * h - e1 * j, a * j - c * h, c * e1 - a * g,
    e1 * i1 - f1 * h, b1 * h - a * i1, a * f1 - b1 * e1,
  ].map((v) => v / det);
  const local = [0, 1, 2].map((r) => 4096 * (inv[3 * r] * d[0] + inv[3 * r + 1] * d[1] + inv[3 * r + 2] * d[2]));
  return [0, 1, 2].every((i) => b[i] + margin < local[i] && local[i] < b[i + 3] - margin);
}

/** The (zone, index) of every entity in the level whose object uses one of TYPES, as a fresh run spawns them. */
function candidates(f: string): { zone: number; n: number; type: string }[] {
  const run = fresh(f);
  if (!run) return [];
  const { rt } = run;
  const ram = rt.ram;
  const out: { zone: number; n: number; type: string }[] = [];
  for (const e of loadNsf(new Uint8Array(readFileSync(f))).entries.values()) {
    if (e.type !== 7) continue;
    const z = rt.zone(e.eid);
    const count = ram.r32(ram.r32(z + 0x10) + 0x18c);
    for (let n = 0; n < count; n++) {
      const o = rt.spawnEntity(z, n);
      if (!(o < -0xfe)) continue;
      const type = entryName(rt.entryOf(o));
      if (o !== run.player) rt.kill(o, false);
      if (TYPES.includes(type)) out.push({ zone: e.eid, n, type });
    }
  }
  return out;
}

/** A fresh run with the candidate spawned and Crash moved into its zone; null when it does not spawn. */
function setUp(f: string, c: { zone: number; n: number }): (Run & { obj: number }) | null {
  const run = fresh(f)!;
  const { rt, player } = run;
  const ram = rt.ram;
  const z = rt.zone(c.zone);
  const obj = rt.spawnEntity(z, c.n);
  if (!(obj < -0xfe)) return null;
  rt.enterZone(z);
  ram.w32(player + 0x18, z);
  place(rt, player, pos(rt, obj));
  // a few frames for the object to settle into its first state and register its box
  for (let i = 0; i < 4; i++) run.frame(0);
  return { ...run, obj };
}

for (const f of files) {
  const id = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const all = candidates(f);
  if (!all.length) continue;
  const faults: string[] = [];
  const check = (run: Run, what: string) => {
    for (const x of run.rt.faults) if (!knownFault(id, x)) faults.push(`${what}: ${x}`);
  };
  const line: string[] = [];
  let tested = 0;
  for (const c of all) {
    if (tested >= PER_LEVEL) break;
    // land
    const a = setUp(f, c);
    if (!a) continue;
    const { rt, player, obj } = a;
    const ram = rt.ram;
    let e = turnedEntry(rt, obj);
    if (!e) {
      check(a, `${c.type} ${c.n}`);
      continue;
    }
    tested++;
    totals.objects++;
    // the tops the floor test (collide_object_floors) finds on this object's turned box during the frame
    const tops: number[] = [];
    const height = rt.solids.boxHeight.bind(rt.solids);
    rt.solids.boxHeight = (en, q, top, vertical, lo, hi, slope) => {
      const r = height(en, q, top, vertical, lo, hi, slope);
      if (top && vertical && r !== NONE && ram.r32(en + 4) === obj && (ram.r32(en) & 7) === 1) tops.push(r);
      return r;
    };
    const w = rt.solids.worldBox(e);
    place(rt, player, [(w[0] + w[3]) >> 1, w[4] + 0x40000, (w[2] + w[5]) >> 1]);
    let on = false, onAt = "";
    for (let i = 0; i < 60 && alive(rt, player) && alive(rt, obj); i++) {
      tops.length = 0;
      a.frame(0);
      e = turnedEntry(rt, obj);
      if (e) totals.kind1Frames++;
      if (!e) continue;
      const p = pos(rt, player);
      const floorObj = ram.r32(ram.r32(player + 8) + 0x48);
      if (!on && ram.r32(player + 0xa8) & 0x200000 && floorObj === obj) {
        on = true;
        const lift = ram.r32(obj + 0xac) & 0x400000 ? 0x19000 : 0;
        onAt = `on its face at y ${p[1]}`;
        if (!tops.some((t) => p[1] === t + 2 || p[1] === t + 2 + lift))
          bad(`${id}: Crash landed on ${c.type} ${c.n} at y ${p[1]}, the turned face tops found this frame are ${tops.join(", ") || "none"}`);
      }
      if (!on && ram.r32(obj + 0xac) & 0x20000 && ram.r32(player + 0xac) & 8 && ram.r32(player + 0x88) <= 0 && insideTurned(rt, e, p, 0x2000))
        bad(`${id}: Crash fell into ${c.type} ${c.n} at ${p.join(", ")}`);
    }
    if (on) totals.landed++;
    else totals.landMissed++;
    check(a, `land ${c.type} ${c.n}`);

    // push
    const b = setUp(f, c);
    let hit = false;
    if (b) {
      const e2 = turnedEntry(b.rt, b.obj);
      if (e2) {
        const w2 = b.rt.solids.worldBox(e2);
        place(b.rt, b.player, [w2[0] - 0x20000, w2[1], (w2[2] + w2[5]) >> 1]);
        for (let i = 0; i < 40 && alive(b.rt, b.player) && alive(b.rt, b.obj); i++) {
          b.frame(RIGHT);
          if (b.rt.ram.r32(b.player + 0x58) === b.obj) hit = true;
          const e3 = turnedEntry(b.rt, b.obj);
          if (!e3 || !(b.rt.ram.r32(b.obj + 0xac) & 0x10000) || !(b.rt.ram.r32(b.player + 0xac) & 8)) continue;
          if (b.rt.ram.r32(b.obj + 0xa8) & 0x4000) continue; // he stands on it now
          const p = pos(b.rt, b.player);
          if (insideTurned(b.rt, e3, p, 0x1000)) {
            bad(`${id}: Crash walked into ${c.type} ${c.n} at ${p.join(", ")}`);
            break;
          }
        }
      }
      check(b, `push ${c.type} ${c.n}`);
    }
    if (hit) totals.stopped++;
    else totals.pushMissed++;
    line.push(`${c.type} ${c.n}: ${on ? onAt : "not landed on"}, ${hit ? "stopped him" : "not reached walking"}`);
  }
  if (faults.length) bad(`${id}: ${faults.length} script faults, first: ${faults[0]}`);
  console.log(`${id}: ${all.length} candidates; ${line.join("; ") || "none registered a turned box"}`);
}
console.log(
  `\n${totals.objects} objects with a turned box (${totals.kind1Frames} frames registered); landed on ${totals.landed} (out of reach ${totals.landMissed}); stopped Crash ${totals.stopped} (not reached ${totals.pushMissed})`,
);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
