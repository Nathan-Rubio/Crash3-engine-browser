// Object models (src/objmodel.ts, src/objmesh.ts) on every level:  node test/objects.ts <extracted folder> [level ids...]
// 1. Every animation frame on the disc (SVTX items) decodes with its model (TGEO; in Crash 3 the scripts' animation
//    records pair the two, +0xC model and +0x10 frames; frames no record names are counted): the polygon commands read exactly
//    the vertices the frame holds (the bit-width table has one word per vertex read; compressed frames end with one
//    padding word, uncompressed ones with up to 3 bytes), every colour and texture reference is in its table, and no
//    texture animation word is a level-of-detail one or chains to another (the model emitters have neither).
// 2. Then, as the developer page runs it: the player and his start zone's entities, 300 frames with the pad (up and
//    right, cross every 40 frames); every object the runtime queues for drawing (runtime.drawn) gives a frame, model
//    and matrix (objmesh.ts objectDraws), its mesh builds with every texture page in the level, and its matrix is
//    finite and not all zero. The player object must be drawn whenever it has an animation (in the menu and title
//    levels it is a WinOC / TitOC object with none). Every draw in render modes 18 and 22 has its cut height, every one in
//    modes 14 and 30 its mirror height, every emitter kind 3 / 4 draw its light rows (a draw kind whose transform loads them);
//    lit meshes build too. Mode 10 draws (objects in water) are counted by how their water level was taken (model or
//    world height, or none when the object is wholly above it). Counts the render modes (obj+0x121) and emitter
//    kinds (obj+0x122) not ported yet, and the matrix builders that are not.
// 3. Sprites and text (animation kinds 2, 5, 4; src/sprites.ts) are counted apart: each gives quads whose mesh builds
//    with its TPAG in the level, corners finite, and a matrix that is not all zero; what sprites.ts leaves undrawn is
//    counted.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { entryName, loadNsf } from "../src/nsf.ts";
import { decodeModelFrame, modelHeader } from "../src/objmodel.ts";
import { buildModelMesh, cutTriangles, forcedBlend, objectDraws } from "../src/objmesh.ts";
import { flatMesh } from "../src/sprites.ts";
import { Player, PAD } from "../src/player.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { knownFault } from "./known.ts";

