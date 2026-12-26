import { AudioOutput } from "./audio/output.ts";
import { disassembleLevel, type EntrySource, type Listing } from "./gool/disasm.ts";
import { jetpackChoice, jetpackFollow } from "./jetpack.ts";
import { LEVEL_NAMES } from "./levels.ts";
import type { LevelCarry } from "./gool/runtime.ts";
import { Trig } from "./trig.ts";
import { CardPort } from "./memcard.ts";
import { entityName, findProperty, pathPoint, PROP, propertyInt, propertyList, rowValues, zoneItems, zoneOrigin } from "./entity.ts";
import { entryCount, entryTable, findEntry, goolMap, headerWord3, levelEid, levelId, spawns } from "./nsd.ts";
import { entryName, loadNsf, NULL_EID, TYPES, type Nsf } from "./nsf.ts";
import { CARD_KEY, downloadCard, insertCard, startLevel, storedCard } from "./session.ts";
import { pagePreview } from "./texture.ts";
import { WorldView, type CameraMode } from "./worldview.ts";

interface LevelFiles {
  id: number;
  nsf: File;
  nsd: File;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $("status");
const levelList = $("levels");
const detail = $("detail");
let request = 0;
/** The levels found in the selection, their list buttons, and the level being shown. */
let found: { level: LevelFiles; button: HTMLButtonElement }[] = [];
let shown: LevelFiles | null = null;
/** The 3D view: Crash 2's world geometry with the game, orbit and free cameras. */
let view: WorldView | null = null;
/** The level's GOOL entries; disassembled the first time the Scripts tab shows them. */
let scripts: {
  sources: (EntrySource & { name: string })[];
  map: number[];
  known: Set<number>;
  results: Map<string, Listing> | null;
} | null = null;
/** The game's sine and arctangent tables from SCUS_942.44; without the program file only the free camera works. */
let trig: Trig | null = null;
/** The game's program file (SCUS_942.44), for running Crash himself in the view. */
let program: Uint8Array | null = null;
/** Sound effects and music; the browser lets them start at the first click or key press. */
const audio = new AudioOutput();

/** Memory card slot 1, kept in the browser's storage (its own, apart from the Crash 1 engine's card). */
const memoryCard = new CardPort(storedCard(CARD_KEY));

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");
const bytes = async (f: File) => new Uint8Array(await f.arrayBuffer());

function findLevels(files: Iterable<File>): LevelFiles[] {
  const found = new Map<number, Partial<LevelFiles>>();
  for (const f of files) {
    const m = /^S([0-9A-F]{7})\.(NSF|NSD)$/i.exec(f.name);
    if (!m) continue;
    const id = parseInt(m[1], 16);
    const level = found.get(id) ?? { id };
    level[m[2].toLowerCase() as "nsf" | "nsd"] = f;
    found.set(id, level);
  }
  return [...found.values()].filter((l): l is LevelFiles => !!l.nsf && !!l.nsd).sort((a, b) => a.id - b.id);
}

function drawImage(image: ImageData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  return canvas;
}

/** The NSD's level header for the Entries tab: level ID, spawn records, GOOL map, and an index check. */
function levelHeader(nsd: Uint8Array, nsf: Nsf): HTMLElement[] {
  const name = (eid: number) => (eid === NULL_EID ? "-" : entryName(eid));
  const table = entryTable(nsd);
  const missing = table.filter((e) => !nsf.entries.has(e.eid) && !nsf.textures.has(e.eid));
  const unreachable = table.filter((e, i) => findEntry(nsd, e.eid) !== i);
  const info = document.createElement("p");
  info.textContent =
    `Level ID ${hex(levelId(nsd))}, NSD +0x408 = ${name(levelEid(nsd))}, header word 3 = 0x${headerWord3(nsd).toString(16)}. ` +
    `Entry table: ${table.length} entries, ${missing.length} not read from the NSF` +
    (missing.length ? ` (${missing.map((e) => name(e.eid)).join(" ")})` : "") +
    `, ${unreachable.length} not found through the hash buckets.`;
  const heading = document.createElement("h2");
  heading.textContent = "Spawn records (header +0x2DC)";
  const list = document.createElement("table");
  const add = (tag: "th" | "td", cells: string[]) => {
    const row = list.insertRow();
    for (const text of cells) {
      const cell = document.createElement(tag);
      cell.textContent = text;
      row.append(cell);
    }
  };
  add("th", ["#", "Zone", "Path", "Word 2", "x", "y", "z"]);
  spawns(nsd).forEach((s, i) => add("td", [String(i), name(s.zone), String(s.path), String(s.word2), String(s.x), String(s.y), String(s.z)]));
  const gool = document.createElement("p");
  gool.textContent = "GOOL map (object type: entry): " +
    goolMap(nsd).flatMap((eid, t) => (eid === NULL_EID ? [] : [`${hex(t)} ${name(eid)}`])).join(", ");
  return [info, heading, list, gool];
}

/**
 * The level's entities for the Entries tab, zone by zone: the property lists the game spawns objects from
 * (entity_spawn 80019098). Position = the first path point in world units (x.8 >> 8), as entity_path_eval (8001F054).
 */
function entityTable(nsd: Uint8Array, nsf: Nsf): HTMLElement[] {
  const map = goolMap(nsd);
  const table = document.createElement("table");
  const add = (tag: "th" | "td", cells: string[]) => {
    const row = table.insertRow();
    for (const text of cells) {
      const cell = document.createElement(tag);
      cell.textContent = text;
      row.append(cell);
    }
  };
  add("th", ["Zone", "Item", "Name", "Type", "Sub", "ID", "Position", "Path", "Args", "Other properties"]);
  let count = 0, cameras = 0;
  const zones = [...nsf.entries.values()].filter((e) => e.type === 7).sort((a, b) => entryName(a.eid).localeCompare(entryName(b.eid)));
  for (const e of zones) {
    const z = zoneItems(e.items[0]);
    const origin = zoneOrigin(e.items[1]);
    cameras += z.cameraItems / 3;
    for (let k = z.headerItems + z.cameraItems; k < e.items.length; k++) {
      const item = e.items[k];
      const list = propertyList(item);
      const type = propertyInt(item, list, PROP.type) ?? -1;
      const gool = map[type];
      const pos = pathPoint(item, list, origin);
      const path = findProperty(list, PROP.path);
      const args = findProperty(list, PROP.args);
      const known = new Set<number>(Object.values(PROP));
      add("td", [
        entryName(e.eid), String(k), entityName(item, list),
        `${hex(type)} ${gool === undefined || gool === NULL_EID ? "-" : entryName(gool)}`,
        String(propertyInt(item, list, PROP.subtype)), String(propertyInt(item, list, PROP.id)),
        pos ? pos.map((v) => String(v >> 8)).join(", ") : "-",
        path ? `${path.counts[0]} point${path.counts[0] === 1 ? "" : "s"}` : "-",
        args ? rowValues(item, args).map((v) => hex(v)).join(" ") : "",
        list.props.filter((p) => !known.has(p.id)).map((p) => `${hex(p.id)}=${rowValues(item, p).slice(0, 6).map((v) => hex(v)).join(" ")}`).join("; "),
      ]);
      count++;
    }
  }
  const heading = document.createElement("h2");
  heading.textContent = `Entities (${count} in ${zones.length} zones; ${cameras} camera paths not listed)`;
  return [heading, table];
}

/** Starts a level in the 3D view (made the first time) and returns a line about it for the status bar. */
function showWorld(nsf: Nsf, nsd: Uint8Array, carry: LevelCarry | null): string {
  if (!view) {
    view = new WorldView($<HTMLCanvasElement>("view"));
    view.objectsShown = $<HTMLInputElement>("objects").checked;
    jetpackFollow($<HTMLSelectElement>("jetpack"), view);
    view.onModeChange = () => {
      cameraChoice = view!.cameraMode;
      setCamera(cameraChoice);
    };
    // main_loop's level switch: open the level the game asks for, carrying the game's memory over
    view.onLevelChange = (id, carry) => {
      const next = found.find((f) => f.level.id === id);
      const from = shown ? `from level ${hex(shown.id)}` : "";
      if (next) pickLevel(next.level, `Opened by the game ${from}`, carry);
      else status.textContent = `The game asks for level ${hex(id)} (${from}), which is not among the files given.`;
    };
    // for checks from the browser console during development
    if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) Object.assign(globalThis, { worldView: view, audio });
  }
  const level = startLevel(view, nsf, nsd, program, trig, carry, audio, memoryCard);
  view.textured = $<HTMLInputElement>("textured").checked;
  view.effects = $<HTMLInputElement>("effects").checked;
  setCamera(level.camera ? cameraChoice : "free");
  return `${level.worlds} worlds and ${level.skies} sky domes, ${level.polygons} polygons` +
    (level.skipped ? ` (${level.skipped} end markers left out)` : "") +
    (level.missing ? `, ${level.missing} texture pages missing` : "") +
    (level.camera ? "" : trig ? "; no camera path at the start" : "; give SCUS_942.44 too for the game camera") +
    (level.camera && !level.player ? "; no player entity, the white box stands in for Crash" : "");
}

