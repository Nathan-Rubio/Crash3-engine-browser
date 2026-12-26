// Wins a boss fight by searching from saved states, pressing only the pad's buttons:
//   node tools/bossfight.ts <extracted folder> <03|04|05|06|07> [seconds] [seed] [out.json] [start=file] [cut=N]
// 03 Dingodile, 04 N. Tropy, 05 N. Gin, 06 Tiny, 07 Cortex. The bar on the screen (BosBC state 1) points at the boss, whose
// health is v41 (v57 for N. Gin; his second ship's six guns also have 20 each in v41). Every loss of health starts a new
// phase; places are kept by phase and by time in it, and the search goes on mostly from the last phases. The result
// is a list of pad words, one a frame, which test/playthrough.ts plays again. start= goes on from the first N frames of
// such a list. 03 and 06 take about 10 seconds; 07 one minute or more; 04 and 05
// several minutes: run several seeds, then go on from the best with start=.
import { readFileSync, writeFileSync } from "node:fs";
import { entryName } from "../src/nsf.ts";
import { G, open } from "./savestate.ts";

const words = process.argv.slice(2);
const opt: Record<string, string | undefined> = Object.fromEntries(words.filter((w) => w.includes("=")).map((w) => w.split("=")));
const [dir, id, secs = "60", seedArg = "1", out = `${id}.json`] = words.filter((w) => !w.includes("="));
if (!id) {
  console.log("usage: node tools/bossfight.ts <extracted folder> <03|04|05|06|07> [seconds] [seed] [out.json] [start=file] [cut=N]");
  process.exit(2);
}
const { ram, rt, snap, step } = open(dir, id);
const FLYING = id === "05";
let seed = Number(seedArg) * 7919 + 1;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed >>> 8) / 0x800000;
};
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length) % a.length];
const LEFT = 0x8000, DOWN = 0x4000, RIGHT = 0x2000, UP = 0x1000, SQUARE = 0x80, X = 0x40, CIRCLE = 0x20, TRIANGLE = 0x10;
const DIRS = [UP, UP | RIGHT, RIGHT, RIGHT | DOWN, DOWN, DOWN | LEFT, LEFT, LEFT | UP];
const me = () => ram.r32(G.player);
const state = (o: number) => ram.r32(o + 0x1c);
/** From the player to an object, in world units. */
const to = (o: number) => [0x60, 0x64, 0x68].map((k) => (ram.r32(o + k) - ram.r32(me() + k)) / 256);
const boss = () => {
  for (const o of rt.objects()) if (entryName(rt.entryOf(o)) === "BosBC" && state(o) === 1) return ram.r32(o + 0x50);
  return 0;
};
const gun = (o: number) => [27, 28, 39, 40, 41, 42].includes(state(o)) && entryName(rt.entryOf(o)) === "NGinC";
const health = (last: number) => {
  const b = boss();
  if (!b) return last;
  if (!FLYING) return ram.r32(b + 0xe4);
  let h = ram.r32(b + 0x124);
  if (state(b) >= 9) for (const o of rt.objects()) if (gun(o)) h += ram.r32(o + 0xe4);
  return h;
};
/** Coco's health in the ship; the others die at one hit. */
const life = () => (FLYING ? ram.r32(me() + 0xe4) >> 8 : 0);
const won = () => ram.r32(G.nextLevelId) !== -1;
const dead = () => {
  if (FLYING && [37, 42].includes(state(me()))) return true;
  const mask = ram.r32(G.updateMask);
  return !(mask & 2) && !(mask & 0x40000000);
};

// N. Gin: turns at a part of his ship and fires, as test/flight.ts does; `focus` prefers parts already hit
let passing = false, lock = 0, focus = 300;
const aim = () => {
  let target = 0, near = Infinity, cost = Infinity;
  for (const o of rt.objects()) {
    if (![27, 28, 29, 32, 33, 34, 35, 39, 40, 41, 42, 46, 47, 48].includes(state(o)) || entryName(rt.entryOf(o)) !== "NGinC") continue;
    const far = Math.hypot(...to(o)), c = far + focus * ram.r32(o + 0xe4) - (o === lock ? 1500 : 0);
    if (c < cost) [cost, near, target] = [c, far, o];
  }
  lock = target;
  if (!target) return 0;
  const [x, y, z] = to(target);
  const yaw = (Math.atan2(x, z) * 2048) / Math.PI, pitch = (Math.atan2(y, Math.hypot(x, z)) * 2048) / Math.PI;
  const off = ((((yaw - ram.r32(me() + 0x70) + 6144) % 4096) + 4096) % 4096) - 2048;
  if (near < 3500 && Math.abs(off) > 400) passing = true;
  if (near > 6000 || Math.abs(off) < 250) passing = false;
  let pad = 0;
  if (!passing && Math.abs(off) > 50) pad |= off > 0 ? LEFT : RIGHT;
  const climb = pitch + ((ram.r32(me() + 0x6c) << 20) >> 20);
  if (Math.abs(climb) > 40) pad |= climb > 0 ? DOWN : UP;
  if (Math.abs(off) < 120) pad |= CIRCLE;
  return pad;
};

