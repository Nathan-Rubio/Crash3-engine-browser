// The game page: just the game, from the boot screens on, played from files read out of the player's own disc image.
import { AudioOutput } from "./audio/output.ts";
import { checkGame, Disc, EXE_NAME, wantedFile } from "./disc.ts";
import { forget, keepStored, readStored, store, storedNames } from "./gamefiles.ts";
import type { LevelCarry } from "./gool/runtime.ts";
import { jetpackChoice, jetpackFollow } from "./jetpack.ts";
import { CardPort } from "./memcard.ts";
import { loadNsf } from "./nsf.ts";
import { CARD_KEY, downloadCard, insertCard, startLevel, storedCard } from "./session.ts";
import { Trig } from "./trig.ts";
import { WorldView } from "./worldview.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("view");
const setup = $("setup"), ready = $("ready"), menu = $("menu"), loading = $("loading"), menuButton = $("menuButton");
const setupStatus = $("setupStatus"), menuStatus = $("menuStatus");
const progress = $<HTMLProgressElement>("progress");

/** Written last when a disc image has been read, so a half-finished copy is never played from. */
const COMPLETE = "_COMPLETE";
/** The level the game boots on: main (800117BC) calls main_loop(0x3C), the logos and the title. */
const BOOT_LEVEL = 0x3c;
const VOLUME_KEY = "crash3-engine.volume";

const audio = new AudioOutput();
const memoryCard = new CardPort(storedCard(CARD_KEY));
let view: WorldView | null = null;
/** The game's program and its sine table, from the stored files. */
let program: Uint8Array | null = null;
let trig: Trig | null = null;
const jetpack = $<HTMLSelectElement>("jetpack");
let playing = false;
let request = 0;

const levelName = (id: number, ext: "NSF" | "NSD") => `S${id.toString(16).toUpperCase().padStart(7, "0")}.${ext}`;

function say(el: HTMLElement, text: string, error = false): void {
  el.textContent = text;
  el.classList.toggle("error", error);
}

// ---- first visit: the disc image ---------------------------------------------------------------------------------

async function importDisc(files: File[]): Promise<void> {
  const image = files.filter((f) => !/\.cue$/i.test(f.name)).sort((a, b) => b.size - a.size)[0];
  if (!image) {
    say(setupStatus, "That is the .cue file only: open the .bin file next to it (or both together).", true);
    return;
  }
  $<HTMLButtonElement>("pick").disabled = true;
  progress.hidden = false;
  progress.value = 0;
  try {
    say(setupStatus, `Reading ${image.name}…`);
    const disc = await Disc.open(image);
    const all = await disc.files();
    const problem = await checkGame(disc, all);
    if (problem) throw new Error(problem);
    const wanted = all.filter((f) => wantedFile(f.name));
    if (!wanted.some((f) => f.name.toUpperCase() === levelName(BOOT_LEVEL, "NSF"))) throw new Error("the disc image has no level files");
    await forget();
    const total = wanted.reduce((n, f) => n + f.size, 0);
    let read = 0;
    for (const f of wanted) {
      await store(f.name, await disc.read(f));
      read += f.size;
      progress.value = read / total;
      say(setupStatus, `Copying the game files: ${Math.round((100 * read) / total)} %`);
    }
    await store(COMPLETE, new Uint8Array(1));
    await keepStored();
    say(setupStatus, "");
    progress.hidden = true;
    await showReady();
  } catch (err) {
    progress.hidden = true;
    const text = err instanceof Error ? err.message : String(err);
    const full = /quota|space/i.test(text) ? "The browser has no room for the game files (about 160 MB). Free some space and try again." : text;
    say(setupStatus, `Could not use ${image.name}: ${full}`, true);
  } finally {
    $<HTMLButtonElement>("pick").disabled = false;
  }
}

$("pick").addEventListener("click", () => $<HTMLInputElement>("disc").click());
$<HTMLInputElement>("disc").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  if (files.length) void importDisc(files);
});

// ---- playing ----------------------------------------------------------------------------------------------------

async function showReady(): Promise<void> {
  program = await readStored(EXE_NAME);
  if (!program) throw new Error("the game's program is missing from the stored files; open the disc image again");
  trig = new Trig(program);
  setup.hidden = true;
  ready.hidden = false;
  $("start").focus();
}

