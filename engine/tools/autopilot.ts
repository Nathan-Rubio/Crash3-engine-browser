// Plays a level to its exit by searching from saved states, pressing only the pad's buttons:
//   node tools/autopilot.ts <extracted folder> <level hex id> [seconds] [seed] [out.json] [name=value ...]
// It saves the whole engine at places it reaches, goes back to one of them (mostly near the exit), presses random buttons
// for a while, and keeps the new places that are nearer to the exit along the zones' camera paths. The result is a list
// of pad words, one a frame, which test/playthrough.ts plays again. Works for the levels with an exit portal (WEfOC
// subtype 8): on foot, swimming and riding along the camera paths; on the jet ski along the shortest way through the
// sea's wall map (seachart.ts), first to the ! crate where nitro crates close the exit (21 and 27). Options, for levels where it gets stuck:
//   exit=1       the second nearest exit (1C: the nearest one is behind crates that cannot be passed)
//   pen=N        how much a place loses for each try from it (default 60; 200 to 600 leaves dead ends sooner)
//   death=N      the same for each try that died
//   ride=N       how much riding an animal is worth (26 needs the baby dinosaur)
//   doomed=a,b   player states that count as dead (18: 65,67,69, caught by the flood; on the jet ski 64, blown up)
//   phase=N      places also differ by the game's timer, in steps of N frames, 6 of them (18: 50, the flood's 300)
//   wait=N       at places where he can wait N frames, also keeps the moments of that wait (18: 300)
//   speed=N      what a frame of the flood's cycle is worth (18: 60); fast=1 more slide jumps
//   start=file cut=N   goes on from the first N frames of a recording
// The same seed does not find the same run twice: it depends on the time the computer gives it.
import { readFileSync, writeFileSync } from "node:fs";
import { sailing } from "./seachart.ts";
import { E, G, open } from "./savestate.ts";

const words = process.argv.slice(2);
const opt: Record<string, string | undefined> = Object.fromEntries(words.filter((w) => w.includes("=")).map((w) => w.split("=")));
const [dir, id, secs = "60", seedArg = "1", out = `${id}.json`] = words.filter((w) => !w.includes("="));
if (!id) {
  console.log("usage: node tools/autopilot.ts <extracted folder> <level hex id> [seconds] [seed] [out.json] [name=value ...]");
  process.exit(2);
}

