// The channel that holds objects on the river, boulder and bee-level paths (src/gool/channel.ts):
//   node test/channel.ts <extracted folder> [level hex ids...]
// For every level with a channel table (vcm?X), moves from random places in and around the channel go through the
// port and through the game's own machine code (80029D5C-80029F9C with FUN_8002E884, run from the executable by the
// R3000 core): both must change the move alike. Patched out of the machine code: the entry's name and its lookup
// (80014260), which the port does its own way and which the run checks by finding the table.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadNsf } from "../src/nsf.ts";
import { GoolRuntime } from "../src/gool/runtime.ts";
import { channelTable, holdInChannel } from "../src/gool/channel.ts";
import { R, R3000, RETURN_ADDRESS } from "../src/gool/r3000.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/channel.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const LEVELS = ["15", "17", "18", "19", "1B", "20", "21", "24"];
let seed = 12345;
const random = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
let problems = 0;
for (const id of LEVELS) {
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const base = ["S0", "S1", "S2", "S3"].map((s) => join(dir, s, `S00000${id}`)).find((p) => existsSync(p + ".NSF"))!;
  const rt = new GoolRuntime(loadNsf(new Uint8Array(readFileSync(base + ".NSF"))), new Uint8Array(readFileSync(base + ".NSD")), exe);
  const ram = rt.ram;
  const table = channelTable(rt);
  if (!table) {
    problems++;
    console.log(`PROBLEM ${id}: no channel table`);
    continue;
  }
  // the lookup returns the entry, the name's unaligned copy and its memset are skipped, the pre-pass ends at 80029FA0
  const entry = ram.alloc(0x20);
  ram.w32(entry + 0x10, table);
  const code = (a: number, ...words: number[]) => words.forEach((w, i) => ram.w32((a + 4 * i) | 0, w | 0));
  code(0x80014260, 0x3c020000 | (entry >>> 16), 0x34420000 | (entry & 0xffff), 0x03e00008, 0);
  for (const a of [0x8002e8c8, 0x8002e8cc, 0x8002e8d8, 0x8002e8dc, 0x8002e8f0]) code(a, 0);
  code(0x80029fa0, 0x08000000 | ((RETURN_ADDRESS >>> 2) & 0x3ffffff), 0);
  const cpu = new R3000();
  cpu.absoluteJumps = true;
  const obj = ram.alloc(0x200), stack = ram.alloc(0x800) + 0x700, posAt = ram.alloc(16), moveAt = ram.alloc(16);
  ram.w32(0x8005f38c | 0, obj);
  ram.w32(0x8006cb94 | 0, 0x4000000);
  const cell = ram.r32(table + 0xc), rows = ram.r32(table + 0x18);
  const used: number[] = [];
  for (let i = 2; i < rows - 2; i++) if (!(ram.r32(table + 0x1c + 4 * i) & 0x2000)) used.push(i);
  let changed = 0, wrong = 0;
  const N = 20000;
  for (let n = 0; n < N; n++) {
    const flags = [0x60000, 0xa0000, 0xa0201, 0x20000][random(4)];
    ram.w32(0x80062ad8 | 0, flags);
    ram.w32(obj + 0x100, random(3) ? 0x20000000 : 0);
    const i = used[random(used.length)];
    const w = ram.r32(table + 0x1c + 4 * i);
    const left = ((w >> 16) & 0x1fff) * cell, right = (w & 0x1fff) * cell;
    const x = left - 2 * cell + random(right - left + 5 * cell), z = (i - 1) * cell + random(3 * cell);
    const pos = [ram.r32(table) + x * 256 + random(256), 0, ram.r32(table + 8) + z * 256 + random(256)];
    const reach = random(2) ? 0x2000 : 0x12c00;
    const move = [random(2 * reach) - reach, 0, random(2 * reach) - reach];
    [0, 1, 2].forEach((a) => (ram.w32(posAt + 4 * a, pos[a]), ram.w32(moveAt + 4 * a, move[a])));
    cpu.r.fill(0);
    cpu.r[R.sp] = stack;
    cpu.r[R.s7] = obj;
    cpu.r[R.s4] = posAt;
    cpu.r[R.s2] = moveAt;
    cpu.run(ram, 0x80029d5c | 0);
    const game = [ram.r32(moveAt), ram.r32(moveAt + 8)];
    const before = [...move];
    holdInChannel(rt, obj, pos, move);
    if (game[0] !== before[0] || game[1] !== before[2]) changed++;
    if (game[0] !== move[0] || game[1] !== move[2]) {
      if (++wrong <= 3) console.log(`  ${id}: flags ${flags.toString(16)} row ${i} ${(w >>> 0).toString(16)} at ${x},${z} move ${before} -> game ${game}, port ${move[0]},${move[2]}`);
    }
  }
  if (wrong) problems++;
  console.log(`${wrong ? "PROBLEM " : ""}${id}: ${used.length} rows of ${cell}, ${N} moves, ${changed} held by the channel, ${wrong} differ from the game's code`);
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
