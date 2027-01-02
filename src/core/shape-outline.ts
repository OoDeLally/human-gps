import type { Edge, Graph } from './graph.ts'
import { LEVEL, type Outline } from './outline.ts'
import { inQuad, inRing, type RoadShape } from './road-shape.ts'

const CELL = 1.25
/** Distances are only needed close to the edge, in metres */
const CAP = 3
/** A corner follows the ground, but beside a bridge that can drop to the street below. Further than this from its junction it stays level with that, in metres. */
const DROP = 2
/** Heights are taken this far inside of the edge. Right behind it there can be a wall. */
const WITHIN = 0.2

/**
 * The edge of everything drivable around a point, from the shapes of the roads.
 * Like `roadOutline` it notes the distance to the edge on a grid and follows
 * the zero line, and the closer road by connection wins where two levels overlap.
 */
export function shapeOutline(g: Graph, shape: RoadShape, roads: Edge[], cx: number, cz: number, radius: number): Pick<Outline, 'segments' | 'outward'> {
  // Snapped to a world grid, so the line does not wobble when it is rebuilt.
  const i0 = Math.floor((cx - radius) / CELL), j0 = Math.floor((cz - radius) / CELL), n = Math.ceil((2 * radius) / CELL) + 1
  const dist = new Float32Array(n * n).fill(CAP), height = new Float32Array(n * n).fill(NaN)
  /** Spots that belong to a tunnel or bridge, and spots right next to streets on two levels */
  const built = new Uint8Array(n * n), between = new Uint8Array(n * n)
  // One road at a time: distance to its sides, the closest spot there, and whether it is on the road
  const own = new Float32Array(n * n), ownX = new Float32Array(n * n), ownZ = new Float32Array(n * n), along = new Float32Array(n * n), inside = new Uint8Array(n * n), seen = new Int32Array(n * n)
  let turn = 0, touched: number[] = []
  const box = (x0: number, z0: number, x1: number, z1: number, pad: number, use: (k: number, x: number, z: number) => void) => {
    const a1 = Math.min(n - 1, Math.floor((x1 + pad) / CELL) - i0), b1 = Math.min(n - 1, Math.floor((z1 + pad) / CELL) - j0)
    for (let j = Math.max(0, Math.ceil((z0 - pad) / CELL) - j0); j <= b1; j++) for (let i = Math.max(0, Math.ceil((x0 - pad) / CELL) - i0); i <= a1; i++) {
      const k = j * n + i
      if (seen[k] !== turn) { seen[k] = turn; own[k] = CAP; inside[k] = 0; touched.push(k) }
      use(k, (i + i0) * CELL, (j + j0) * CELL)
    }
  }
  const line = (ax: number, az: number, bx: number, bz: number, s0: number, s1: number) => {
    const ux = bx - ax, uz = bz - az, l = ux * ux + uz * uz || 1
    box(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz), CAP, (k, x, z) => {
      const t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / l)), px = ax + ux * t, pz = az + uz * t, d = Math.hypot(px - x, pz - z)
      if (d >= own[k]!) return
      own[k] = d; ownX[k] = px; ownZ[k] = pz
      if (!inside[k]) along[k] = s0 + (s1 - s0) * t
    })
  }
  /** Adds the piece that was just drawn to the grid. */
  const merge = (e: Edge, level = NaN) => {
    const wall = e.tunnel || e.bridge
    for (const k of touched) {
      const d = own[k]!, f = inside[k] ? -d : d
      if (f >= CAP) continue
      let x = ((k % n) + i0) * CELL, z = (Math.floor(k / n) + j0) * CELL
      // Outside, the height is the one just inside of the edge.
      if (!inside[k]) { const pull = (d + WITHIN) / (d || 1); x += (ownX[k]! - x) * pull; z += (ownZ[k]! - z) * pull }
      const ground = g.heightOn(e, along[k]!, x, z), y = Math.abs(ground - level) > DROP ? level : ground, other = dist[k]!
      if (!Number.isNaN(height[k]!) && Math.abs(height[k]! - y) > LEVEL) {
        // Beside a street on another level, a spot belongs to the closer edge. But right next to
        // the other street it stays outside, or there would be no edge between them.
        if (other <= 0 || f >= other || built[k] || wall || (f <= 0 && other < CELL * 1.5)) continue
        between[k] = other < CELL * 1.5 ? 1 : 0
        dist[k] = CAP
      }
      // Nor can another piece of that street take it over.
      if (between[k] && f <= 0) continue
      if (f < dist[k]! || Number.isNaN(height[k]!)) { dist[k] = Math.min(dist[k]!, f); height[k] = y; built[k] = wall ? 1 : 0 }
    }
    touched = []
  }

  const x0 = cx - radius - CAP, x1 = cx + radius + CAP, z0 = cz - radius - CAP, z1 = cz + radius + CAP
  const away = (l: Float64Array, r: Float64Array, i: number) => Math.max(l[i]!, l[i + 2]!, r[i]!, r[i + 2]!) < x0 || Math.min(l[i]!, l[i + 2]!, r[i]!, r[i + 2]!) > x1
    || Math.max(l[i + 1]!, l[i + 3]!, r[i + 1]!, r[i + 3]!) < z0 || Math.min(l[i + 1]!, l[i + 3]!, r[i + 1]!, r[i + 3]!) > z1
  const nodes = new Set<number>()
  for (const e of roads) {
    const { left, right, n: count } = shape.ribbon(e), last = (count - 1) * 2, step = e.len / (count - 1)
    turn++
    for (let i = 0; i < last; i += 2) {
      if (away(left, right, i)) continue
      const s = (i / 2) * step
      box(Math.min(left[i]!, left[i + 2]!, right[i]!, right[i + 2]!), Math.min(left[i + 1]!, left[i + 3]!, right[i + 1]!, right[i + 3]!),
        Math.max(left[i]!, left[i + 2]!, right[i]!, right[i + 2]!), Math.max(left[i + 1]!, left[i + 3]!, right[i + 1]!, right[i + 3]!), 0,
        (k, x, z) => { if (!inside[k] && inQuad(left, right, i, x, z)) { inside[k] = 1; along[k] = s + step / 2 } })
      for (const l of [left, right]) line(l[i]!, l[i + 1]!, l[i + 2]!, l[i + 3]!, s, s + step)
    }
    // Only the end of a dead end is an edge.
    if (g.byNode[e.a]!.length < 2 && !away(left, right, 0)) line(left[0]!, left[1]!, right[0]!, right[1]!, 0, 0)
    if (g.byNode[e.b]!.length < 2 && !away(left, right, last - 2)) line(left[last]!, left[last + 1]!, right[last]!, right[last + 1]!, e.len, e.len)
    merge(e)
    for (const node of [e.a, e.b]) {
      if (nodes.has(node)) continue
      nodes.add(node)
      const hard = g.byNode[node]!.some((i) => g.edges[i]!.bridge)
      for (const { ring: f, from, to } of shape.fansAt(node)) {
        let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity
        for (let i = 0; i < f.length; i += 2) { ax = Math.min(ax, f[i]!); bx = Math.max(bx, f[i]!); az = Math.min(az, f[i + 1]!); bz = Math.max(bz, f[i + 1]!) }
        if (bx < x0 || ax > x1 || bz < z0 || az > z1) continue
        const s = node === e.a ? 0 : e.len
        turn++
        box(ax, az, bx, bz, 0, (k, x, z) => { if (inRing(f, x, z)) { inside[k] = 1; along[k] = s } })
        for (let i = from; i < to; i += 2) line(f[i]!, f[i + 1]!, f[i + 2]!, f[i + 3]!, s, s)
        merge(e, hard ? g.heightOn(e, s, g.nodeX[node]!, g.nodeZ[node]!) : NaN)
      }
    }
  }
  for (const r of shape.islandsNear(cx, cz, radius)) {
    turn++
    let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity
    for (let i = 0; i < r.length; i += 2) {
      const j = (i + 2) % r.length
      ax = Math.min(ax, r[i]!); bx = Math.max(bx, r[i]!); az = Math.min(az, r[i + 1]!); bz = Math.max(bz, r[i + 1]!)
      line(r[i]!, r[i + 1]!, r[j]!, r[j + 1]!, 0, 0)
    }
    box(ax, az, bx, bz, 0, (k, x, z) => { if (inRing(r, x, z)) inside[k] = 1 })
    // Under a bridge, only the part that sticks out is left. If that is the smaller part, it is no obstacle.
    const all = touched.filter((k) => inside[k]), under = all.filter((k) => built[k]).length
    if (under * 2 <= all.length) for (const k of touched) if (!built[k]) dist[k] = Math.max(dist[k]!, inside[k] ? own[k]! : -own[k]!)
    touched = []
  }
  return trace(dist, height, n, i0, j0)
}

