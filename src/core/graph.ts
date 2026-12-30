import { FLAG, type CityData, type RoadClass } from './format.ts'
import type { Terrain } from './terrain.ts'

export interface Edge {
  id: number
  a: number
  b: number
  name: string | null
  cls: RoadClass
  oneway: boolean
  tunnel: boolean
  bridge: boolean
  half: number
  /** Speed limit in m/s */
  limit: number
  /** x,z pairs from a to b */
  pts: Float64Array
  /** Distance from a at every point */
  cum: Float64Array
  len: number
  /** The opposite direction of the same street, when the map draws them as two lines */
  twins: number[]
  /** Extra room on the left (-1) or right (1), so that twins touch */
  extra: { side: number; by: number }
}

export interface Projected {
  /** Distance to the centre line */
  d: number
  along: number
  x: number
  z: number
  /** Unit tangent, a to b */
  tx: number
  tz: number
  /** -1 left of the edge direction, 1 right */
  side: number
}

export function projectOn(pts: Float64Array, cum: Float64Array, x: number, z: number): Projected {
  let best: Projected = { d: Infinity, along: 0, x: 0, z: 0, tx: 0, tz: 1, side: 1 }
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i]!, az = pts[i + 1]!
    const vx = pts[i + 2]! - ax, vz = pts[i + 3]! - az
    const l = Math.hypot(vx, vz)
    if (l < 1e-6) continue
    const t = Math.min(1, Math.max(0, ((x - ax) * vx + (z - az) * vz) / (l * l)))
    const px = ax + vx * t, pz = az + vz * t
    const d = Math.hypot(x - px, z - pz)
    if (d < best.d) best = { d, along: cum[i / 2]! + t * l, x: px, z: pz, tx: vx / l, tz: vz / l, side: vx * (z - pz) - vz * (x - px) < 0 ? -1 : 1 }
  }
  return best
}

const CELL = 100
/** Widest strip between two directions that still counts as one street, in metres */
const TWIN_GAP = 7
const key = (cx: number, cz: number) => cx * 100003 + cz

export class Graph {
  readonly nodeX: Float64Array
  readonly nodeZ: Float64Array
  readonly nodeH: Float64Array
  readonly edges: Edge[]
  readonly byNode: number[][]
  readonly terrain: Terrain
  private readonly grid = new Map<number, number[]>()

  constructor(data: Pick<CityData, 'names' | 'nodes' | 'nodeHeights' | 'edges'>, terrain: Terrain) {
    this.terrain = terrain
    const n = data.nodes.length / 2
    this.nodeX = Float64Array.from({ length: n }, (_, i) => data.nodes[i * 2]! / 10)
    this.nodeZ = Float64Array.from({ length: n }, (_, i) => data.nodes[i * 2 + 1]! / 10)
    this.nodeH = Float64Array.from(data.nodeHeights, (h) => h / 10)
    this.byNode = Array.from({ length: n }, () => [])

    this.edges = data.edges.map((p, id) => {
      const [a, b, name, cls, flags, half, kmh] = p as [number, number, number, RoadClass, number, number, number]
      const pts = Float64Array.from([
        this.nodeX[a]!, this.nodeZ[a]!, ...p.slice(7).map((v) => v / 10), this.nodeX[b]!, this.nodeZ[b]!,
      ])
      const cum = new Float64Array(pts.length / 2)
      for (let i = 1; i < cum.length; i++)
        cum[i] = cum[i - 1]! + Math.hypot(pts[i * 2]! - pts[i * 2 - 2]!, pts[i * 2 + 1]! - pts[i * 2 - 1]!)
      this.byNode[a]!.push(id)
      if (b !== a) this.byNode[b]!.push(id)
      return {
        id, a, b, cls, pts, cum,
        name: name < 0 ? null : data.names[name]!,
        oneway: !!(flags & FLAG.oneway),
        tunnel: !!(flags & FLAG.tunnel),
        bridge: !!(flags & FLAG.bridge),
        half: half / 10,
        limit: kmh / 3.6,
        len: cum[cum.length - 1]!,
        twins: [],
        extra: { side: 1, by: 0 },
      }
    })

    for (const e of this.edges) {
      const seen = new Set<number>()
      for (let s = 0; s <= e.len + 25; s += 25) {
        const p = this.pointAt(e, Math.min(s, e.len))
        const k = key(Math.floor(p.x / CELL), Math.floor(p.z / CELL))
        if (seen.has(k)) continue
        seen.add(k)
        const cell = this.grid.get(k)
        if (cell) cell.push(e.id)
        else this.grid.set(k, [e.id])
      }
    }
    for (const e of this.edges) this.findTwins(e)
  }

