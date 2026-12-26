// Runs Crash 2's GOOL objects (src/gool/runtime.ts) over every level:
//   node test/gool.ts <extracted folder> [level hex ids...]       (FRAMES=n frames per zone, default 30)
// For each level: spawns the player from its entity, then zone by zone spawns every entity of the zone, runs the
// frames and removes the zone's objects again. Fails the run on script faults (an opcode that is not ported, a
// runaway loop, native code the R3000 core cannot run, a jump to a non-code address) and on an object whose stack
// or frame pointer leaves its stack area after a frame (obj+0x40+4*header[3] up to the end of the object: 0x23C
// bytes, 0x33C for the player), which a wrong stack effect anywhere would cause. Prints, per level, the
// entities spawned and refused, the GOOL and native instructions run, and over all levels the world calls that are
// not ported yet (they keep their stack effects and do nothing else).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { G, GoolRuntime } from "../src/gool/runtime.ts";
import { loadNsf } from "../src/nsf.ts";
import { entryName } from "../src/nsf.ts";
import { cameraAtCrash, knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/gool.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const FRAMES = Number(process.env.FRAMES ?? 30);
const files = new Map<string, string>();
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else files.set(e.name.toUpperCase(), join(d, e.name));
  }
};
walk(dir);
const exe = new Uint8Array(readFileSync(files.get("SCUS_942.44")!));
const ids = [...files.keys()]
  .flatMap((n) => /^S0*([0-9A-F]+)\.NSF$/.exec(n)?.[1] ?? [])
  .map((id) => id.padStart(2, "0"))
  .filter((id) => !wanted.length || wanted.map((w) => w.toUpperCase().padStart(2, "0")).includes(id))
  .sort();

const missing = new Map<string, number>();
const faults = new Map<string, number>();
let failed = 0;
for (const id of ids) {
  const base = [...files.keys()].find((n) => new RegExp(`^S0*${id.replace(/^0/, "")}\\.NSF$`).test(n))!.replace(/\.NSF$/, "");
  const nsf = loadNsf(new Uint8Array(readFileSync(files.get(`${base}.NSF`)!)));
  const nsd = new Uint8Array(readFileSync(files.get(`${base}.NSD`)!));
  const rt = new GoolRuntime(nsf, nsd, exe);
  const ram = rt.ram;
  const zones = [...nsf.entries.values()].filter((e) => e.type === 7).map((e) => e.eid);
  const entities = (z: number) => {
    const z0 = ram.r32(z + 0x10);
    return ram.r32(z0 + 0x18c);
  };
  // the player first: an entity of type 0 (or ID 1-4)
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
  let spawned = 0, refused = 0;
  const before = rt.faults.length;
  const steps0 = rt.steps, native0 = rt.cpu.steps;
  for (const eid of zones) {
    const z = rt.zone(eid);
    rt.enterZone(z);
    for (let n = 0; n < entities(z); n++) {
      const r = rt.spawnEntity(z, n);
      if (r < -0xfe) spawned++;
      else refused++;
    }
    for (let f = 0; f < FRAMES; f++) {
      cameraAtCrash(rt);
      rt.frame();
      for (const o of rt.objects()) {
        if (ram.r32(o + 4) !== 3) continue;
        const header = ram.r32(ram.r32(o + 0x0c) + 0x10);
        const lo = o + 0x40 + 4 * ram.r32(header + 0x0c), hi = o + (o === ram.r32(G.playerObject) ? 0x33c : 0x23c);
        const sp = ram.r32(o + 0xbc), fp = ram.r32(o + 0xc4);
        if (sp < lo || sp > hi || fp < o + 0x40 || fp > hi)
          rt.faults.push(`stack out of its area (object entry ${rt.entryOf(o).toString(16)}, sp ${(sp - o).toString(16)}, fp ${(fp - o).toString(16)})`);
      }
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
  const newFaults = rt.faults.slice(before).filter((f) => !knownFault(id, f)); // test/known.ts
  for (const f of newFaults) faults.set(f.replace(/pc [0-9a-f]+/, "pc …"), (faults.get(f.replace(/pc [0-9a-f]+/, "pc …")) ?? 0) + 1);
  for (const [k, v] of rt.missing) missing.set(k, (missing.get(k) ?? 0) + v);
  if (newFaults.length) failed++;
  console.log(
    `${id}: player ${player ? entryName(rt.entryOf(player)) : "none"}, ${spawned} objects spawned, ${refused} refused, ` +
      `${rt.steps - steps0} GOOL + ${rt.cpu.steps - native0} native instructions, ${newFaults.length} faults`,
  );
}
console.log("\nscript faults (by message):");
for (const [k, v] of [...faults].sort((a, b) => b[1] - a[1])) console.log(`  ${v} x ${k}`);
console.log("\nnot ported yet (calls):");
for (const [k, v] of [...missing].sort((a, b) => b[1] - a[1])) console.log(`  ${v} x ${k}`);
console.log(`\n${ids.length} levels, ${failed} with script faults`);
process.exit(failed ? 1 : 0);
