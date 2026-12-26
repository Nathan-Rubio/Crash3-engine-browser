// Runs a level in Node and saves and restores the whole engine: used by autopilot.ts and bossfight.ts.
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { Trig } from "../src/trig.ts";
import { Player } from "../src/player.ts";
import { G } from "../src/gool/runtime.ts";
import * as E from "../src/entity.ts";
export { E, G };

/** Saves and restores the whole engine in place: every object reachable from the root, and the memory. */
export class Snapper {
  objs: any[] = []; skip: Set<any>; ram: any; u8: Uint8Array;
  root: any; base: Int32Array | null = null; i32!: Int32Array;
  constructor(root: any, skip: any[]) { this.root = root; this.skip = new Set(skip); this.ram = root.runtime.ram; this.u8 = this.ram.u8; this.skip.add(this.ram); }
  // 4 KB pages that differ from the first save
  pages(top: number): [number, Int32Array][] {
    this.i32 = this.ram.i32;
    if (!this.base) { this.base = this.i32.slice(0, this.u8.length >> 2); }
    const out: [number, Int32Array][] = [], a = this.i32, b = this.base;
    for (let p = 0x4000; p < top >> 2; p += 1024) { let i = p; const e = p + 1024; while (i < e && a[i] === b[i]) i++; if (i < e) out.push([p, a.slice(p, e)]); }
    return out;
  }
  save() {
    const top = this.ram.top;
    const mem = this.pages(top), sp = this.u8.slice(this.u8.length - 0x400);
    const seen = new Set<any>(), rec: any[] = [];
    const stack = [this.root];
    const push = (v: any) => { if (v !== null && typeof v === "object" && !seen.has(v) && !this.skip.has(v)) { seen.add(v); stack.push(v); } };
    seen.add(this.root);
    while (stack.length) {
      const o = stack.pop();
      if (ArrayBuffer.isView(o)) { if (!(o instanceof DataView) && (o as any).byteLength <= 0x8000) rec.push([o, 3, (o as any).slice()]); continue; }
      if (Array.isArray(o)) { rec.push([o, 0, o.slice()]); for (const v of o) push(v); }
      else if (o instanceof Map) { rec.push([o, 1, [...o]]); for (const [k, v] of o) { push(k); push(v); } }
      else if (o instanceof Set) { rec.push([o, 2, [...o]]); for (const v of o) push(v); }
      else { const ks = Object.keys(o), vs = ks.map((k) => o[k]); rec.push([o, 4, ks, vs]); for (const v of vs) push(v); }
    }
    return { mem, sp, top, entries: [...this.ram.entries], rec };
  }
  load(s: any) {
    // entries added later stay out of the map
    { this.ram.entries.clear(); for (const [k, v] of s.entries) this.ram.entries.set(k, v); }
    const now = this.ram.top;
    this.i32.set(this.base!.subarray(0x4000, (Math.max(now, s.top) + 4095 >> 12) << 10), 0x4000);
    for (const [p, d] of s.mem) this.i32.set(d, p);
    this.ram.top = s.top; this.u8.set(s.sp, this.u8.length - 0x400);
    for (const r of s.rec) {
      const o = r[0];
      if (r[1] === 4) { const ks = r[2], vs = r[3]; for (let i = 0; i < ks.length; i++) if (o[ks[i]] !== vs[i]) o[ks[i]] = vs[i]; }
      else if (r[1] === 0) { o.length = r[2].length; for (let i = 0; i < o.length; i++) o[i] = r[2][i]; }
      else if (r[1] === 1) { o.clear(); for (const [k, v] of r[2]) o.set(k, v); }
      else if (r[1] === 2) { o.clear(); for (const v of r[2]) o.add(v); }
      else o.set(r[2]);
    }
  }
}

/** The level as the page runs it, and its entities. */
export function open(dir: string, id: string) {
  const files = readdirSync(dir, { recursive: true }).map(String);
  const exe = new Uint8Array(readFileSync(`${dir}/SCUS_942.44`));
  const base = files.find((f) => new RegExp(`${id}\\.NSF$`, "i").test(f))!.slice(0, -4);
  const nsf = loadNsf(new Uint8Array(readFileSync(`${dir}/${base}.NSF`)));
  const nsd = new Uint8Array(readFileSync(`${dir}/${base}.NSD`));
  const start = spawns(nsd)[0];
  const zones = readZones(nsf);
  const trig = new Trig(exe);
  const camera = new GameCamera(zones, trig, levelId(nsd));
  camera.start(start.zone, start.path);
  const player = new Player(nsf, nsd, exe, camera);
  const rt = player.runtime, ram = rt.ram;
  const skip: any[] = [nsf, nsd, exe, zones, trig, rt.streams];
  for (const z of zones.values()) { skip.push(z); for (const p of z.paths) { skip.push(p); skip.push(p.items); for (const i of p.items) skip.push(i); } }
  const snap = new Snapper(player, skip);
  const step = (pad: number) => {
    player.pauseCheck();
    const follows = player.cameraFollows;
    if (follows) camera.update(player.cameraTarget(), pad);
    player.frame(pad, camera.zone?.eid ?? null, camera.steerYaw, camera, follows ? camera.gameMode : null);
  };
  // entities by script and subtype
  const ents: { zone: any; type: number; sub: number; id: number; pos: number[] }[] = [];
  for (const e of nsf.entries.values()) {
    if (e.type !== 7) continue;
    const h = new DataView(e.items[0].buffer, e.items[0].byteOffset), i1 = new DataView(e.items[1].buffer, e.items[1].byteOffset);
    const first = h.getUint32(0x184, true) + h.getUint32(0x188, true), n = h.getUint32(0x18c, true);
    for (let i = 0; i < n; i++) {
      const b = e.items[first + i], l = E.propertyList(b);
      const p = E.propertyFind(b, l, 0x4b, 0, 0, 2)?.values;
      const sc = E.propertyInt(b, l, 0x30e) ?? 2;
      if (p) ents.push({ zone: zones.get(e.eid), type: E.propertyInt(b, l, 0xa9) ?? -1, sub: E.propertyInt(b, l, 0xaa) ?? 0, id: E.propertyInt(b, l, 0x9f) ?? -1, pos: [0, 1, 2].map((a) => i1.getInt32(4 * a, true) + p[a] * 2 ** sc) });
    }
  }
  return { nsf, nsd, exe, zones, camera, player, rt, ram, snap, step, ents, id };
}