/** Follows the zero line (marching squares). Neighbouring pieces share their end points exactly. */
function trace(dist: Float32Array, height: Float32Array, n: number, i0: number, j0: number): { segments: number[]; outward: number[] } {
  const segments: number[] = [], outward: number[] = []
  const at = (i: number, j: number) => dist[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]!
  const cross = (i: number, j: number, ii: number, jj: number) => {
    const a = j * n + i, b = jj * n + ii, t = dist[a]! / (dist[a]! - dist[b]!), ya = height[a]!, yb = height[b]!
    const y = Number.isNaN(ya) ? yb : Number.isNaN(yb) ? ya : Math.abs(yb - ya) > LEVEL ? (dist[a]! < 0 ? ya : yb) : ya + (yb - ya) * t
    segments.push((i + (ii - i) * t + i0) * CELL, y, (j + (jj - j) * t + j0) * CELL)
    const slope = (di: number, dj: number) => (at(i + di, j + dj) - at(i - di, j - dj)) * (1 - t) + (at(ii + di, jj + dj) - at(ii - di, jj - dj)) * t
    const ox = slope(1, 0), oz = slope(0, 1), l = Math.hypot(ox, oz) || 1
    outward.push(ox / l, oz / l)
  }
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]] as const, inside = c.map(([a, b]) => dist[b * n + a]! < 0), cuts: number[] = []
    for (let s = 0; s < 4; s++) if (inside[s] !== inside[(s + 1) % 4]) cuts.push(s)
    // Two separate corners in one cell: keep them apart unless the middle is road.
    if (cuts.length === 4 && c.reduce((sum, [a, b]) => sum + dist[b * n + a]!, 0) < 0 === inside[0]) cuts.push(cuts.shift()!)
    for (const s of cuts) {
      // Always walk each grid line in the same direction, so neighbours agree on the point.
      const [p, q] = s < 2 ? [c[s]!, c[s + 1]!] : [c[(s + 1) % 4]!, c[s]!]
      cross(p[0], p[1], q[0], q[1])
    }
  }
  return { segments, outward }
}
