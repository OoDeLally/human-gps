import { CAR_HALF, laneEdge, type Edge, type Graph } from '../src/core/graph.ts'

/**
 * The map only knows the line of a street and its lanes. That line often
 * follows the painted centre line, which is not halfway between the kerbs, so
 * each side gets its own width here. Sources, best first: mapped kerbs, the
 * pavement next to the street, tagged parking, and a typical gutter.
 */

/** Mapped pavements are drawn somewhere between the kerb and the houses. Usually this far from the kerb. */
const WALK = 1.6
/** Kerbs are usually this far past the last lane, measured on all mapped kerbs in Prague. */
const TYPICAL = 1.6
/** How far the pavement can pull the edge in or push it out, from the last lane */
const IN = -0.8, OUT = 3.5
/** Pavements further away belong to something else. */
const REACH = 14
const STEP = 5, CELL = 20
/** Closest a kerb can be to the line of the street */
const NARROW = 2.4
const WIDEST = 13

export interface Pavements {
  /** Lines of x,z */
  walks: [number, number][][]
  kerbs: [number, number][]
}
/** Width of the parked cars on the left and right of every road, in metres */
export type Parking = [number, number]

/** Room for parked cars from the tags of a road, left and right of its direction on the map */
export function parkingOf(t: Record<string, string>): Parking {
  return (['left', 'right'] as const).map((side) => {
    const kind = t[`parking:${side}`] ?? t['parking:both']
    if (kind !== 'lane' && kind !== 'yes') return 0
    const how = t[`parking:${side}:orientation`] ?? t['parking:both:orientation']
    return how === 'perpendicular' ? 4.8 : how === 'diagonal' ? 4.3 : 2
  }) as Parking
}

/** Where cars park on one side of a road, and how, from its tags */
export interface Parked { kind: string; how: string }
/** Parking on the left and right of a road. Null where there is none, or where the map draws it as an area of its own. */
export function parkedOf(t: Record<string, string>): [Parked | null, Parked | null] {
  return (['left', 'right'] as const).map((side) => {
    const get = (what: string) => t[`parking:${side}${what}`] ?? t[`parking:both${what}`], kind = get('')
    return kind && !['no', 'none', 'separate'].includes(kind) ? { kind, how: get(':orientation') ?? 'parallel' } : null
  }) as [Parked | null, Parked | null]
}

const median = (l: number[]) => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2 }

