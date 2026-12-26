// Crash 2 property lists: the entities and camera paths of a zone (ZDAT, type 7), read as entity_property_find
// (80031AE8) reads them. See CRASH2_RE_NOTES.md, "Entities and property lists".
//
// Zone items: zone header item0[0x184] header items (item 0 header, item 1 the zone's other data), then
// item0[0x188] camera items, then item0[0x18C] entities (entity_spawn 80019098 takes entity n from item
// item0[0x184] + item0[0x188] + n). Camera and entity items are property lists:
//   +0 u32 item length, +4 0, +8 0 (in RAM: the list to search next when an ID is missing), +0xC u32 count,
//   +0x10 count × 8-byte headers sorted by ID: u16 id, u16 offset (from +0xC), u8 type, u8 element size, u16 rows.
// Type: bits 0-4 the element kind (1 u8, 2 u16, 3-5 u32, 6 3×s16, 7 3×s32; 0x11 s8, 0x12 s16, 0x13 s32);
// 0x20 = rows keyed by an s16 position (looked up and interpolated by progress); 0x40 = each row has its own
// element count; 0x80 = last property of the list.
// Data at +0xC + offset: u16 count (or u16 counts[rows] with 0x40), then s16 keys[rows] (with 0x20), then, aligned to
// 4 bytes, the rows one after another (count × element size bytes each).
import { view } from "./nsf.ts";

export const PROP_LAST = 0x80;
export const PROP_PER_ROW_COUNT = 0x40;
export const PROP_KEYED = 0x20;

export interface Property {
  id: number;
  /** full type byte */ type: number;
  /** bits 0-4 */ kind: number;
  elementSize: number;
  rows: number;
  /** element count of each row */ counts: number[];
  /** s16 key of each row (PROP_KEYED only) */ keys: number[] | null;
  /** byte offset of row 0's data in the item */ dataOffset: number;
  /** byte offset one past the last row's data */ dataEnd: number;
  /** byte offset of the header's data area (+0xC + offset) */ start: number;
}

export interface PropertyList {
  length: number;
  props: Property[];
}

/** Property IDs whose meaning is known from the executable (see the notes). */
export const PROP = {
  name: 0x2c, // u8 string: the entity's name
  path: 0x4b, // 3×s16 points, zone-relative: world = ((point << scale) + zone origin) << 8 (entity_path_eval, Crash 3 80020670)
  scale: 0x30e, // the points' scale as a shift, 2 without it (new in Crash 3)
  id: 0x9f, // entity ID: index into g_entityFlags (8006B1C4); object var 30 = id << 8
  args: 0xa4, // spawn arguments, passed to gool_object_init as argc/argv
  type: 0xa9, // GOOL type (GOOL map slot); 0 = the player
  subtype: 0xaa, // subtype: picks the initial state (item3[0x50 + subtype])
} as const;

export function propertyList(item: Uint8Array): PropertyList {
  const dv = view(item);
  const count = dv.getUint32(0xc, true);
  const props: Property[] = [];
  for (let i = 0; i < count; i++) {
    const h = 0x10 + i * 8;
    const id = dv.getUint16(h, true), offset = dv.getUint16(h + 2, true);
    const type = dv.getUint8(h + 4), elementSize = dv.getUint8(h + 5), rows = dv.getUint16(h + 6, true);
    const start = 0xc + offset;
    let p = start;
    let counts: number[];
    if (type & PROP_PER_ROW_COUNT) {
      counts = Array.from({ length: rows }, (_, r) => dv.getUint16(start + r * 2, true));
      p += rows * 2;
    } else {
      counts = new Array(rows).fill(dv.getUint16(start, true));
      p += 2;
    }
    let keys: number[] | null = null;
    if (type & PROP_KEYED) {
      keys = Array.from({ length: rows }, (_, r) => dv.getInt16(p + r * 2, true));
      p += rows * 2;
    }
    const dataOffset = (p + 3) & ~3;
    const dataEnd = dataOffset + counts.reduce((s, c) => s + c, 0) * elementSize;
    props.push({ id, type, kind: type & 0x1f, elementSize, rows, counts, keys, dataOffset, dataEnd, start });
  }
  return { length: dv.getUint32(0, true), props };
}

