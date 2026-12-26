// The ground Crash raises while he digs (src/ground.ts), levels 15 and 24:
//   node test/ground.ts <extracted folder>
// Every marked polygon, with Crash at random places around it and every frame of DirnD's maps, goes through the port
// and through the game's own machine code (800461E0 up to the strips at 80046754, run from the executable by the R3000
// core with the GTE instructions it uses): all 45 points of a triangle must come out alike, on the screen, in depth,
// in colour and in their place on the texture.
import { readFileSync, readdirSync } from "node:fs";
import { entryName, loadNsf } from "../src/nsf.ts";
import { decodeScenery, oddPolygon } from "../src/scenery.ts";
import { depthCueAt, groundMaps, groundPoints, raisedGround, raises } from "../src/ground.ts";
import { WORLD_STRIDE } from "../src/worldmesh.ts";
import { GoolRuntime } from "../src/gool/runtime.ts";
import { gteDivide, gteRotate, gteRtps } from "../src/gool/gte.ts";
import { R, R3000, RETURN_ADDRESS } from "../src/gool/r3000.ts";

const dir = process.argv[2] ?? "../extracted";
const files = readdirSync(dir, { recursive: true }).map(String);
const exe = new Uint8Array(readFileSync(`${dir}/${files.find((f) => /SCUS_941\.54$/.test(f))}`));
let seed = 4242;
const random = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const H = 288;
// a camera looking down at the ground: rows of the rotation (y down on the screen), 4096 = 1
const pitch = 0.45, [sp, cp] = [Math.round(4096 * Math.sin(pitch)), Math.round(4096 * Math.cos(pitch))];
const M = [[4096, 0, 0], [0, -cp, -sp], [0, -sp, cp]];
const s16 = (v: number) => (v << 16) >> 16;

/** The GTE's registers and the two instructions 800461E0 uses: RTPS and DCPL (sf = 1). */
function gte(data: Int32Array): (w: number, value: number) => number | null {
  return (w, value) => {
    const op = w >>> 26, rt = (w >>> 16) & 31, rd = (w >>> 11) & 31;
    if (op === 0x32) data[rt] = value;
    else if (op === 0x3a) return data[rt];
    else if (!(w & 0x2000000)) {
      if (((w >>> 21) & 31) === 0) return rd === 1 || rd === 3 || rd === 5 ? s16(data[rd]) : data[rd];
      data[rd] = value;
    } else if ((w & 0x3f) === 1) {
      const v = [s16(data[0]), data[0] >> 16, s16(data[1])];
      const p = gteRtps(M, v, H, 0, 0);
      data[14] = (p.sy << 16) | (p.sx & 0xffff);
      data[19] = p.sz;
      data[8] = Math.max(0, Math.min(4096, (0x1400000 - 4194 * gteDivide(H, p.sz)) >> 12));
    } else if ((w & 0x3f) === 0x29) {
      let out = 0;
      for (let c = 0; c < 3; c++) {
        const lit = ((data[6] >>> (8 * c)) & 0xff) * s16(data[9 + c]) * 16;
        const ir = Math.max(-0x8000, Math.min(0x7fff, -lit >> 12));
        out |= Math.max(0, Math.min(255, ((ir * data[8] + lit) >> 12) >> 4)) << (8 * c);
      }
      data[22] = out;
    } else throw new Error(`GTE ${w.toString(16)}`);
    return null;
  };
}

