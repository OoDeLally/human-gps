import { FLAG, type CityData, type RoadClass } from './format.ts'
import { Kerbs } from './kerbs.ts'
import type { RoadShape } from './road-shape.ts'
import type { Terrain } from './terrain.ts'
import { levelDecks, SAME_LEVEL } from './decks.ts'

export interface Edge {
  id: number
  a: number
  b: number
  name: string | null
  cls: RoadClass
  oneway: boolean
  tunnel: boolean
  bridge: boolean
  /** A street on a deck that is no bridge on the map. `bridge` is set too. */
  raised: boolean
  /** Half width from the lanes alone */
  half: number
  /** Half width to the left and to the right, up to the real kerbs */
  sides: [number, number]
  lanes: number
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

const LANE = 3.3
/** All widths in the city data leave this much room to the kerb. The car is a bit narrower, see `CAR_SIDE` in drive.ts. */
export const CAR_HALF = 1.2
/** From the last lane to the kerb */
const GUTTER = 0.8
const SHOULDER = GUTTER - CAR_HALF
/** How far the middle of the car can get from the middle of the road. The build stores this instead of the lanes. */
export const halfWidth = (lanes: number) => Math.min(12, Math.max(2, (lanes * LANE) / 2 + SHOULDER))
const laneCount = (half: number) => Math.max(1, Math.round(((half - SHOULDER) * 2) / LANE))
/** Shorter tunnels don't change their width on the way, their walls run straight from end to end */
const SHORT = 80
/** Streets change their number of lanes over this distance */
const LANE_TAPER = 15
/** Branches of a fork take longer, because the map starts them all in the middle of the street */
const FORK_TAPER = 25
/** Measured widths change to those of a bridge or tunnel over this distance */
const KERB_TAPER = 20
/** A tunnel is as wide as the road in front of it, and gets to its own width over this distance, in metres */
const MOUTH_TAPER = 30
/** Wall between two tubes, in metres */
const TUBE_WALL = 0.4
/** Behind a fork, the two decks stop leaning towards each other once this much space is between them */
const APART = 4
/** Only a deck beside this one counts, not one ahead of it. The sine of the smallest angle to it. */
const BESIDE = 0.8
/** How straight a road has to go on to be a branch and not a side street, as a cosine */
const FORK_AHEAD = 0.75
/** Distance from the centre line to the outside of the last lane. The rest is margin. */
export const laneEdge = (lanes: number) => (lanes * LANE) / 2
/** Where the lines between the lanes are, in metres right of the centre line. */
export const laneLines = (lanes: number) => Array.from({ length: lanes - 1 }, (_, i) => (i + 1 - lanes / 2) * LANE)

/** Ground this far above the ground below it is another level, in metres */
const TWO_LEVELS = 1
const CELL = 100
/** Widest strip between two directions that still counts as one street, in metres */
const TWIN_GAP = 12
/** Their heights are compared this often, in metres */
const TWIN_STEP = 5
/** Road ends are round and up to about this big, in metres */
const MOUTH_REACH = 18
/** From 0 to 1 without a kink at either end */
const ease = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c) }
const key = (cx: number, cz: number) => cx * 100003 + cz

export class Graph {
  readonly nodeX: Float64Array
  readonly nodeZ: Float64Array
  readonly nodeH: Float64Array
  readonly edges: Edge[]
  readonly byNode: number[][]
  readonly terrain: Terrain
  /** The new shape of the roads. Without it the edge comes from the widths, like before. */
  shape: RoadShape | null = null
  private readonly grid = new Map<number, number[]>()
  private readonly kerbs: Kerbs | null
  private readonly wide: number[] = []
  /** Heights at equal steps along each bridge */
  private readonly decks: Map<Edge, Float64Array> | null = null
  /** Bridges that split off from each bridge, or join it, close to one of its ends */
  private readonly forks = new Map<Edge, Edge[]>()
  /** Nodes at the end of a tunnel or a bridge that is not measured, or right in front of a tunnel */
  private readonly fixed: Uint8Array
  /** See `flare`. Four per tunnel: both ends, both sides. */
  private readonly flares: number[] = []
  /** Results of `joint`, four per edge */
  private readonly joints: { half: number; over: number }[] = []
  /** Tunnel mouths by node, with the direction into the tunnel */
  private readonly mouths = new Map<number, { x: number; z: number; nx: number; nz: number }[]>()
  /** Answers of `isAbove` */
  private readonly above = new Map<Edge, boolean>()