export function findProperty(list: PropertyList, id: number): Property | undefined {
  return list.props.find((p) => p.id === id);
}

/** The elements of one row, as numbers (3-component kinds give 3 numbers per element). */
export function rowValues(item: Uint8Array, p: Property, row = 0): number[] {
  const dv = view(item);
  let o = p.dataOffset;
  for (let r = 0; r < row; r++) o += p.counts[r] * p.elementSize;
  const out: number[] = [];
  const n = p.counts[row] ?? 0;
  for (let i = 0; i < n; i++, o += p.elementSize) {
    switch (p.kind) {
      case 1: out.push(dv.getUint8(o)); break;
      case 0x11: out.push(dv.getInt8(o)); break;
      case 2: out.push(dv.getUint16(o, true)); break;
      case 0x12: out.push(dv.getInt16(o, true)); break;
      case 6: out.push(dv.getInt16(o, true), dv.getInt16(o + 2, true), dv.getInt16(o + 4, true)); break;
      case 7: out.push(dv.getInt32(o, true), dv.getInt32(o + 4, true), dv.getInt32(o + 8, true)); break;
      case 0x13: out.push(dv.getInt32(o, true)); break;
      default: out.push(p.elementSize === 4 ? dv.getUint32(o, true) : dv.getUint8(o));
    }
  }
  return out;
}

/** entity_property_get_int (800321D4): the first element of row 0, read by kind (u8/u16/s8/s16, else u32). */
export function propertyInt(item: Uint8Array, list: PropertyList, id: number): number | undefined {
  const p = findProperty(list, id);
  if (!p || !p.counts[0]) return undefined;
  const dv = view(item);
  switch (p.kind) {
    case 1: return dv.getUint8(p.dataOffset);
    case 2: return dv.getUint16(p.dataOffset, true);
    case 0x11: return dv.getInt8(p.dataOffset);
    case 0x12: return dv.getInt16(p.dataOffset, true);
    default: return dv.getUint32(p.dataOffset, true);
  }
}

/** The entity's name (property 0x2C, a zero-padded string). */
export function entityName(item: Uint8Array, list: PropertyList): string {
  const p = findProperty(list, PROP.name);
  return p ? String.fromCharCode(...rowValues(item, p).filter((c) => c)) : "";
}

/** Zone origin: the first three words of zone item 1 (entity_path_eval reads them through the zone entry +0x14). */
export function zoneOrigin(item1: Uint8Array): [number, number, number] {
  const dv = view(item1);
  return [dv.getInt32(0, true), dv.getInt32(4, true), dv.getInt32(8, true)];
}

/** World position (x.8 fixed point, as obj+0x60) of path point `i` of an entity in a zone with this origin. */
export function pathPoint(item: Uint8Array, list: PropertyList, origin: [number, number, number], i = 0): [number, number, number] | undefined {
  const p = findProperty(list, PROP.path);
  if (!p || i >= p.counts[0]) return undefined;
  const v = rowValues(item, p).slice(i * 3, i * 3 + 3);
  const scale = propertyInt(item, list, PROP.scale) ?? 2;
  const at = (a: number) => ((v[a] << scale) + origin[a]) * 256;
  return [at(0), at(1), at(2)];
}

export interface ZoneItems {
  /** item0[0x184]: header items (item 0 and the zone's data item) */ headerItems: number;
  /** item0[0x188] */ cameraItems: number;
  /** item0[0x18C] */ entities: number;
}

export function zoneItems(header: Uint8Array): ZoneItems {
  const dv = view(header);
  return { headerItems: dv.getUint32(0x184, true), cameraItems: dv.getUint32(0x188, true), entities: dv.getUint32(0x18c, true) };
}