/** Marks the level's button and shows it; `note` goes after the status line once it is loaded. */
function pickLevel(level: LevelFiles, note = "", carry: LevelCarry | null = null): void {
  levelList.querySelector("[aria-current]")?.removeAttribute("aria-current");
  found.find((f) => f.level === level)?.button.setAttribute("aria-current", "true");
  void showLevel(level, note, carry);
}

/** Shows a level; `carry`: what the previous level left, when the game itself switched to this one. */
async function showLevel(level: LevelFiles, note = "", carry: LevelCarry | null = null): Promise<void> {
  const mine = ++request;
  shown = level;
  const title = `${hex(level.id)} ${LEVEL_NAMES[level.id] ?? "(no name)"}`;
  status.textContent = `Reading ${title}...`;
  try {
    const [nsfData, nsd] = await Promise.all([bytes(level.nsf), bytes(level.nsd)]);
    if (mine !== request) return; // another level was picked meanwhile
    const began = performance.now();
    const nsf = loadNsf(nsfData);
    const ms = performance.now() - began;

    detail.replaceChildren();
    detail.append(...levelHeader(nsd, nsf));

    const groups = new Map<number, string[]>();
    for (const e of nsf.entries.values()) {
      const names = groups.get(e.type) ?? [];
      names.push(entryName(e.eid));
      groups.set(e.type, names);
    }
    if (nsf.textures.size) groups.set(5, [...nsf.textures.keys()].map(entryName));
    const table = document.createElement("table");
    const addRow = (tag: "th" | "td", cells: string[]) => {
      const row = table.insertRow();
      for (const text of cells) {
        const cell = document.createElement(tag);
        cell.textContent = text;
        row.append(cell);
      }
    };
    addRow("th", ["Type", "Count", "Entries"]);
    for (const [type, names] of [...groups].sort((a, b) => a[0] - b[0])) {
      addRow("td", [TYPES[type] ?? String(type), String(names.length), names.sort().join(" ")]);
    }
    detail.append(table);
    detail.append(...entityTable(nsd, nsf));

    const heading = document.createElement("h2");
    heading.textContent = "Texture pages (raw 4-bit view, no palette)";
    detail.append(heading);
    for (const [eid, page] of nsf.textures) {
      const name = document.createElement("div");
      name.textContent = entryName(eid);
      detail.append(name, drawImage(pagePreview(page)));
    }

    setScripts(nsf, nsd);
    const world = showWorld(nsf, nsd, carry);
    const chunks = [...nsf.chunkTypes.values()].reduce((a, b) => a + b, 0);
    status.textContent =
      `${title}: ${chunks} chunks, ${nsf.entries.size + nsf.textures.size} entries read, ${entryCount(nsd)} listed in the NSD, ${ms.toFixed(0)} ms; ${world}` +
      (note ? `. ${note}` : "");
  } catch (err) {
    if (mine === request) status.textContent = `Could not read ${title}: ${err}`;
  }
}

