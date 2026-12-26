// Picture streams (VIDO entries, GOOL opcodes 0x4A-0x4D; `src/gool/streams.ts`) on every level:
//   node test/streams.ts <extracted folder> [level hex ids...]
// For each VIDO entry: opens it in the level's stream pool (levels 02 and 3C have one; elsewhere a pool is made the
// same way only for the test), seeks every frame forward, then back to the first, and checks each frame decodes
// (a frame and a palette before the first one), that the full-screen one fills its part of VRAM, and that closing
// gives the pool's room back. Then runs levels 02 and 3C for 600 frames and counts the texture page writes of
// opcode 0x4D and the frames the full-screen picture was copied.
import { crash2 } from "../src/addr.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { Ram } from "../src/ram.ts";
import { StreamPool } from "../src/gool/streams.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/streams.ts <extracted folder> [level hex ids...]");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
const files: string[] = [];
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else if (/^S0+[0-9A-F]+\.NSF$/i.test(e.name)) files.push(join(d, e.name));
  }
};
walk(dir);
files.sort();

let problems = 0, entries = 0, frames = 0;
const bad = (s: string) => {
  problems++;
  console.log("PROBLEM:", s);
};
const FREE = crash2(0x80069340);
for (const f of files) {
  const hex = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(hex)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const vido = [...nsf.entries.values()].filter((e) => e.type === 21);
  const id = parseInt(hex, 16);
  if (vido.length) {
    const ram = new Ram(nsf, 0x200000);
    const pool = new StreamPool(ram, nsf, (word) => ram.resolve(word));
    pool.create(id === 2 || id === 0x3c ? id : 2);
    const free = ram.r32(FREE);
    const lines: string[] = [];
    for (const e of vido) {
      entries++;
      const ref = ram.alloc(4);
      ram.w32(ref, e.eid | 0);
      const s = pool.open(ref);
      if (!s) {
        bad(`${hex} ${entryName(e.eid)}: did not open`);
        continue;
      }
      const w = ram.r32(s + 0x18), h = ram.r32(s + 0x1c), n = ram.r32(s + 4) >> 8, screen = ram.r32(s + 0x24);
      let changed = 0, pixelsSeen = 0;
      if (screen) {
        for (let y = 256; y < 256 + n * h && y < 512; y++) for (let x = 0; x < w; x++) if (pool.vram[y * 1024 + x]) pixelsSeen++;
        if (!pixelsSeen) bad(`${hex} ${entryName(e.eid)}: the full-screen picture left VRAM empty`);
      } else {
        for (let k = 0; k < n; k++) {
          const flags = pool.seek(s, k << 8);
          if (k === 0 && (flags & 0x300) === 0) bad(`${hex} ${entryName(e.eid)}: frame 0 decoded nothing`);
          if (flags & 0x100) changed++;
          if ((ram.r32(s) >> 8) !== k) bad(`${hex} ${entryName(e.eid)}: seek to ${k} left frame ${ram.r32(s) >> 8}`);
          frames++;
        }
        const back = pool.seek(s, 0);
        if (!(back & 0x100)) bad(`${hex} ${entryName(e.eid)}: seeking back to 0 decoded no frame`);
        const past = pool.seek(s, (n + 5) << 8);
        if ((ram.r32(s) >> 8) !== n - 1) bad(`${hex} ${entryName(e.eid)}: seeking past the end left frame ${ram.r32(s) >> 8}`);
        void past;
        const px = ram.r32(s + 0x34);
        for (let k = 0; k < w * h; k++) if (ram.u8at(px + k)) pixelsSeen++;
        if (!pixelsSeen) bad(`${hex} ${entryName(e.eid)}: the last frame is all 0`);
      }
      lines.push(`${entryName(e.eid)} ${w}x${h} depth ${ram.r32(s + 0x20)}, ${n} frames${screen ? " (full screen, in VRAM)" : `, ${changed} with new pixels`}`);
      pool.close(s);
    }
    if (ram.r32(FREE) !== free) bad(`${hex}: closing every stream left the pool ${free - ram.r32(FREE)} bytes short`);
    console.log(`${hex}: ${lines.join("; ")}`);
  }
  if (id !== 2 && id !== 0x3c) continue;
  // the level's own scripts
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const zones = readZones(nsf);
  const spawn = spawns(nsd)[0];
  const cam = new GameCamera(zones, trig, levelId(nsd));
  cam.start(spawn.zone, spawn.path);
  const player = new Player(nsf, nsd, exe, cam);
  const pages = new Map<string, number>();
  let copies = 0;
  for (let k = 0; k < 600 && !player.levelChange(); k++) {
    player.pauseCheck();
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget());
    player.frame(0, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
    for (const e of player.changedPages()) pages.set(entryName(e), (pages.get(entryName(e)) ?? 0) + 1);
    if (player.screenPicture) copies++;
  }
  const faults = player.runtime.faults.length;
  if (faults) bad(`${hex}: ${faults} script faults`);
  if (id === 2 && !pages.size) bad("02: no stream drew into a texture page");
  console.log(`${hex} run: pages written ${[...pages].map(([k, v]) => `${k} x${v}`).join(", ") || "none"}; full-screen picture copied in ${copies} frames`);
}
console.log(`${entries} VIDO entries, ${frames} frames decoded`);
console.log(problems ? `${problems} problems` : "no problems");
