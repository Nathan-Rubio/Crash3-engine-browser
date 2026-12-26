// Crash 3's water waves and vector angles for the object scripts (opcodes 0x4F and 0x50):
//   node test/waves.ts <extracted folder>
// Random points of the four water levels, at random ticks, go through the port (src/gool/waves.ts) and through the
// game's own machine code (waves_height_at 800450D4, run from the executable by the R3000 core with the one GTE
// instruction it uses, GPL): the height and the slope must come out alike. The same for random vectors and the
// angles of gool_op_vector_angles (800389C8).
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { GoolRuntime } from "../src/gool/runtime.ts";
import { R, R3000 } from "../src/gool/r3000.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
let seed = 4242;
const random = () => {
  let v = 0;
  for (let i = 0; i < 4; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    v = (v << 8) | ((seed >>> 16) & 0xff);
  }
  return v;
};
const BLOCK = 0x800676b0 | 0, STACK = 0x80150000 | 0, POS = 0x80148000 | 0, OUT = POS + 0x20, OBJ = POS + 0x100;

/** The GTE's registers and GPL (sf = 0): MAC = MAC + IR * IR0. */
function gte(d: Int32Array): (w: number, value: number) => number | null {
  return (w, value) => {
    const op = w >>> 26, rt = (w >>> 16) & 31, rd = (w >>> 11) & 31;
    if (op === 0x32) d[rt] = value;
    else if (op === 0x3a) return d[rt];
    else if (!(w & 0x2000000)) {
      if (((w >>> 21) & 31) === 0) return d[rd];
      d[rd] = rd >= 8 && rd <= 11 ? (value << 16) >> 16 : value;
    } else if (w === 0x4ba0003e || (w & 0x1ffffff) === 0x1a0003e) {
      for (let i = 0; i < 3; i++) {
        d[25 + i] += d[9 + i] * d[8];
        d[9 + i] = Math.max(-0x8000, Math.min(0x7fff, d[25 + i]));
      }
    } else throw new Error(`GTE ${w.toString(16)}`);
    return null;
  };
}