async function showFiles(files: File[]): Promise<void> {
  const mine = ++request;
  const exe = files.find((f) => f.name.toUpperCase() === "SCUS_942.44");
  const exeData = exe ? await bytes(exe) : null;
  if (mine !== request) return;
  trig = exeData ? new Trig(exeData) : null;
  program = exeData;
  const levels = findLevels(files);
  detail.replaceChildren();
  found = levels.map((level) => {
    const button = document.createElement("button");
    button.textContent = `${hex(level.id)}  ${LEVEL_NAMES[level.id] ?? "(no name)"}`;
    button.addEventListener("click", () => pickLevel(level));
    return { level, button };
  });
  levelList.replaceChildren(...found.map((f) => f.button));
  status.textContent = levels.length ? `${levels.length} levels found. Pick one.` : "No levels found: each one needs both its .NSF and .NSD file.";
}

for (const id of ["folder", "files"]) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener("change", () => {
    if (!input.files?.length) return;
    showFiles([...input.files]).catch((err) => (status.textContent = `Could not read the files: ${err}`));
  });
}

// Memory card: put in a card image (a DuckStation .mcd, for instance) or save the current one as a file
$<HTMLInputElement>("cardFile").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const data = await bytes(file);
  input.value = "";
  const problem = insertCard(memoryCard, data, CARD_KEY);
  if (problem) {
    status.textContent = `${file.name} is ${problem}.`;
    return;
  }
  const image = memoryCard.card;
  const saves = image.files().filter((f) => f.name.startsWith("BASCUS-94244")).length;
  status.textContent = `Memory card: ${file.name} is in slot 1 (${image.files().length} files, ${saves} Crash Bandicoot: Warped saves).`;
});
$("cardSave").addEventListener("click", () => downloadCard(memoryCard, "crash3-memory-card.mcd"));

