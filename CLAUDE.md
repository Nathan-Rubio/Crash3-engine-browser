# Crash Bandicoot: Warped in the browser

Goal: run **Crash Bandicoot: Warped** (Crash 3, PS1, North America, `SCUS_942.44`) in the browser with our own
TypeScript/WebGL2 engine, as faithful to the original game as we can make it. It is an engine only: players open their
own disc image, and no game data is ever included.

Third project of a series. Crash 1 and Crash 2 are finished and public; Crash 3 is built on Crash 2's engine, so this
folder started (2026-12-26) as a copy of the Crash 2 engine. **Until a part is ported and checked, the code here is
still Crash 2's**, with Crash 2's addresses.

| Earlier project | Where | Use |
|---|---|---|
| Crash 2 engine | `C:\Users\INTEL\Documents\Crash2-engine-browser`, github.com/Nathan-Rubio/Crash2-engine-browser | the closest relative; its scripts' listings are in its `gool_listings/`, its files in `extracted/` |
| Crash 1 engine | `C:\Users\INTEL\Downloads\Crash`, github.com/Nathan-Rubio/Crash-engine-browser | notes in `CRASH_RE_NOTES.md`, tools in `tools/` |
| Ghidra projects | `C:\Users\INTEL\Documents\Crash2 Decompile`, `C:\Users\INTEL\Documents\Crash Decompile` | hundreds of named functions to recognise in Crash 3 |

**Never change the Crash 1 or Crash 2 folders, repositories or Ghidra projects from here**: read them, copy from them,
but leave them alone.

## Repository layout

| Path | What |
|---|---|
| `CLAUDE.md` | this file |
| `CRASH3_RE_NOTES.md` | reverse-engineering notes for Crash 3: what is known, what to do next. Read it first in every session; add findings as you go |
| `CRASH2_RE_NOTES.md` | Crash 2's notes, a copy for reference (don't edit). The code's comments point to its sections |
| `engine/` | the browser engine (TypeScript, Vite, WebGL2). Run npm commands here. `engine/README.md` says where things are |
| `engine/tools/` | `extract.ts` (disc image to files), `decompile.ts` (GOOL decompiler, still for Crash 1's opcodes), `dumpframes.ts` (records our engine for the comparison) |
| `tools/duckstation/` | compares our engine with the real game, frame by frame; see its README |
| `tools/ghidra_scripts/` | scripts to set up a Ghidra project and decompile from the command line |
| `tools/match_functions.py` | finds Crash 2's named functions in Crash 3's program (hints; results are in the notes) |
| `tools/crash1/` | Python tools written for Crash 1's formats, to adapt if one is useful |
| `.github/workflows/pages.yml` | publishes the site; by hand only until the game is ready |
| `game/` | the user's disc image (ignored: never committed) |
| `extracted/` | the files read out of it (ignored) |
| `gool_listings/` | GOOL listings (ignored) |

## Working rules

- **Reply in English**, even when the user writes in Portuguese, and keep all text in the project in English.
- **The user reports problems one at a time.** Fix each properly, check it, then wait.
- **Commit and push only when the user asks** ("Commit and push"). Never commit on your own.
- **Git identity:** repo-local `user.name Nathan-Rubio`, `user.email Nathan-Rubio@users.noreply.github.com`. The
  user's personal email address is private: never put it in commits, files, URLs or requests to outside services.
- **Never commit or publish game data:** disc images, NSF/NSD files, the executable, extracted folders, WAD files,
  memory cards, GOOL listings, WAV exports, emulator recordings, Ghidra projects (they contain the executable). The
  root `.gitignore` covers these; check the staged file list before every commit all the same.
- **Faithful to the original.** Port what the game's code does (Ghidra decompile, GOOL disassembly), don't invent
  behaviour that "looks right". When unsure, check the executable, or compare with the real game in DuckStation. Name
  the function or address a port comes from in the code comment and in the notes.
- **A Crash 2 address, offset or constant is only a hint here** until it is checked in Crash 3's executable.
- **Keep the developer page's three cameras:** game camera (the default), orbit chase camera, free fly camera
  (C cycles).
- **World rendering uses the depth buffer.** Don't switch to the game's own polygon draw order (SLST) unless asked.
- **Stop only the programs you started** (dev servers, emulators, background jobs), by their own ID.
- **Don't overwrite the user's memory card** (in the browser or on disk) without telling them first.
- **Browser storage:** the three games share one site, so keep Crash 3's own names (`crash3-engine...`).
- Write notes and commit messages in plain English: say what changed and why, with the game's addresses.

## Checks before saying something works

- `npm run check` (tsc) and `npm run build` pass.
- The Node tests in `engine/test/` run over every level without faults: `node test/<name>.ts ../extracted`. They came
  from Crash 2, and most fail until the part they test is ported (the table in `CRASH3_RE_NOTES.md`). Run several at
  once; one after another they take minutes.
- Look at it in the browser: dev server `npm run dev -- --port 5183` in `engine/` (also in `.claude/launch.json`; Crash
  2 uses 5173), developer page `index.html`, game page `play.html`.
- Say plainly what was not checked.
