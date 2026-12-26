// Deaths and checkpoints (checkpoint_save 8002F34C, level_restore_checkpoint 8002F6C8, frame_end's fade) on
// every level:
//   node test/death.ts <extracted folder> [level hex ids...]
// Starts each level as the developer page does (the game camera on spawn record 0, the objects through the spawn
// queue), lets Crash warp in, then sends him event 0x900 (the death his scripts give a fall), as the game would, and
// runs the frames as main_loop does (camera_update only while g_updateMask has 2). Checks:
// - the level start saved checkpoint record 0 (80060958) at Crash's start, in his zone
// - the screen fades to black (8006CD18 reaches −1), the restore runs (8006CB84 + 0x100) and the fade comes back in
// - Crash is back at the record's place, in its zone, with the game camera on the record's zone (in the frame of the
//   restore: the camera then follows him on)
// - every entity the record had out (flag 1) is out again, and Crash's script goes on without faults
// Then the level's first checkpoint crate (box subtype 4, its number in property 0x288, without property 0x277): the camera goes to its zone,
// Crash spins it (or lands on it), record 0 must move to it, and after another death Crash must come back there.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { propertyInt, propertyList, zoneItems } from "../src/entity.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";
import { knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/death.ts <extracted folder> [level hex ids...]");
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

const RECORD0 = 0x80065dd8 | 0;
const FADE = 0x800690a0 | 0;
const RESTORES = 0x80068f0c | 0;
let problems = 0, levels = 0, restored = 0, checkpoints = 0;
for (const f of files) {
  const hex = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(hex)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const zones = readZones(nsf);
  const spawn = spawns(nsd)[0];
  let levelProblems = 0;
  const bad = (what: string) => {
    problems++;
    if (levelProblems++ < 5) console.log(`PROBLEM ${hex}: ${what}`);
  };
  if (!spawn || !zones.has(spawn.zone)) continue;
  const cam = new GameCamera(zones, trig, levelId(nsd));
  if (!cam.start(spawn.zone, spawn.path)) continue;
  const player = new Player(nsf, nsd, exe, cam);
  const rt = player.runtime, ram = rt.ram;
  const crash = player.object;
  if (!crash || entryName(rt.entryOf(crash)) !== "WillC") {
    console.log(`${hex}: no Crash`);
    continue;
  }
  levels++;
  const frame = () => {
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget());
    player.frame(0, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
  };
  const faults = () => rt.faults.filter((x) => !knownFault(hex, x));
  for (let i = 0; i < 150; i++) frame();

  // the level start's record 0
  const zoneOf = (o: number) => ram.r32(ram.r32(o + 0x18) + 4);
  const recPos = () => [0, 4, 8].map((o) => ram.r32(RECORD0 + o));
  if (ram.r32(RECORD0 + 0x34) !== 1) bad(`record 0 is not a level start (+0x34 = ${ram.r32(RECORD0 + 0x34)})`);
  // in the intro (1C) Crash waits in WillC state 132 (its code in WilsC) through the cutscenes, until the script puts
  // him at home and saves record 0 there (command 0, checkpoint_save)
  for (let i = 0; i < 3000 && ram.r32(crash + 0x1c) === 132; i++) frame();
  // a new game's warp room (02) holds him in state 66 while the first hologram plays (CHeOC state 7)
  for (let i = 0; i < 1500 && hex === "02" && ram.r32(crash + 0x1c) !== 1; i++) frame();
  const recZone = ram.r32(RECORD0 + 0x24);
  if (!recZone) bad("record 0 has no zone");

  // (boss 03 lets him in only after some 250 frames)
  for (let i = 0; i < 400 && hex === "03" && ram.r32(crash + 0x1c) !== 1; i++) frame();
  // death: event 0x900, then up to 400 frames for the fade, the restore and the fade in
  const before = ram.r32(RESTORES);
  const out = Array.from({ length: 0x300 }, (_, i) => ram.r32(G.entityFlags + 4 * i) & 1);
  const saved = Array.from({ length: 0x300 }, (_, i) => ram.r32(RECORD0 + 0x48 + 4 * i) & 1);
  rt.sendEvent(0, crash, 0x900, 0, 0);
  let black = false, back = -1, at: number[] = [], atZone = 0, camZone = 0;
  let i = 0;
  for (; i < 400; i++) {
    frame();
    if (ram.r32(FADE) === -1) black = true;
    if (back < 0 && ram.r32(RESTORES) !== before) {
      back = i;
      at = player.position();
      // where the restore left them, in the frame it ran (the next camera_update follows Crash on, possibly into
      // another zone whose path covers his place, as at the level start)
      atZone = zoneOf(crash);
      camZone = cam.zone?.eid ?? 0;
    }
    if (back >= 0 && ram.r32(FADE) === 0) break;
  }
  if (!black) bad("the screen never faded to black (8006CD18 = −1)");
  if (back < 0) {
    bad(`no restore after 400 frames (Crash in state ${ram.r32(crash + 0x1c)}, fade ${ram.r32(FADE)})`);
  } else {
    restored++;
    const p = recPos();
    if (at.some((v, a) => v !== p[a])) bad(`Crash restored at ${at.map((v) => v >> 8)}, record 0 has ${p.map((v) => v >> 8)}`);
    if (atZone !== recZone) bad(`Crash's zone ${entryName(atZone)} is not the record's ${entryName(recZone)}`);
    if (camZone !== recZone) bad(`the camera is in ${camZone ? entryName(camZone) : "no zone"}, not ${entryName(recZone)}`);
    if (ram.r32(FADE) !== 0) bad(`the fade did not come back in (${ram.r32(FADE)})`);
    // entities out at the save are out again (the camera's lists spawn them), unless their objects have gone since
    let missing = 0;
    for (let e = 1; e < 0x300; e++) if (saved[e] && out[e] && !(ram.r32(G.entityFlags + 4 * e) & 1)) missing++;
    if (missing > 2) bad(`${missing} entities out at the save and before the death are not out after the restore`);
  }
  for (let k = 0; k < 60; k++) frame();
  if (ram.r32(crash + 4) !== 3 || ram.r32(G.player) !== crash) bad("Crash is gone after the restore");
  for (const x of faults()) bad(`fault: ${x}`);

  // a checkpoint crate (box entity type 0x22, subtype 4, its number in property 0x288): the camera goes to its zone,
  // the crate is spawned if its path lists have not, Crash spins beside it; then he dies again and must come back there
  let note = "";
  let found: [number, number, number] | null = null; // zone EID, entity index, number
  for (const z of zones.values()) {
    const e = nsf.entries.get(z.eid)!;
    const items = zoneItems(e.items[0]);
    for (let n = 0; n < items.entities && !found; n++) {
      const it = e.items[items.headerItems + items.cameraItems + n], list = propertyList(it);
      // (with property 0x277 the crate is a checkpoint only after that many deaths at checkpoint 0x288, g[146] /
      // g[145]: BoxsC state 14 turns it into a plain box otherwise)
      if (propertyInt(it, list, 0xa9) === 0x22 && propertyInt(it, list, 0xaa) === 4 && propertyInt(it, list, 0x288) !== undefined && !propertyInt(it, list, 0x277)) {
        found = [z.eid, n, propertyInt(it, list, 0x288)!];
      }
    }
    if (found) break;
  }
  if (found) {
    const [eid, n, number] = found;
    cam.place(eid, 0, 0, 0);
    const z = rt.zone(eid);
    rt.enterZone(z);
    const item = ram.r32(z + 0x10 + 4 * (ram.r32(ram.r32(z + 0x10) + 0x184) + ram.r32(ram.r32(z + 0x10) + 0x188) + n));
    const id = rt.propInt(item, 0x9f);
    let c = ram.r32(G.entityFlags + 4 * id) & 1 ? rt.findByEntity(id << 8) : 0;
    if (!c) {
      const r = rt.spawnEntity(z, n);
      c = r < -0xfe ? r : 0;
    }
    if (!c) note = `, checkpoint crate ${number} did not spawn`;
    else {
      const cp = [0, 1, 2].map((a) => ram.r32(c + 0x60 + 4 * a));
      // (on the water the crate goes up and down: its place at the save is what counts)
      const save = rt.checkpointSave.bind(rt);
      rt.checkpointSave = (o, rec, first, mode) => {
        if (o === c) for (let a = 0; a < 3; a++) cp[a] = ram.r32(c + 0x60 + 4 * a);
        save(o, rec, first, mode);
      };
      for (let a = 0; a < 3; a++) ram.w32(crash + 0x60 + 4 * a, cp[a] + (a === 0 ? -0x6000 : a === 1 ? 0x100 : 0));
      for (const a of [0x84, 0x88, 0x8c]) ram.w32(crash + a, 0);
      for (let k = 0; k < 40 && ram.r32(RECORD0 + 0x34) !== 0; k++) {
        const runs = player.cameraFollows;
        if (runs) cam.update(player.cameraTarget(), k < 4 ? 0x80 : 0);
        player.frame(k < 4 ? 0x80 : 0, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
      }
      // no save from the spin (another box or the level in the way): drop him onto it instead
      if (ram.r32(RECORD0 + 0x34) !== 0 && ram.r32(c + 4) === 3) {
        for (let a = 0; a < 3; a++) ram.w32(crash + 0x60 + 4 * a, cp[a] + (a === 1 ? 0x40000 : 0));
        for (const a of [0x84, 0x88, 0x8c]) ram.w32(crash + a, 0);
        for (let k = 0; k < 60 && ram.r32(RECORD0 + 0x34) !== 0; k++) frame();
      }
      if (ram.r32(RECORD0 + 0x34) !== 0 || ram.r32(RECORD0 + 0x38) !== number) note = `, checkpoint crate ${number} not saved by a spin or a landing`;
      else {
        checkpoints++;
        const p = recPos();
        if (p.some((v, a) => v !== cp[a])) bad(`checkpoint ${number} saved at ${p.map((v) => v >> 8)}, the crate is at ${cp.map((v) => v >> 8)}`);
        // die again: back at the crate
        const count = ram.r32(RESTORES);
        rt.sendEvent(0, crash, 0x900, 0, 0);
        let k = 0;
        for (; k < 400 && ram.r32(RESTORES) === count; k++) frame();
        const q = player.position();
        if (ram.r32(RESTORES) === count) bad(`no restore after the checkpoint`);
        else if (q.some((v, a) => v !== cp[a])) bad(`restored at ${q.map((v) => v >> 8)} after checkpoint ${number}, not at the crate ${cp.map((v) => v >> 8)}`);
        else note = `, checkpoint ${number} saved and restored`;
      }
    }
    for (const x of faults()) bad(`fault after the checkpoint: ${x}`);
  }
  console.log(`${hex}: ${back < 0 ? "no restore" : `restored ${back} frames after the death, faded in after ${i}`}${note}`);
}
console.log(`\n${levels} levels with Crash, ${restored} restored, ${checkpoints} checkpoints saved by a crate`);
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