/**
 * A lookup as entity_property_find (80031AE8) does it. `mode` 2: row `at` (an index). Modes 0, 1, 3: rows keyed by
 * position, `at` is a progress in x.8 (key = at >> 8): mode 0 takes the last row whose key is <= the key (none before
 * the first key), mode 1 only a row with exactly that key, mode 3 like mode 0 but interpolates `n` elements toward the
 * next row (0 = the whole row) when it has the same element count and the progress is past the key:
 * a + ((((b - a) * f) >> 7) + 1 >> 1), f = 256 × the fraction between the two keys.
 * Returns the elements from `elem` on (3-component kinds give 3 numbers each), the row's element count and the byte
 * offset of element `elem` (of the row found; mode 3 values may be interpolated), or null where the game returns 0.
 */
export function propertyFind(
  item: Uint8Array, list: PropertyList, id: number, at: number, elem: number, mode: number, n = 0,
): { values: number[]; count: number; offset: number } | null {
  const p = findProperty(list, id);
  if (!p) return null;
  let row: number;
  if (mode === 2) {
    if (p.rows <= at) return null;
    row = at;
  } else {
    if (!p.keys) return null;
    const key = at >> 8;
    if (key < p.keys[0]) return null;
    row = 0;
    while (row + 1 < p.rows && p.keys[row + 1] <= key) row++;
    if (mode === 1 && p.keys[row] !== key) return null;
  }
  const count = p.counts[row];
  let offset = p.dataOffset;
  for (let r = 0; r < row; r++) offset += p.counts[r] * p.elementSize;
  offset += elem * p.elementSize;
  const want = mode === 3 ? (n || count) : count - elem;
  if (mode === 3 ? count < elem + want : count <= elem) return null;
  const values = readElements(item, p.kind, p.elementSize, offset, want);
  if (mode === 3 && p.keys && row !== p.rows - 1 && p.counts[row + 1] === count) {
    const k0 = p.keys[row], span = (p.keys[row + 1] - k0) * 256;
    const into = at - k0 * 256;
    if (into !== 0 && span !== 0) {
      const f = Math.trunc((into * 256) / span);
      const next = readElements(item, p.kind, p.elementSize, offset + count * p.elementSize, want);
      const wide = p.kind === 3 || p.kind === 4 || p.kind === 5 || p.kind === 7 || p.kind === 0x13;
      for (let i = 0; i < values.length; i++) {
        const d = next[i] - values[i];
        let v = values[i] + (((wide ? Math.imul(d, f) : d * f) >> 7) + 1 >> 1);
        if (p.kind === 1) v &= 0xff;
        else if (p.kind === 0x11) v = (v << 24) >> 24;
        else if (p.kind === 2) v &= 0xffff;
        else if (p.kind === 0x12 || p.kind === 6) v = (v << 16) >> 16;
        else v |= 0;
        values[i] = v;
      }
    }
  }
  return { values, count, offset };
}

/** entity_property_get_int (800321D4): element `elem` of a lookup (mode 3 interpolates just that one), or `fallback`. */
export function propertyGet(item: Uint8Array, list: PropertyList, id: number, at: number, elem: number, mode: number, fallback: number): number {
  const r = propertyFind(item, list, id, at, elem, mode, 1);
  return r ? r.values[0] : fallback;
}

/** entity_property_count (800322C0): the element count of the row a lookup finds, 0 if none. */
export function propertyCount(item: Uint8Array, list: PropertyList, id: number, at: number, mode: number): number {
  return propertyFind(item, list, id, at, 0, mode, 1)?.count ?? 0;
}

function readElements(item: Uint8Array, kind: number, size: number, offset: number, n: number): number[] {
  const dv = view(item);
  const out: number[] = [];
  for (let i = 0; i < n; i++, offset += size) {
    switch (kind) {
      case 1: out.push(dv.getUint8(offset)); break;
      case 0x11: out.push(dv.getInt8(offset)); break;
      case 2: out.push(dv.getUint16(offset, true)); break;
      case 0x12: out.push(dv.getInt16(offset, true)); break;
      case 6: out.push(dv.getInt16(offset, true), dv.getInt16(offset + 2, true), dv.getInt16(offset + 4, true)); break;
      case 7: out.push(dv.getInt32(offset, true), dv.getInt32(offset + 4, true), dv.getInt32(offset + 8, true)); break;
      default: out.push(size >= 4 ? dv.getInt32(offset, true) : dv.getUint8(offset));
    }
  }
  return out;
}
