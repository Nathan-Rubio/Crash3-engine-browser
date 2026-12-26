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
  console.log(`${id}: ${waves} points of the waves and ${vectors} vectors compared`);
}
console.log(`${problems} differences`);
process.exit(problems ? 1 : 0);
