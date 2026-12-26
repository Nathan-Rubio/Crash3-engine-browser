// What both pages share: starting a level (world, camera, Crash and the objects, sound) in the view, and memory card
// slot 1.
import type { AudioOutput } from "./audio/output.ts";
import { GameCamera, readZones } from "./gamecamera.ts";
import type { LevelCarry } from "./gool/runtime.ts";
import { CARD_SIZE, CardImage, type CardPort } from "./memcard.ts";
import { levelId, spawns } from "./nsd.ts";
import type { Nsf } from "./nsf.ts";
import { Player } from "./player.ts";
import { decodeScenery } from "./scenery.ts";
import type { Trig } from "./trig.ts";
import { DrawLists } from "./slst.ts";
import { buildWorldMesh } from "./worldmesh.ts";
import type { WorldView } from "./worldview.ts";

/** What startLevel put in the view. */
export interface Started {
  worlds: number;
  skies: number;
  polygons: number;
  /** End markers left out of the meshes, and polygons whose texture page is not in the level. */
  skipped: number;
  missing: number;
  /** Whether the game camera and Crash are there (they need the program file and the level's own data). */
  camera: boolean;
  player: boolean;
}

/**
 * Builds a level from its WGEO entries and starts it in the view. Sky domes (header +0xC = 1) are drawn around the
 * camera; every other world at its origin. The free camera starts at the first spawn record (NSD), where entity_spawn
 * puts Crash. `carry`: what the previous level left, when the game itself switched to this one (null: the game boots
 * here). `program`: SCUS_941.54, for the game's tables and for running Crash and the objects.
 */
export function startLevel(
  view: WorldView,
  nsf: Nsf,
  nsd: Uint8Array,
  program: Uint8Array | null,
  trig: Trig | null,
  carry: LevelCarry | null,
  audio: AudioOutput,
  card: CardPort,
): Started {
  const pages = [...nsf.textures.values()];
  const layers = new Map([...nsf.textures.keys()].map((eid, i) => [eid, i]));
  const worlds = new Map<number, { mesh: ReturnType<typeof buildWorldMesh>; sky: boolean; scenery: ReturnType<typeof decodeScenery> }>();
  let skies = 0, polygons = 0, skipped = 0, missing = 0;
  for (const e of nsf.entries.values()) {
    if (e.type !== 3) continue;
    const s = decodeScenery(e.items);
    const mesh = buildWorldMesh([s], layers);
    worlds.set(e.eid, { mesh, sky: s.sky, scenery: s });
    skies += Number(s.sky);
    polygons += mesh.polygons;
    skipped += mesh.skipped;
    missing += mesh.missingPages;
  }
  const spawn = spawns(nsd)[0];
  const start: [number, number, number] = spawn ? [spawn.x / 256, spawn.y / 256, spawn.z / 256] : [0, 0, 0];
  let camera: GameCamera | null = null;
  if (trig && spawn) {
    camera = new GameCamera(readZones(nsf), trig, levelId(nsd));
    if (!camera.start(spawn.zone, spawn.path)) camera = null;
  }
  let player: Player | null = null;
  // the level's sound starts with its runtime (nsf_open); without one, the last level's stops
  audio.post({ t: "reset" });
  if (camera && program) {
    player = new Player(nsf, nsd, program, camera, carry, audio.post, card);
    if (!player.alive) player = null;
  }
  view.load({ worlds, pages, start, camera, player, layers, lists: new DrawLists(nsf) });
  return { worlds: worlds.size - skies, skies, polygons, skipped, missing, camera: !!camera, player: !!player };
}

/**
 * Memory card slot 1: a raw 128 KB card image (DuckStation's .mcd format) kept in the browser's storage, so saves stay
 * between visits. The driver lives as long as the page, like the game's, which allocates it at boot.
 */
export const CARD_KEY = "crash3-engine.memcard"; // Crash 1's and 2's pages (same site, same storage) have their own

/** A card slot the pages can put an image in and save from (Crash 1's CardDriver, Crash 2's CardPort). */
export interface CardSlot {
  card: CardImage;
  insert(card: CardImage): void;
}

export function storedCard(key = CARD_KEY): CardImage {
  try {
    const text = localStorage.getItem(key);
    if (text) {
      const raw = atob(text);
      if (raw.length === CARD_SIZE) return keepCard(new CardImage(Uint8Array.from(raw, (c) => c.charCodeAt(0))), key);
    }
  } catch {
    // no storage (private window) or a broken entry: start with a blank card
  }
  return keepCard(new CardImage(), key);
}

/** Saves the card to the browser's storage whenever it changes. */
export function keepCard(image: CardImage, key = CARD_KEY): CardImage {
  image.onChange = () => {
    let raw = "";
    for (let i = 0; i < image.data.length; i += 0x8000) raw += String.fromCharCode(...image.data.subarray(i, i + 0x8000));
    try {
      localStorage.setItem(key, btoa(raw));
    } catch {
      // storage full or unavailable: the card lasts until the page closes
    }
  };
  return image;
}

/** Puts a card image file in slot 1; an error message if it is not one. */
export function insertCard(card: CardSlot, data: Uint8Array, key = CARD_KEY): string | null {
  if (data.length !== CARD_SIZE) return `not a memory card image: a raw PS1 card is ${CARD_SIZE} bytes (DuckStation's .mcd, .mcr)`;
  const image = keepCard(new CardImage(data), key);
  image.onChange?.();
  card.insert(image);
  return null;
}

/** Downloads the card in slot 1 as a file. */
export function downloadCard(card: CardSlot, name: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([card.card.data.slice()], { type: "application/octet-stream" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
