// The shortest way through a sea level, from its wall map (src/gool/waves.ts move): used by autopilot.ts.
const WALLS = 0x80067760 | 0; // points at the map: a byte for every square of 1024 x 1024 units, 256 across

/**
 * How far it is from every square to `to`, in world units, round the shores. Bits 7, 5, 3 and 1 of a square stop who comes
 * in from low z, low x, high z and high x. Squares with a cut corner and those at a shore cost more, to keep off them.
 */
export function sailing(ram: { r32(a: number): number; u8at(a: number): number }, to: number[]) {
  const map = ram.r32(WALLS);
  const at = (x: number, z: number) => ram.u8at(map + ((z & 255) << 8) + (x & 255));
  const dist = new Float64Array(65536).fill(Infinity), next = new Int32Array(65536).fill(-1);
  /** Whether a move by dx, dz into this square is stopped. */
  const shut = (x: number, z: number, dx: number, dz: number) =>
    !!(at(x, z) & ((dz > 0 ? 0x80 : dz < 0 ? 8 : 0) | (dx > 0 ? 0x20 : dx < 0 ? 2 : 0)));
  const heap: [number, number][] = []; // distance, square: the nearest on top
  const push = (item: [number, number]) => {
    let i = heap.push(item) - 1;
    for (; i && heap[(i - 1) >> 1][0] > item[0]; i = (i - 1) >> 1) heap[i] = heap[(i - 1) >> 1];
    heap[i] = item;
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (c >= heap.length || heap[c][0] >= last[0]) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
    }
    return top;
  };
  const goal = ((to[2] >> 10) << 8) + (to[0] >> 10);
  dist[goal] = 0;
  push([0, goal]);
  while (heap.length) {
    const [d, i] = pop();
    if (d > dist[i]) continue;
    const x = i & 255, z = i >> 8;
    // from the square (a, b) into this one
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const a = x + dx, b = z + dz;
      if ((!dx && !dz) || a < 0 || b < 0 || a > 255 || b > 255 || shut(x, z, -dx, -dz)) continue;
      if (dx && dz && (shut(a, z, 0, -dz) || shut(x, b, -dx, 0))) continue;
      const shore = at(a + 1, b) || at(a - 1, b) || at(a, b + 1) || at(a, b - 1);
      const n = d + 1024 * Math.hypot(dx, dz) * (shore ? 1.6 : 1) * (at(a, b) & 0x55 ? 5 : 1), j = (b << 8) + a;
      if (n >= dist[j]) continue;
      dist[j] = n;
      next[j] = i;
      push([n, j]);
    }
  }
  /** The square n steps on; from one with no way out, first to its best neighbour. */
  const ahead = (c: number, n: number) => {
    if (next[c] < 0) for (const o of [1, -1, 256, -256, 257, 255, -257, -255]) if (dist[c + o] < dist[c]) c += o;
    for (let i = 0; i < n && next[c] >= 0; i++) c = next[c];
    return c;
  };
  return { dist, ahead };
}
