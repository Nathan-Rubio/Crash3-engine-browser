// World collision (src/gool/collision.ts, solids.ts, channel.ts) against the game's own machine code:
//   node test/collide.ts <extracted folder> [level hex ids...]
// On every level Crash is put at random places near his start and near solid objects, with random moves, speeds, states
// and stuck counters. Each move goes through the port and through object_world_collide 8002AA94, run from the executable by
// the R3000 core, from the same memory. Afterwards all of memory must be alike (positions, speeds, flags, contacts,
// events), but for the scratch memory each side works in. The game's calls out of collision are answered here: the entry
// lookup, the events (listed and compared, not delivered), the square root and the turning of corners (which use the GTE).
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { G, GoolRuntime } from "../src/gool/runtime.ts";
import { channelTable } from "../src/gool/channel.ts";
import { R, R3000 } from "../src/gool/r3000.ts";
import { cameraAtCrash } from "./known.ts";

const [dir = "../extracted", ...wanted] = process.argv.slice(2);
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
const MOVES = 400;
let seed = 777;
const random = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x80000000) * n);
};
const around = (n: number) => random(2 * n + 1) - n;
const pick = <T>(a: T[]) => a[random(a.length)];
const hex = (v: number) => (v >>> 0).toString(16);

const HOOKS = [0x800142b4, 0x8001db38, 0x8001e34c, 0x80027d6c, 0x8003d9dc, 0x8003f520, 0x80048100];
const MAIN = 0x80000000 | 0, SIZE = 0x1000000;
const CONTEXT = 0x67e40, CONTEXT_END = 0x68e98; // the collision context, which the port keeps outside memory
let problems = 0, total = 0;
for (const f of files.filter((n) => /S0+[0-9A-F]+\.NSF$/i.test(n)).sort()) {
  const id = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const rt = new GoolRuntime(loadNsf(new Uint8Array(readFileSync(`${dir}/${f}`))), new Uint8Array(readFileSync(`${dir}/${f.replace(/NSF$/i, "NSD")}`)), exe);
  const ram = rt.ram;
  rt.levelStart();
  ram.w32(0x80061034 | 0, ram.r32(ram.r32(G.levelHeader) + 8)); // g_nsfLevelId, which names the table of path edges
  let player = 0, start = 0;
  for (const e of [...rt.nsf.entries.values()].filter((e) => e.type === 7)) {
    const z = rt.zone(e.eid), n = ram.r32(ram.r32(z + 0x10) + 0x18c);
    for (let i = 0; i < n && !player; i++) {
      const o = rt.spawnEntity(z, i);
      if (o < -0xfe && o === ram.r32(G.player)) {
        player = o;
        start = z;
      } else if (o < -0xfe) rt.kill(o, false);
    }
    if (player) break;
  }
  if (!player) { console.log(id + ": no player"); continue; }
  rt.enterZone(start);
  const h = ram.r32(start + 0x10);
  const near = [start];
  for (let i = 0; i < ram.r32(h + 0x190); i++) {
    const r = rt.resolve(h + 0x194 + 4 * i);
    const z = r < -0xff ? rt.zone(ram.r32(r + 4)) : 0;
    if (z && !near.includes(z)) near.push(z);
  }
  for (const z of near) for (let n = 0; n < ram.r32(ram.r32(z + 0x10) + 0x18c); n++) rt.spawnEntity(z, n);
  const home = [0x60, 0x64, 0x68].map((o) => ram.r32(player + o));
  // (his box comes with his first model frame, after the arrival)
  for (let i = 0; i < 300 && ram.r32(G.player) === player && (i < 12 || !ram.r32(ram.r32(player + 8) + 0x40)); i++) {
    cameraAtCrash(rt);
    rt.frame();
  }
  if (ram.r32(G.player) !== player || !ram.r32(ram.r32(player + 8) + 0x40)) {
    console.log(`${id}: the player has no box of its own yet`);
    continue;
  }
  // every solid thing of the zones goes on the list, not only those near the start
  for (let i = 0; i < 8; i++) {
    rt.treeFind(G.objectLists + 8 * i, (o) => {
      const anim = ram.r32(o + 0xe8);
      if (o === player || !(ram.r32(o + 0xac) & 0x10) || rt.solids.count >= 60) return false;
      const n = anim && ram.u8at(anim) === 1 ? ram.r32(ram.r32(ram.r32(o + 8) + 0x20) + 0x14) : 1;
      for (let k = 0; k < n; k++) rt.solids.register(o, k);
      return false;
    });
  }
  const pristine = new Map(HOOKS.map((a) => [a, [0, 4, 8].map((o) => ram.r32((a + o) | 0))]));
  const boxes = Array.from({ length: rt.solids.count }, (_, i) => rt.solids.worldBox(rt.solids.entry(i)));
  const zones = near.map((z) => ram.r32(z + 0x14)).map((c) => [0, 1, 2, 3, 4, 5].map((i) => ram.r32(c + 4 * i) << 8));

  const edges = channelTable(rt) !== 0;
  let log: string[] = [];
  const words = (n: number, at: number) => Array.from({ length: n }, (_, i) => hex(ram.r32(at + 4 * i))).join();
  rt.sendEvent = (s, t, e, n, a) => (log.push(`send ${hex(s)} ${hex(t)} ${hex(e)} ${words(n, a)}`), 0);
  rt.broadcast = (s, e, k, n) => void log.push(`all ${hex(s)} ${hex(e)} ${k} ${n}`);
  rt.cameraMessage = (k, a) => void log.push(`camera ${k} ${hex(a[0])}`);
  const cpu = new R3000();
  cpu.absoluteJumps = true;
  cpu.maxSteps = 5000000;
  const stack = ram.alloc(0x4000) + 0x3f00, moveAt = ram.alloc(16);
  cpu.gte = (w) => {
    const r = cpu.r, id = w & 0xff;
    if (id === 0) {
      const word = ram.r32(r[4]);
      return rt.resolve(r[4]) || (word & 1 ? ram.entry(word >>> 0) : 0);
    }
    if (id === 1) rt.sendEvent(r[4], r[5], r[6], r[7], ram.r32(r[29] + 0x10));
    else if (id === 2) rt.broadcast(r[4], r[5], r[6], r[7], 0);
    else if (id === 3) log.push(`camera ${r[4]} ${hex(ram.r32(r[5]))}`);
    else if (id === 4) return rt.sqrt(r[4]);
    else if (id === 6) for (let i = 0; i < r[6]; i++) ram.w8(r[4] + i, r[5]); // memset, in the BIOS
    else {
      // points_rotate_translate(out, in, matrix, position, count, shift): solids.ts turnedCorners has its arithmetic
      const m = Array.from({ length: 9 }, (_, i) => ram.s16(r[6] + 2 * i));
      const shift = ram.r32(r[29] + 0x14);
      for (let k = 0; k < ram.r32(r[29] + 0x10); k++) {
        const v = [0, 1, 2].map((i) => ((ram.r32(r[5] + 12 * k + 4 * i) >> shift) << 16) >> 16);
        const out = [0, 1, 2].map((i) => {
          const mac = Math.floor((m[3 * i] * v[0] + m[3 * i + 1] * v[1] + m[3 * i + 2] * v[2]) / 4096);
          return ((Math.max(-0x8000, Math.min(0x7fff, mac)) << shift) + ram.r32(r[7] + 4 * i)) | 0;
        });
        out.forEach((x, i) => ram.w32(r[4] + 12 * k + 4 * i, x));
      }
    }
    return 0;
  };
  const patch = (on: boolean) => HOOKS.forEach((a, i) => {
    const code = on ? [0x48020000 | i, 0x03e00008, 0] : pristine.get(a)!;
    code.forEach((w, k) => ram.w32((a + 4 * k) | 0, w | 0));
  });
  const memory = ram.bytes(MAIN, SIZE);
  const used = (stack & 0x7fffffff) + 0x200; // nothing is allocated above
  const saved = memory.slice(0, used), mine = new Uint8Array(used);
  const flags = ram.r32(player + 0x100);
  let wrong = 0, floors = 0, walls = 0, ceilings = 0, events = 0, touched = 0;
  for (let n = 0; n < MOVES; n++) {
    // a place: near the start, by a solid object, or anywhere in the zones' boxes near a floor of its own finding
    let at: number[];
    const kind = random(boxes.length ? 3 : 2);
    if (kind === 0) at = home.map((v, a) => v + around(a === 1 ? 0x10000 : 0x60000));
    else if (kind === 1) {
      const b = pick(zones);
      at = [0, 1, 2].map((a) => b[a] + random(b[a + 3]));
      const p = [...at];
      if (rt.physics.collision.groundFollow(p)) at[1] = p[1] + around(0x6000);
    } else {
      const b = pick(boxes);
      at = [0, 1, 2].map((a) => b[a] - 0x8000 + random(b[a + 3] - b[a] + 0x10000));
      if (random(2)) at[1] = b[4] + around(0x8000);
    }
    memory.set(saved.subarray(0, used));
    rt.physics.collision.reset(); // no cells cached on either side
    const w = (o: number, v: number) => ram.w32(player + o, v);
    at.forEach((v, a) => w(0x60 + 4 * a, v));
    const reach = pick([0x1000, 0x8000, 0x20000]);
    const move = [random(5) ? around(reach) : 0, random(5) ? around(reach) : -0x2000, random(5) ? around(reach) : 0];
    w(0x84, move[0] * 30);
    w(0x88, move[1] * 30);
    w(0x8c, move[2] * 30);
    w(0xa8, pick([0, 1, 0x100000, 0x4001]));
    w(0xb0, pick([0, 2]));
    w(0x100, (pick([0, 0, 0, 2, 1, 3, 9, 14]) << 28) | pick([flags & 0xfffffff, 0, 4, 0x10, 0x4000, 0x80000, 0x80008, 0x2000000]));
    w(0x108, pick([0, 0, 0, 2, 4, 5]));
    w(0x110, ram.r32(player + 0xdc) - random(8));
    const data = ram.r32(player + 8);
    const stuck = random(6) ? 0 : 0x100000;
    for (let i = 0; i < 8; i++) ram.w32(data + 0x4c + 4 * i, stuck | random(2));
    ram.w32(0x80060ac8 | 0, random(8) ? 0 : 1);
    move.forEach((v, a) => ram.w32((0x8006c2c8 + 4 * a) | 0, v + around(8)));
    ram.w32(0x80068f1c | 0, ram.r32(0x80068f1c | 0) | 0x4000000);
    ram.w32(0x80067a28 | 0, edges ? pick([0, 0x20000, 0x60000]) : 0);
    const before = memory.slice(0, used);

    log = [];
    rt.physics.collision.collide(player, [...move]);
    mine.set(memory.subarray(0, used));
    const here = log.join("; ");
    memory.set(before);
    log = [];
    patch(true);
    move.forEach((v, a) => ram.w32(moveAt + 4 * a, v));
    const run = (pc: number, ...args: number[]) => {
      cpu.r.fill(0);
      cpu.r[R.sp] = stack;
      cpu.r[R.gp] = 0x80060878 | 0;
      args.forEach((v, i) => (cpu.r[R.a0 + i] = v));
      cpu.run(ram, pc | 0);
    };
    let failed = "";
    try {
      run(0x8002d8e0);
      ram.w32(0x80068e40 | 0, 0); // no leaves cached
      run(0x8002aa94, player, moveAt, 0x80067e40 | 0);
    } catch (e) {
      failed = String(e);
    }
    patch(false);
    const game = log.join("; ");
    total++;
    const a8 = ram.r32(player + 0xa8);
    if (a8 & 1) floors++;
    if (a8 & 0x100) walls++;
    if (a8 & 0x80) ceilings++;
    if (ram.r32(player + 0x58)) touched++;
    if (game) events++;
    let at1 = failed ? 0 : -1;
    for (let i = 0; i < used && at1 < 0; i++) {
      if (memory[i] === mine[i]) continue;
      if (i >= CONTEXT && i < CONTEXT_END) i = CONTEXT_END - 1;
      else if (i >= 0x60ad8 && i < 0x60ae4) i = 0x60ae3; // where the wall map is
      else if (i >= 0x1f0000 && i < 0x200000) i = 0x1fffff; // the C stack: the port's event arguments
      else if (i >= (stack & 0x7fffffff) - 0x3f00) break;
      else at1 = i;
    }
    if (failed || at1 >= 0 || here !== game) {
      if (++wrong <= 3) {
        const a = (at1 & ~3) | 0x80000000, p = a - player;
        const w32 = (m: Uint8Array) => hex(new DataView(m.buffer, m.byteOffset).getInt32(at1 & ~3, true));
        const pos = (m: Uint8Array) => [0x60, 0x64, 0x68, 0xa8].map((o) => new DataView(m.buffer, m.byteOffset).getInt32((player & 0x7fffffff) + o, true));
        console.log(`  ${id} #${n}: ${failed || `${p >= 0 && p < 0x200 ? "obj+" + hex(p) : hex(a)} ${at1 < 0 ? "" : w32(mine)} here, ${at1 < 0 ? "" : w32(memory)} in the game`}; place ${pos(before)} state ${hex(new DataView(before.buffer).getInt32((player & 0x7fffffff) + 0x100, true))} move ${move}: ${pos(mine)} / ${pos(memory)}; ${here} / ${game}`);
      }
    }
  }
  // opcode 0x43 sub-op 0: bounceTrace against 800296F8
  let hits = 0, solid = 0, outside = 0, endless = 0;
  const posAt = moveAt, velAt = ram.alloc(16);
  for (let n = 0; n < MOVES; n++) {
    memory.set(saved.subarray(0, used));
    const b = pick(boxes.length && random(3) === 0 ? boxes : zones), box = boxes.includes(b) ? [b[0] - 0x20000, b[1] - 0x20000, b[2] - 0x20000, b[3] - b[0] + 0x40000, b[4] - b[1] + 0x40000, b[5] - b[2] + 0x40000] : b;
    const from = random(3) ? [0, 1, 2].map((a) => box[a] + random(box[a + 3])) : home.map((v) => v + around(0x40000));
    const reach = pick([0x400, 0x2000, 0x8000]);
    const way = [0, 1, 2].map(() => (random(6) ? around(reach) : 0));
    ram.w32(player + 0x100, (pick([0, 0, 8]) << 28) | (flags & 0xfffffff));
    const p = [...from], v = [...way];
    const got = rt.physics.collision.bounceTrace(p, v);
    from.forEach((x, a) => (ram.w32(posAt + 4 * a, x), ram.w32(velAt + 4 * a, way[a])));
    patch(true);
    cpu.r.fill(0);
    cpu.r[R.sp] = stack;
    cpu.r[R.gp] = 0x80060878 | 0;
    cpu.r[R.a0] = posAt;
    cpu.r[R.a0 + 1] = velAt;
    let failed = "";
    try {
      cpu.run(ram, 0x800296f8 | 0);
    } catch (e) {
      failed = String(e);
    }
    patch(false);
    const want = [cpu.r[2], ...[0, 1, 2].map((a) => ram.r32(posAt + 4 * a)), ...[0, 1, 2].map((a) => ram.r32(velAt + 4 * a))];
    const mineIs = [got, ...p, ...v];
    if (got === 5 && /ran \d+ instructions/.test(failed)) {
      endless++; // the game's loop never ends here (seen in 1F); the port gives up
      continue;
    }
    if (got === 5) outside++;
    else if (got < 0) solid++;
    else if (got) hits++;
    if (failed || want.some((x, i) => x !== mineIs[i])) {
      if (++wrong <= 3) console.log(`  ${id} trace #${n}: ${failed} from ${from} along ${way}: ${mineIs} here, ${want} in the game`);
    }
  }
  memory.set(saved);
  if (wrong) problems++;
  console.log(`${wrong ? "PROBLEM " : ""}${id}: ${MOVES} moves, ${floors} on a floor, ${walls} turned by walls, ${ceilings} at a ceiling, ${touched} touching something, ${events} with events, ${boxes.length} solids; ${MOVES} traces, ${hits} bounced, ${solid} at a solid, ${outside} outside, ${endless} endless in the game; ${wrong} differ from the game's code`);
}
console.log(`${total} moves; ${problems ? `${problems} problems` : "no problems"}`);
process.exit(problems ? 1 : 0);
