import type { Edge, Graph } from './graph.ts'
import { CAR_HALF, LEVEL, roadOutline } from './outline.ts'
import { shapeOutline } from './shape-outline.ts'
import { smoothCurve } from './smooth.ts'

export const REACH = 80
const REBUILD_AFTER = 12
/** Bends in the edge shorter than this are noise in the map, in metres */
const WAVE = 32
/** The smooth edge stays this close to the mapped one, so corners and islands keep their place */
export const MOST_IN = 1
const MOST_OUT = 2
/** The line is compared over this distance on both sides to find corners, so a short step is none */
const CORNER = 9
const HOLD = 300
/** Measured kerbs count this much more than guessed ones, so only bends below 8 m go */
const MEASURED = 250
/** Bumps in the ground below the edge shorter than about this go, in metres. A bigger step than `STEP` is another level, and stays. */
const BUMP = 5
const STEP = 1.5
/** Loops around less than this are islands, and stay as they are */
const ISLAND = 30

/** Traffic islands up to this width are left out, and the car can drive over them */
const THIN = 2
/** The middle of the car is held back this far from an island. The drawn outline cuts off up to 2 m of a sharp tip. */
const AROUND_ISLAND = CAR_HALF + 2.2

/** One continuous line, about one point per metre */
export interface Line {
  closed: boolean
  /** x, height, z */
  points: [number, number, number][]
  /** x, z pointing away from the road */
  outward: [number, number][]
  /** Where each point was before smoothing, and how far the line now is outside the plain width of the road */
  from: [number, number][]
  moved: number[]
  /** An island too thin to bother with. Not part of the edge. */
  thin: boolean
}

/**
 * The smooth edge of the road around the car. Widths in the map change in steps
 * and every road has its own, so the plain outline wobbles. This one is what is
 * drawn, and also what stops the car.
 */
export class Border {
  lines: Line[] = []
  /** The roads that the edge goes around */
  roads: Edge[] = []
  /** Outlines of the islands that were left out */
  private islands: [number, number][][] = []
  /** Goes up whenever `lines` changes */
  version = 0
  private readonly g: Graph
  private at = { x: Infinity, z: Infinity, edge: -1 }

  constructor(g: Graph) {
    this.g = g
  }

  update(edge: Edge, x: number, z: number): void {
    if (edge.id === this.at.edge && Math.hypot(x - this.at.x, z - this.at.z) < REBUILD_AFTER) return
    this.at = { x, z, edge: edge.id }
    this.roads = this.g.reachable(edge, x, z, REACH)
    this.version++
    if (this.g.shape) { this.lines = shapeLines(this.g, this.roads, x, z); return }
    const all = smoothOutline(this.g, this.roads, x, z, REACH)
    this.lines = all.filter((l) => !l.thin)
    this.islands = all.filter((l) => l.thin).map((l) => l.from)
  }