type Place = { save: ReturnType<typeof snap.save>; prev: Place | null; pads: number[]; frames: number; hp: number; t: number; phase: number; tries: number; far: number; life: number };
const phases = new Map<number, Map<number, Place[]>>();
const t0 = Date.now(), clock = () => ((Date.now() - t0) / 1000).toFixed(0);
let front: Place | null = null, deaths = 0;
const keep = (prev: Place | null, pads: number[], hp: number, t: number, phase: number) => {
  const b = boss();
  const p: Place = { save: snap.save(), prev, pads, frames: (prev?.frames ?? 0) + pads.length, hp, t, phase, tries: 0, far: b ? Math.hypot(to(b)[0], to(b)[2]) : 9000, life: life() };
  let times = phases.get(phase);
  if (!times) {
    phases.set(phase, (times = new Map()));
    if (!FLYING || phase % 10 === 0) console.log(`${clock()}s: phase ${phase}, health ${hp}, frame ${p.frames}`);
  }
  const at = Math.floor(t / 20), list = times.get(at) ?? [];
  times.set(at, list);
  if (list.length < 25) list.push(p);
  else {
    const i = Math.floor(rnd() * 25);
    if (list[i].tries > 3) list[i] = p;
  }
  if (!front || phase > front.phase || (phase === front.phase && t > front.t)) front = p;
  return p;
};
const pads: number[] = new Array(10).fill(0);
for (const p of pads) step(p);
let from = keep(null, pads, 0, 0, 0);
if (opt.start) {
  let hp = 0, t = 0, phase = 0, run: number[] = [];
  for (const pad of (JSON.parse(readFileSync(opt.start, "utf8")).pads as number[]).slice(10, Number(opt.cut ?? 1e9))) {
    step(pad);
    if (won() || dead()) break;
    run.push(pad);
    t++;
    const h = health(hp);
    if (h !== hp) (hp = h), phase++, (t = 0);
    if (!t || run.length >= 20) (from = keep(from, run, hp, t, phase)), (run = []);
  }
}
const choose = () => {
  const top = Math.max(...phases.keys());
  let phase = top;
  if (FLYING && top > 8) phase = Math.max(7, top - Math.floor(rnd() * rnd() * 30)); // his second ship: many small steps
  else while (rnd() < (FLYING ? 0.4 : 0.12) && phases.has(phase - 1)) phase--;
  const times = phases.get(phase)!, keys = [...times.keys()];
  const seek = id === "04" && rnd() < 0.5; // N. Tropy: over the blocks to him
  let best: Place | null = null, score = Infinity;
  for (let k = 0; k < (seek ? 40 : 10); k++) {
    const p = pick(times.get(pick(keys.length > 12 && rnd() < 0.5 ? keys.slice(-12) : keys))!);
    const s = p.tries * (FLYING ? 2 : seek ? 0.4 : 1) - p.life / 3 + (seek ? p.far / 400 : 0) + 2 * rnd() + (p.t > 3000 ? 50 : 0);
    if (s < score) [score, best] = [s, p];
  }
  return best!;
};
let end: { prev: Place; pads: number[] } | null = null;
search: while (Date.now() - t0 < Number(secs) * 1000) {
  let p = choose(), run: number[] = [], dir = 0, { hp, t, phase } = p;
  p.tries++;
  snap.load(p.save);
  focus = pick([0, 100, 300, 1000]);
  turn: for (let move = 0; move < 14; move++) {
    const r = rnd(), b = boss();
    if (r < 0.45) dir = pick(DIRS);
    else if (r < 0.75) dir = 0;
    if (b && rnd() < 0.25) dir = DIRS[Math.round((Math.atan2(to(b)[0], -to(b)[2]) * 4) / Math.PI + 8) % 8]; // at the boss
    const how = rnd(), a = rnd(), frames = 4 + Math.floor(rnd() * 28), at = Math.floor(rnd() * 5), hold = 2 + Math.floor(rnd() * 14);
    for (let f = 0; f < frames; f++) {
      let pad = dir;
      if (FLYING) {
        if (!b) pad = f < 3 && a < 0.4 ? TRIANGLE : 0;
        else if (how < 0.55) pad = aim();
        else if (how < 0.8) pad = (aim() & CIRCLE) | dir;
        else pad |= CIRCLE | (a < 0.3 && f < 3 ? SQUARE : 0) | (a > 0.7 ? X : 0);
      } else if (a < 0.35) {
        if (f >= at && f < at + hold) pad |= X;
        if (a < 0.12 && f >= at + hold + 3 && f < at + hold + 6) pad |= SQUARE;
      } else if (a < 0.62) {
        if (f >= at && f < at + 3) pad |= SQUARE;
      } else if (a < 0.7) {
        if (f >= at && f < at + 3) pad |= CIRCLE;
        if (f > at + 7 && f < at + 7 + hold) pad |= X;
      } else if (a < 0.75 && f < 3) pad |= TRIANGLE;
      run.push(pad);
      t++;
      step(pad);
      if (won()) {
        end = { prev: p, pads: run };
        break search;
      }
      if (dead()) {
        deaths++;
        break turn;
      }
      const h = health(hp);
      if (h === hp || (FLYING && h > hp && phase > 0 && h - hp < 0x100)) continue;
      (hp = h), (t = 0), phase++;
      (p = keep(p, run, hp, t, phase)), (run = []);
    }
    if (run.length) (p = keep(p, run, hp, t, phase)), (run = []);
  }
}
const all: number[][] = end ? [end.pads] : [];
for (let p: Place | null = end ? end.prev : front; p; p = p.prev) all.unshift(p.pads);
writeFileSync(out, JSON.stringify({ id, won: !!end, pads: all.flat() }));
console.log(`${id}: ${end ? `won, next level ${ram.r32(G.nextLevelId).toString(16)}` : `not won, health ${front!.hp}`} after ${all.flat().length} frames; ${clock()} seconds, ${deaths} deaths, ${rt.faults.length} faults ${rt.faults[0] ?? ""}; not ported: ${[...rt.missing.keys()].join(" ") || "nothing"}`);