/** For every road: how far the middle of the car can go to the left and right, in dm. */
export function roadSides(g: Graph, { walks, kerbs }: Pavements, parking: Parking[]): number[] {
  const grid = new Map<string, [number, number, number, number][]>()
  for (const line of walks) for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1]!, [bx, bz] = line[i]!, n = Math.ceil(Math.hypot(bx - ax, bz - az) / CELL) || 1
    const cells = new Set<string>()
    for (let q = 0; q <= n; q++) for (const dx of [-CELL, 0, CELL]) for (const dz of [-CELL, 0, CELL])
      cells.add(`${Math.floor((ax + ((bx - ax) * q) / n + dx) / CELL)},${Math.floor((az + ((bz - az) * q) / n + dz) / CELL)}`)
    for (const c of cells) {
      const list = grid.get(c)
      if (list) list.push([ax, az, bx, bz])
      else grid.set(c, [[ax, az, bx, bz]])
    }
  }
  /** Distance to the pavement that runs along the street on one side */
  const walkAt = (e: Edge, along: number, side: number): number => {
    const p = g.pointAt(e, along), nx = -p.tz * side, nz = p.tx * side
    let best = REACH
    for (const [ax, az, bx, bz] of grid.get(`${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`) ?? []) {
      const vx = bx - ax, vz = bz - az, l = Math.hypot(vx, vz)
      if (l < 0.5 || Math.abs(vx * p.tx + vz * p.tz) / l < 0.85) continue
      const den = nx * vz - nz * vx
      const t = ((ax - p.x) * vz - (az - p.z) * vx) / den, u = ((ax - p.x) * nz - (az - p.z) * nx) / den
      if (u >= 0 && u <= 1 && t > 1 && t < best) best = t
    }
    if (best >= REACH) return Infinity
    // With another road in between it is the pavement of that road.
    const q = { x: p.x + nx * best, z: p.z + nz * best }
    for (const o of g.near(p.x, p.z, REACH)) {
      if (o === e || o.tunnel || o.bridge) continue
      const v = g.project(o, q.x, q.z)
      if (v.along > 0.1 && v.along < o.len - 0.1 && Math.abs(v.tx * p.tx + v.tz * p.tz) > 0.85 && v.d < best - 0.5) return Infinity
    }
    return best
  }

  const measured = new Map<string, number[]>()
  for (const [x, z] of kerbs) {
    let best: { key: string; d: number } | null = null
    for (const e of g.near(x, z, REACH)) {
      const p = g.project(e, x, z)
      if (e.tunnel || e.bridge || p.along < 2 || p.along > e.len - 2 || p.d < 1.5 || p.d > REACH - 2) continue
      if (!best || p.d < best.d) best = { key: `${e.id},${p.side}`, d: p.d }
    }
    if (!best) continue
    const list = measured.get(best.key)
    if (list) list.push(best.d)
    else measured.set(best.key, [best.d])
  }

  const plain = (e: Edge) => !e.bridge && !e.tunnel && e.cls > 0
  /** Kerb past the last lane, and how sure that is */
  let guess = g.edges.map((e) => [-1, 1].map((side) => {
    if (!plain(e)) return { past: 0, sure: 0, most: Infinity }
    const lane = laneEdge(e.lanes), found = measured.get(`${e.id},${side}`)
    const cars = parking[e.id]![side < 0 ? 0 : 1]
    const seen: number[] = []
    let tries = 0
    // Close to a corner the pavement turns away.
    const skip = Math.min(8, e.len / 3)
    for (let s = skip; s <= e.len - skip + 0.01; s += STEP) { tries++; const d = walkAt(e, s, side); if (d < REACH) seen.push(d) }
    const walk = seen.length >= tries / 2 && seen.length ? median(seen) : null
    let past = TYPICAL
    if (walk !== null) past = Math.min(OUT, Math.max(IN, (walk - WALK - lane + TYPICAL) / 2))
    if (found) past = Math.min(OUT + 1, Math.max(IN, median(found) - lane))
    // The street is wider between crossings when cars park there, but never past the pavement.
    if (cars) past = Math.max(past, Math.min(0.4 + cars, walk === null ? Infinity : walk - 1 - lane))
    // People walk on the pavement line, so the kerb is always closer.
    const most = walk === null ? Infinity : walk - 0.7 - lane
    return { past, most, sure: (found ? 6 : 0) + (walk !== null ? Math.min(12, seen.length) : cars ? 4 : 0.5) }
  }))

  // Short pieces see little, so pieces of one street share what they know.
  for (let pass = 0; pass < 3; pass++) guess = g.edges.map((e) => [0, 1].map((s) => {
    const own = guess[e.id]![s]!
    if (!plain(e)) return own
    let sum = own.past * (own.sure + 0.01), weight = own.sure + 0.01
    for (const n of [e.a, e.b]) for (const id of g.byNode[n]!) {
      const o = g.edges[id]!
      if (o === e || o.name !== e.name || o.oneway !== e.oneway || !plain(o)) continue
      const p = g.pointAt(e, n === e.a ? 0 : e.len), q = g.pointAt(o, n === o.a ? 0 : o.len), dot = p.tx * q.tx + p.tz * q.tz
      if (Math.abs(dot) < 0.9 || (n === e.a) === (n === o.a) !== dot < 0) continue
      const other = guess[id]![dot > 0 ? s : 1 - s]!, w = other.sure * 0.3
      sum += other.past * w; weight += w
    }
    return { ...own, past: Math.min(own.most, sum / weight) }
  }))

  return g.edges.flatMap((e) => guess[e.id]!.map(({ past }) => plain(e)
    ? Math.round((Math.min(WIDEST, Math.max(NARROW, laneEdge(e.lanes) + past)) - CAR_HALF) * 10)
    : Math.round(e.half * 10)))
}