  pointAt(e: Edge, along: number): { x: number; z: number; tx: number; tz: number } {
    const s = Math.min(e.len, Math.max(0, along))
    let i = 1
    while (i < e.cum.length - 1 && e.cum[i]! < s) i++
    const l = e.cum[i]! - e.cum[i - 1]! || 1e-9
    const t = (s - e.cum[i - 1]!) / l
    const ax = e.pts[i * 2 - 2]!, az = e.pts[i * 2 - 1]!, vx = e.pts[i * 2]! - ax, vz = e.pts[i * 2 + 1]! - az
    return { x: ax + vx * t, z: az + vz * t, tx: vx / l, tz: vz / l }
  }

  /** Real road surface height. Bridges and tunnels run straight between their ends. */
  heightOn(e: Edge, along: number, x: number, z: number): number {
    if (!e.bridge && !e.tunnel) return this.terrain.at(x, z)
    const t = e.len ? Math.min(1, Math.max(0, along / e.len)) : 0
    return this.nodeH[e.a]! * (1 - t) + this.nodeH[e.b]! * t
  }

  /** Drivable half width. Junctions are roomier, so corners can be cut like in real life. */
  room(e: Edge, along: number, side: number): number {
    const half = e.half + (side === e.extra.side ? e.extra.by : 0)
    const n = along < e.len / 2 ? e.a : e.b
    if (this.byNode[n]!.length < 3) return half
    // Bridges and tunnels have hard walls right up to the corner.
    return half + (e.bridge || e.tunnel ? 2.5 : 6) * Math.max(0, 1 - Math.min(along, e.len - along) / 18)
  }

  /**
   * Finds the other half of a two-way street that is mapped as two one-way
   * lines, for example around tram tracks. Big roads and bridges have a real
   * barrier in between, so they stay apart.
   */
  private findTwins(e: Edge): void {
    if (!e.oneway || !e.name || e.tunnel || e.bridge || e.cls === 0) return
    const gaps: { side: number; d: number }[] = []
    const found = new Set<number>()
    for (const t of [0.15, 0.4, 0.6, 0.85]) {
      const p = this.pointAt(e, e.len * t)
      let best: { side: number; d: number; id: number } | null = null
      for (const o of this.near(p.x, p.z, 30)) {
        if (o === e || o.name !== e.name || !o.oneway || o.tunnel || o.bridge) continue
        const q = this.project(o, p.x, p.z)
        if (q.tx * p.tx + q.tz * p.tz > -0.9 || q.d - e.half - o.half > TWIN_GAP || q.d < 1) continue
        // It has to run alongside, not start somewhere further on.
        if (Math.abs((q.x - p.x) * p.tx + (q.z - p.z) * p.tz) > q.d * 0.4) continue
        found.add(o.id)
        if (!best || q.d < best.d) best = { side: p.tx * (q.z - p.z) - p.tz * (q.x - p.x) < 0 ? -1 : 1, d: q.d, id: o.id }
      }
      if (best) gaps.push(best)
    }
    if (gaps.length < 2 || gaps.some((x) => x.side !== gaps[0]!.side)) return
    e.twins = [...found]
    // Both halves stretch to just past the middle.
    e.extra = { side: gaps[0]!.side, by: Math.max(0, Math.max(...gaps.map((x) => x.d)) / 2 + 0.6 - e.half) }
  }

  project(e: Edge, x: number, z: number): Projected {
    return projectOn(e.pts, e.cum, x, z)
  }

  /** Edges passing within roughly r metres. */
  near(x: number, z: number, r: number): Edge[] {
    const out = new Set<number>()
    for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++)
      for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++)
        for (const id of this.grid.get(key(cx, cz)) ?? []) out.add(id)
    return [...out].map((id) => this.edges[id]!)
  }

  /**
   * Edges you can physically roll onto from here. Follows connections, not
   * distance, so a road under a bridge never captures a car on the bridge.
   */
  reachable(from: Edge, x: number, z: number, r: number): Edge[] {
    const seen = new Set([from.id])
    const queue = [from]
    for (let i = 0; i < queue.length; i++) {
      const e = queue[i]!
      for (const id of e.twins) {
        if (seen.has(id) || this.project(this.edges[id]!, x, z).d > r) continue
        seen.add(id)
        queue.push(this.edges[id]!)
      }
      for (const n of [e.a, e.b]) {
        if (Math.hypot(this.nodeX[n]! - x, this.nodeZ[n]! - z) > r) continue
        for (const id of this.byNode[n]!) {
          if (seen.has(id)) continue
          seen.add(id)
          queue.push(this.edges[id]!)
        }
      }
    }
    return queue
  }
}