let problems = 0;
for (const f of files.filter((x) => /(15|24)\.NSF$/i.test(x)).sort()) {
  const level = f.slice(-6, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${f}`)));
  const rt = new GoolRuntime(nsf, new Uint8Array(readFileSync(`${dir}/${f.replace(/NSF$/i, "NSD")}`)), exe);
  const ram = rt.ram;
  const dirt = [...nsf.entries.values()].find((e) => entryName(e.eid) === "DirnD")!.items;
  const scratch = ram.alloc(0x400), points = ram.alloc(45 * 12), heightsAt = ram.alloc(256), shadesAt = ram.alloc(256), record = ram.alloc(12);
  ram.w32(0x80046754 | 0, 0x08000000 | ((RETURN_ADDRESS >>> 2) & 0x3ffffff));
  ram.w32(0x80046758 | 0, 0);
  const cpu = new R3000(), data = new Int32Array(32);
  cpu.absoluteJumps = true;
  cpu.gte = gte(data);
  let polygons = 0, cases = 0, drawn = 0, dark = 0, wrong = 0, triangles = 0;
  for (const e of nsf.entries.values()) {
    if (e.type !== 3) continue;
    const s = decodeScenery(e.items);
    s.polys.forEach((p, index) => {
      if (oddPolygon(s, p) || !p.verts.some((v) => s.vertexFlags[v] & 1)) return;
      polygons++;
      for (let n = 0; n < 9; n++) {
        const v0 = p.verts[random(p.verts.length)];
        const near = (axis: number) => s.positions[3 * v0 + axis] + s.origin[axis] + random(1400) - 700;
        const maps = groundMaps(dirt, n << 8, near(0), near(2))!;
        if (!raises(s, p.verts, maps)) continue;
        cases++;
        // the camera at an even place (the game rounds y after taking the camera's off)
        const cam = [maps.x + 2 * random(400) - 400, s.positions[3 * v0 + 1] + s.origin[1] + 1500, maps.z - 1600 - 2 * random(800)].map((v) => v & ~1);
        const depth = (x: number, y: number, z: number) => Math.max(0, gteRotate(M, [x - cam[0], y - cam[1], z - cam[2]])[2]);
        const rel = (k: number) => [0, 1, 2].map((a) => s.positions[3 * k + a] + s.origin[a] - cam[a]);
        const last = p.verts[p.verts.length - 1];
        let ir0 = depthCueAt(depth(...(rel(last).map((v, a) => v + cam[a]) as [number, number, number])), H);
        data[8] = ir0;
        for (let i = 0; i < 256; i++) {
          ram.w8(heightsAt + i, maps.heights[i]);
          ram.w8(shadesAt + i, maps.shades[i]);
        }
        const uv = Array.from({ length: 8 }, () => random(256));
        [uv[0] | (uv[1] << 8) | 0x7fff0000, uv[2] | (uv[3] << 8) | 0x1f0000, uv[4] | (uv[5] << 8) | (uv[6] << 16) | (uv[7] << 24)].forEach((w, i) => ram.w32(record + 4 * i, w));
        for (const first of p.verts.length === 4 ? [1, 0] : [0]) {
          const corners = p.verts.slice(first, first + 3);
          const port = groundPoints(s, corners, maps, depth, H, ir0);
          ir0 = port.ir0;
          cpu.r.fill(0);
          cpu.r[R.v1] = scratch;
          corners.forEach((k, i) => {
            const [x, y, z] = rel(k), c = 4 * s.colorIndex[k];
            data[2 * i] = (y << 16) | (x & 0xffff);
            data[2 * i + 1] = z;
            cpu.r[13 + i] = s.colors[c] | (s.colors[c + 1] << 8) | (s.colors[c + 2] << 16);
          });
          cpu.r[R.s5] = 1;
          cpu.r[R.s1] = record;
          ram.w32(scratch + 28, 0);
          ram.w32(scratch + 148, maps.x - cam[0] + 512);
          ram.w32(scratch + 152, maps.z - cam[2] + 512);
          ram.w32(scratch + 368, heightsAt);
          ram.w32(scratch + 460, shadesAt);
          ram.w32(scratch + 468, points);
          ram.w32(scratch + 464, 100);
          ram.w32(scratch + 388, first);
          cpu.run(ram, 0x800461e0 | 0);
          let at = points;
          port.points.forEach((row, j) => row.forEach((q, i) => {
            const game = [ram.r32(at), ram.r32(at + 4), ram.u16(at + 8), ram.u16(at + 10)];
            at += 12;
            const uvAt = (a: number) => {
              const [u0, u1, u2] = [0, 1, 2].map((k) => uv[2 * (first + k) + a]);
              return (8 * u0 + i * (u1 - u0) + j * (u2 - u0)) >> 3;
            };
            if (q) drawn++;
            const shot = q && gteRtps(M, q.slice(0, 3).map((v, a) => v - cam[a]), H, 0, 0);
            const mine = q && [q[3] | (q[4] << 8) | (q[5] << 16), (shot!.sy << 16) | (shot!.sx & 0xffff), shot!.sz, uvAt(0) | (uvAt(1) << 8)];
            if (q && depthCueAt(shot!.sz, H)) dark++;
            if (mine ? mine.some((v, k) => v !== game[k]) : game[0] !== -1) {
              if (++wrong <= 5) console.log(`  ${level} ${entryName(e.eid)} polygon ${index} half ${first} frame ${n} point ${i},${j}: game ${game.map((v) => (v >>> 0).toString(16))}, port ${mine?.map((v) => (v >>> 0).toString(16))}`);
            }
          }));
        }
        triangles += raisedGround(s, maps, [index], depth, H).byteLength / WORLD_STRIDE / 3;
      }
    });
  }
  if (wrong || !drawn) problems++;
  console.log(`${wrong || !drawn ? "PROBLEM " : ""}${level}: ${polygons} marked polygons, ${cases} cases, ${drawn} points on the maps (${dark} darkened by depth), ${triangles} triangles, ${wrong} points differ from the game's code`);
}
console.log(problems ? `${problems} problems` : "no problems");
process.exit(problems ? 1 : 0);