/** Starts a level from the stored files; `carry` = what the level before left (null: the game boots). */
async function play(id: number, carry: LevelCarry | null): Promise<void> {
  const mine = ++request;
  const slow = setTimeout(() => (loading.hidden = false), 300);
  try {
    const [nsf, nsd] = await Promise.all([readStored(levelName(id, "NSF")), readStored(levelName(id, "NSD"))]);
    if (mine !== request) return;
    if (!nsf || !nsd) throw new Error(`level ${id.toString(16).toUpperCase()} is missing from the stored game files`);
    if (!view) {
      view = new WorldView(canvas);
      view.lockCamera = true;
      jetpackFollow(jetpack, view);
      // main_loop's level switch: the view waits until the next level is in
      view.onLevelChange = (next, left) => void play(next, left);
      // for checks from the browser console during development
      if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) Object.assign(globalThis, { worldView: view, audio });
    }
    const level = startLevel(view, loadNsf(nsf), nsd, program, trig, carry, audio, memoryCard);
    if (!level.player) throw new Error(`level ${id.toString(16).toUpperCase()} could not start`);
    view.setCameraMode("game");
  } catch (err) {
    openMenu();
    say(menuStatus, `${err instanceof Error ? err.message : err}. Try "Forget the game files" and open the disc image again.`, true);
  } finally {
    clearTimeout(slow);
    loading.hidden = true;
  }
}

$("start").addEventListener("click", () => {
  ready.hidden = true;
  playing = true;
  void audio.start();
  canvas.focus();
  void play(BOOT_LEVEL, null);
});

// ---- the menu ---------------------------------------------------------------------------------------------------

function openMenu(): void {
  if (!playing || !menu.hidden) return;
  menu.hidden = false;
  if (view) view.frozen = true;
  audio.paused = true;
  say(menuStatus, "");
  $("resume").focus();
}

function closeMenu(): void {
  if (menu.hidden) return;
  menu.hidden = true;
  if (view) view.frozen = false;
  audio.paused = false;
  canvas.focus();
}

window.addEventListener(
  "keydown",
  (e) => {
    if (e.code !== "Escape" || !playing) return;
    e.preventDefault();
    e.stopPropagation();
    if (menu.hidden) openMenu();
    else closeMenu();
  },
  { capture: true },
);
menuButton.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
$("resume").addEventListener("click", closeMenu);
menu.addEventListener("click", (e) => {
  if (e.target === menu) closeMenu(); // a click beside the card
});

// the menu button shows while the mouse moves, then fades
let idle = 0;
window.addEventListener("pointermove", () => {
  if (!playing) return;
  menuButton.classList.add("shown");
  clearTimeout(idle);
  idle = window.setTimeout(() => menuButton.classList.remove("shown"), 2000);
});

$("fullscreen").addEventListener("click", () => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.().catch(() => say(menuStatus, "This browser does not allow full screen here.", true));
});
document.addEventListener("fullscreenchange", () => {
  $("fullscreen").textContent = document.fullscreenElement ? "Leave full screen" : "Full screen";
});

const volume = $<HTMLInputElement>("volume");
const savedVolume = Number(localStorage.getItem(VOLUME_KEY) ?? 100);
volume.value = String(Number.isFinite(savedVolume) ? savedVolume : 100);
audio.volume = Number(volume.value) / 100;
volume.addEventListener("input", () => {
  audio.volume = Number(volume.value) / 100;
  localStorage.setItem(VOLUME_KEY, volume.value);
});

jetpackChoice(jetpack, () => view);

$("cardLoad").addEventListener("click", () => $<HTMLInputElement>("cardFile").click());
$<HTMLInputElement>("cardFile").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const problem = insertCard(memoryCard, new Uint8Array(await file.arrayBuffer()), CARD_KEY);
  if (problem) say(menuStatus, `${file.name} is ${problem}.`, true);
  else say(menuStatus, `${file.name} is in the memory card slot.`);
});
$("cardSave").addEventListener("click", () => downloadCard(memoryCard, "crash3-memory-card.mcd"));

$("forget").addEventListener("click", async () => {
  if (!confirm("Forget the game files? You will need to open the disc image again. Your memory card stays.")) return;
  await forget();
  location.reload();
});

// ---- start ------------------------------------------------------------------------------------------------------

async function boot(): Promise<void> {
  if ((await storedNames()).includes(COMPLETE)) {
    try {
      await showReady();
      return;
    } catch (err) {
      say(setupStatus, `The stored game files cannot be used: ${err instanceof Error ? err.message : err}`, true);
    }
  }
  setup.hidden = false;
  $("pick").focus();
}
void boot();
