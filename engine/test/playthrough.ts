// The levels on foot, swimming, riding and on the jet ski, played from their start to the exit portal, and the five boss fights, won:
//   node test/playthrough.ts <extracted folder> [level hex ids...]
// plays.json holds the pad for every frame (pad word * frames), found by tools/autopilot.ts and, for the
// bosses (03 to 07), tools/bossfight.ts. Each level must ask for the next one (2 the warp room, 3A the scene before it,
// 29 the ending after Cortex), without a script fault or a call that is not ported.
// A change to how the engine plays, even a right one, can make Crash miss a jump here: then find a new run with the
// same tool (options for the harder levels are listed there) and put it in plays.json.
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";

const [dir = "../extracted", ...only] = process.argv.slice(2);
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_942\.44$/.test(f))}`));
const plays: Record<string, string> = JSON.parse(readFileSync(new URL("plays.json", import.meta.url), "utf8"));
let problems = 0;
for (const id of Object.keys(plays).sort()) {
  if (only.length && !only.map((w) => w.toUpperCase()).includes(id)) continue;
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${base}.NSD`));
  const start = spawns(nsd)[0];
  const camera = new GameCamera(readZones(nsf), new Trig(exe), levelId(nsd));
  camera.start(start.zone, start.path);
  const player = new Player(nsf, nsd, exe, camera);
  const rt = player.runtime, ram = rt.ram;
  let frame = 0;
  for (const run of plays[id].split(" ")) {
    const [word, times] = run.split("*");
    const pad = parseInt(word, 16);
    for (let i = 0; i < Number(times) && ram.r32(G.nextLevelId) === -1; i++, frame++) {
      player.pauseCheck();
      const follows = player.cameraFollows;
      if (follows) camera.update(player.cameraTarget(), pad);
      player.frame(pad, camera.zone?.eid ?? null, camera.steerYaw, camera, follows ? camera.gameMode : null);
    }
  }
  const next = ram.r32(G.nextLevelId);
  const bad = (id === "07" ? next !== 0x29 : next !== 2 && next !== 0x3a) || rt.faults.length || rt.missing.size;
  if (bad) problems++;
  const at = [0x60, 0x64, 0x68].map((o) => ram.r32(ram.r32(G.player) + o) >> 8);
  console.log(`${bad ? "PROBLEM " : ""}${id}: ${next === -1 ? `did not reach the exit, at ${at} in ${camera.zone?.name}` : `next level ${next.toString(16)}`} after ${frame} frames; ${rt.faults.length} faults ${rt.faults[0] ?? ""}; not ported: ${[...rt.missing.keys()].join(" ") || "nothing"}`);
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