type Tab = "tab3d" | "tabEntries" | "tabScripts";
function showTab(id: Tab): void {
  for (const t of ["tab3d", "tabEntries", "tabScripts"] as Tab[]) $(t).setAttribute("aria-pressed", String(id === t));
  $("view").hidden = id !== "tab3d";
  detail.hidden = id !== "tabEntries";
  $("scripts").hidden = id !== "tabScripts";
  if (id === "tabScripts") showScript();
}

/** Lists the level's GOOL entries in the Scripts tab (Crash first, then by name). */
function setScripts(nsf: Nsf, nsd: Uint8Array): void {
  const map = goolMap(nsd);
  const sources = [...nsf.entries.values()]
    .filter((e) => e.type === 11)
    .map((e) => ({ name: entryName(e.eid), eid: e.eid, items: e.items }))
    .sort((a, b) => Number(b.name === "WillC") - Number(a.name === "WillC") || a.name.localeCompare(b.name));
  const known = new Set([...nsf.entries.keys(), ...nsf.textures.keys()].map((e) => e >>> 0));
  scripts = { sources, map, known, results: null };
  const select = $<HTMLSelectElement>("scriptEntry");
  select.replaceChildren(
    ...sources.map((g) => {
      const option = document.createElement("option");
      option.value = option.textContent = g.name;
      return option;
    }),
  );
  if (!$("scripts").hidden) showScript();
}

