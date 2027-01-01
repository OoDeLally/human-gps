import { CAR_HALF, type Edge, type Graph, type Projected } from './graph.ts'

export { CAR_HALF }
const CELL = 1.25
/** Radius of the kerb where two streets meet */
const KERB = 6
/** Distances are only needed close to the edge, so they are capped here. */
const CAP = KERB
/** Roads this far above or below each other have separate edges, in metres */
export const LEVEL = 3.5
/** Ground past the end of a street that is this far off its level belongs to something else */
const OFF = 1
/** Heights are taken this far inside of the kerb at most, in metres. Right behind it there can be a wall. */
const WITHIN = 0.2

export interface Outline {
  /** x, y, z, x, y, z per piece. Neighbouring pieces share their end points exactly. */
  segments: number[]
  /** x, z pointing away from the road, for every end point in `segments` */
  outward: number[]
  /** Metres past the plain widths of the roads, without round kerbs. Negative on the road. */
  past(x: number, z: number): number
  /** Whether the kerb here is measured */
  exact(x: number, z: number): boolean
}

/**
 * The edge of everything drivable around a point, as one continuous line.
 * Rasterises the distance to the road border, then traces the zero level
 * (marching squares). Roads must be sorted from near to far by connection, so
 * the car's own level wins where a bridge crosses another road.
 */
