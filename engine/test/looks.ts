// The look states (camera_update's FUN_800237F8): which way Crash goes picks between the two distance windows of a
// camera path (property 0x142).
//   node test/looks.ts <extracted folder> [--off]
// - Counts the paths of modes 0 and 3 on the disc whose two windows differ, by level.
// - Level 16 (Road to Ruin), the death route: Crash goes left along the corridor of zones 42 and 43 and turns onto the
//   spinning pillars (43 to 45). The camera has to run ahead of him to reach the end of its path before he does, or it
//   never takes the turn. He walks by the pad, held up at the floor's height over the gaps; the camera must keep up
//   to zone 45's last path. --off keeps the states at rest (as the engine did before), to see the camera stay behind.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadNsf } from "../src/nsf.ts";
import { levelId } from "../src/nsd.ts";
import { propertyFind, propertyInt } from "../src/entity.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";

const args = process.argv.slice(2);
const off = args.includes("--off");
const [dir] = args.filter((a) => a !== "--off");
if (!dir) {
  console.log("usage: node test/looks.ts <extracted folder> [--off]");
  process.exit(2);
}
let problems = 0;
const bad = (what: string) => (problems++, console.log(`PROBLEM ${what}`));
const read = (f: string) => new Uint8Array(readFileSync(join(dir, f)));

const counts: string[] = [];
for (const d of ["S0", "S1", "S2", "S3"]) for (const f of readdirSync(join(dir, d)).filter((n) => /NSF$/i.test(n)).sort()) {
  let two = 0, all = 0;
  for (const z of readZones(loadNsf(read(join(d, f)))).values()) for (const p of z.paths) {
    const mode = propertyInt(p.items[0].bytes, p.items[0].list, 0x29);
    if (mode !== 0 && mode !== 3) continue;
    all++;
    const it = p.items[1];
    for (let i = 0; it && i < p.points; i++) {
      const w = propertyFind(it.bytes, it.list, 0x142, i * 256, 0, 3)?.values;
      if (!w || (w[0] === w[2] && w[1] === w[3])) continue;
      two++;
      break;
    }
  }
  if (two) counts.push(`${f.slice(6, 8)} ${two}/${all}`);
}
console.log(`paths with two windows: ${counts.join(", ")}`);

const nsf = loadNsf(read("S1/S0000016.NSF")), nsd = read("S1/S0000016.NSD"), exe = read("SCUS_942.44");
const zones = readZones(nsf);
const cam = new GameCamera(zones, new Trig(exe), levelId(nsd));
const player = new Player(nsf, nsd, exe, cam);
if (off) cam.player!.look = () => null;
const ram = player.runtime.ram, crash = player.object;
const frame = (held = 0) => {
  const runs = player.cameraFollows;
  if (runs) cam.update(player.cameraTarget(), held);
  player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
};
for (let i = 0; i < 100; i++) frame();
const start = [...zones.values()].find((z) => z.name.startsWith("42"))!;
[67000 * 256, 5000, 99196 * 256].forEach((v, a) => ram.w32(crash + 0x60 + 4 * a, v));
cam.place(start.eid, 0, 0, 0x18);
const seen: string[] = [];
let far = 0;
for (const [x, z] of [[59600, 99196], [59600, 93200], [59600, 88400], [59600, 84000], [61500, 84000]]) {
  let k = 0;
  for (; k < 200; k++) {
    const p = player.position().map((v) => v >> 8);
    const dx = x - p[0], dz = z - p[2];
    if (Math.abs(dx) < 120 && Math.abs(dz) < 120) break;
    if (p[1] < 20) {
      ram.w32(crash + 0x64, 20 * 256);
      if (ram.r32(crash + 0x7c) < 0) ram.w32(crash + 0x7c, 0);
    }
    frame((dx > 100 ? PAD.right : dx < -100 ? PAD.left : 0) | (dz > 100 ? PAD.down : dz < -100 ? PAD.up : 0));
    const at = cam.located()!, name = `${zones.get(at.zone)!.name.slice(0, 2)}:${at.path}`;
    if (seen.at(-1) !== name) seen.push(name);
    const q = player.position();
    far = Math.max(far, Math.hypot(cam.position[0] - q[0], cam.position[2] - q[2]) / 256);
  }
  if (k === 200) bad(`Crash did not reach ${x}, ${z}`);
}
const want = "42:0 43:1 43:0 44:0 45:1 45:0";
console.log(`level 16, the death route's pillars: the camera went ${seen.join(" ")}, at most ${Math.round(far)} from Crash`);
if (seen.join(" ") !== want) bad(`the camera should go ${want}`);
if (far > 6000) bad(`the camera fell ${Math.round(far)} behind`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
