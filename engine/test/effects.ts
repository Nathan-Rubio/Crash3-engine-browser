// The stars, rain, snow and dots (src/effects.ts) on every camera path whose zone has them: starts the level's camera
// there, steps the settings two frames and checks what comes out. Then the title sequence: stars on every frame.
//   node test/effects.ts <extracted folder>
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { particleFields, stepEffects } from "../src/effects.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_941\.54$/.test(f))}`));
const trig = new Trig(exe);
let problems = 0;
const fail = (s: string) => {
  problems++;
  console.log(`  PROBLEM ${s}`);
};

for (const f of files.filter((x) => /\.NSF$/i.test(x)).sort()) {
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${f}`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${f.replace(/NSF$/i, "NSD")}`));
  const zones = readZones(nsf);
  const cam = new GameCamera(zones, trig, levelId(nsd));
  const player = new Player(nsf, nsd, exe, cam);
  const rt = player.runtime, ram = rt.ram;
  const seen = new Map<string, [paths: number, least: number, most: number]>();
  for (const [eid, zone] of zones) for (let p = 0; p < zone.paths.length; p++) {
    if (!cam.start(eid, p, 0)) continue;
    const flags = cam.renderSettings().flags;
    if (!(flags & 0x400010)) continue;
    cam.position.forEach((v, a) => ram.w32((0x800607f4 + 4 * a) | 0, v));
    cam.rotation.forEach((v, a) => ram.w32((0x80060800 + 4 * a) | 0, v));
    ram.w32(0x80060884 | 0, cam.projection);
    ram.w32(0x80062ad8 | 0, flags);
    for (let k = 0; k < 2; k++) stepEffects(ram, flags, cam.effectSettings(), false, 1);
    const asked = [flags & 0x10 ? ram.r32(0x80062a90 | 0) : 0, flags & 0x400000 ? ram.r32(0x80062aa0 | 0) : 0].filter((n) => n !== 0);
    const fields = particleFields(ram, rt, 1);
    if (fields.length !== asked.length) fail(`${f}: ${fields.length} fields for ${asked.length} counts`);
    fields.forEach((field, i) => {
      const n = field.lines.length / 6;
      if (n > asked[i] + 1) fail(`${f}: ${n} of ${asked[i]}`);
      const kind = field.blend === null ? "dots" : `streaks (blend ${field.blend})`;
      const s = seen.get(`${kind}, slot ${field.slot}`) ?? [0, Infinity, 0];
      seen.set(`${kind}, slot ${field.slot}`, [s[0] + 1, Math.min(s[1], n), Math.max(s[2], n)]);
    });
  }
  for (const [k, [paths, least, most]] of seen) console.log(`${f.slice(-6, -4)}: ${k}: ${paths} paths, ${least}-${most} drawn`);

  if (/3C\.NSF$/i.test(f)) {
    const title = new GameCamera(readZones(nsf), trig, levelId(nsd)), pl = new Player(nsf, nsd, exe, title);
    let least = Infinity, world = 0;
    for (let n = 0; n < 700; n++) {
      pl.pauseCheck();
      pl.levelChange();
      if (pl.cameraFollows) title.update(pl.cameraTarget(), 0);
      pl.frame(0, title.zone?.eid ?? null, title.steerYaw, title, title.gameMode);
      if (pl.drawsWorld) world++;
      // (on frame 0 the script has not switched the world off yet when the stars are placed)
      else if (n) least = Math.min(least, pl.fields[0]?.lines.length ?? 0);
    }
    console.log(`3C title sequence: at least ${least / 6} stars a frame, ${world} frames with a world`);
    if (!(least > 0)) fail("title frames without stars");
  }
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