export function roadOutline(g: Graph, roads: Edge[], cx: number, cz: number, radius: number): Outline {
  // Snapped to a world grid, so the line does not wobble when it is rebuilt.
  const i0 = Math.floor((cx - radius) / CELL), j0 = Math.floor((cz - radius) / CELL)
  const n = Math.ceil((2 * radius) / CELL) + 1
  const dist = new Float32Array(n * n).fill(CAP)
  // `height` tells the levels apart, and is where the line is drawn.
  const height = new Float32Array(n * n).fill(NaN)
  const plain = new Float32Array(n * n).fill(CAP), toX = new Float32Array(n * n), toZ = new Float32Array(n * n)
  /** Spots that belong to a tunnel or bridge, and spots right next to streets on two levels */
  const built = new Uint8Array(n * n), between = new Uint8Array(n * n)
  const hard = new Uint8Array(n * n), exact = new Uint8Array(n * n)

  /** Height of the ground at the kerb for a spot outside of it, `f` metres away */
  const atKerb = (e: Edge, p: Projected, f: number, x: number, z: number, y: number) => {
    if (e.bridge || e.tunnel || f + WITHIN <= 0 || p.d < 0.01 || p.along < 0.01 || p.along > e.len - 0.01) return y
    const pull = Math.max(0, p.d - f - WITHIN) / p.d
    return g.heightOn(e, p.along, p.x + (x - p.x) * pull, p.z + (z - p.z) * pull)
  }

  for (const e of roads) {
    const pad = g.widest(e) + CAR_HALF + CAP
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let i = 0; i < e.pts.length; i += 2) {
      x0 = Math.min(x0, e.pts[i]!); x1 = Math.max(x1, e.pts[i]!)
      z0 = Math.min(z0, e.pts[i + 1]!); z1 = Math.max(z1, e.pts[i + 1]!)
    }
    const a0 = Math.max(0, Math.floor((x0 - pad) / CELL) - i0), a1 = Math.min(n - 1, Math.ceil((x1 + pad) / CELL) - i0)
    const b0 = Math.max(0, Math.floor((z0 - pad) / CELL) - j0), b1 = Math.min(n - 1, Math.ceil((z1 + pad) / CELL) - j0)
    for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
      const x = (i + i0) * CELL, z = (j + j0) * CELL
      const p = g.project(e, x, z)
      const f = p.d - g.kerb(e, p, x, z)
      if (f >= CAP || g.pastMouth(e, p, x, z)) continue
      const k = j * n + i
      // The round end of a street reaches past it, for example onto a bridge far above the ground there.
      const own = g.heightOn(e, p.along, p.x, p.z), past = p.along < 0.01 || p.along > e.len - 0.01
      const here = e.bridge || e.tunnel ? own : g.heightOn(e, p.along, x, z)
      // Level with the kerb, also outside of it. Right behind a kerb above a tunnel the height data already falls down to the road below.
      const y = atKerb(e, p, f, x, z, past && Math.abs(here - own) > OFF ? own : here)
      if (!Number.isNaN(height[k]!) && Math.abs(height[k]! - y) > LEVEL) {
        // Beside a street on another level, a spot belongs to the closer kerb. But right
        // next to the other street it stays outside, or there would be no edge between them.
        // Tunnels and bridges can lie right below or above another road. There the closer one by connection wins.
        const other = plain[k]!
        if (other <= 0 || f >= other || built[k] || e.tunnel || e.bridge || (f <= 0 && other < CELL * 1.5)) continue
        between[k] = other < CELL * 1.5 ? 1 : 0
        dist[k] = plain[k] = CAP
        hard[k] = 0
      }
      // Nor can another piece of that street take it over.
      if (between[k] && f <= 0) continue
      const ox = (x - p.x) / (p.d || 1), oz = (z - p.z) / (p.d || 1), real = g.measured(e, p.along) ? 1 : 0, wall = e.bridge || e.tunnel || real ? 1 : 0
      const before = plain[k]!
      // Round kerbs between streets that cross, where nobody measured them. Pieces of the same street face the same way and get none.
      const r = wall || hard[k] || before >= CAP ? 0 : KERB * (1 - Math.abs(ox * toX[k]! + oz * toZ[k]!))
      const round = r > 0.01 ? Math.max(r, Math.min(before, f)) - Math.hypot(Math.max(0, r - before), Math.max(0, r - f)) : CAP
      dist[k] = Math.min(dist[k]!, f, round)
      if (f < before) { plain[k] = f; height[k] = y; toX[k] = ox; toZ[k] = oz; hard[k] = wall; exact[k] = real; built[k] = e.tunnel || e.bridge ? 1 : 0 }
    }
  }

  const segments: number[] = [], outward: number[] = []
  const at = (i: number, j: number) => dist[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]!
  const cross = (i: number, j: number, ii: number, jj: number) => {
    const a = j * n + i, b = jj * n + ii
    const t = dist[a]! / (dist[a]! - dist[b]!)
    const ya = height[a]!, yb = height[b]!
    const y = Number.isNaN(ya) ? yb : Number.isNaN(yb) ? ya : Math.abs(yb - ya) > LEVEL ? (dist[a]! < 0 ? ya : yb) : ya + (yb - ya) * t
    segments.push((i + (ii - i) * t + i0) * CELL, y, (j + (jj - j) * t + j0) * CELL)
    const slope = (di: number, dj: number) =>
      (at(i + di, j + dj) - at(i - di, j - dj)) * (1 - t) + (at(ii + di, jj + dj) - at(ii - di, jj - dj)) * t
    const ox = slope(1, 0), oz = slope(0, 1), l = Math.hypot(ox, oz) || 1
    outward.push(ox / l, oz / l)
  }
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]] as const
    const inside = c.map(([a, b]) => dist[b * n + a]! < 0)
    const cuts: number[] = []
    for (let s = 0; s < 4; s++) if (inside[s] !== inside[(s + 1) % 4]) cuts.push(s)
    // Two separate corners in one cell: keep them apart unless the middle is road.
    if (cuts.length === 4) {
      const mid = c.reduce((sum, [a, b]) => sum + dist[b * n + a]!, 0) < 0
      if (mid === inside[0]) cuts.push(cuts.shift()!)
    }
    for (const s of cuts) {
      // Always walk each grid line in the same direction, so neighbours agree on the point.
      const [p, q] = s < 2 ? [c[s]!, c[s + 1]!] : [c[(s + 1) % 4]!, c[s]!]
      cross(p[0], p[1], q[0], q[1])
    }
  }
  const past = (x: number, z: number) => {
    const u = Math.min(n - 1.001, Math.max(0, x / CELL - i0)), v = Math.min(n - 1.001, Math.max(0, z / CELL - j0))
    const a = Math.floor(u), b = Math.floor(v), k = b * n + a, s = u - a, t = v - b
    return (plain[k]! * (1 - s) + plain[k + 1]! * s) * (1 - t) + (plain[k + n]! * (1 - s) + plain[k + n + 1]! * s) * t
  }
  const clamp = (v: number) => Math.min(n - 1, Math.max(0, Math.round(v)))
  return { segments, outward, past, exact: (x, z) => !!exact[clamp(z / CELL - j0) * n + clamp(x / CELL - i0)] }
}
