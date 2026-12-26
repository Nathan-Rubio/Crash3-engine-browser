// The memory card manager (src/gool/cardmanager.ts) against the game's own code in WARPSCUS.BIN:
//   node test/card.ts <extracted folder>
// The overlay is put where the console loads it (8006EA78) and its functions run by the R3000 core from the same memory
// as ours: emptying a slot, storing and loading progress, the best times (many random tables), the checksum and its
// check. Then a whole card session: an unformatted card, formatting, saving, another visit reading the file back, a
// damaged file, a full card and no card. Last, the warp room's own menu (CardC), worked with the pad: a game saved under
// a typed name on one visit and loaded on the next.
import { readFileSync, readdirSync } from "node:fs";
import { loadNsf } from "../src/nsf.ts";
import { GoolRuntime } from "../src/gool/runtime.ts";
import { R, R3000 } from "../src/gool/r3000.ts";
import { CardImage, CardPort } from "../src/memcard.ts";
import { GameCamera, readZones } from "../src/gamecamera.ts";
import { levelId, spawns } from "../src/nsd.ts";
import { Player } from "../src/player.ts";
import { Trig } from "../src/trig.ts";
import { G } from "../src/gool/runtime.ts";

const [dir = "../extracted"] = process.argv.slice(2);
const files = readdirSync(dir, { recursive: true }).map(String);
const read = (re: RegExp) => new Uint8Array(readFileSync(`${dir}/${files.find((f) => re.test(f))}`));
const exe = read(/SCUS_942\.44$/), overlay = read(/WARPSCUS\.BIN$/i);
let problems = 0;
const check = (what: string, ok: boolean) => {
  if (!ok) problems++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
};
let seed = 4242;
const random = (n: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x80000000) * n);
};
const MGR = 0x80060908 | 0, NAME = 0x8005c014 | 0, KEY = 0x80069174 | 0, TIMES = 0x8006b0e8 | 0, PROGRESS = 0x8006c2d8 | 0;
const SIZE = 0x1d74, GAMES = 0x6f4, GAME = 0x58c;
const open = (id: string, card: CardImage | null) => {
  const re = (x: string) => new RegExp(`S0+${id}\\.${x}$`, "i");
  const rt = new GoolRuntime(loadNsf(read(re("NSF"))), read(re("NSD")), exe, undefined, null, new CardPort(card));
  return rt;
};
// the manager's private functions
type Inner = { command(k: number, a: number): number; update(): void; clearGame(p: number, all: boolean): void;
  mergeTimes(): void; sealGames(): void; verifyGames(): number };

