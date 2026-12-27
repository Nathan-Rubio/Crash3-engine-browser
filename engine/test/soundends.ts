// Sound effects play to their end (audio/gamesound.ts, host.ts):
//   node test/soundends.ts <extracted folder>
// Crash walks, jumps and spins in a few levels while every sound effect plays on an SPU of its own, with the page
// running one, two or three game frames at a time (as it does when drawing falls behind) before the sound moves on.
// A sound the game counts as over must have been heard to its last sample. The spin (spn0A) is cut on purpose: when Crash
// stops turning, his script (WillC @f74) fades it out over 3 frames and stops it, as the recordings of the real game
// show too. So a spin must be over, or have faded to nothing before it is stopped.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AudioHost, type AudioMessage } from "../src/audio/host.ts";
import { SPU_RATE } from "../src/audio/spu.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { entryName, loadNsf } from "../src/nsf.ts";
import { PAD, Player } from "../src/player.ts";
import { Trig } from "../src/trig.ts";

const dir = process.argv[2];
if (!dir) {
  console.log("usage: node test/soundends.ts <extracted folder>");
  process.exit(2);
}
const exe = new Uint8Array(readFileSync(join(dir, "SCUS_942.44")));
const trig = new Trig(exe);
const PER_FRAME = SPU_RATE / 30;
const FRAMES = 900;

/** One sound effect, on its own SPU: how much of it was heard, and how much there is. */
interface Effect {
  name: string;
  host: AudioHost;
  heard: number;
  length: number;
  end: "" | "over" | "stopped" | "taken";
  volume: number;
}

/** Samples at 44100 Hz a sample entry plays for at a pitch, up to its end block; Infinity when it repeats. */
function duration(data: Uint8Array, pitch: number): number {
  for (let at = 0; at + 16 <= data.length; at += 16) {
    if (data[at + 1] & 1) return data[at + 1] & 2 ? Infinity : (((at / 16 + 1) * 28) * 0x1000) / pitch;
  }
  return Infinity;
}

let problems = 0;
for (const hex of ["1E", "12", "1B"]) {
  const base = join(dir, `S${hex[0]}`, `S00000${hex}`);
  const nsd = new Uint8Array(readFileSync(`${base}.NSD`));
  for (const burst of [1, 2, 3]) {
    const nsf = loadNsf(new Uint8Array(readFileSync(`${base}.NSF`)));
    const cam = new GameCamera(readZones(nsf), trig, levelId(nsd));
    const spawn = spawns(nsd)[0];
    cam.start(spawn.zone, spawn.path);
    const samples = new Map<number, Uint8Array>();
    const onVoice = new Map<number, Effect>();
    const effects: Effect[] = [];
    const post = (m: AudioMessage) => {
      if (m.t === "sample") samples.set(m.eid, m.data);
      if (m.t !== "keyOn" && m.t !== "keyOff" && m.t !== "end" && m.t !== "set") return;
      let e = onVoice.get(m.voice);
      if (m.t === "keyOn") {
        const data = samples.get(m.eid);
        if (!data) return;
        if (e && !e.end) e.end = "taken";
        e?.host.handle(m); // the voice goes to the new sound (sampleless in the old one's SPU: it falls silent)
        e = { name: entryName(m.eid), host: new AudioHost(), heard: 0, length: duration(data, m.pitch), end: "", volume: Math.max(m.left, m.right) };
        e.host.handle({ t: "sample", eid: m.eid, data });
        onVoice.set(m.voice, e);
        effects.push(e);
      } else if (m.t === "set" && m.pitch !== undefined && e) e.length = Infinity; // its length is not a fixed one
      else if (m.t === "set" && m.left !== undefined && e) e.volume = Math.max(m.left, m.right ?? 0);
      else if (m.t === "keyOff" && e && !e.end) e.end = "stopped";
      else if (m.t === "end" && e && !e.end) e.end = "over";
      e?.host.handle(m);
    };
    const player = new Player(nsf, nsd, exe, cam, null, post);
    const left = new Float32Array(16), right = new Float32Array(16);
    for (let i = 0; i < FRAMES; i++) {
      const held = (i % 90 < 60 ? PAD.up : 0) | (i % 97 < 6 ? PAD.cross : 0) | (i % 40 < 3 ? PAD.square : 0);
      player.pauseCheck();
      const runs = player.cameraFollows;
      if (runs) cam.update(player.cameraTarget(), held);
      player.frame(held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
      if (i % burst < burst - 1) continue;
      for (const e of effects) {
        const spu = e.host.spu;
        for (let n = 0; n < PER_FRAME * burst && spu.sounding; n += 16) {
          e.host.render(left, right, 16);
          e.heard += 16;
        }
      }
    }
    const done = effects.filter((e) => e.end && e.length < Infinity);
    const over = done.filter((e) => e.end === "over");
    const short = over.filter((e) => e.heard < e.length - 32);
    const spun = done.filter((e) => e.name === "spn0A" && e.end !== "taken");
    const cut = spun.filter((e) => e.end === "stopped" && e.volume > 3);
    const spins = spun.length;
    if (short.length || cut.length || !spins) {
      problems++;
      const list = short.slice(0, 5).map((e) => `${e.name} ${Math.round(e.heard)} of ${Math.round(e.length)}`);
      console.log(`PROBLEM ${hex}, ${burst} frames at a time: ${spins} spins, ${cut.length} stopped while loud, ${short.length} sounds cut short: ${list.join(", ")}`);
    }
    console.log(`${hex}, ${burst} frames at a time: ${effects.length} sounds, ${over.length} played out (${spins} spins)`);
  }
}
console.log(problems ? `${problems} PROBLEMS` : "no problems");
process.exit(problems ? 1 : 0);
