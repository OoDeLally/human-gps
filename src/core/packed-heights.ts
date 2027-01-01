import { SHARP_SIZE, SPLIT, type HeightMeta } from './terrain.ts'

/**
 * The file format of heights.bin. Neighbouring heights are almost the same, so
 * only the difference to what the ones before suggest is kept. Then low and high
 * bytes are put apart and zipped. That makes it about four times smaller.
 */

const SIDE = SPLIT + 1

/** Goes over all numbers in the order they can be read again. `visit` gets the position, the one in the file, and what to expect there. */
function walk(d: Int16Array, meta: HeightMeta, visit: (at: number, packed: number, expect: number) => void): void {
  const { w, h } = meta, grid = w * h, count = (d.length - grid) / SHARP_SIZE, scale = (meta.fine ?? 10) / 10
  const guess = (k: number, row: number, i: number, j: number) => (i && j ? d[k - 1]! + d[k - row]! - d[k - row - 1]! : i ? d[k - 1]! : d[k - row]!)
  for (let j = 0, k = 0; j < h; j++) for (let i = 0; i < w; i++, k++) visit(k, k, k ? guess(k, w, i, j) : 0)
  // The same number of every cell comes together, because those are alike.
  for (let c = 0; c < count; c++) {
    const o = grid + c * SHARP_SIZE
    for (let t = 0; t < 2; t++) visit(o + t, grid + t * count + c, c ? d[o + t - SHARP_SIZE]! : 0)
    for (let t = 0; t < SIDE * SIDE; t++) {
      const i = t % SIDE, j = Math.floor(t / SIDE), k = o + 2 + t
      visit(k, grid + (2 + t) * count + c, t ? guess(k, SIDE, i, j) : Math.round(d[d[o + 1]! * w + d[o]!]! * scale))
    }
  }
}

const through = async (bytes: Uint8Array<ArrayBuffer>, by: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(by)).arrayBuffer())

export function packHeights(d: Int16Array, meta: HeightMeta): Promise<Uint8Array> {
  const n = d.length, out = new Uint8Array(n * 2)
  walk(d, meta, (at, packed, expect) => {
    const off = ((d[at]! - expect) << 16) >> 16, v = (off << 1) ^ (off >> 31)
    out[packed] = v & 255
    out[packed + n] = (v >> 8) & 255
  })
  return through(out, new CompressionStream('gzip'))
}

export async function unpackHeights(file: Uint8Array<ArrayBuffer>, meta: HeightMeta): Promise<Int16Array> {
  const bytes = await through(file, new DecompressionStream('gzip')), n = bytes.length / 2, d = new Int16Array(n)
  walk(d, meta, (at, packed, expect) => {
    const v = bytes[packed]! | (bytes[packed + n]! << 8)
    d[at] = expect + ((v >>> 1) ^ -(v & 1))
  })
  return d
}
