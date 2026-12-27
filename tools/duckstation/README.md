# Comparing our engine with the real game

DuckStation can be stopped and read through its GDB server. These scripts record the real game's memory at the start of
every frame, and compare it with the same recording from our engine. In Crash 2 this found every fault in the title's
demos, some of them in ordinary play too, that reading the code had missed. The first difference is the one that matters.

**Set up once.** Work on a private copy, never on the user's own DuckStation settings:

1. Copy `C:\Users\INTEL\AppData\Local\Programs\DuckStation` to a temporary folder. Put an empty file `portable.txt` next
   to the program, `settings.ini` from here (muted, no speed limit, a blank memory card, GDB server on port 2345) and a
   folder `bios` with the BIOS from `C:\Users\INTEL\AppData\Local\DuckStation\bios`.
2. Start it as a background job: `duckstation-qt-x64-ReleaseLTCG.exe -batch "<path to the .cue>"`. Attaching pauses the
   game; it runs only while a script lets it. Stop it by its own job ID when done.

**Use.** Python 3, no packages. The addresses of both games are in `games.py`; use `crash3` where the examples say
`crash2`. The recorder stays attached until it has what it asked for; attach it before the title starts its first demo.

    python record.py crash2 <real folder> --demos 7              the title's demos (leave the title alone)
    python record.py crash2 <real folder> --level 3C --frames 300 --press 3C:200:start
    node engine/tools/dumpframes.ts <extracted> <our folder> 1E   our engine playing demo 1E
    python compare.py crash2 <real folder> <our folder> 1E        what differs, and from which frame
    python compare.py crash2 <real> <ours> 1E --trace WillC,0,0 --frames 1-20    one object's fields in both

    python sounds.py crash3 <real folder> <our folder> 1E          the sound effects, one by one (Crash 3 only)

Recordings are game data and large (about 150 KB a frame): keep them out of the repository.

**Tips from Crash 2**

- Demos are the best test: the same buttons, random seed and clock in both games.
- Read at the pad routine's entry: everything of the previous frame is finished, nothing of the next has begun.
- To press buttons, write the raw pad record at that point (`--press` does it).
- Globals the title leaves behind differ harmlessly at the start; look at objects and random seeds first. An extra
  random number or object slot early on changes everything after it.