  /** The way back onto the road for a car at this height: how far it is from the edge, negative outside, and the direction out. Null far from any edge. */
  nearest(x: number, y: number, z: number): { d: number; nx: number; nz: number } | null {
    let best = Infinity, out: { d: number; nx: number; nz: number } | null = null
    for (const { points, outward, closed } of this.lines) for (let i = closed ? 0 : 1; i < points.length; i++) {
      const j = (i + points.length - 1) % points.length, [ax, ay, az] = points[j]!, [bx, , bz] = points[i]!
      if (Math.abs(ax - x) > 6 || Math.abs(az - z) > 6 || Math.abs(ay - y) > LEVEL) continue
      const ux = bx - ax, uz = bz - az, t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)))
      const dx = x - ax - ux * t, dz = z - az - uz * t, d = Math.hypot(dx, dz)
      if (d >= best) continue
      best = d
      const ox = outward[j]![0] + (outward[i]![0] - outward[j]![0]) * t, oz = outward[j]![1] + (outward[i]![1] - outward[j]![1]) * t, o = Math.hypot(ox, oz) || 1
      const outside = dx * ox + dz * oz > 0, k = d > 0.05 ? (outside ? 1 : -1) / d : 0
      out = { d: outside ? -d : d, nx: k ? dx * k : ox / o, nz: k ? dz * k : oz / o }
    }
    return out
  }

  /**
   * How much further out the car can go here than the plain widths say. Negative
   * where it is less. `past` is how far outside of them this spot is.
   */
  slack(x: number, z: number, past: number): number {
    let best = Infinity, moved = 0
    for (const { from, moved: m, closed } of this.lines) for (let i = closed ? 0 : 1; i < from.length; i++) {
      const j = (i + from.length - 1) % from.length, [ax, az] = from[j]!, [bx, bz] = from[i]!
      if (Math.abs(ax - x) > 8 || Math.abs(az - z) > 8) continue
      const ux = bx - ax, uz = bz - az
      const t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)))
      const d = Math.hypot(ax + ux * t - x, az + uz * t - z)
      if (d < best) { best = d; moved = m[j]! + (m[i]! - m[j]!) * t }
    }
    // Only at the edge. In the middle of a junction it has no meaning.
    const plain = moved * Math.min(1, Math.max(0, (CAR_HALF + MOST_OUT + 3 - best) / 2))
    if (!this.onIsland(x, z)) return plain
    // The widths know nothing about islands that were left out. Another kerb beside one still counts,
    // but only as far as the car is into it. Going by the widths would throw the car back across the island.
    return best > CAR_HALF ? FREE : Math.max(plain, past - (CAR_HALF - best))
  }

  /** Whether the car is on an island that was left out, or right beside it */
  onIsland(x: number, z: number): boolean {
    return this.islands.some((l) => reaches(l, x, z))
  }
}

/** The cosine of the smallest turn that gets rounded, about 15 degrees */
const BENT = 0.966
/** The edge from the shapes of the roads. They are smooth already, so it only gets even points and heights. */
function shapeLines(g: Graph, roads: Edge[], x: number, z: number): Line[] {
  const { segments, outward } = shapeOutline(g, g.shape!, roads, x, z, REACH)
  // Closed lines this short are gaps between two shapes, and no islands.
  return chains(segments, outward).filter(({ rows, closed }) => !closed || rows.length > 6).map(({ rows, closed }) => {
    const flat = resample(rows, closed), height0 = level(flat.map((p) => p[1]!), closed)
    const even = round(flat.map((p, i) => [p[0]!, height0[i]!, ...p.slice(2)]), closed)
    return {
      closed, thin: false, moved: even.map(() => 0),
      points: even.map((p): [number, number, number] => [p[0]!, p[1]!, p[2]!]),
      outward: even.map((p): [number, number] => { const l = Math.hypot(p[3]!, p[4]!) || 1; return [p[3]! / l, p[4]! / l] }),
      from: even.map((p): [number, number] => [p[0]!, p[2]!]),
    }
  })
}

/** The edge is never sharp: cuts every corner off, and then the smaller ones that leaves. Straight parts keep their points. */
function round(rows: number[][], closed: boolean): number[][] {
  for (let pass = 0; pass < 3; pass++) {
    const n = rows.length, out: number[][] = []
    rows.forEach((p, i) => {
      const a = rows[closed ? (i - 1 + n) % n : i - 1], b = rows[closed ? (i + 1) % n : i + 1]
      const ux = a ? p[0]! - a[0]! : 0, uz = a ? p[2]! - a[2]! : 0, vx = b ? b[0]! - p[0]! : 0, vz = b ? b[2]! - p[2]! : 0
      if (!a || !b || ux * vx + uz * vz > BENT * Math.hypot(ux, uz) * Math.hypot(vx, vz)) out.push(p)
      else out.push(p.map((v, c) => v + (a[c]! - v) * 0.3), p.map((v, c) => v + (b[c]! - v) * 0.3))
    })
    rows = out
  }
  return rows
}

/** More than any road is wide, so nothing stops the car */
const FREE = 50

/** Whether a spot is on an island, or too close to it for the car */
function reaches(island: [number, number][], x: number, z: number): boolean {
  let odd = false
  for (let i = 0; i < island.length; i++) {
    const [ax, az] = island[i]!, [bx, bz] = island[(i + 1) % island.length]!, ux = bx - ax, uz = bz - az
    const t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)))
    if (Math.hypot(ax + ux * t - x, az + uz * t - z) < AROUND_ISLAND) return true
    if (az > z !== bz > z && x < ax + ((z - az) / uz) * ux) odd = !odd
  }
  return odd
}

