// The two endings (WinOC): level 29, after Cortex, and level 28, with every gem. Their credits scroll up in the last
// ordering-table slot, over frame_end's fade (worldview.ts LAST_SLOT), so in 29 they go on after the scene has gone
// black. Checks that every credit line on the screen is in that slot, that 29 shows lines through its black part, and
// that each ending then asks for its next level: the warp room (02) from 29, the title (3C) from 28.
//   node test/credits.ts <extracted folder>
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { LAST_SLOT, screenSlot } from "../src/worldview.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_941\.54$/.test(f))}`));
const trig = new Trig(exe);
let problems = 0;
const fail = (s: string) => {
  problems++;
  console.log(`  PROBLEM ${s}`);
};
const FADE = 0x8006cd18 | 0, H = 0x80060884 | 0;

for (const [level, next] of [["29", 0x02], ["28", 0x3c]] as const) {
  const f = files.find((x) => x.endsWith(`${level}.NSF`))!;
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${f}`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${f.replace(/NSF$/, "NSD")}`));
  const cam = new GameCamera(readZones(nsf), trig, levelId(nsd));
  const start = spawns(nsd)[0];
  cam.start(start.zone, start.path);
  const player = new Player(nsf, nsd, exe, cam, null);
  const ram = player.runtime.ram;
  let asked = -1, frame = 0, lines = 0, below = 0, black = 0, blackWithLines = 0, last = 0;
  for (; frame < 6000 && asked < 0; frame++) {
    const change = player.levelChange();
    if (change) {
      asked = change.level;
      break;
    }
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget(), 0);
    player.frame(0, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
    const shown = player.draws().filter((d) => d.text && d.screen);
    if (shown.length) last = frame;
    lines = Math.max(lines, shown.length);
    below += shown.filter((d) => screenSlot(d, ram.r32(H)) !== LAST_SLOT).length;
    if (player.fade.shade === 255 && ram.r32(FADE) === -1) {
      black++;
      if (shown.length) blackWithLines++;
    }
  }
  console.log(`${level}: up to ${lines} lines at once; ${black} black frames, ${blackWithLines} of them with credits; `
    + `asks for level ${asked.toString(16)} at frame ${frame}, ${frame - last} after the last line`);
  if (!lines) fail(`${level}: no credits`);
  if (below) fail(`${level}: ${below} lines the fade would cover`);
  if (asked !== next) fail(`${level}: asked for level ${asked.toString(16)}`);
  if (level === "29" && (black < 2000 || blackWithLines < black * 0.9)) fail("29: the black part has no credits");
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
