// Plays a level to its exit by searching from saved states, pressing only the pad's buttons:
//   node tools/autopilot.ts <extracted folder> <level hex id> [seconds] [seed] [out.json] [name=value ...]
// It saves the whole engine at places it reaches, goes back to one of them (mostly near the exit), presses random buttons
// for a while, and keeps the new places that are nearer to the exit along the zones' camera paths. The result is a list
// of pad words, one a frame, which test/playthrough.ts plays again. Works for the levels with an exit portal (WEfOC
// subtype 8) that is reached along camera paths: on foot, swimming, riding. Options, for levels where it gets stuck:
//   exit=1       the second nearest exit (1C: the nearest one is behind crates that cannot be passed)
//   pen=N        how much a place loses for each try from it (default 60; 200 to 600 leaves dead ends sooner)
//   death=N      the same for each try that died
//   ride=N       how much riding an animal is worth (26 needs the baby dinosaur)
//   doomed=a,b   player states that count as dead (18: 65,67,69, caught by the flood)
//   phase=N      places also differ by the game's timer, in steps of N frames, 6 of them (18: 50, the flood's 300)
//   wait=N       at places where he can wait N frames, also keeps the moments of that wait (18: 300)
//   speed=N      what a frame of the flood's cycle is worth (18: 60); fast=1 more slide jumps
//   start=file cut=N   goes on from the first N frames of a recording
// The same seed does not find the same run twice: it depends on the time the computer gives it.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";
import * as E from "../src/entity.ts";

const words = process.argv.slice(2);
const opt: Record<string, string | undefined> = Object.fromEntries(words.filter((w) => w.includes("=")).map((w) => w.split("=")));
const [dir, id, secs = "60", seedArg = "1", out = `${id}.json`] = words.filter((w) => !w.includes("="));
if (!id) {
  console.log("usage: node tools/autopilot.ts <extracted folder> <level hex id> [seconds] [seed] [out.json] [name=value ...]");
  process.exit(2);
}

/** Saves and restores the whole engine in place: every object reachable from the root, and the memory. */
class Snapper {
  objs: any[] = []; skip: Set<any>; ram: any; u8: Uint8Array;
  root: any; base: Int32Array | null = null; i32!: Int32Array;
  constructor(root: any, skip: any[]) { this.root = root; this.skip = new Set(skip); this.ram = root.runtime.ram; this.u8 = this.ram.u8; this.skip.add(this.ram); }
  // 4 KB pages that differ from the first save
  pages(top: number): [number, Int32Array][] {
    this.i32 = this.ram.i32;
    if (!this.base) { this.base = this.i32.slice(0, this.u8.length >> 2); }
    const out: [number, Int32Array][] = [], a = this.i32, b = this.base;
    for (let p = 0x4000; p < top >> 2; p += 1024) { let i = p; const e = p + 1024; while (i < e && a[i] === b[i]) i++; if (i < e) out.push([p, a.slice(p, e)]); }
    return out;
  }
  save() {
    const top = this.ram.top;
    const mem = this.pages(top), sp = this.u8.slice(this.u8.length - 0x400);
    const seen = new Set<any>(), rec: any[] = [];
    const stack = [this.root];
    const push = (v: any) => { if (v !== null && typeof v === "object" && !seen.has(v) && !this.skip.has(v)) { seen.add(v); stack.push(v); } };
    seen.add(this.root);
    while (stack.length) {
      const o = stack.pop();
      if (ArrayBuffer.isView(o)) { if (!(o instanceof DataView) && (o as any).byteLength <= 0x8000) rec.push([o, 3, (o as any).slice()]); continue; }
      if (Array.isArray(o)) { rec.push([o, 0, o.slice()]); for (const v of o) push(v); }
      else if (o instanceof Map) { rec.push([o, 1, [...o]]); for (const [k, v] of o) { push(k); push(v); } }
      else if (o instanceof Set) { rec.push([o, 2, [...o]]); for (const v of o) push(v); }
      else { const ks = Object.keys(o), vs = ks.map((k) => o[k]); rec.push([o, 4, ks, vs]); for (const v of vs) push(v); }
    }
    return { mem, sp, top, entries: [...this.ram.entries], rec };
  }
  load(s: any) {
    // entries added later stay out of the map
    { this.ram.entries.clear(); for (const [k, v] of s.entries) this.ram.entries.set(k, v); }
    const now = this.ram.top;
    this.i32.set(this.base!.subarray(0x4000, (Math.max(now, s.top) + 4095 >> 12) << 10), 0x4000);
    for (const [p, d] of s.mem) this.i32.set(d, p);
    this.ram.top = s.top; this.u8.set(s.sp, this.u8.length - 0x400);
    for (const r of s.rec) {
      const o = r[0];
      if (r[1] === 4) { const ks = r[2], vs = r[3]; for (let i = 0; i < ks.length; i++) if (o[ks[i]] !== vs[i]) o[ks[i]] = vs[i]; }
      else if (r[1] === 0) { o.length = r[2].length; for (let i = 0; i < o.length; i++) o[i] = r[2][i]; }
      else if (r[1] === 1) { o.clear(); for (const [k, v] of r[2]) o.set(k, v); }
      else if (r[1] === 2) { o.clear(); for (const v of r[2]) o.add(v); }
      else o.set(r[2]);
    }
  }
}