/**
 * Thin islands between lanes. Barriers of highways, walls in tunnels and on
 * bridges, and walls between roads at different heights are no islands.
 */
function isThin(g: Graph, { closed, points, outward }: Omit<Line, 'thin'>): boolean {
  // One that sticks out of the area is cut open there. Its ends are as far apart as it is wide.
  const a = points[0]!, b = points.at(-1)!
  if (!closed && (points.length < 4 || Math.hypot(a[0] - b[0], a[2] - b[2]) > 2 * THIN)) return false
  let area = 0, round = 0, way = 0
  points.forEach(([ax, , az], i) => {
    const [bx, , bz] = points[(i + 1) % points.length]!, [ox, oz] = outward[i]!
    area += ax * bz - bx * az
    round += Math.hypot(bx - ax, bz - az)
    way += ox * (bz - az) - oz * (bx - ax)
  })
  // Away from the road has to be towards the middle, or it is the edge around a road.
  if (Math.abs(area) / round > THIN || way * area > 0) return false
  const beside = new Set(points.filter((_, i) => i % 4 === 0).flatMap(([x, , z]) => g.near(x, z, 8).filter((e) => g.project(e, x, z).d < 12)))
  if ([...beside].some((e) => e.cls === 0 || e.tunnel || e.bridge)) return false
  return points.every(([x, y, z], i) => points.every(([u, v, w], k) =>
    Math.hypot(x - u, z - w) > 2 * THIN || outward[i]![0] * outward[k]![0] + outward[i]![1] * outward[k]![1] > -0.5 || Math.abs(y - v) < 0.7))
}

export function smoothOutline(g: Graph, roads: Edge[], x: number, z: number, radius: number): Line[] {
  const { segments, outward, past, exact } = roadOutline(g, roads, x, z, radius)
  return chains(segments, outward).map(({ rows, closed }) => {
    const even = resample(rows, closed), n = even.length
    const raw = even.map((p) => [p[0]!, p[2]!])
    const known = raw.map(([px, pz]) => exact(px!, pz!)), bends = corners(raw, closed)
    const curve = closed && n < ISLAND ? raw : smoothCurve(raw, WAVE, Infinity, closed, bends.map((b, i) => (known[i] ? Math.max(b, MEASURED) : b)))
    const place = raw.map(([px, pz], i) => {
      const dx = curve[i]![0]! - px!, dz = curve[i]![1]! - pz!, d = Math.hypot(dx, dz)
      const most = dx * even[i]![3]! + dz * even[i]![4]! < 0 ? MOST_IN : MOST_OUT
      const k = d > 1e-6 ? (most * Math.tanh(d / most)) / d : 0
      return { x: px! + dx * k, z: pz! + dz * k, moved: past(px! + dx * k, pz! + dz * k) }
    })
    const height = level(even.map((p) => p[1]!), closed)
    const next = (i: number, by: number) => place[closed ? (i + by + n) % n : Math.min(n - 1, Math.max(0, i + by))]!
    const line = {
      closed,
      points: place.map((p, i): [number, number, number] => [p.x, height[i]!, p.z]),
      outward: place.map((_, i): [number, number] => {
        const a = next(i, -1), b = next(i, 1), l = Math.hypot(b.x - a.x, b.z - a.z) || 1
        const nx = (b.z - a.z) / l, nz = -(b.x - a.x) / l
        return nx * even[i]![3]! + nz * even[i]![4]! < 0 ? [-nx, -nz] : [nx, nz]
      }),
      from: raw as [number, number][],
      moved: place.map((p) => p.moved),
    }
    return { ...line, thin: isThin(g, line) }
  })
}