let problems = 0;
const differ = (what: string) => {
  if (problems++ < 10) console.log(what);
};
for (const id of ["0D", "19", "21", "27"]) {
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const rt = new GoolRuntime(loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`))), new Uint8Array(readFileSync(`${dir}/${base}.NSD`)), exe);
  const ram = rt.ram, cpu = new R3000();
  cpu.absoluteJumps = true;
  cpu.gte = gte(new Int32Array(32));
  let waves = 0, vectors = 0;
  for (; waves < 5000; waves++) {
    rt.waves.step(random() >>> 8);
    for (const o of [0, 8]) ram.w32(POS + o, random() >> 3); // both signs, the map's edges included
    const mine = rt.waves.heightAt(OUT, POS, (v) => rt.sqrt(v));
    const slope = [0, 4, 8].map((o) => ram.r32(OUT + o));
    cpu.r.fill(0);
    cpu.r[R.sp] = STACK;
    cpu.r[R.a0] = OUT + 0x10;
    cpu.r[R.a1] = POS;
    cpu.r[R.a2] = BLOCK;
    cpu.run(ram, 0x800450d4 | 0);
    const game = [cpu.r[R.v0], ...[0, 4, 8].map((o) => ram.r32(OUT + 0x10 + o))];
    if ([mine, ...slope].join() !== game.join()) differ(`${id}: at ${ram.r32(POS)}, ${ram.r32(POS + 8)}: ${[mine, ...slope]} here, ${game} in the game`);
  }
  for (; vectors < 2000; vectors++) {
    // operands: A = the object's var 0 (E00 + 0), B = var 3
    const obj = OBJ;
    for (let i = 0; i < 3; i++) ram.w32(obj + 0x40 + 12 + 4 * i, vectors < 20 && random() & 1 ? 0 : random() >> ((random() >>> 28) + 4));
    const w = (0xe00 << 12) | 0xe03;
    rt.vectorAngles(obj, w);
    const mine = [0, 4, 8].map((o) => ram.r32(obj + 0x40 + o)).join();
    cpu.r.fill(0);
    cpu.r[R.sp] = STACK;
    cpu.r[R.gp] = 0x80060878 | 0;
    cpu.r[R.a0] = obj;
    cpu.r[R.a1] = w;
    cpu.run(ram, 0x800389c8 | 0);
    const game = [0, 4, 8].map((o) => ram.r32(obj + 0x40 + o)).join();
    if (mine !== game) differ(`${id}: angles of ${[3, 4, 5].map((o) => ram.r32(obj + 0x40 + 4 * o))}: ${mine} here, ${game} in the game`);
  }
  // the jet ski: its step over the map with the height there (80044CA0), its wake (8005D968) and how it comes down on
  // the water (8001F514 to 8001F80C, with a return written there)
  const ski = OBJ, STEP = OBJ + 0x400;
  const WAKE_WORDS = [BLOCK + 0x138, ...Array.from({ length: 128 }, (_, i) => BLOCK + 0x140 + 4 * i)];
  const FIELDS = [0x60, 0x64, 0x68, 0x84, 0x88, 0x8c, 0xa8, 0xfc, 0x110, 0x114, 0x178, 0x17c].map((o) => ski + o);
  const both = (what: string, words: number[], here: () => void, there: () => void): void => {
    const before = words.map((a) => ram.r32(a));
    here();
    const mine = words.map((a) => ram.r32(a));
    words.forEach((a, i) => ram.w32(a, before[i]));
    cpu.r.fill(0);
    cpu.r[R.sp] = STACK;
    cpu.r[R.gp] = 0x80060878 | 0;
    there();
    const game = words.map((a) => ram.r32(a));
    mine.forEach((v, i) => { if (v !== game[i]) differ(`${id} ${what}: word ${i} is ${v} here, ${game[i]} in the game (${before})`); });
  };
  ram.w32(0x80060a90 | 0, ski);
  ram.w32(BLOCK + 0x348, ski); // 800679F8
  let shores = 0, dives = 0;
  const N = 4000;
  for (let n = 0; n < N; n++) {
    rt.waves.step(random() >>> 8);
    // three in four start where the map has a wall
    const walls = ram.r32(BLOCK + 0xb0);
    for (let tries = n % 4 ? 2000 : 1; tries; tries--) {
      for (const o of [0x60, 0x68]) ram.w32(ski + o, random() & 0x3ffffff);
      if (ram.u8at(walls + ((ram.r32(ski + 0x68) >> 18) << 8) + (ram.r32(ski + 0x60) >> 18))) break;
    }
    ram.w32(ski + 0x64, (random() >> 16) + (n & 1 ? 0 : 0x4000));
    for (const o of [0, 4, 8]) ram.w32(STEP + o, random() >> 14);
    for (const o of [0x84, 0x88, 0x8c]) ram.w32(ski + o, random() >> 11);
    const step = [0, 4, 8].map((o) => ram.r32(STEP + o));
    const straight = [ram.r32(ski + 0x60) + step[0], ram.r32(ski + 0x68) + step[2]];
    both("step", FIELDS, () => rt.waves.move(ski, step), () => {
      cpu.r[R.a0] = OUT;
      cpu.r[R.a1] = ski;
      cpu.r[R.a2] = BLOCK;
      cpu.r[R.a3] = STEP;
      cpu.run(ram, 0x80044ca0 | 0);
    });
    if (ram.r32(ski + 0x60) !== straight[0] || ram.r32(ski + 0x68) !== straight[1]) shores++;
    if (cpu.r[R.v0] !== rt.waves.heightAt(0, ski + 0x60, (v) => rt.sqrt(v))) differ(`${id}: the height after a step`);
    for (const o of [0x70, 0x74]) ram.w32(ski + o, random() & 0xfff);
    ram.w32(ski + 0x104, random() >>> 11);
    both("wake", WAKE_WORDS, () => rt.waves.addWake((a) => rt.sin(a), (a) => rt.cos(a)), () => {
      cpu.r[R.a0] = BLOCK;
      cpu.run(ram, 0x8005d968 | 0);
    });
    // coming down
    const frame = ram.r32(0x80068eec | 0);
    ram.w32(ram.r32(0x80061a7c | 0) + 0x18, 1 + ((random() >>> 8) % 120));
    ram.w32(ski + 0x100, 0xa0000000 | 0);
    ram.w32(ski + 0xac, 0x4000);
    ram.w32(ski + 0xa8, 0);
    ram.w32(ski + 0x6c, random() & 0xfff);
    ram.w32(ski + 0xdc, 100);
    ram.w32(ski + 0x110, 100 - ((random() >>> 8) % 5));
    ram.w32(ski + 0x88, random() >> (8 + ((random() >>> 8) % 6)));
    ram.w32(ski + 0xfc, ram.r32(ski + 0x64) + ((random() >>> 8) % (n & 1 ? 0x400 : 0x10000)));
    ram.w32(ski + 0x178, -((random() >>> 8) & 0xffff));
    ram.w32(ski + 0x17c, n % 3 ? random() >> 10 : 0);
    both("landing", FIELDS, () => rt.physics.land(ski, frame), () => {
      const end = 0x8001f80c | 0, text = [ram.r32(end), ram.r32(end + 4)];
      ram.w32(end, 0x03e00008); // jr ra
      ram.w32(end + 4, 0);
      cpu.r[18] = ski; // s2
      cpu.run(ram, 0x8001f4d8 | 0);
      ram.w32(end, text[0]);
      ram.w32(end + 4, text[1]);
    });
    if (ram.r32(ski + 0x17c)) dives++;
  }
  console.log(`${id}: ${waves} points of the waves and ${vectors} vectors compared; ${N} steps of the jet ski (${shores} against a shore), pieces of wake and landings (${dives} dives)`);
}
console.log(`${problems} differences`);
process.exit(problems ? 1 : 0);
