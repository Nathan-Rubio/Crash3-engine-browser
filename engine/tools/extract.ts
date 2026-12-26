// Extracts every file of a disc image: node tools/extract.ts <disc image .bin/.iso> <output folder>
// (the output is game data: keep it in the ignored folder extracted/)
import { mkdirSync, openAsBlob, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { Disc } from "../src/disc.ts";

const [image, out] = process.argv.slice(2);
if (!image || !out) {
  console.log("usage: node tools/extract.ts <disc image> <output folder>");
  process.exit(2);
}
const disc = await Disc.open(await openAsBlob(image));
const files = await disc.files();
const root = resolve(out);
for (const f of files) {
  const to = resolve(join(root, f.path));
  if (!to.startsWith(root + sep)) throw new Error(`${f.path} would land outside ${out}`);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, await disc.read(f));
  console.log(`${f.path}  LBA ${f.lba}  ${f.size} bytes`);
}
console.log(`${files.length} files`);