/** Heights along a line without the bumps. It runs along the top of them, or they would hide it. */
function level(heights: number[], closed: boolean): number[] {
  const n = heights.length
  /** Goes through the points around one, up to the next step to another level */
  const around = (from: number[], i: number, use: (v: number, far: number) => void) => {
    for (const way of [-1, 1]) for (let k = 1, last = heights[i]!; k <= BUMP && k < n; k++) {
      const j = closed ? (i + way * k + n) % n : i + way * k, v = heights[j]
      if (v === undefined || Math.abs(v - last) > STEP) break
      use(from[j]!, k)
      last = v
    }
  }
  const top = heights.map((h, i) => { around(heights, i, (v) => { h = Math.max(h, v) }); return h })
  return top.map((h, i) => {
    let sum = h, weight = 1
    around(top, i, (v, far) => { const w = 1 - (far / (BUMP + 1)) ** 2; sum += v * w; weight += w })
    return sum / weight
  })
}

/** How firmly each point stays in place. High at the corners of streets, where the line turns for good. */
function corners(raw: number[][], closed: boolean): number[] {
  const n = raw.length, at = (i: number) => raw[closed ? ((i % n) + n) % n : Math.min(n - 1, Math.max(0, i))]!
  const turn = raw.map((p, i) => {
    const a = at(i - CORNER), b = at(i + CORNER)
    const x = p[0]! - a[0]!, z = p[1]! - a[1]!, u = b[0]! - p[0]!, v = b[1]! - p[1]!
    return Math.abs(Math.atan2(x * v - z * u, x * u + z * v))
  })
  return turn.map((t) => 1 + HOLD * Math.min(1, Math.max(0, (t - 0.35) / 0.35)))
}

/** Joins loose pieces into lines. Rows are x, height, z, and x, z of the way out. */
function chains(segments: number[], outward: number[]): { rows: number[][]; closed: boolean }[] {
  const n = segments.length / 6, ends = new Map<string, number[]>()
  const row = (i: number, end: number) => [...segments.slice(i * 6 + end * 3, i * 6 + end * 3 + 3), ...outward.slice(i * 4 + end * 2, i * 4 + end * 2 + 2)]
  const key = (i: number, end: number) => `${segments[i * 6 + end * 3]!.toFixed(4)},${segments[i * 6 + end * 3 + 2]!.toFixed(4)}`
  for (let i = 0; i < n; i++) for (const end of [0, 1]) {
    const k = key(i, end), list = ends.get(k)
    if (list) list.push(i * 2 + end)
    else ends.set(k, [i * 2 + end])
  }
  const used = new Uint8Array(n), out: { rows: number[][]; closed: boolean }[] = []
  const walk = (start: number, end: number): number[][] => {
    const rows: number[][] = []
    for (let i = start, e = end; ;) {
      used[i] = 1
      rows.push(row(i, e))
      const go = ends.get(key(i, e))!.find((v) => !used[v >> 1])
      if (go === undefined) return rows
      i = go >> 1
      e = 1 - (go & 1)
    }
  }
  for (let i = 0; i < n; i++) {
    if (used[i]) continue
    const ahead = walk(i, 1), back = walk(i, 0), rows = [...back.reverse(), ...ahead]
    const a = rows[0]!, b = rows.at(-1)!
    const closed = rows.length > 3 && Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!) < 1e-3
    if (closed) rows.pop()
    out.push({ rows, closed })
  }
  return out
}

/** The same line with points about a metre apart. */
function resample(rows: number[][], closed: boolean): number[][] {
  const all = closed ? [...rows, rows[0]!] : rows, cum = [0]
  for (let i = 1; i < all.length; i++) cum.push(cum[i - 1]! + Math.hypot(all[i]![0]! - all[i - 1]![0]!, all[i]![2]! - all[i - 1]![2]!))
  const length = cum.at(-1)!, n = Math.max(1, Math.round(length)), out: number[][] = []
  for (let k = 0, i = 1; k < (closed ? n : n + 1); k++) {
    const s = (k / n) * length
    while (i < all.length - 1 && cum[i]! < s) i++
    const t = (s - cum[i - 1]!) / (cum[i]! - cum[i - 1]! || 1)
    out.push(all[i]!.map((v, c) => all[i - 1]![c]! + (v - all[i - 1]![c]!) * t))
  }
  return out
}