// ---- the same functions, ours and the game's ----
{
  const rt = open("02", new CardImage()), ram = rt.ram, card = rt.card as unknown as Inner;
  const mgr = ram.r32(MGR);
  check("the warp room makes the manager", mgr !== 0);
  ram.load(0x8006ea78 | 0, overlay);
  const cpu = new R3000();
  cpu.absoluteJumps = true;
  cpu.maxSteps = 1000000;
  const stack = ram.alloc(0x2000) + 0x1f00;
  const HOOKS = [0x80048090, 0x800480b0, 0x80048100, 0x800185c8];
  HOOKS.forEach((a, i) => [0x48020000 | i, 0x03e00008, 0].forEach((w, k) => ram.w32((a + 4 * k) | 0, w)));
  const str = (a: number) => {
    let s = "";
    for (let c; (c = ram.u8at(a++)); ) s += String.fromCharCode(c);
    return s;
  };
  cpu.gte = (w) => {
    const r = cpu.r, id = w & 0xff;
    if (id === 0) return str(r[4]) === str(r[5]) ? 0 : 1;
    if (id === 1) [...str(r[5]), "\0"].forEach((c, i) => ram.w8(r[4] + i, c.charCodeAt(0)));
    if (id === 2) for (let i = 0; i < r[6]; i++) ram.w8(r[4] + i, r[5]);
    return r[4]; // the texts on screen (800185C8) are left out
  };
  const run = (pc: number, ...args: number[]) => {
    cpu.r.fill(0);
    args.forEach((v, i) => (cpu.r[4 + i] = v));
    cpu.r[R.sp] = stack;
    cpu.r[R.gp] = 0x80060878 | 0;
    cpu.run(ram, pc | 0);
    return cpu.r[R.v0];
  };
  ram.w32(0x80069038 | 0, 0); // g[80], the texts' record: none
  const places: [number, number][] = [[mgr, SIZE], [NAME, 0x20], [KEY, 4], [TIMES, 40 * 36], [PROGRESS, 0x200], [0x80068f54 | 0, 4], [0x800609d8 | 0, 4]];
  const take = () => places.map(([a, n]) => ram.bytes(a, n).slice());
  const put = (m: Uint8Array[]) => places.forEach(([a], i) => ram.load(a, m[i]));
  const same = (a: Uint8Array[], b: Uint8Array[]) => a.every((x, i) => x.every((v, k) => v === b[i][k]));
  const both = (what: string, setup: () => void, ours: () => number | void, theirs: () => number, times = 200) => {
    let bad = 0;
    for (let n = 0; n < times; n++) {
      setup();
      const start = take(), a = ours(), mine = take();
      put(start);
      const b = theirs();
      if ((a !== undefined && a !== b) || !same(mine, take())) bad++;
    }
    check(`${what}: ${times} runs as the game's code${bad ? `, ${bad} differ` : ""}`, bad === 0);
  };
  // few different times and names, so that equal, empty and full tables all come up
  const table = (at: number, levels: number) => {
    for (let i = 0; i < levels * 4; i++) {
      const none = random(4) === 0;
      for (let k = 0; k < 9; k++) ram.w8(at + 9 * i + k, none ? 0 : k === 0 ? random(6) : k === 1 ? random(2) : k === 8 ? random(3) : 7);
    }
  };
  const fill = () => {
    for (let i = 0; i < SIZE; i += 4) ram.w32(mgr + i, random(0x7fffffff));
    table(TIMES, 40);
    table(mgr + 0x9b0, 20);
    table(mgr + 0xc6c, 20);
    for (let i = 0; i < 0x200; i += 4) ram.w32(PROGRESS + i, random(0x7fffffff));
    ram.w32(KEY, random(3));
    ram.load(NAME, new TextEncoder().encode(["ONE\0", "TWO\0"][random(2)]));
    for (let i = 0; i < 4; i++) {
      ram.w32(mgr + GAMES + i * GAME + 0x28, random(3));
      ram.load(mgr + GAMES + i * GAME + 0xc, new TextEncoder().encode(["ONE\0", "TWO\0"][random(2)]));
    }
  };
  let slot = 0;
  const any = () => (fill(), void (slot = random(4)));
  both("an empty slot (80071ABC)", any, () => card.clearGame(mgr + GAMES + slot * GAME, true), () => run(0x80071abc, mgr + GAMES + slot * GAME, 1));
  both("emptying a slot, the times kept", any, () => card.command(15, slot), () => (run(0x80071abc, mgr + GAMES + slot * GAME, 0), 0));
  both("the best times (80071E14)", any, () => card.mergeTimes(), () => run(0x80071e14), 500);
  both("progress into a slot (80071C8C)", any, () => card.command(13, slot), () => run(0x80071c8c, slot));
  both("a slot loaded (80072094)", any, () => card.command(14, slot), () => run(0x80072094, slot));
  both("a slot's name taken (80071D38)", any, () => card.command(16, slot), () => (run(0x80071d38, slot), 0));
  both("the name in use compared (80071880)", any, () => card.command(18, slot), () => run(0x80071880, slot));
  both("the seal (80071B5C)", any, () => card.sealGames(), () => run(0x80071b5c), 50);
  both("the check (80071BD0)", () => {
    any();
    card.sealGames();
    const what = random(3);
    if (what === 1) ram.w8(mgr + GAMES + random(4 * GAME), random(256));
    if (what === 2) { // another version, its sum right
      ram.w32(mgr + GAMES, 5);
      ram.w32(mgr + 0x718, ram.r32(mgr + 0x718) - 1);
    }
  }, () => card.verifyGames(), () => run(0x80071bd0), 90);
}