const [dir, ...wanted] = process.argv.slice(2);
if (!dir) {
  console.log("usage: node test/objects.ts <extracted folder> [level hex ids...]");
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

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
let problems = 0;
const bad = (what: string) => {
  problems++;
  if (problems <= 40) console.log("PROBLEM " + what);
};
const modes = new Map<string, number>();
const cuts = new Map<number, number>();
const water = new Map<string, number>();
const dark: number[] = [];
const missing = new Map<string, number>();
let frames = 0, unnamed = 0, triangles = 0, drawnTotal = 0, crashDrawn = 0, levelsWithCrash = 0, flatTotal = 0;
const flatMissing = new Map<string, number>();

for (const f of files) {
  const id = /S0*([0-9A-F]+)\.NSF$/i.exec(f)![1].toUpperCase().padStart(2, "0");
  if (wanted.length && !wanted.map((w) => w.toUpperCase()).includes(id)) continue;
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));

  // 1. every frame of every animation, with the models the scripts' animation records give it
  const models = new Map<number, Set<number>>();
  for (const e of nsf.entries.values()) {
    if (e.type !== 11) continue;
    for (const item of e.items) for (let o = 0; o + 0x14 <= item.length; o += 4) {
      const model = u32(item, o + 0xc), anim = u32(item, o + 0x10);
      if (item[o] !== 1 || nsf.entries.get(model)?.type !== 2 || nsf.entries.get(anim)?.type !== 1) continue;
      (models.get(anim) ?? models.set(anim, new Set()).get(anim)!).add(model);
    }
  }
  for (const e of nsf.entries.values()) {
    if (e.type === 2) {
      const h = modelHeader(e.items[0]);
      const anim = e.items[4] ?? new Uint8Array(0);
      for (let i = 0; i + 4 <= anim.length; i += 4) {
        const w = u32(anim, i);
        if (w & 0x80000000 || w & 0x800) bad(`${id} ${entryName(e.eid)}: texture animation word ${w.toString(16)} is level-of-detail or chained`);
      }
      if (h.texturePages.length > 8) bad(`${id} ${entryName(e.eid)}: ${h.texturePages.length} texture pages`);
    }
    if (e.type !== 1) continue;
    for (const [i, item] of e.items.entries()) {
      frames++;
      if (!models.has(e.eid)) unnamed++;
      for (const eid of models.get(e.eid) ?? []) {
      const model = nsf.entries.get(eid)!;
      const d = decodeModelFrame(model.items, item);
      triangles += d.triangles.length;
      const real = d.problems.filter((p) => !p.includes("header says"));
      if (real.length) bad(`${id} ${entryName(e.eid)}[${i}]: ${real.slice(0, 2).join("; ")}`);
      const compressed = model.items.length >= 6 && model.items[5].length > 0;
      if (compressed && model.items[5].length !== 4 * d.decoded) bad(`${id} ${entryName(e.eid)}[${i}]: ${d.decoded} vertices read, bit-width table has ${model.items[5].length / 4}`);
      const left = item.length - u32(item, 0x18) - d.dataBytes;
      if (compressed ? left !== 4 : left < 0 || left > 3) bad(`${id} ${entryName(e.eid)}[${i}]: ${left} bytes of vertex data left`);
      const h = modelHeader(model.items[0]);
      for (const t of d.triangles) {
        const tex = t.command & 0xff;
        if (t.command & 0x100 ? tex >= h.animationCount && tex >= (model.items[4]?.length ?? 0) / 4 : tex > h.textureCount) {
          bad(`${id} ${entryName(e.eid)}[${i}]: texture ${(t.command & 0x1ff).toString(16)} past the table`);
          break;
        }
      }
      }
    }
  }

  // 2. what the runtime draws
  const layers = new Map([...nsf.textures.keys()].map((eid, i) => [eid, i]));
  // with the game camera, as the page runs it, so the zone's object render settings (FUN_80020A24) are in memory
  const nsd = new Uint8Array(readFileSync(f.replace(/NSF$/i, "NSD")));
  const zones = readZones(nsf);
  const spawn = spawns(nsd)[0];
  let cam: GameCamera | null = spawn && zones.has(spawn.zone) ? new GameCamera(zones, trig, levelId(nsd)) : null;
  if (cam && !cam.start(spawn.zone, spawn.path)) cam = null;
  const player = new Player(nsf, nsd, exe, cam ?? undefined);
  if (!player.alive) {
    console.log(`${id}: no player`);
    continue;
  }
  const rt = player.runtime;
  // an object the scripts shrink to nothing (the bubble Crash arrives in starts so) is drawn, with nothing to see
  const shrunk = (obj: number) => [0, 4, 8].every((o) => Math.abs(rt.ram.r32(obj + 0x78 + o)) < 64);
  let drawn = 0, crash = 0, animated = 0, flat = 0;
  const kinds = new Set<string>();
  const built = new Set<string>();
  for (let n = 0; n < 300; n++) {
    const held = (n < 150 ? PAD.up : PAD.right) | (n % 40 < 8 ? PAD.cross : 0);
    const runs = !!cam && player.cameraFollows;
    if (runs) cam!.update(player.cameraTarget(), held);
    player.frame(held, cam?.zone?.eid ?? null, cam?.steerYaw ?? 0, cam, runs ? cam!.gameMode : null);
    if (rt.ram.r32(player.object + 0xe8)) animated++;
    for (const d of objectDraws(rt.ram, nsf, rt.drawn, (w) => flatMissing.set(w, (flatMissing.get(w) ?? 0) + 1))) {
      if (d.quads) {
        flat++;
        const m = d.matrix;
        if (![...m].every(Number.isFinite) || (!shrunk(d.obj) && [0, 1, 2, 4, 5, 6].every((k) => m[k] === 0))) bad(`${id} ${entryName(rt.entryOf(d.obj))}: flat matrix ${[...m].slice(0, 11).map((v) => v.toFixed(3)).join(" ")}`);
        if (!d.quads.every((q) => q.corners.every(Number.isFinite))) bad(`${id} ${entryName(rt.entryOf(d.obj))}: quad corners not finite`);
        if (built.has(d.key)) continue;
        built.add(d.key);
        const mesh = flatMesh(d.quads, layers.get(d.tpag ?? 0));
        if (mesh.missingPages) bad(`${id} ${entryName(rt.entryOf(d.obj))}: TPAG ${entryName(d.tpag ?? 0)} not in the level`);
        continue;
      }
      drawn++;
      if (d.obj === player.object) crash++;
      const key = `mode ${d.mode} kind ${d.kind}`;
      kinds.add(key);
      // ported: modes 6, 8, 10, 14, 18, 22, 26, 30; kinds 0-4, 6, 7
      if (![6, 8, 10, 14, 18, 22, 26, 30].includes(d.mode) || ![0, 1, 2, 3, 4, 6, 7, 0x107].includes(d.kind)) modes.set(key, (modes.get(key) ?? 0) + 1);
      if (d.mode === 8) dark.push(d.flash[3]);
      if (d.mode === 10) {
        const w = d.water ? (d.water[0] === 1 ? "model" : "world") : "none";
        water.set(w, (water.get(w) ?? 0) + 1);
        if (d.water && ![1, 2].includes(d.water[0])) bad(`${id} ${d.key}: mode 10 water space ${d.water[0]}`);
      }
      if ((d.mode === 22 || d.mode === 18) && !d.clip) bad(`${id} ${d.key}: mode ${d.mode} without a cut height`);
      if ((d.mode === 14 || d.mode === 30) && d.mirror === null) bad(`${id} ${d.key}: mode ${d.mode} without a mirror height`);
      if ((d.kind === 3 || d.kind === 4) && !d.light) bad(`${id} ${d.key}: kind ${d.kind} without light rows (draw kind ${rt.ram.u8at(d.obj + 0x120)})`);
      const m = d.matrix;
      if (![...m].every(Number.isFinite) || (!shrunk(d.obj) && [0, 1, 2, 4, 5, 6, 8, 9, 10].every((k) => m[k] === 0))) bad(`${id} ${d.key}: matrix ${[...m].slice(0, 11).map((v) => v.toFixed(3)).join(" ")}`);
      if (built.has(d.key)) continue;
      built.add(d.key);
      const decoded = decodeModelFrame(d.model, d.frame, d.next);
      const real = decoded.problems.filter((p) => !p.includes("header says"));
      if (real.length) bad(`${id} ${d.key}: ${real.slice(0, 2).join("; ")}`);
      const triangles = d.clip ? cutTriangles(decoded.triangles, d.mode, ...d.clip) : decoded.triangles;
      if (d.clip) {
        // no piece crosses the height, and mode 22 keeps one side of it only
        const [level, side] = d.clip;
        for (const t of triangles) {
          const s = [1, 4, 7].map((k) => Math.sign(level - t.positions[k]));
          if (s.includes(1) && s.includes(-1)) bad(`${id} ${d.key}: a piece crosses the height ${level}`);
          if (d.mode === 22 && s.includes(side < 0 ? 1 : -1)) bad(`${id} ${d.key}: mode 22 kept the wrong side of ${level}`);
        }
        cuts.set(d.mode, (cuts.get(d.mode) ?? 0) + Number(triangles.length !== decoded.triangles.length));
      }
      const mesh = buildModelMesh(d.model, { triangles }, layers, d.light !== null, forcedBlend(d.kind));
      if (mesh.missingPages) bad(`${id} ${d.key}: ${mesh.missingPages} texture pages not in the level`);
      if (mesh.skipped) bad(`${id} ${d.key}: ${mesh.skipped} triangles with textures out of range`);
    }
  }
  drawnTotal += drawn;
  flatTotal += flat;
  crashDrawn += crash;
  if (crash) levelsWithCrash++;
  else if (animated) bad(`${id}: the player object (${entryName(rt.entryOf(player.object))}) has an animation but was never drawn`);
  for (const [k, v] of rt.missing) if (k.startsWith("gool_object_transform")) missing.set(k, (missing.get(k) ?? 0) + v);
  const faults = rt.faults.filter((f) => !knownFault(id, f)); // test/known.ts
  if (faults.length) bad(`${id}: script faults: ${faults[0]}`);
  const who = entryName(rt.entryOf(player.object));
  console.log(`${id}: ${drawn} object draws in 300 frames (player ${who} ${crash}${animated ? "" : ", no animation"}), ${flat} sprite / text draws, ${built.size} meshes built, ${[...kinds].join(", ")}`);
}
console.log(`\n${frames} animation frames decoded (${triangles} triangles), ${unnamed} named by no animation record; ${drawnTotal} object draws, Crash drawn in ${levelsWithCrash} levels`);
console.log(`${flatTotal} sprite / text draws; not drawn as the game does:`, flatMissing.size ? [...flatMissing].map(([k, v]) => `${k} x${v}`).join("; ") : "none");
if (dark.length) console.log(`mode 8 draws: ${dark.length}, toward black by ${dark.filter((a) => a >= 1).length} fully, ${dark.filter((a) => a > 0 && a < 1).length} partly, ${dark.filter((a) => a <= 0).length} not at all`);
console.log("meshes cut at a height:", [...cuts].map(([k, v]) => `mode ${k}: ${v}`).join("; "));
console.log("mode 10 draws by water level:", [...water].map(([k, v]) => `${k}: ${v}`).join("; "));
console.log("render modes / emitter kinds not ported yet:", modes.size ? [...modes].map(([k, v]) => `${k}: ${v}`).join("; ") : "none");
if (missing.size) console.log("matrix builders not ported:", [...missing].map(([k, v]) => `${k} x${v}`).join("; "));
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