/** The level as the page runs it, and its entities. */
function open(id: string) {
  const files = readdirSync(dir, { recursive: true }).map(String);
  const exe = new Uint8Array(readFileSync(`${dir}/SCUS_942.44`));
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${base}.NSD`));
  const start = spawns(nsd)[0];
  const zones = readZones(nsf);
  const trig = new Trig(exe);
  const camera = new GameCamera(zones, trig, levelId(nsd));
  camera.start(start.zone, start.path);
  const player = new Player(nsf, nsd, exe, camera);
  const rt = player.runtime, ram = rt.ram;
  const skip: any[] = [nsf, nsd, exe, zones, trig, rt.streams];
  for (const z of zones.values()) { skip.push(z); for (const p of z.paths) { skip.push(p); skip.push(p.items); for (const i of p.items) skip.push(i); } }
  const snap = new Snapper(player, skip);
  const step = (pad: number) => {
    player.pauseCheck();
    const follows = player.cameraFollows;
    if (follows) camera.update(player.cameraTarget(), pad);
    player.frame(pad, camera.zone?.eid ?? null, camera.steerYaw, camera, follows ? camera.gameMode : null);
  };
  // entities by script and subtype
  const ents: { zone: any; type: number; sub: number; id: number; pos: number[] }[] = [];
  for (const e of nsf.entries.values()) {
    if (e.type !== 7) continue;
    const h = new DataView(e.items[0].buffer, e.items[0].byteOffset), i1 = new DataView(e.items[1].buffer, e.items[1].byteOffset);
    const first = h.getUint32(0x184, true) + h.getUint32(0x188, true), n = h.getUint32(0x18c, true);
    for (let i = 0; i < n; i++) {
      const b = e.items[first + i], l = E.propertyList(b);
      const p = E.propertyFind(b, l, 0x4b, 0, 0, 2)?.values;
      const sc = E.propertyInt(b, l, 0x30e) ?? 2;
      if (p) ents.push({ zone: zones.get(e.eid), type: E.propertyInt(b, l, 0xa9) ?? -1, sub: E.propertyInt(b, l, 0xaa) ?? 0, id: E.propertyInt(b, l, 0x9f) ?? -1, pos: [0, 1, 2].map((a) => i1.getInt32(4 * a, true) + p[a] * 2 ** sc) });
    }
  }
  return { nsf, nsd, exe, zones, camera, player, rt, ram, snap, step, ents, id };
}

const L = open(id); const { ram, rt, camera } = L;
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
function progress(): number {
  if (FREE) return Math.hypot(pos()[0] - goal.e.pos[0], pos()[2] - goal.e.pos[2]);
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
const DOOMED = (opt.doomed ?? '').split(',').filter(Boolean).map(Number);
const dead = () => { const m = fpath(); if (DOOMED.length && DOOMED.includes(ram.r32(me() + 0x1c))) return true; return !(m & 2) && !(m & 0x40000000); };
const won = () => ram.r32(G.nextLevelId) !== -1;
const key = (val: number) => { const p = pos(); const y = Math.round(p[1] / 300), q = Math.round(val / 250); const o = goal.n; return `${q},${Math.round(p[0] / 350)},${y},${Math.round(p[2] / 350)},${ram.r32(me() + 0x100) >>> 28},${PHASE ? Math.floor(ram.r32(G.gameTimer) / PHASE) % 6 : 0}`; };
const PHASE = Number(opt.phase ?? 0), RIDE = Number(opt.ride ?? 0);
const WAIT = Number(opt.wait ?? 0), waited = new Set<string>(); const spot = (val: number) => { const p = pos(); return `${Math.round(p[0] / 500)},${Math.round(p[1] / 300)},${Math.round(p[2] / 500)}`; };
const SPEED = Number(opt.speed ?? 0), FAST = !!opt.fast;
const DEATH = Number(opt.death ?? 0);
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
    for (let f = 0; f < n; f++) {
      let pad = dir;
      if (a < 0.45) { if (f >= at && f < at + hold) pad |= X; if (f >= dbl && f < dbl + 6) pad |= rnd() < 0.5 ? SQ : X; }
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