// ---- a card session ----
const G59 = 0x80068fe4 | 0;
const session = (image: CardImage | null, id = "02") => {
  const rt = open(id, image), ram = rt.ram, card = rt.card as unknown as Inner, mgr = ram.r32(MGR);
  const step = (n = 400) => {
    for (let i = 0; i < n; i++) card.update();
    return ram.r32(G59);
  };
  return { rt, ram, card, mgr, step, slot: (i: number) => mgr + GAMES + i * GAME };
};
const flags = (v: number) => "0x" + (v >>> 0).toString(16);
{
  const image = new CardImage();
  image.writeSector(0, new Uint8Array(128)); // not formatted
  const a = session(image);
  const f = a.step();
  check(`an unformatted card is told apart (flags ${flags(f)})`, !image.formatted() && (f & 8) !== 0);
  check("the format command is taken", a.card.command(5, 0) === 0);
  a.step();
  check(`the card is formatted (flags ${flags(a.ram.r32(G59))})`, image.formatted() && (a.ram.r32(G59) & 0xd) === 0);
  for (let i = 0; i < 0x200; i += 4) a.ram.w32(PROGRESS + i, 0x1000 + i);
  a.ram.load(NAME, new TextEncoder().encode("COCO\0"));
  a.ram.w8(TIMES + 36 * 25, 50); // level 25's best time
  a.card.command(17, 2);
  a.card.command(13, 2);
  check("the save command is taken", a.card.command(3, 0) === 0);
  a.step();
  const [file] = image.files();
  const bytes = file && image.read(file.name)!;
  check(`one file of one block: ${file?.name}`, image.files().length === 1 && /^BASCUS-94244\d{8}$/.test(file.name) && file.size === 0x2000);
  check("its title frame", bytes[0] === 0x53 && bytes[1] === 0x43 && bytes[3] === 1);

  for (const id of ["02", "3C"]) {
    const b = session(image, id);
    const f2 = b.step();
    // (the check leaves its sum, slot 0's +0x24, at 0)
    const same = Array.from({ length: 4 * GAME }, (_, i) => (i >> 2) === 9 || b.ram.u8at(b.slot(0) + i) === bytes[0x200 + i]).every(Boolean);
    check(`level ${id} reads the file back (flags ${flags(f2)})`, (f2 & 0x8f) === 0 && same && b.ram.r32(b.slot(2) + 4) === 0 && b.ram.r32(b.slot(1) + 4) === 1);
    b.card.command(14, 2);
    check("  progress, name and best time are back", b.ram.r32(PROGRESS + 0x1fc) === 0x11fc && b.ram.u8at(NAME) === 67 && b.ram.u8at(TIMES + 36 * 25) === 50);
  }
  const c = session(image); // saving again writes over the same file
  c.step();
  c.card.command(13, 0);
  c.card.command(3, 0);
  c.step();
  check("saving again keeps one file", image.files().length === 1 && image.read(file.name)!.some((v, i) => v !== bytes[i]));

  const broken = image.read(file.name)!.slice();
  broken[0x900] ^= 1;
  image.write(file.name, broken);
  const d = session(image);
  const f4 = d.step();
  check(`a damaged file is noticed and its slots emptied (flags ${flags(f4)})`, (f4 & 0x80) !== 0 && d.ram.r32(d.slot(0) + 4) === 1);
  check("  the notice goes away", d.card.command(2, 0) === 1 && (d.step(5) & 0x80) === 0);
}
{
  const full = new CardImage();
  full.format();
  for (let i = 0; i < 15; i++) full.create(`BASLUS-00000X${i}`, 1);
  const f = session(full).step();
  check(`a full card (flags ${flags(f)})`, (f & 0x40) !== 0);
  const n = session(null).step();
  check(`no card (flags ${flags(n)})`, (n & 4) !== 0);
}
{
  const rt = open("0C", new CardImage());
  check("other levels have no manager", rt.ram.r32(MGR) === 0 && (rt.card as unknown as Inner).command(13, 0) === 1);
}

// ---- the menu of the warp room ----
{
  const image = new CardImage();
  image.format();
  const X = 0x40, UP = 0x1000;
  // Crash is put on the save pad; `presses` are [frame, button]
  const visit = (presses: [number, number][], frames: number, before: (ram: GoolRuntime["ram"]) => void) => {
    const nsf = loadNsf(read(/S0+02\.NSF$/i)), nsd = read(/S0+02\.NSD$/i);
    const camera = new GameCamera(readZones(nsf), new Trig(exe), levelId(nsd));
    const spawn = spawns(nsd)[0];
    camera.start(spawn.zone, spawn.path);
    const player = new Player(nsf, nsd, exe, camera, null, null, new CardPort(image));
    const ram = player.runtime.ram;
    for (let i = 0; i < frames; i++) {
      const follows = player.cameraFollows;
      if (follows) camera.update(player.cameraTarget());
      const pad = presses.find(([at]) => i >= at && i < at + 3)?.[1] ?? 0;
      player.frame(pad, camera.zone?.eid ?? null, camera.steerYaw, camera, follows ? camera.gameMode : null);
      if (i === 90) before(ram);
      if (i === 100) {
        ram.w32(ram.r32(G.player) + 0x60, -1300 << 8);
        ram.w32(ram.r32(G.player) + 0x68, -900 << 8);
      }
    }
    if (player.runtime.faults.length) console.log(player.runtime.faults.slice(0, 3));
    check("  no script fault", player.runtime.faults.length === 0);
    return ram;
  };
  // SAVE GAME, the first slot, eight times "A", OK
  const name: [number, number][] = Array.from({ length: 9 }, (_, i) => [420 + 20 * i, X]);
  visit([[300, X], [360, X], ...name], 700, (ram) => {
    ram.w32(PROGRESS, 7);
    ram.w8(TIMES + 36 * 25, 88);
  });
  check("the menu saves a game", image.files().length === 1);
  // LOAD GAME, the first slot
  const ram = visit([[300, UP], [330, X], [400, X]], 480, (r) => check("  nothing is loaded before", r.r32(PROGRESS) === 0));
  check("the menu loads it on the next visit", ram.r32(PROGRESS) === 7 && ram.u8at(TIMES + 36 * 25) === 88 && ram.u8at(NAME) === 65);
}
if (problems) process.exit(1);
