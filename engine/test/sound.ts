// Crash 2's sound without a browser, on every level:
//   node test/sound.ts <extracted folder> [level hex ids...] [--wav <level> <file.wav>]
// Starts each level as the pause test does, with the game's sound code (audio/gamesound.ts, inside the GOOL runtime)
// sending its work to the software SPU and sequencer (audio/host.ts) in this process, and plays 20 seconds: Crash
// walking, jumping and spinning now and then. Per level it reports the music loaded, the sound effects started (by
// sample), and the loudness of the mix. Problems: a key-on for a sample the level did not send, a mix that is not a
// number, no music by the end where the start zone names some (zone header +0x2A4), script faults. --wav writes that
// level's mix to a file (game audio: keep it out of the repository).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AudioHost, type AudioMessage } from "../src/audio/host.ts";
import { SPU_RATE } from "../src/audio/spu.ts";
import { entryName, loadNsf, NULL_EID } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { PAD, Player } from "../src/player.ts";
import { knownFault } from "./known.ts";

const args = process.argv.slice(2);
const wavAt = args.indexOf("--wav");
const [wavLevel, wavFile] = wavAt >= 0 ? args.splice(wavAt, 3).slice(1) : [null, null];
const [dir, ...wanted] = args;
if (!dir) {
  console.log("usage: node test/sound.ts <extracted folder> [level hex ids...] [--wav <level> <file.wav>]");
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

const FRAMES = 600;
const PER_FRAME = SPU_RATE / 30;
let problems = 0, levels = 0, withMusic = 0, withEffects = 0;
for (const f of files) {
  const hex = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase().padStart(2, "0")).includes(hex)) continue;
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

  const host = new AudioHost();
  const samples = new Set<number>();
  const effects = new Map<string, number>();
  let missing = 0, music = 0;
  const post = (m: AudioMessage) => {
    if (m.t === "sample") samples.add(m.eid);
    if (m.t === "music") music++;
    if (m.t === "keyOn") {
      const n = entryName(m.eid);
      effects.set(n, (effects.get(n) ?? 0) + 1);
      if (!samples.has(m.eid)) missing++;
    }
    host.handle(m);
  };
  const player = new Player(nsf, nsd, exe, cam, null, post);
  const rt = player.runtime;
  levels++;
  const frame = (held = 0) => {
    player.pauseCheck();
    const runs = player.cameraFollows;
    if (runs) cam.update(player.cameraTarget());
    player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
  };
  const wav = hex === wavLevel?.toUpperCase().padStart(2, "0") ? new Float32Array(FRAMES * PER_FRAME * 2) : null;
  const left = new Float32Array(PER_FRAME), right = new Float32Array(PER_FRAME);
  let sum = 0, peak = 0, nan = false;
  for (let i = 0; i < FRAMES; i++) {
    const held = (i % 90 < 40 ? PAD.up : 0) | (i % 45 === 10 ? PAD.cross : 0) | (i % 120 === 70 ? PAD.square : 0);
    frame(held);
    host.render(left, right, PER_FRAME);
    for (let k = 0; k < PER_FRAME; k++) {
      if (Number.isNaN(left[k]) || Number.isNaN(right[k])) nan = true;
      sum += left[k] * left[k] + right[k] * right[k];
      peak = Math.max(peak, Math.abs(left[k]), Math.abs(right[k]));
      if (wav) [wav[2 * (i * PER_FRAME + k)], wav[2 * (i * PER_FRAME + k) + 1]] = [left[k], right[k]];
    }
  }
  if (wav && wavFile) {
    const out = Buffer.alloc(44 + wav.length * 2);
    out.write("RIFF", 0);
    out.writeUInt32LE(36 + wav.length * 2, 4);
    out.write("WAVEfmt ", 8);
    out.writeUInt32LE(16, 16);
    out.writeUInt16LE(1, 20);
    out.writeUInt16LE(2, 22);
    out.writeUInt32LE(SPU_RATE, 24);
    out.writeUInt32LE(SPU_RATE * 4, 28);
    out.writeUInt16LE(4, 32);
    out.writeUInt16LE(16, 34);
    out.write("data", 36);
    out.writeUInt32LE(wav.length * 2, 40);
    wav.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + 2 * i));
    writeFileSync(wavFile, out);
  }
  const h = zones.get(spawn.zone)!.header;
  const startMusic = new DataView(h.buffer, h.byteOffset, h.byteLength).getUint32(0x2a4, true);
  if (missing) bad(`${missing} key-ons for samples the level did not send`);
  if (nan) bad("the mix is not a number");
  if (startMusic !== NULL_EID && !rt.sound.musicLoaded.length) bad(`no music, though the start zone names ${entryName(startMusic)}`);
  for (const x of rt.faults.filter((x) => !knownFault(hex, x)).slice(0, 3)) bad(`fault: ${x}`);
  if (rt.sound.musicLoaded.length) withMusic++;
  if (rt.sound.started) withEffects++;
  const rms = Math.sqrt(sum / (2 * FRAMES * PER_FRAME));
  const list = [...effects].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, k]) => `${n}x${k}`).join(" ");
  console.log(
    `${hex}: music ${rt.sound.musicLoaded.map(entryName).join(" ") || "none"} (${music} loads), ` +
      `${rt.sound.started} sounds started, ${[...effects.values()].reduce((a, b) => a + b, 0)} key-ons, ` +
      `rms ${rms.toFixed(3)} peak ${peak.toFixed(2)}: ${list}`,
  );
}
console.log(`${levels} levels: ${withMusic} play music, ${withEffects} play sound effects, ${problems} problems`);
if (problems) process.exitCode = 1;