function showScript(): void {
  const text = $("scriptText");
  const info = $("scriptInfo");
  if (!scripts || !scripts.sources.length) {
    text.textContent = scripts ? "This level has no GOOL scripts." : "Pick a level first.";
    info.textContent = "";
    return;
  }
  if (!scripts.results) {
    const began = performance.now();
    scripts.results = disassembleLevel(scripts.sources, scripts.known, scripts.map);
    console.log(`disassembled ${scripts.sources.length} GOOL entries in ${(performance.now() - began).toFixed(0)} ms`);
  }
  const name = $<HTMLSelectElement>("scriptEntry").value;
  const r = scripts.results.get(name);
  if (!r) return;
  text.textContent = r.lines.join("\n") + (r.problems.length ? `\n\n; problems:\n${r.problems.map((p) => "; " + p).join("\n")}` : "");
  text.scrollTop = 0;
  const raw = [...r.raw.values()].reduce((a, b) => a + b, 0);
  info.textContent = `Crash 2 GOOL disassembly: ${r.lines.length} lines, ${raw} instructions with fields not worked out yet` +
    (r.problems.length ? `, ${r.problems.length} problems (listed at the end)` : "") +
    ". Native MIPS blocks are indented under their 0x49 instruction; names ending in ? are guesses.";
}

$("tab3d").addEventListener("click", () => showTab("tab3d"));
$("tabEntries").addEventListener("click", () => showTab("tabEntries"));
$("tabScripts").addEventListener("click", () => showTab("tabScripts"));
$("scriptEntry").addEventListener("change", showScript);
$("textured").addEventListener("change", (e) => {
  if (view) view.textured = (e.target as HTMLInputElement).checked;
});
$("sound").addEventListener("change", (e) => {
  audio.enabled = (e.target as HTMLInputElement).checked;
});
$("reset").addEventListener("click", () => view?.toStart());
/** The camera picked in the menu (or with C); levels without the game camera show the free one. */
let cameraChoice: CameraMode = "game";
const HELP_CRASH: Record<CameraMode, string> = {
  game: "Click the view, then WASD or arrows to move Crash, Space to jump, Shift to spin, E to crouch or slide, L circle, I triangle (the HUD), Enter for Start; C changes camera. An Xbox or other gamepad works too",
  orbit: "Click the view, then WASD or arrows to move Crash, Space to jump, Shift to spin, E to crouch or slide, drag or the right stick to turn; C changes camera. An Xbox or other gamepad works too",
  free: "Click the view, then WASD to fly, Q/E down/up, Shift faster, drag to look, wheel for speed (Crash waits); C changes camera",
};
const HELP: Record<CameraMode, string> = {
  game: "Click the view, then WASD to move the white box (Crash's stand-in), Q/E down/up, Shift faster; C changes camera",
  orbit: "Click the view, then WASD to move the white box, Q/E down/up, drag to turn; C changes camera",
  free: "Click the view, then WASD to fly, Q/E down/up, Shift faster, drag to look, wheel for speed; C changes camera",
};
function setCamera(mode: CameraMode): void {
  const select = $<HTMLSelectElement>("camera");
  const game = !!view?.hasGameCamera();
  for (const option of select.options) option.disabled = option.value !== "free" && !game;
  view?.setCameraMode(mode);
  const actual = view?.cameraMode ?? "free";
  select.value = actual;
  $("help").textContent = (view?.hasPlayer() ? HELP_CRASH : HELP)[actual];
}
$<HTMLSelectElement>("camera").addEventListener("change", (e) => {
  cameraChoice = (e.target as HTMLSelectElement).value as CameraMode;
  setCamera(cameraChoice);
  $("view").focus();
});
setCamera("free");
// Crash's state under the view, a few times a second
const crashLine = document.createElement("span");
crashLine.id = "crash";
$("help").after(crashLine);
setInterval(() => {
  const info = view?.playerInfo() ?? "";
  crashLine.textContent = info ? ` · ${info}` : "";
}, 250);
// the zones' world renderers (water, depth cue); off = the game's default renderer everywhere
$<HTMLInputElement>("effects").addEventListener("change", (e) => {
  if (view) view.effects = (e.target as HTMLInputElement).checked;
});
jetpackChoice($<HTMLSelectElement>("jetpack"), () => view);
// the objects the GOOL runtime draws (models; needs the program file)
$<HTMLInputElement>("objects").addEventListener("change", (e) => {
  if (view) view.objectsShown = (e.target as HTMLInputElement).checked;
});