const L = open(dir, id); const { ram, rt, camera } = L;
let seed = Number(seedArg) * 7919 + 1; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) / 0x800000; };
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length) % a.length];
// graph of path points
type N = { p: number[]; to: [N, number][]; d: number; path: any; i: number };
const nodes: N[] = [], byPath = new Map<any, N[]>();
const find = (it: any, pid: number, elem: number) => E.propertyFind(it.bytes, it.list, pid, 0, elem, 2)?.values;
for (const z of L.zones.values()) for (const p of z.paths) {
  const list: N[] = [];
  for (let i = 0; i < Math.max(1, p.points); i++) { const v = find(p.items[0], 0x4b, i); if (!v) break; list.push({ p: [0, 1, 2].map((a) => z.origin[a] + v[a]), to: [], d: Infinity, path: p, i }); }
  byPath.set(p, list); nodes.push(...list);
}
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const join = (a: N, b: N, extra = 0) => { const d = dist(a.p, b.p) + extra; a.to.push([b, d]); b.to.push([a, d]); };
for (const l of byPath.values()) for (let i = 1; i < l.length; i++) join(l[i - 1], l[i]);
const sp = camera.path, zn = camera.zone, pr = camera.progress;
for (const [path, l] of byPath) if (l.length) for (const dir of [1, 0]) {
  const s = (camera as any).links({ zone: path.zone, path, progress: dir ? 0 : (path.points - 1) << 8, dir }, true);
  for (const t of s) { const tl = byPath.get(t.path); if (tl?.length) join(dir ? l[0] : l[l.length - 1], t.progress ? tl[tl.length - 1] : tl[0]); }
}
const exits = L.ents.filter((e: any) => e.type === 0x1e && e.sub === 8);
const reach = () => { // which exit is on the start's graph; the one that is farthest from the start
  const from = (n: N) => { for (const m of nodes) m.d = Infinity; n.d = 0; const q: N[] = [n]; while (q.length) { q.sort((a, b) => b.d - a.d); const c = q.pop()!; for (const [m, d] of c.to) if (c.d + d < m.d) { m.d = c.d + d; q.push(m); } } };
  from(byPath.get(camera.path)![Math.min(byPath.get(camera.path)!.length - 1, camera.progress >> 8)]);
  const c = exits.map((e: any) => { const cand = nodes.filter((n) => n.path.zone === e.zone || e.zone.neighbours.includes(n.path.zone.eid)); const n = cand.sort((a, b) => dist(a.p, e.pos) - dist(b.p, e.pos))[0]; return { e, n, d: n?.d ?? Infinity }; });
  console.log(id, "exits", c.map((x) => `${x.e.zone.name} ${x.e.pos} dist ${x.d.toFixed(0)}`).join(" | "), "points", nodes.length, "reached", nodes.filter((n) => n.d < Infinity).length);
  const best = c.filter((x) => x.d < Infinity).sort((a, b) => a.d - b.d); const t = best[Number(opt.exit ?? 0)] ?? c[0];
  from(t.n); return t;
};
const FREE = !byPath.get(camera.path)?.length; // the open sea: straight to the exit
const goal: any = FREE ? { e: exits[0], n: null } : reach();
const me = () => ram.r32(G.player);
const pos = () => { const p = me(); return [0x60, 0x64, 0x68].map((o) => ram.r32(p + o) / 256); };
// the jet ski: how far it still has to sail, and the way there
type Chart = ReturnType<typeof sailing>;
const crate = L.ents.find((e: any) => e.type === 0x22 && e.sub === 24); // breaking it sets bit 1 of g[139]
const closed = crate && L.ents.filter((e: any) => e.type === 0x22 && e.sub === 18 && Math.hypot(e.pos[0] - exits[0].pos[0], e.pos[2] - exits[0].pos[2]) < 4000).length >= 3;
let toExit: Chart, toCrate: Chart, after = 0;
let chart: Chart, target: any;
/** Picks the chart for where he is in the level; returns what comes after its target. */
const leg = () => {
  if (!toExit) {
    toExit = sailing(ram, exits[0].pos);
    if (closed) {
      toCrate = sailing(ram, crate!.pos);
      after = 50000 + Math.min(toExit.dist[((crate!.pos[2] >> 10) << 8) + (crate!.pos[0] >> 10)], 3e6);
    }
  }
  const first = closed && !(ram.r32((0x80068ef8 + 4 * 139) | 0) & 2);
  chart = first ? toCrate : toExit;
  target = first ? crate : exits[0];
  return first ? after : 0;
};
const square = () => ((pos()[2] >> 10) << 8) + (pos()[0] >> 10);
const middle = (c: number) => [((c & 255) + 0.5) * 1024 - pos()[0], ((c >> 8) + 0.5) * 1024 - pos()[2]];
const sail = () => {
  const rest = leg(), p = pos();
  if (chart.dist[square()] < 5000) return rest + Math.hypot(p[0] - target.pos[0], p[2] - target.pos[2]);
  const c = chart.ahead(square(), 1);
  return chart.dist[c] === Infinity ? 9e6 : rest + chart.dist[c] + Math.hypot(...middle(c));
};
const steer = () => {
  leg();
  const p = pos(), [x, z] = chart.dist[square()] < 5000 ? [target.pos[0] - p[0], target.pos[2] - p[2]] : middle(chart.ahead(square(), 4));
  const off = ((((Math.atan2(x, z) * 2048) / Math.PI - ram.r32(me() + 0x70)) % 4096) + 6144) % 4096 - 2048;
  return Math.abs(off) < 100 ? 0 : off > 0 ? LEFT : RIGHT;
};
function progress(): number {
  if (FREE) return sail();
  const p = pos(); let best = Infinity, val = Infinity;
  const l = byPath.get(camera.path) ?? [];
  const ci = Math.min(l.length - 1, camera.progress >> 8); if (ci < 0) return Infinity;
  const cd = l[ci].d;
  for (const n of near(camera.path)) { if (Math.abs(n.d - cd) > 9000) continue; const d = dist(n.p, p); if (d < best) { best = d; val = n.d; } }
  if (cd === Infinity) return Infinity;
  const e = dist(p, goal.e.pos); if (e < 7000) return e - 7000;
  return Math.min(val, 1e9) * 0.5 + cd * 0.5;
}
const nearC = new Map<any, N[]>();
function near(path: any): N[] { let r = nearC.get(path); if (!r) { r = nodes.filter((n) => n.path.zone === path.zone || path.zone.neighbours.includes(n.path.zone.eid)); nearC.set(path, r); } return r; }
const UP = 0x1000, RIGHT = 0x2000, DOWN = 0x4000, LEFT = 0x8000, X = 0x40, SQ = 0x80, O = 0x20;
const DIRS = [UP, UP | RIGHT, RIGHT, RIGHT | DOWN, DOWN, DOWN | LEFT, LEFT, LEFT | UP];
type Cell = { snap: any; val: number; prev: Cell | null; pads: number[]; tries: number; dir: number; len: number; frames: number; key: string };
const cells = new Map<string, Cell>();
const fpath = () => ram.r32(G.updateMask);
const DOOMED = (opt.doomed ?? (FREE ? '64' : '')).split(',').filter(Boolean).map(Number);
const dead = () => { const m = fpath(); if (DOOMED.length && DOOMED.includes(ram.r32(me() + 0x1c))) return true; return !(m & 2) && !(m & 0x40000000); };
const won = () => ram.r32(G.nextLevelId) !== -1;
const key = (val: number) => { const p = pos(); const y = Math.round(p[1] / 300), q = Math.round(val / 250); const o = goal.n; return `${q},${Math.round(p[0] / 350)},${y},${Math.round(p[2] / 350)},${ram.r32(me() + 0x100) >>> 28},${PHASE ? Math.floor(ram.r32(G.gameTimer) / PHASE) % 6 : 0}`; };
const PHASE = Number(opt.phase ?? 0), RIDE = Number(opt.ride ?? 0);
const WAIT = Number(opt.wait ?? 0), waited = new Set<string>(); const spot = (val: number) => { const p = pos(); return `${Math.round(p[0] / 500)},${Math.round(p[1] / 300)},${Math.round(p[2] / 500)}`; };
const SPEED = Number(opt.speed ?? 0), FAST = !!opt.fast;
const DEATH = Number(opt.death ?? (FREE ? 300 : 0));
const PEN = Number(opt.pen ?? 60);
let frames = 0, faults = 0, known = 0;
for (let i = 0; i < 230; i++) L.step(0);
const first: Cell = { snap: L.snap.save(), val: progress(), prev: null, pads: new Array(230).fill(0), tries: 0, dir: UP, len: 0, frames: 230, key: "s" };
cells.set("s", first);
const t0 = Date.now(); let best = first, win: Cell | null = null, lastBest = t0, deaths = 0, runs = 0;
const order: Cell[] = [first]; // sorted by val
const insert = (c: Cell) => { (c as any).tc = SPEED ? (ram.r32((0x80068ef8 + 4 * 194) | 0) % 300 + 10) % 300 : 0; let a = 0, b = order.length; while (a < b) { const m = (a + b) >> 1; if (order[m].val < c.val) a = m + 1; else b = m; } order.splice(a, 0, c); if (order.length > 1500) { const g = order.pop()!; if (g !== best) g.snap = null; } };
// WAIT: a place where he can wait that long without dying gives cells for every moment of the wait
const probe = (cell: Cell) => {
  if (!WAIT || waited.has(spot(cell.val))) return;
  const extra: Cell[] = []; let q: number[] = [], prev = cell, ok = true;
  for (let i = 1; i <= WAIT; i++) { L.step(0); frames++; q.push(0); if (dead() || won()) { ok = false; break; } if (i % 20 === 0) { const e: Cell = { snap: L.snap.save(), val: progress(), prev, pads: q, tries: 0, dir: cell.dir, len: 0, frames: prev.frames + 20, key: cell.key + ",w" + i }; extra.push(e); prev = e; q = []; } }
  L.snap.load(cell.snap); if (!ok || Math.abs(extra[extra.length - 1].val - cell.val) > 600) return;
  waited.add(spot(cell.val)); console.log('safe at frame', cell.frames, 'left', cell.val.toFixed(0), pos().map((v) => v.toFixed(0)).join()); for (const e of extra) { cells.set(e.key, e); insert(e); }
};
let report = t0;
if (opt.start) { // goes on from a recorded run, with a save every 45 frames
  const all: number[] = JSON.parse(readFileSync(opt.start, "utf8")).pads.slice(230, Number(opt.cut ?? 1e9)); let from = first, pads: number[] = [];
  for (const q of all) { L.step(q); pads.push(q); if (pads.length >= 45 && !dead() && ram.r32(me() + 0xa8) & 1) { const val = progress(); const c: Cell = { snap: L.snap.save(), val, prev: from, pads, tries: 0, dir: q & 0xf000, len: 0, frames: from.frames + pads.length, key: key(val) }; if (!cells.has(c.key)) { cells.set(c.key, c); insert(c); } from = c; pads = []; if (val < best.val) best = c; if (val < 60000) probe(c); } } console.log('waits', waited.size);
}
while (Date.now() - t0 < Number(secs) * 1000 && !win) {
  // mostly near the front, the less tried first
  const pool = Math.min(order.length, rnd() < 0.7 ? 250 : 1500); let c = order[Math.floor(rnd() * pool)], sc = Infinity;
  for (let k = 0; k < 24; k++) { const o = order[Math.floor(rnd() * rnd() * pool)], s = o.val + PEN * o.tries * (1 + 2 * rnd()) + DEATH * ((o as any).dead ?? 0) + SPEED * ((o as any).tc ?? 0); if (s < sc) { sc = s; c = o; } }
  c.tries++; runs++;
  L.snap.load(c.snap);
  let dir = c.dir, pads: number[] = [], from = c, idle = 0;
  const macros = 6 + Math.floor(rnd() * 8);
  outer: for (let m = 0; m < macros; m++) {
    const r = rnd();
    if (r < (FAST ? 0.12 : 0.35)) dir = pick(DIRS); else if (r < (PHASE ? 0.5 : 0.42)) dir = 0; else if (r < 0.6 && dir) { const k = DIRS.indexOf(dir); dir = DIRS[(k + pick([1, 7])) % 8]; }
    const n = 3 + Math.floor(rnd() * rnd() * 45);
    const a = FAST && rnd() < 0.45 ? 0.7 : rnd(), hold = 2 + Math.floor(rnd() * 14), at = Math.floor(rnd() * 6), dbl = rnd() < 0.35 ? hold + 3 + Math.floor(rnd() * 12) : 1e9;
    const sea = rnd(), gas = rnd() < 0.8;
    for (let f = 0; f < n; f++) {
      let pad = dir;
      if (FREE) pad = (sea < 0.7 ? steer() : dir & 0xa000) | (gas || f % 40 > 25 ? X : 0) | (a > 0.95 && f < 4 ? SQ : 0);
      else if (a < 0.45) { if (f >= at && f < at + hold) pad |= X; if (f >= dbl && f < dbl + 6) pad |= rnd() < 0.5 ? SQ : X; }
      else if (a < 0.62) { if (f >= at && f < at + 3) pad |= SQ; }
      else if (a < 0.72) { if (f >= at && f < at + 4) pad |= O; if (f >= at + 7 && f < at + 7 + hold) pad |= X; }
      pads.push(pad); frames++;
      try { L.step(pad); } catch (e) { const all: number[][] = [pads]; for (let q: Cell | null = from; q; q = q.prev) all.unshift(q.pads); faults++; console.log('FAULT', String(e).slice(0, 200), 'in', out + '.fault'); writeFileSync(out + '.fault', JSON.stringify({ id, pads: all.flat() })); break outer; }
      if (rt.faults.length > known) { known = rt.faults.length; const all: number[][] = [pads]; for (let q: Cell | null = from; q; q = q.prev) all.unshift(q.pads); writeFileSync(out + '.fault', JSON.stringify({ id, pads: all.flat() })); console.log("SCRIPT", rt.faults[rt.faults.length - 1].slice(0, 200)); }
      if (won()) { win = { snap: null, val: 0, prev: from, pads, tries: 0, dir, len: 0, frames: from.frames + pads.length, key: "win" }; break outer; }
      if (dead()) { // it may be the exit: let it run
        const st = ram.r32(me() + 0x1c);
        let e = 0; const near = Math.hypot(...pos().map((v, i) => v - goal.e.pos[i])) < 3000;
        if (near) { while (e++ < 900 && !won()) { L.step(0); frames++; pads.push(0); if (!dead()) break; } if (won()) { win = { snap: null, val: 0, prev: from, pads, tries: 0, dir, len: 0, frames: from.frames + pads.length, key: "win" }; } }
        deaths++; for (let q: any = c, w = 1; q && w > 0.05; q = q.prev, w /= 2) q.dead = (q.dead ?? 0) + w; break outer;
      }
    }
    const p = me(); if (!p) break;
    const val = progress() - ([3, 9, 11, 14].includes(ram.r32(p + 0x100) >>> 28) ? RIDE : 0); if (val === Infinity) break;
    if (val > best.val + 12000) break;
    const k = key(val), old = cells.get(k);
    const ground = ram.r32(p + 0xa8) & 1;
    if (!ground && ![2, 9, 10, 11, 14].includes(ram.r32(p + 0x100) >>> 28)) continue; // in the air: it may be falling to its death
    const age = from.frames + pads.length;
    if (!old || (old.snap && (old.val > val + 40 || (old.frames > age + 8 && old.val > val - 60)))) {
      const cell: Cell = { snap: L.snap.save(), val, prev: from, pads, tries: 0, dir, len: 0, frames: from.frames + pads.length, key: k };
      if (old) { const i = order.indexOf(old); if (i >= 0) order.splice(i, 1); }
      cells.set(k, cell); insert(cell);
      if (val < best.val - 30) { best = cell; lastBest = Date.now(); }
      from = cell; pads = [];
      if (val < best.val + 6000) probe(cell);
    } else if (old.snap && rnd() < 0.3) break;
  }
  if (Date.now() - report > 10000) { report = Date.now(); console.log(id, ((report - t0) / 1000).toFixed(0) + "s", "left", best.val.toFixed(0), "cells", cells.size, "deaths", deaths, "runs", runs, "fps", (frames / (report - t0) * 1000).toFixed(0), camera.zone?.name); }
}
const end = win ?? best; const all: number[][] = []; for (let c: Cell | null = end; c; c = c.prev) all.unshift(c.pads);
const pads = all.flat(); writeFileSync(out, JSON.stringify({ id, won: !!win, left: end.val, pads }));
let where = ""; if (!win) { L.snap.load(best.snap); where = `at ${pos().map((v) => v.toFixed(0))} zone ${camera.zone?.name} state ${ram.r32(me() + 0x1c)}`; }
console.log(id, win ? "WON" : "not finished", "left", end.val.toFixed(0), "of", first.val.toFixed(0), "frames", pads.length, "searched", frames, "seconds", ((Date.now() - t0) / 1000).toFixed(0), where, "faults", rt.faults.length, rt.faults[0] ?? "", "missing", [...rt.missing.keys()].join(" "));
