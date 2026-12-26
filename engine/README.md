# The engine

TypeScript, Vite and WebGL2; no other libraries. The [main README](../README.md) is for players. How each part works in the
original, with its addresses, is in [CRASH2_RE_NOTES.md](../CRASH2_RE_NOTES.md): the code is still Crash 2's until a part is
ported. What is known of Crash 3 is in [CRASH3_RE_NOTES.md](../CRASH3_RE_NOTES.md).

    npm install
    npm run dev      the two pages, on localhost
    npm run check    type check
    npm run build    the site, in dist/

`play.html` is the game page. `index.html` is the developer page: choose a folder with the files of your own disc
(`S0/`-`S3/` with the `.NSF` / `.NSD` levels, and `SCUS_942.44`) and pick a level. C cycles the cameras: the game's own,
an orbit camera and a free one. The Entries tab lists the level file, the Scripts tab its object scripts (GOOL)
disassembled. In Crash 2 level 3C is the title and 02 the warp room; Crash 3 seems to be the same (not checked).

**Publishing:** `.github/workflows/pages.yml` builds the site and puts it on GitHub Pages, when run by hand.

## Where things are

| Files in `src/` | What |
|---|---|
| `play.ts`, `main.ts`, `session.ts` | the game page, the developer page, what they share |
| `disc.ts`, `gamefiles.ts` | reading a disc image, keeping its files in the browser (IndexedDB) |
| `nsf.ts`, `nsd.ts`, `entity.ts`, `scenery.ts`, `slst.ts`, `objmodel.ts`, `goolformat.ts` | the file formats |
| `player.ts` | one game frame: pad, scripts, spawning, level changes |
| `gool/runtime.ts` | the script interpreter and the object routines, on a PlayStation-style memory (`ram.ts`) |
| `gool/physics.ts`, `collision.ts`, `solids.ts`, `channel.ts`, `water.ts` | movement and collision |
| `surface.ts` | the sea, its buoys, and the ground of the flying levels, made every frame |
| `shadow.ts` | the characters' shadows, drawn into their texture every frame |
| `gool/spawnqueue.ts`, `streams.ts`, `cardmanager.ts`, `memcard.ts` | spawning, picture streams, the memory card |
| `gool/r3000.ts`, `gte.ts` | the native code inside scripts, and the geometry coprocessor |
| `gool/disasm.ts` | the script disassembler |
| `gamecamera.ts` | the game's camera |
| `worldview.ts`, `worldmesh.ts`, `objmesh.ts`, `sprites.ts`, `effects.ts`, `ground.ts` | drawing |
| `audio/` | the sound chip in software, the music sequencer, the game's sound code |

`gool/decompile.ts` (with `gool/names.json`, run by `tools/decompile.ts`) turns scripts into readable pseudo-code, but still
for Crash 1's opcodes and variable names; the pages do not use it. `tools/extract.ts` unpacks a disc image and
`tools/dumpframes.ts` records the engine for [the comparison with the real game](../tools/duckstation/README.md). `tools/autopilot.ts`
plays a level to its exit by itself and `tools/bossfight.ts` wins a boss fight; `test/playthrough.ts` repeats the runs
they found (`test/plays.json`).

## Tests

They run in Node, without a browser, on files extracted from your own disc:

    node test/<name>.ts <extracted folder>

Each one says at its top what it checks. They are Crash 2's: some name its levels and numbers. `test/gooldis.ts` with
`OUT=<folder>` writes every script's listing; listings come from the game's data, so keep them out of the repository.