  constructor(data: Pick<CityData, 'names' | 'nodes' | 'nodeHeights' | 'edges' | 'sides' | 'decks'>, terrain: Terrain, kerbs?: Uint8Array) {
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
        raised: !!(flags & FLAG.raised),
        half: half / 10,
        sides: [(data.sides?.[id * 2] ?? half) / 10, (data.sides?.[id * 2 + 1] ?? half) / 10],
        lanes: laneCount(half / 10),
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
    this.findMouths()
    this.kerbs = kerbs ? new Kerbs(this.edges.map((e) => e.len), n, kerbs) : null
    this.fixed = Uint8Array.from(this.byNode, (ids, n) => Number(this.mouths.has(n) || ids.some((id) => this.guessed(this.edges[id]!))))
    for (const e of this.edges) this.findTwins(e)
    // A long piece can miss a short one next to it, so pairs count from both sides.
    // On normal streets not when it is much longer, because most of it has no other half.
    for (const e of this.edges) for (const id of e.twins) {
      const o = this.edges[id]!
      if (!o.twins.includes(e.id) && ((e.bridge && !e.raised) || e.tunnel || o.len < e.len * 2)) o.twins.push(e.id)
    }
    const { decks, nodes } = levelDecks(this, data.decks)
    for (const [n, h] of nodes) this.nodeH[n] = h
    this.above.clear()
    this.decks = decks
    for (const e of this.edges) if (e.bridge) this.forks.set(e, this.forksOf(e))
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

  /** Real road surface height. Tunnels run straight between their ends, bridges too unless `levelDecks` moved them. */
  heightOn(e: Edge, along: number, x: number, z: number): number {
    if (!e.bridge && !e.tunnel) {
      // The ground right beside a mouth can belong to a road above. Stay on our own level.
      const h = this.onTop(e, along, x, z), n = along < e.len / 2 ? e.a : e.b, d = Math.min(along, e.len - along)
      return d < 8 && this.isMouth(n) ? Math.min(h, this.nodeH[n]! + 1 + d * 0.15) : h
    }
    const t = e.len ? Math.min(1, Math.max(0, along / e.len)) : 0
    const deck = this.decks?.get(e)
    if (deck) {
      const at = t * (deck.length - 1), i = Math.min(deck.length - 2, Math.floor(at))
      return deck[i]! + (deck[i + 1]! - deck[i]!) * (at - i) + this.lean(e, along, x, z)
    }
    return this.nodeH[e.a]! * (1 - t) + this.nodeH[e.b]! * t
  }

  /**
   * Height of the ground for a normal street. Where a road below was cut into
   * the ground, a street above still runs on the ground from before.
   */
  private onTop(e: Edge, along: number, x: number, z: number): number {
    const h = this.terrain.at(x, z), bank = this.terrain.bank(x, z)
    if (bank === null || bank <= h) return h
    const own = this.ownLevel(e, along)
    return Math.abs(bank - own) < Math.abs(h - own) ? bank : h
  }

  /** Height of the ground in the middle of a normal street */
  ownLevel(e: Edge, along: number): number {
    const p = this.pointAt(e, along), h = this.terrain.at(p.x, p.z), bank = this.terrain.bank(p.x, p.z)
    return bank !== null && bank > h && this.isAbove(e) ? bank : h
  }

  /**
   * Whether a street runs above a road that was cut into the ground. Its two ends tell, where the cut is deep.
   * It holds for the whole street, or a street above would dip into the shallow rim of the cut.
   */
  private isAbove(e: Edge): boolean {
    let above = this.above.get(e)
    if (above !== undefined) return above
    let high = 0, low = 0
    for (let s = 0, n = Math.max(1, Math.ceil(e.len)); s <= n; s++) {
      const t = s / n, p = this.pointAt(e, t * e.len), h = this.terrain.at(p.x, p.z), bank = this.terrain.bank(p.x, p.z)
      if (bank === null || bank - h < TWO_LEVELS) continue
      const ends = this.nodeH[e.a]! * (1 - t) + this.nodeH[e.b]! * t
      if (Math.abs(bank - ends) < Math.abs(h - ends)) high++
      else low++
    }
    above = high > low
    this.above.set(e, above)
    return above
  }

  /**
   * The ground at the end of a bridge can be higher on one side. There the two
   * directions lean towards each other, so they meet in the middle. At a fork
   * the surface goes evenly from the height of one road to that of the other.
   */
  private lean(e: Edge, along: number, x: number, z: number): number {
    const forks = this.forks.get(e)
    if (!e.twins.length && !forks?.length) return 0
    const p = this.pointAt(e, along), right = (x - p.x) * -p.tz + (z - p.z) * p.tx
    if (Math.abs(right) < 0.01) return 0
    const m = this.middle(e, along)
    if (!m || m.offset * right <= 0) return forks ? this.leanToFork(e, along, p, right, forks) : 0
    const off = this.heightOn(m.other, m.at.along, m.at.x, m.at.z) - this.heightOn(e, along, p.x, p.z)
    return Math.abs(off) > SAME_LEVEL ? 0 : (off / 2) * Math.min(1, right / m.offset)
  }

  private leanToFork(e: Edge, along: number, p: { x: number; z: number; tx: number; tz: number }, right: number, forks: Edge[]): number {
    const side = Math.sign(right)
    let best: { o: Edge; q: Projected; far: number } | null = null
    for (const o of forks) {
      const q = this.project(o, p.x, p.z), far = ((q.x - p.x) * -p.tz + (q.z - p.z) * p.tx) * side
      if (q.along > 0.01 && q.along < o.len - 0.01 && far > 0.1 && far > q.d * BESIDE && (!best || far < best.far)) best = { o, q, far }
    }
    if (!best) return 0
    const { o, q, far } = best, gap = far - this.brink(e, along, side) - this.brink(o, q.along, q.side)
    if (gap > APART) return 0
    const off = this.heightOn(o, q.along, q.x, q.z) - this.heightOn(e, along, p.x, p.z)
    return off * Math.min(1, Math.abs(right) / far) * ease(1 - gap / APART) * ease((SAME_LEVEL - Math.abs(off)) / (SAME_LEVEL / 2))
  }

  private forksOf(e: Edge): Edge[] {
    // Pieces can be short, so the other branch is up to three pieces away.
    const found = new Set([e])
    for (let i = 0; i < 3; i++) for (const o of [...found]) for (const n of [o.a, o.b]) for (const id of this.byNode[n]!) found.add(this.edges[id]!)
    return [...found].filter((o) => o !== e && o.bridge && !e.twins.includes(o.id))
  }

  /**
   * Whether a spot lies behind a tunnel mouth and only belongs to this road
   * because road ends are round. The ground there is on top of the tunnel, so
   * a normal road must not reach it.
   */
  pastMouth(e: Edge, p: Projected, x: number, z: number): boolean {
    if (e.tunnel || e.bridge) return false
    const atEnd = p.along > e.len - 0.01
    if (!atEnd && p.along > 0.01) return false
    return !!this.mouths.get(atEnd ? e.b : e.a)?.some((m) => (x - m.x) * m.nx + (z - m.z) * m.nz > 0.01)
  }

  /** Lists every tunnel mouth at the nodes in front of it. Short pieces mean that can be several. */
  private findMouths(): void {
    this.byNode.forEach((ids, node) => {
      const all = ids.map((id) => this.edges[id]!)
      if (!all.some((e) => !e.tunnel && !e.bridge)) return
      let nx = 0, nz = 0
      for (const e of all) if (e.tunnel) {
        const p = this.pointAt(e, e.a === node ? 0 : e.len), s = e.a === node ? 1 : -1
        nx += p.tx * s; nz += p.tz * s
      }
      const l = Math.hypot(nx, nz)
      if (l < 0.1) return
      const m = { x: this.nodeX[node]!, z: this.nodeZ[node]!, nx: nx / l, nz: nz / l }
      const far = new Map([[node, 0]])
      for (const [n, d] of far) {
        // A road that already ends behind the mouth runs past the tunnel, not into it.
        if ((this.nodeX[n]! - m.x) * m.nx + (this.nodeZ[n]! - m.z) * m.nz > 0.01) continue
        const list = this.mouths.get(n)
        if (list) list.push(m)
        else this.mouths.set(n, [m])
        for (const id of this.byNode[n]!) {
          const e = this.edges[id]!, o = e.a === n ? e.b : e.a
          if (!e.tunnel && !e.bridge && !far.has(o) && d + e.len < MOUTH_REACH) far.set(o, d + e.len)
        }
      }
    })
  }

  /** Direction of a road seen from the node at one of its ends */
  private leaving(e: Edge, n: number): { x: number; z: number } {
    const p = this.pointAt(e, n === e.a ? 0 : e.len), s = n === e.a ? 1 : -1
    return { x: p.tx * s, z: p.tz * s }
  }

  /** Roads that carry on where this one ends, when it splits into several. From left to right, driving into the fork. */
  private branches(e: Edge, n: number): Edge[] {
    // Roads in front of a tunnel already get extra room, see `width`.
    if (this.mouths.has(n)) return []
    const d = this.leaving(e, n)
    const on = this.byNode[n]!.filter((id) => id !== e.id).map((id) => {
      const o = this.edges[id]!, v = this.leaving(o, n)
      return { o, ahead: -(v.x * d.x + v.z * d.z), right: d.z * v.x - d.x * v.z }
    }).filter((v) => v.ahead > FORK_AHEAD)
    return on.length < 2 ? [] : on.sort((a, b) => a.right - b.right).map((v) => v.o)
  }

  /** Half width at the end of a street, and the distance over which it gets there */
  private joint(e: Edge, n: number, side: number): { half: number; over: number } {
    const slot = e.id * 4 + (n === e.a ? 0 : 2) + (side < 0 ? 0 : 1)
    return this.joints[slot] ??= this.findJoint(e, n, side)
  }

  private findJoint(e: Edge, n: number, side: number): { half: number; over: number } {
    const own = e.sides[side < 0 ? 0 : 1]
    const others = this.byNode[n]!.filter((id) => id !== e.id).map((id) => this.edges[id]!)
    if (!others.length || others.some((o) => o.bridge || o.tunnel)) return { half: own, over: LANE_TAPER }
    if (others.length === 1) {
      // It goes on with another width, so both meet halfway.
      // Left stays left, unless the map draws the two pieces in opposite directions.
      const o = others[0]!, turned = (e.a === n) === (o.a === n)
      return { half: (own + o.sides[side < 0 !== turned ? 0 : 1]) / 2, over: LANE_TAPER }
    }
    // Where a wide street splits, the outer branches start at its kerbs.
    const right = side > 0 === (n === e.a)
    for (const trunk of others) {
      const list = this.branches(trunk, n)
      if (list.at(right ? -1 : 0) !== e) continue
      const kerb = trunk.sides[right === (trunk.b === n) ? 1 : 0]
      if (kerb > own) return { half: Math.min(kerb, this.across(list)), over: FORK_TAPER }
    }
    // The round end of a wide street must not stick out on the far side of a narrow one.
    return { half: Math.min(own, Math.max(this.across(this.branches(e, n)), ...others.flatMap((o) => o.sides))), over: LANE_TAPER }
  }

  /** Half width of several roads side by side */
  private across(roads: Edge[]): number {
    return roads.reduce((sum, o) => sum + (o.sides[0] + o.sides[1]) / 2 + CAR_HALF, 0) - CAR_HALF
  }

  private isMouth(n: number): boolean {
    return !!this.mouths.get(n)?.some((m) => m.x === this.nodeX[n] && m.z === this.nodeZ[n])
  }

  /** Tunnels, and bridges that are not in the survey, only have a width from their lanes. */
  private guessed(e: Edge): boolean {
    return e.tunnel || (e.bridge && !this.kerbs?.has(e.id))
  }

  /** Drivable half width. The round kerbs at corners come on top, see `roadOutline`. */
  room(e: Edge, along: number, side: number): number {
    if (e.tunnel && e.len < SHORT && this.isMouth(e.a) && this.isMouth(e.b)) {
      const t = Math.min(1, Math.max(0, along / e.len))
      return this.width(e, 0, side) * (1 - t) + this.width(e, e.len, side) * t
    }
    const guess = () => this.width(e, along, side), real = this.kerbs?.beside(e.id, along / e.len, side, true) ?? null
    if (real === null || this.guessed(e)) return guess()
    const k = this.trust(e, along)
    return k === 1 ? real : guess() * (1 - k) + real * k
  }

  /** Tunnels and some bridges keep their own widths, so streets go over to those in front of them. From 0 to 1, for the measured kerb. */
  private trust(e: Edge, along: number): number {
    return Math.min(this.fixed[e.a] ? ease((along - 3) / KERB_TAPER) : 1, this.fixed[e.b] ? ease((e.len - along - 3) / KERB_TAPER) : 1)
  }

  /** No spot of this road is further from its line than this. */
  widest(e: Edge): number {
    return this.wide[e.id] ||= Math.max(...[0, 0.5, 1].flatMap((t) => [this.width(e, e.len * t, -1), this.width(e, e.len * t, 1)]),
      this.kerbs && !this.guessed(e) ? this.kerbs.widest(e.id, e.a, e.b) : 0)
  }

  /** Whether the kerbs here are measured, and not guessed from the lanes */
  measured(e: Edge, along: number): boolean {
    return !this.guessed(e) && this.trust(e, along) > 0.5 && !!this.kerbs?.beside(e.id, along / e.len, 1, true)
  }

  /** How far the middle of the car can get from the road line, on the way to one spot. `p` is that spot on the line. */
  reach(e: Edge, p: Projected, x: number, z: number): number {
    return this.beyond(e, p, x, z, true) ?? this.room(e, p.along, p.side)
  }

  /** The same up to the kerb itself */
  kerb(e: Edge, p: Projected, x: number, z: number): number {
    const end = this.beyond(e, p, x, z, false)
    return end ?? this.brink(e, p.along, p.side)
  }

  /** From the line of the road to its edge, straight to the side */
  brink(e: Edge, along: number, side: number): number {
    const real = this.kerbs?.beside(e.id, along / e.len, side, false) ?? null, k = real === null || this.guessed(e) ? 0 : this.trust(e, along)
    return k === 1 ? real! : (this.room(e, along, side) + CAR_HALF) * (1 - k) + (real ?? 0) * k
  }

  /** Past the end of a road only what was measured around the node counts. */
  private beyond(e: Edge, p: Projected, x: number, z: number, car: boolean): number | null {
    if (!this.kerbs || this.guessed(e) || (p.along > 0.01 && p.along < e.len - 0.01)) return null
    const n = p.along > 0.01 ? e.b : e.a
    const far = this.fixed[n] ? null : this.kerbs.around(n, x - p.x, z - p.z, car), ids = this.byNode[n]!
    if (far === null || ids.length !== 2) return far
    // Beside the only road that goes on here, the kerb is the one measured along that road.
    const o = this.edges[ids[0] === e.id ? ids[1]! : ids[0]!]!, q = this.project(o, x, z)
    if (o === e || q.along < 0.01 || q.along > o.len - 0.01) return far
    return Math.min(far, p.d - q.d + (car ? this.room(o, q.along, q.side) : this.brink(o, q.along, q.side)))
  }

  private width(e: Edge, along: number, side: number): number {
    const own = e.sides[side < 0 ? 0 : 1]
    let half = own + (side === e.extra.side ? e.extra.by : 0)
    const n = along < e.len / 2 ? e.a : e.b, end = Math.min(along, e.len - along)
    const hard = e.bridge || e.tunnel
    if (!hard) {
      const to = this.joint(e, n, side)
      half += (to.half - own) * ease(1 - end / Math.min(to.over, e.len / 2))
    }
    if (e.tunnel) half += this.flare(e, n, side) * Math.max(0, 1 - end / Math.min(MOUTH_TAPER, e.len))
    if (this.byNode[n]!.length < 3) return half
    // Bridges and tunnels have hard walls right up to the corner, and so have the streets in front of a tunnel.
    return half + (hard || this.mouths.has(n) ? 2.5 : 0) * ease(1 - end / 18)
  }

  /**
   * How much wider than its lanes a tunnel is at its mouth. Its width is only a
   * guess, and its walls must not stand in the road that leads into it.
   */
  flare(e: Edge, n: number, side: number): number {
    const slot = e.id * 4 + (n === e.a ? 0 : 2) + (side < 0 ? 0 : 1)
    return this.flares[slot] ??= this.findFlare(e, n, side)
  }

  private findFlare(e: Edge, n: number, side: number): number {
    const ids = this.byNode[n]!, own = e.sides[side < 0 ? 0 : 1] + (side === e.extra.side ? e.extra.by : 0)
    if (ids.length !== 2) return 0
    const o = this.edges[ids[0] === e.id ? ids[1]! : ids[0]!]!
    if (o.tunnel || o.bridge) return 0
    // Left stays left, unless the map draws the two pieces in opposite directions.
    const turned = (e.a === n) === (o.a === n), more = this.room(o, o.a === n ? 0 : o.len, turned ? -side : side) - own
    if (more <= 0) return 0
    // Never into the tube next to it
    let free = more
    for (let d = 0; d <= Math.min(MOUTH_TAPER, e.len); d += 5) {
      const p = this.pointAt(e, e.a === n ? d : e.len - d)
      for (const t of this.near(p.x, p.z, 30)) {
        if (t === e || !t.tunnel) continue
        const q = this.project(t, p.x, p.z), right = (q.x - p.x) * -p.tz + (q.z - p.z) * p.tx
        if (right * side <= 0 || q.along < 0.01 || q.along > t.len - 0.01) continue
        if (Math.abs(this.heightOn(t, q.along, q.x, q.z) - this.heightOn(e, e.a === n ? d : e.len - d, p.x, p.z)) > SAME_LEVEL) continue
        // The other one can get wider too, so each takes half of what is left.
        const gap = q.d - own - t.sides[q.side < 0 ? 0 : 1] - CAR_HALF * 2 - TUBE_WALL
        free = Math.min(free, Math.max(0, gap / 2))
      }
    }
    return free
  }

  /**
   * Finds the other half of a two-way street that is mapped as two one-way
   * lines, for example around tram tracks or on a bridge. Main highways keep
   * their barrier, except on bridges and in tunnels.
   */
  private findTwins(e: Edge): void {
    if (!e.oneway || !e.name) return
    const gaps: { side: number; d: number }[] = []
    const found = new Set<number>(), apart = new Set<number>()
    for (const t of [0.15, 0.4, 0.6, 0.85]) {
      const p = this.pointAt(e, e.len * t)
      let best: { side: number; d: number; id: number } | null = null
      for (const o of this.near(p.x, p.z, 30)) {
        if (o === e || o.name !== e.name || !o.oneway || !this.canPair(e, o)) continue
        const q = this.project(o, p.x, p.z)
        if (q.tx * p.tx + q.tz * p.tz > -0.9 || this.gap(e, o, q.d) > TWIN_GAP || q.d < 1) continue
        // It has to run alongside, not start somewhere further on.
        if (Math.abs((q.x - p.x) * p.tx + (q.z - p.z) * p.tz) > q.d * 0.4 || this.walled(e, o)) continue
        // Two decks or tubes on top of each other are not one street.
        if ((e.bridge || e.tunnel || o.bridge)
          && Math.abs(this.heightOn(o, q.along, q.x, q.z) - this.heightOn(e, e.len * t, p.x, p.z))  > 1.5) {
          apart.add(o.id)
          continue
        }
        found.add(o.id)
        if (!best || q.d < best.d) best = { side: p.tx * (q.z - p.z) - p.tz * (q.x - p.x) < 0 ? -1 : 1, d: q.d, id: o.id }
      }
      if (best) gaps.push(best)
    }
    if ([...apart].some((id) => found.has(id))) return
    if (gaps.length < 2 || gaps.some((x) => x.side !== gaps[0]!.side)) return
    e.twins = [...found]
    // Both halves stretch to just past the middle.
    e.extra = { side: gaps[0]!.side, by: Math.max(0, Math.max(...gaps.map((x) => x.d)) / 2 + 0.6 - e.sides[gaps[0]!.side < 0 ? 0 : 1]) }
  }

  /**
   * Two directions can start side by side, and then one goes down into a tunnel
   * behind a wall. Those are separate roads, with no way across.
   */
  private walled(e: Edge, o: Edge): boolean {
    const plain = !e.bridge && !e.tunnel && !o.bridge && !o.tunnel
    return plain && [e.a, e.b, o.a, o.b].some((n) => this.isMouth(n)) && (this.comesApart(e, o) || this.comesApart(o, e))
  }

  /** Whether the ground below two streets is at different levels anywhere along the first one. */
  private comesApart(e: Edge, o: Edge): boolean {
    for (let i = 0, n = Math.max(1, Math.ceil(e.len / TWIN_STEP)); i <= n; i++) {
      const s = (i / n) * e.len, p = this.pointAt(e, s), q = this.project(o, p.x, p.z)
      if (this.gap(e, o, q.d) > TWIN_GAP) continue
      if (Math.abs(this.onTop(e, s, p.x, p.z) - this.onTop(o, q.along, q.x, q.z)) > SAME_LEVEL) return true
    }
    return false
  }

  /** Halfway to the opposite direction of the same street, as an offset to the right. Null where it runs alone. */
  middle(e: Edge, along: number): { offset: number; other: Edge; at: Projected } | null {
    const p = this.pointAt(e, along)
    let best: { offset: number; other: Edge; at: Projected } | null = null, d = Infinity
    for (const id of e.twins) {
      const other = this.edges[id]!, at = this.project(other, p.x, p.z)
      if (at.d >= d || this.gap(e, other, at.d) > TWIN_GAP || at.along < 0.01 || at.along > other.len - 0.01) continue
      d = at.d
      best = { offset: ((at.x - p.x) * -p.tz + (at.z - p.z) * p.tx) / 2, other, at }
    }
    return best
  }

  /** Strip between two directions */
  private gap(e: Edge, o: Edge, distance: number): number {
    return distance - e.half - o.half
  }

  private canPair(e: Edge, o: Edge): boolean {
    if (e.tunnel || o.tunnel) return e.tunnel && o.tunnel
    if (e.bridge && o.bridge && !e.raised && !o.raised) return true
    // The two halves of a bridge rarely start at the same spot, so one can lie beside normal road.
    return e.cls !== 0 && o.cls !== 0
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
