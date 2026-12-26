// The level music's sequencer (audio/music.ts), on every sequence of every level:
//   node test/music.ts <extracted folder>
// Reads each sequence as the game's own reader does (80055C58: no length byte after a meta event; 80054030: any but the
// end mark is a tempo of three bytes) and checks that it ends exactly at its data's end, with every status byte known.
// Then plays it for 12 minutes through the sequencer, over its repeats, and looks at the longest time with no note
// started. A reader that lost its place in So0iM (levels 12 and 1A) held the notes on for over a minute.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseSep, parseVab, Sequencer } from "../src/audio/music.ts";
import { entryName, loadNsf } from "../src/nsf.ts";

const dir = process.argv[2];
if (!dir) {
  console.log("usage: node test/music.ts <extracted folder>");
  process.exit(2);
}
const files: string[] = [];
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(d, e.name));
    else if (/^S0+[0-9A-F]+\.NSF$/i.test(e.name)) files.push(join(d, e.name));
  }
};
walk(dir);
files.sort();

const RATE = 44100, STEP = 441, MINUTES = 12, LONGEST = 8;
const seen = new Set<string>();
let problems = 0, sequences = 0, tempos = 0;
for (const f of files) {
  const nsf = loadNsf(new Uint8Array(readFileSync(f)));
  for (const e of nsf.entries.values()) {
    const name = entryName(e.eid);
    if (e.type !== 13 || seen.has(name)) continue;
    seen.add(name);
    const seqs = parseSep(e.items[2]);
    const lines: string[] = [];
    seqs.forEach((s, seq) => {
      sequences++;
      const d = s.data;
      let pos = 0, status = 0, ticks = 0, ended = false, changes = 0;
      const delta = () => {
        let v = 0;
        for (;;) {
          const b = d[pos++];
          v = (v << 7) | (b & 0x7f);
          if (!(b & 0x80)) return v;
        }
      };
      while (pos < d.length && !ended) {
        ticks += delta();
        if (d[pos] & 0x80) status = d[pos++];
        const kind = status >> 4;
        if (kind === 0x9 || kind === 0xb || kind === 0xe) pos += 2;
        else if (kind === 0xc) pos++;
        else if (status === 0xff) {
          if (d[pos++] === 0x2f) ended = true;
          else {
            pos += 3;
            changes++;
          }
        } else {
          problems++;
          console.log(`PROBLEM ${name}/${seq}: status ${status.toString(16)} at ${pos}`);
          break;
        }
      }
      tempos += changes;
      if (!ended || pos > d.length || d.length - pos > 1) {
        problems++;
        console.log(`PROBLEM ${name}/${seq}: ends at ${pos} of ${d.length}`);
      }

      // the sequencer itself
      const vh = nsf.entries.get(new DataView(e.items[0].buffer, e.items[0].byteOffset).getInt32(4, true))?.items[1];
      if (!vh) return;
      const on = new Array(24).fill(false);
      let last = 0, now = 0, gap = 0, notes = 0;
      const player = new Sequencer(parseVab(vh), new Uint8Array(0x80000), seqs, {
        keyOn: (v) => {
          on[v] = true;
          notes++;
          gap = Math.max(gap, now - last);
          last = now;
        },
        keyOff: (v) => (on[v] = false),
        set: () => {},
        playing: (v) => on[v],
      }, 16, RATE);
      player.play(seq);
      for (now = 0; now < MINUTES * 60; now += STEP / RATE) player.advance(STEP);
      gap = Math.max(gap, now - last);
      if (!notes || gap > LONGEST) {
        problems++;
        console.log(`PROBLEM ${name}/${seq}: ${gap.toFixed(1)} s with no note started`);
      }
      lines.push(`${ticks} ticks${changes ? `, ${changes} tempo change` : ""}, ${notes} notes, longest gap ${gap.toFixed(1)} s`);
    });
    console.log(`${name}: ${lines.join(" | ")}`);
  }
}
console.log(`${seen.size} music entries, ${sequences} sequences, ${tempos} tempo changes`);
console.log(problems ? `${problems} PROBLEMS` : "no problems");
process.exit(problems ? 1 : 0);
