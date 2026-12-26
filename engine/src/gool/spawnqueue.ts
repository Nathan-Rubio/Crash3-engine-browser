// Crash 2's entity spawn queue, ported from SCUS_941.54. See CRASH2_RE_NOTES.md, "The entity spawn queue".
//
// Entities do not come and go with zones: each camera path lists, per path point, the entities to spawn (property
// 0x13C) and to kill (0x13B) as the camera passes that point going toward the path's end. camera_set_path (800200A8,
// gamecamera.ts) walks the points it passes and queues those lists (FUN_8001A13C → FUN_8001A054); this file keeps the
// queue in game RAM and runs it (entity_spawn_queue_run 8001A23C).
//
// A queue entry is 3 words: the key, the object, the request (0x13C spawn, 0x13B kill, 0 done). The key packs the
// entity: byte 0 = which of the current zone's neighbours (header +0x194, only the first 16), bytes 1-2 = its entity ID
// (g_entityFlags index), byte 3 = its index among that zone's entities.
import { G, type GoolRuntime } from "./runtime.ts";

export const SPAWN = 0x13c;
export const KILL = 0x13b;

/** The queue (8006302C, 12-byte entries) and its length (8005F3B8). */
const QUEUE = 0x80067a38 | 0;
const COUNT = 0x80060a94 | 0;
/** Room for 0x80 entries before the next global the game keeps there (not traced; the levels need far fewer). */
const MAX = 0x80;

export class SpawnQueue {
  private readonly rt: GoolRuntime;
  /** Spawns and kills, for the tests. */
  spawned = 0;
  killed = 0;

  constructor(rt: GoolRuntime) {
    this.rt = rt;
  }

  get length(): number {
    return this.rt.ram.r32(COUNT);
  }

  /** Entry i: [key, object, request]. */
  entry(i: number): [number, number, number] {
    const ram = this.rt.ram;
    const e = QUEUE + 12 * i;
    return [ram.r32(e), ram.r32(e + 4), ram.r32(e + 8)];
  }

  /**
   * FUN_8001A054(request, keys, count): for each key, last first, an entry for the same entity gets the new key and
   * request; otherwise a new entry (object 0) is added at the end.
   */
  add(request: number, keys: number[]): void {
    const ram = this.rt.ram;
    for (let k = keys.length - 1; k >= 0; k--) {
      const key = keys[k];
      const n = ram.r32(COUNT);
      let i = 0;
      for (; i < n; i++) {
        const e = QUEUE + 12 * i;
        if ((ram.r32(e) & 0xffff00) === (key & 0xffff00)) {
          ram.w32(e, key);
          ram.w32(e + 8, request);
          break;
        }
      }
      if (i === n) {
        if (n >= MAX) {
          this.rt.count("spawn queue: more than 0x80 entries");
          continue;
        }
        const e = QUEUE + 12 * n;
        ram.w32(COUNT, n + 1);
        ram.w32(e + 8, request);
        ram.w32(e + 4, 0);
        ram.w32(e, key);
      }
    }
  }

  /** FUN_8001A014: every entry becomes a kill request. */
  killAll(): void {
    const ram = this.rt.ram;
    const n = ram.r32(COUNT);
    for (let i = 0; i < n; i++) ram.w32(QUEUE + 12 * i + 8, KILL);
  }

  /**
   * entity_spawn_queue_run(zone, only) (Crash 3 8001AE64), last entry first, for every request or `only` that one. A kill
   * removes the entry (killing the object unless it has +0xAC & 0x1000000 or +0x100 & 0x10000); a spawn that fails
   * also removes it; one that succeeds, or finds the entity already out, keeps the entry as done with its object.
   * `zone` is a zone entry address (GoolRuntime.zone).
   */
  run(zone: number, only = -1): void {
    const rt = this.rt;
    const ram = rt.ram;
    ram.w32(0x80069210 | 0, 0);
    ram.w32(0x80069218 | 0, 0);
    ram.w32(0x80069214 | 0, 0x19000);
    for (let i = ram.r32(COUNT) - 1; i >= 0; i--) {
      const e = QUEUE + 12 * i;
      const request = ram.r32(e + 8);
      if (only !== -1 && only !== request) continue;
      const key = ram.r32(e);
      const id = key & 0xffff00;
      const out = ram.r32(G.entityFlags + (id >>> 6)) & 1;
      let remove = false;
      if (request === KILL) {
        if (out) {
          let obj = ram.r32(e + 4);
          if (!obj) {
            obj = rt.findByEntity(id);
            ram.w32(e + 4, obj);
          }
          if (obj && !(ram.r32(obj + 0xac) & 0x1000000) && !(ram.r32(obj + 0x100) & 0x10000)) {
            rt.kill(obj, true);
            this.killed++;
          }
        }
        remove = true;
      } else if (request === SPAWN) {
        const neighbour = key & 0xff;
        let spawned = false;
        if (!out && neighbour < 0x10) {
          const r = rt.resolve(ram.r32(zone + 0x10) + 0x194 + 4 * neighbour);
          // through zone() so the entities point back at their zone (entity_path_eval reads the origin from it)
          const z = r < -0xff ? rt.zone(ram.r32(r + 4)) : 0;
          const obj = z ? rt.spawnEntity(z, key >>> 24) : -0xe;
          ram.w32(e + 4, obj);
          if (obj > -0xff) remove = true;
          else {
            spawned = true;
            this.spawned++;
          }
        }
        if (!remove) {
          if (!spawned && ram.r32(e + 4) === 0) ram.w32(e + 4, rt.findByEntity(id));
          ram.w32(e + 8, 0);
        }
      }
      if (remove) {
        const n = ram.r32(COUNT);
        for (let j = i + 1; j < n; j++) {
          const from = QUEUE + 12 * j;
          for (let w = 0; w < 12; w += 4) ram.w32(from - 12 + w, ram.r32(from + w));
        }
        ram.w32(COUNT, n - 1);
      }
    }
  }
}
