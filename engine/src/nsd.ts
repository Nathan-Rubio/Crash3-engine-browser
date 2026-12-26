// NSD reader: the level's index file (Crash 2, SCUS_941.54). Layout from nsf_open (80014C68):
//   0x000 256 hash buckets (entry-table indices, made into pointers at load) · 0x400 chunk count · 0x404 entry count
//   0x408 an EID per level (zdat_level_start 8001F9C4 skips the level start when it is the null EID) · 0x40C-0x51F zero
//   0x520 entry table: entries × (location, EID) · then the level header (below), which ends the file.
// Unlike Crash 1 there is no loading banner after the header: nsf_open trims the buffer to exactly the header.
import { NULL_EID, view } from "./nsf.ts";

/** Level header field offsets (from the header start). */
const SPAWN_COUNT = 0x00, LEVEL_ID = 0x08, GOOL_MAP = 0x10, PROJECTION = 0x110, SPAWNS = 0x1dc;
/** Size of a spawn record: nsf_open sizes the NSD as 0x714 + entries × 8 + (spawn count - 1) × 0x18. */
export const SPAWN_SIZE = 0x18;

export function chunkCount(nsd: Uint8Array): number {
  return view(nsd).getUint32(0x400, true);
}

export function entryCount(nsd: Uint8Array): number {
  return view(nsd).getUint32(0x404, true);
}

/** NSD +0x408: one EID per level (`DAT2L`, `DAThL`...), not an entry in the NSF. Meaning not known yet. */
export function levelEid(nsd: Uint8Array): number {
  return view(nsd).getUint32(0x408, true);
}

/** Offset of the level header (g_nsfState[5], read through DAT_8006759C): right after the entry table. */
export function headerOffset(nsd: Uint8Array): number {
  return 0x520 + entryCount(nsd) * 8;
}

/** The entry table: where each entry is (its chunk's id: odd, 2 × chunk index + 1) and its EID. */
export function entryTable(nsd: Uint8Array): { location: number; eid: number }[] {
  const dv = view(nsd);
  return Array.from({ length: entryCount(nsd) }, (_, i) => ({
    location: dv.getUint32(0x520 + 8 * i, true),
    eid: dv.getUint32(0x524 + 8 * i, true),
  }));
}

/** Hash bucket of an EID (nsd_find_entry 80014B44: `(eid >> 13) & 0x3FC` as a byte offset). */
export function eidBucket(eid: number): number {
  return (eid >>> 15) & 0xff;
}

/**
 * Finds an EID's index in the entry table the way nsd_find_entry_checked (80014B90) does: start at its hash bucket,
 * walk forward until the EID matches; -1 past the end of the table (the game returns -10 there).
 */
export function findEntry(nsd: Uint8Array, eid: number): number {
  const dv = view(nsd);
  const count = entryCount(nsd);
  for (let i = dv.getUint32(4 * eidBucket(eid), true); i < count; i++) {
    if (dv.getUint32(0x524 + 8 * i, true) === eid >>> 0) return i;
  }
  return -1;
}

/** Level ID (header word 2); zdat_level_start hangs if it is not the level that was asked for. */
export function levelId(nsd: Uint8Array): number {
  return view(nsd).getUint32(headerOffset(nsd) + LEVEL_ID, true);
}

/** Header word 3: meaning not known yet (0x1EE in level 11, 0x4D in 02, 1 in 3C). */
export function headerWord3(nsd: Uint8Array): number {
  return view(nsd).getUint32(headerOffset(nsd) + 0x0c, true);
}

/**
 * A place the level can start from. zdat_level_start (8001F9C4) picks record g_spawnIndex (DAT_8006CD7C; 0 except in
 * the warp room, level 02, where it depends on the level Crash came back from), resolves the zone, and starts the
 * camera on path `path` of that zone. Word 2 and the position are not used there; their meaning is unverified.
 */
export interface Spawn {
  zone: number;
  path: number;
  word2: number;
  x: number;
  y: number;
  z: number;
}

/** The spawn records at header +0x1DC; header word 0 is their count. */
export function spawns(nsd: Uint8Array): Spawn[] {
  const dv = view(nsd);
  const h = headerOffset(nsd);
  const count = dv.getUint32(h + SPAWN_COUNT, true);
  const out: Spawn[] = [];
  for (let i = 0; i < count; i++) {
    const o = h + SPAWNS + SPAWN_SIZE * i;
    if (o + SPAWN_SIZE > nsd.length) break;
    out.push({
      zone: dv.getUint32(o, true),
      path: dv.getInt32(o + 4, true),
      word2: dv.getInt32(o + 8, true),
      x: dv.getInt32(o + 12, true),
      y: dv.getInt32(o + 16, true),
      z: dv.getInt32(o + 20, true),
    });
  }
  return out;
}

/** The size nsf_open keeps of the NSD: up to the end of the last spawn record. */
export function expectedSize(nsd: Uint8Array): number {
  return headerOffset(nsd) + SPAWNS + SPAWN_SIZE * view(nsd).getUint32(headerOffset(nsd) + SPAWN_COUNT, true);
}

/** EID of the zone the level starts in (spawn record 0), or null if there is none. */
export function startZone(nsd: Uint8Array): number | null {
  return spawns(nsd)[0]?.zone ?? null;
}

/** Index of the camera path the level starts on, in the start zone (spawn record 0). */
export function startPath(nsd: Uint8Array): number {
  return spawns(nsd)[0]?.path ?? 0;
}

/**
 * Header +0x110: 0x5A in every Crash 2 level, the value that gave the projection distance H = 288 in Crash 1
 * (header +0x114 there). Its use in Crash 2 is unverified; unknown values fall back to 288.
 */
export function projection(nsd: Uint8Array): number {
  const o = headerOffset(nsd) + PROJECTION;
  return projectionDistance(o + 4 <= nsd.length ? view(nsd).getUint32(o, true) : 0);
}

/** H for a header projection value (Crash 1's FUN_80017790 table, unverified for Crash 2). */
export function projectionDistance(value: number): number {
  return ({ 0x1e: 960, 0x25: 800, 0x37: 500, 0x3c: 460, 0x5a: 288 } as Record<number, number>)[value] ?? 288;
}

/**
 * The level's GOOL map: object type -> GOOL entry EID (64 slots at header +0x10, 4 bytes earlier than Crash 1's).
 * level_preload_common_gool (8002EE48) loads slots 0, 3, 4, 5, 9, 0x1D and 0x22 (bytes 0x10..0x98) up front.
 */
export function goolMap(nsd: Uint8Array): number[] {
  const o = headerOffset(nsd) + GOOL_MAP;
  if (o + 256 > nsd.length) return [];
  return Array.from({ length: 64 }, (_, i) => view(nsd).getUint32(o + 4 * i, true));
}

/** True if a GOOL map slot holds an entry. */
export function hasType(map: number[], type: number): boolean {
  return map[type] !== undefined && map[type] !== NULL_EID;
}
