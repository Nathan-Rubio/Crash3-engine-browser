// The depth fade of objects (objmesh.ts depthFade) in the zones whose world fades by depth: on every camera path the
// default draw kinds must be 8 and 12 exactly where FUN_80020A24 sets them, with property 0x1DE's values. Then the
// objects drawn at the start of the level that opens in such a zone.
//   node test/fade.ts <extracted folder>
import { crash2 } from "../src/addr.ts";
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { depthFade } from "../src/objmesh.ts";
import type { Ram } from "../src/ram.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_941\.54$/.test(f))}`));
const trig = new Trig(exe);
let problems = 0;
const fail = (s: string) => {
  problems++;
  console.log(`  PROBLEM ${s}`);
};

const KIND_MODEL = 0x80067a34 | 0, KIND_SPRITE = 0x80067a30 | 0;
for (const f of files.filter((x) => /\.NSF$/i.test(x)).sort()) {
  const level = f.slice(-6, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${f}`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${f.replace(/NSF$/i, "NSD")}`));
  const zones = readZones(nsf);
  const cam = new GameCamera(zones, trig, levelId(nsd));
  const seen = new Map<string, number>();
  for (const [eid, zone] of zones) for (let p = 0; p < zone.paths.length; p++) {
    if (!cam.start(eid, p, 0)) continue;
    for (const g149 of [0, 1000]) {
      const { flags, cue } = cam.renderSettings(g149);
      const set = new Map(cam.objectSettings(g149));
      const fades = (flags & 0x20) !== 0 || ((flags & 0x200000) !== 0 && !g149);
      if (set.get(KIND_MODEL) !== (fades ? 8 : 3) || set.get(KIND_SPRITE) !== (fades ? 12 : 4)) fail(`${level}: kinds under flags ${flags.toString(16)}`);
      if (!fades) continue;
      if (set.get(crash2(0x80062ab8)) !== cue[1] || set.get(crash2(0x80062abc)) !== cue[2]) fail(`${level}: shift and start`);
      if (!g149) seen.set(`from ${cue[2]}, shift ${cue[1]}`, (seen.get(`from ${cue[2]}, shift ${cue[1]}`) ?? 0) + 1);
    }
  }
  for (const [k, n] of seen) console.log(`${level}: ${k}: ${n} paths`);

  if (level === "16") {
    const start = new GameCamera(readZones(nsf), trig, levelId(nsd)), player = new Player(nsf, nsd, exe, start);
    for (let n = 0; n < 60; n++) {
      player.pauseCheck();
      player.levelChange();
      if (player.cameraFollows) start.update(player.cameraTarget(), 0);
      player.frame(0, start.zone?.eid ?? null, start.steerYaw, start, start.gameMode);
    }
    const draws = player.draws(), faded = draws.filter((d) => d.fade);
    console.log(`16: ${faded.length} of ${draws.length} objects drawn at the start fade`);
    if (!faded.length) fail("no object fades");
    for (const { fade } of faded) if (fade!.start !== 8000 || fade!.shift !== 1 || fade!.color?.some((c) => c)) fail(`16: ${JSON.stringify(fade)}`);
    const ram: Ram = player.runtime.ram;
    if (depthFade(ram, 0x8003d054) || depthFade(ram, 0x8003d078)) fail("draw kinds 3 and 4 fade");
    if (depthFade(ram, 0x8003ec34)?.color !== null) fail("kind 15 does not keep the object's own colour");
  }
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
