import { CAR_HALF, type Edge, type Graph } from '../src/core/graph.ts'
import { AROUND, Kerbs } from '../src/core/kerbs.ts'
import type { Kind } from './survey.ts'

/** Nothing is measured further out than this. */
const FAR = 16
/** The map can put the middle of a road this far beside the real surface. */
const BESIDE = 2.5
/** Crossing islands narrower than this are flat enough to drive over. The map runs straight through many of them. */
const NARROW = 3
/** The edge steps back this far at most for driveways and car parks, unless there is a road. */
const BAY = 5
/** The same around junctions, from the middle of any road */
const OPEN = 9
/** A road is at least this wide on each side, so there is always a way through. */
const LEAST = 2.2
/** The mouth of a side road that is not in the game is at most this long, in metres. Longer ones are squares and car parks. */
const MOUTH = 30
/** Its round corners start this far before it at most */
const CORNER = 14
const CELL = 16
/** A street ends where the ground falls this much below its middle, plus this much per metre to the side */
const CLIFF = 1
const SIDE_SLOPE = 0.2
/** No lane leans as much as this to one side */
const WALL = 0.25
/** With this much room on one side of the line, the kerb on the other side can be this close */
export const ROOMY = 8
const CLOSE = 1.5
/** The road into a tunnel is at least this far below a street that crosses it */
const BELOW = 2
/** Two levels of the survey that meet this closely are one surface, for example where a street goes onto a bridge */
const SEAM = 0.3
/** On the other side of such a line there has to be a road this close, and connected within so many metres */
const GOES_ON = 9
/** The line can cross the road at a flat angle, so the road itself can get onto a bridge this much before or after */
const SLANT = 2 * GOES_ON
const LINKED = 40
/** Share of a bridge that has to be in the survey */
const MOSTLY = 0.8

export interface Shape {
  /** A limit is a line where the open part of tram tracks ends. */
  kind: Kind | 'limit'
  level: number
  /** x,z pairs, outline first, then holes. Just one line for a barrier. */
  rings: Float64Array[]
  /** Which part counts: tram tracks that are open to cars, or an underpass up to its mouth */
  open?: (x: number, z: number) => boolean
}

/** One height level of the city: where the surface is, and the line around it */
export class Ground {
  private readonly shapes: { rings: Float64Array[]; box: [number, number, number, number]; rows: Map<number, number[]>; open?: Shape['open'] }[] = []
  private readonly tiles = new Map<number, number[]>()
  private readonly walls = new Map<number, number[]>()
  /** Lines where the surface goes on at another level */
  private readonly seams = new Map<number, number[]>()
  private readonly key = (i: number, j: number) => (i + 5000) * 20000 + j + 5000

  constructor(shapes: Shape[]) {
    for (const { kind, rings, open } of shapes) {
      if (kind === 'barrier' || kind === 'limit') continue
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
      const rows = new Map<number, number[]>(), outer = rings[0]!
      for (let i = 0; i < outer.length; i += 2) {
        x0 = Math.min(x0, outer[i]!); x1 = Math.max(x1, outer[i]!)
        z0 = Math.min(z0, outer[i + 1]!); z1 = Math.max(z1, outer[i + 1]!)
      }
      for (const r of rings) for (let i = 0; i + 3 < r.length; i += 2) {
        const a = r[i + 1]!, b = r[i + 3]!
        for (let k = Math.floor(Math.min(a, b) / 4); k <= Math.floor(Math.max(a, b) / 4); k++) {
          const list = rows.get(k)
          if (list) list.push(r[i]!, a, r[i + 2]!, b)
          else rows.set(k, [r[i]!, a, r[i + 2]!, b])
        }
      }
      const id = this.shapes.push({ rings, box: [x0, z0, x1, z1], rows, open }) - 1
      for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const list = this.tiles.get(this.key(i, j))
        if (list) list.push(id)
        else this.tiles.set(this.key(i, j), [id])
      }
    }
  }

  /** Finds the kerbs. Needs the surfaces of the other levels. */
  addWalls(shapes: Shape[], others: Ground[]): void {
    // Lines between two pieces of road are no kerbs. Only keep those with road on one side.
    // Barriers count anyway, they usually stand in the middle of one.
    for (const { kind, rings, open } of shapes) for (const r of rings) for (let i = 0; i + 3 < r.length; i += 2) {
      const ax = r[i]!, az = r[i + 1]!, bx = r[i + 2]!, bz = r[i + 3]!, l = Math.hypot(bx - ax, bz - az)
      if (l < 0.01) continue
      const n = Math.max(1, Math.ceil(l / 4)), nx = (-(bz - az) / l) * 0.12, nz = ((bx - ax) / l) * 0.12
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n, mx = ax + ((bx - ax) * (t0 + t1)) / 2, mz = az + ((bz - az) * (t0 + t1)) / 2
        // Parts that are closed have no edge of their own.
        if ((open || kind === 'limit') && !this.has(mx + nx, mz + nz) && !this.has(mx - nx, mz - nz)) continue
        if (kind !== 'barrier' && this.has(mx + nx, mz + nz) && this.has(mx - nx, mz - nz)) continue
        const wall = [ax + (bx - ax) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, az + (bz - az) * t1]
        // Where another level starts just as this one ends, the road goes on. A road that passes below is on both sides.
        const out = this.has(mx + nx, mz + nz) ? -SEAM / 0.12 : SEAM / 0.12
        const seam = kind !== 'barrier' && kind !== 'limit' && others.some((o) => o.has(mx + nx * out, mz + nz * out) && !o.has(mx - nx * out, mz - nz * out))
        const to = seam ? this.seams : this.walls
        const c = this.key(Math.floor(mx / 8), Math.floor(mz / 8)), list = to.get(c)
        if (list) list.push(...wall)
        else to.set(c, wall)
      }
    }
  }

  has(x: number, z: number): boolean {
    for (const id of this.tiles.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const { box, rows, open } = this.shapes[id]!
      if (x < box[0] || z < box[1] || x > box[2] || z > box[3]) continue
      const e = rows.get(Math.floor(z / 4))
      if (!e) continue
      let odd = false
      for (let i = 0; i < e.length; i += 4) {
        const az = e[i + 1]!, bz = e[i + 3]!
        if (az > z !== bz > z && x < e[i]! + ((z - az) / (bz - az)) * (e[i + 2]! - e[i]!)) odd = !odd
      }
      if (odd && (!open || open(x, z))) return true
    }
    return false
  }

  /** Kerbs that can matter along a line of length FAR */
  around(x: number, z: number, reach: number, seams = false): number[] {
    const out: number[] = []
    for (let i = Math.floor((x - reach) / 8) - 1; i <= Math.floor((x + reach) / 8) + 1; i++)
      for (let j = Math.floor((z - reach) / 8) - 1; j <= Math.floor((z + reach) / 8) + 1; j++) {
        const list = (seams ? this.seams : this.walls).get(this.key(i, j))
        if (list) for (const v of list) out.push(v)
      }
    return out
  }
}

/** First kerb on the way out, from a spot on the road */
function look(walls: number[], x: number, z: number, nx: number, nz: number): number {
  let best = FAR
  for (let i = 0; i < walls.length; i += 4) {
    const ax = walls[i]! - x, az = walls[i + 1]! - z, vx = walls[i + 2]! - walls[i]!, vz = walls[i + 3]! - walls[i + 1]!
    const den = nx * vz - nz * vx
    if (Math.abs(den) < 1e-9) continue
    const t = (ax * vz - az * vx) / den, u = (ax * nz - az * nx) / den
    if (u >= -0.001 && u <= 1.001 && t >= 0 && t < best) best = t
  }
  return best
}

/** How far the middle of the car gets on that way before its side touches any kerb */
function fits(walls: number[], x: number, z: number, nx: number, nz: number, kerb: number): number {
  const close: number[] = []
  for (let i = 0; i < walls.length; i += 4) {
    const ax = walls[i]! - x, az = walls[i + 1]! - z, bx = walls[i + 2]! - x, bz = walls[i + 3]! - z
    const a = ax * nz - az * nx, b = bx * nz - bz * nx, c = ax * nx + az * nz, d = bx * nx + bz * nz
    if (Math.min(Math.abs(a), Math.abs(b)) > CAR_HALF && a > 0 === b > 0) continue
    if (Math.max(c, d) < 0 || Math.min(c, d) > kerb + CAR_HALF) continue
    close.push(ax, az, bx, bz)
  }
  const clear = (t: number) => {
    const px = nx * t, pz = nz * t
    for (let i = 0; i < close.length; i += 4) {
      const vx = close[i + 2]! - close[i]!, vz = close[i + 3]! - close[i + 1]!
      const u = Math.min(1, Math.max(0, ((px - close[i]!) * vx + (pz - close[i + 1]!) * vz) / (vx * vx + vz * vz || 1)))
      if (Math.hypot(close[i]! + vx * u - px, close[i + 1]! + vz * u - pz) < CAR_HALF - 0.02) return false
    }
    return true
  }
  // The start can be too close to a kerb on the other side. Then look for the first spot that is free.
  let t = 0
  while (t < Math.min(kerb, 3) && !clear(t)) t += 0.25
  if (!clear(t)) return 0
  while (t + 0.25 <= kerb && clear(t + 0.25)) t += 0.25
  for (const s of [0.1, 0.05]) while (t + s <= kerb && clear(t + s)) t += s
  return t
}

const median = (l: number[]) => [...l].sort((a, b) => a - b)[l.length >> 1]!

/** Width of an island: area over half its outline */
function narrow(ring: Float64Array): boolean {
  let area = 0, around = 0
  for (let i = 0; i + 3 < ring.length; i += 2) {
    area += ring[i]! * ring[i + 3]! - ring[i + 2]! * ring[i + 1]!
    around += Math.hypot(ring[i + 2]! - ring[i]!, ring[i + 3]! - ring[i + 1]!)
  }
  return Math.abs(area) / Math.max(1, around) < NARROW / 2
}

/**
 * Main highways have a barrier between both directions, and the survey misses
 * many of them. This puts one halfway, except where another road goes through.
 */
export function middleBarriers(g: Graph): Shape[] {
  const out: Shape[] = [], open = (e: Edge) => !e.tunnel && (!e.bridge || e.raised)
  for (const e of g.edges) {
    if (e.cls !== 0 || !e.oneway || !open(e)) continue
    const n = Math.max(1, Math.ceil(e.len / 4))
    let line: number[] = []
    const end = () => { if (line.length > 2) out.push({ kind: 'barrier', level: 0, rings: [Float64Array.from(line)] }); line = [] }
    for (let i = 0; i <= n; i++) {
      const p = g.pointAt(e, (e.len * i) / n), near = g.near(p.x, p.z, 2 * FAR).filter((o) => o !== e && open(o)).map((o) => ({ o, q: g.project(o, p.x, p.z) }))
      const other = near.filter(({ o, q }) => o.cls === 0 && o.oneway && !e.twins.includes(o.id) && q.d > 2 * LEAST && q.d < 2 * FAR
        && q.tx * p.tx + q.tz * p.tz < -0.9 && Math.abs((q.x - p.x) * p.tx + (q.z - p.z) * p.tz) < q.d * 0.4).sort((a, b) => a.q.d - b.q.d)[0]
      if (!other) { end(); continue }
      const x = (p.x + other.q.x) / 2, z = (p.z + other.q.z) / 2
      const crossed = near.some(({ o }) => {
        const c = g.project(o, x, z)
        return o !== other.o && (c.d < 2 || (c.d < 10 && Math.abs(c.tx * p.tx + c.tz * p.tz) < 0.85))
      })
      if (crossed) end()
      else line.push(x, z)
    }
    end()
  }
  return out
}

export function measureKerbs(g: Graph, shapes: Shape[]): Kerbs {
  const levels = new Map<number, Shape[]>()
  for (const s of [...shapes, ...middleBarriers(g)]) {
    if (s.kind === 'island' && !narrow(s.rings[0]!)) continue
    const list = levels.get(s.level)
    if (list) list.push(s)
    else levels.set(s.level, [s])
  }
  // The ground first. Other levels only count where the ground has no road.
  const found = [0, 1, -1, 2].flatMap((l) => (levels.has(l) ? [{ level: l, shapes: levels.get(l)!, ground: new Ground(levels.get(l)!) }] : []))
  for (const { shapes: own, ground } of found) ground.addWalls(own, found.map((f) => f.ground).filter((o) => o !== ground))
  const grounds = found.map((f) => f.ground)
  // A bridge is above whatever else is there.
  const decks = [1, 2, 0, -1].flatMap((l) => found.filter((f) => f.level === l).map((f) => f.ground))
  const kerbs = new Kerbs(g.edges.map((e) => e.len), g.byNode.length)
  const put = (slot: number, kerb: number, car: number) => {
    kerbs.data[slot] = Math.round(Math.max(LEAST, kerb) * 10)
    kerbs.data[slot + 1] = Math.round(Math.max(LEAST - CAR_HALF, Math.min(car, kerb - CAR_HALF)) * 10)
  }
  /** Whether the road goes on past a seam: a connected road lies on that level there. */
  const goesOn = (roads: Edge[], from: Ground, to: Ground, x: number, z: number) => roads.some((o) => {
    const p = g.project(o, x, z)
    if (p.d >= GOES_ON) return false
    // The road can change its level just before or after. But looking down from a bridge, that would find what is below it.
    const down = decks.indexOf(to) > decks.indexOf(from), by = !down ? [0, -GOES_ON, GOES_ON, -SLANT, SLANT] : o.bridge && !o.raised ? [0] : [0, -GOES_ON, GOES_ON]
    return by.some((b) => { const q = g.pointAt(o, p.along + b); return groundAt(q.x, q.z, o.bridge) === to })
  })
  /** Kerb and room in one direction. `roads` are the ones connected to this spot. */
  const measure = (x: number, z: number, nx: number, nz: number, ground: Ground, walls: number[], roads: Edge[]) => {
    let from = 0
    while (from <= BESIDE && !ground.has(x + nx * from, z + nz * from)) from += 0.25
    if (from > BESIDE) return null
    let kerb = Math.min(FAR, from + look(walls, x + nx * from, z + nz * from, nx, nz)), at = ground
    for (let i = 0; i < 6; i++) {
      const seam = from + look(at.around(x, z, FAR, true), x + nx * from, z + nz * from, nx, nz)
      // A barrier right at the seam is the edge of a bridge.
      if (seam >= FAR || kerb < seam + 2 * SEAM) break
      from = seam + SEAM
      const px = x + nx * from, pz = z + nz * from, to = grounds.find((o) => o !== at && o.has(px, pz) && goesOn(roads, at, o, px, pz))
      if (!to) { kerb = seam; break }
      at = to
      const more = at.around(x, z, FAR)
      kerb = Math.min(FAR, from + look(more, px, pz, nx, nz))
      // Edges of a road that passes below do not count up here.
      walls = [...walls]
      for (let k = 0; k < more.length; k += 4) if (!ground.has((more[k]! + more[k + 2]!) / 2, (more[k + 1]! + more[k + 3]!) / 2)) walls.push(more[k]!, more[k + 1]!, more[k + 2]!, more[k + 3]!)
    }
    return { kerb, car: fits(walls, x, z, nx, nz, kerb) }
  }
  /** Roads you can get to from here without a tunnel */
  const linked = (e: Edge, x: number, z: number) => g.reachable(e, x, z, LINKED).filter((o) => !o.tunnel && g.project(o, x, z).d < FAR + GOES_ON)
  /** The level that has a road at a spot, or right beside it */
  const groundAt = (x: number, z: number, bridge: boolean) => (bridge ? decks : grounds).find((l) => l.has(x, z))
    ?? (bridge ? decks : grounds).find((l) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => l.has(x + Math.cos(k * 0.785) * BESIDE * 0.9, z + Math.sin(k * 0.785) * BESIDE * 0.9)))

  const otherRoad = (e: Edge, x: number, z: number, roads: Edge[]) => g.near(x, z, 10).some((o) =>
    o !== e && !o.tunnel && (!o.bridge || roads.includes(o)) && !(o.name === e.name && (o.a === e.b || o.b === e.a || o.a === e.a || o.b === e.b) && Math.abs(direction(o) - direction(e)) < 0.2)
    && g.project(o, x, z).d < 8)
  const direction = (e: Edge) => { const p = g.pointAt(e, e.len / 2); return ((Math.atan2(p.tz, p.tx) % Math.PI) + Math.PI) % Math.PI }

  type Sample = { kerb: number; car: number } | null
  /** One side of one piece */
  interface Side { e: Edge; k: number; own: Sample[]; open: boolean[]; most: number; straight: (number | undefined)[] }
  const sides = new Map<number, Side>()
  for (const e of g.edges) {
    if (e.tunnel) continue
    const n = kerbs.samples(e.id), found: Sample[][] = [[], []], links: Edge[][] = []
    for (let i = 0; i < n; i++) {
      const p = g.pointAt(e, (e.len * i) / (n - 1)), ground = groundAt(p.x, p.z, e.bridge), walls = ground?.around(p.x, p.z, FAR)
      links.push(linked(e, p.x, p.z))
      for (const s of [0, 1]) {
        const k = s ? 1 : -1
        found[s]!.push(ground ? measure(p.x, p.z, -p.tz * k, p.tx * k, ground, walls!, links[i]!) : null)
      }
    }
    for (const s of [0, 1]) {
      const own = found[s]!, k = s ? 1 : -1, seen = own.flatMap((v) => (v ? [v.kerb] : []))
      const most = seen.length ? Math.min(FAR, median(seen) + BAY) : FAR
      // Where the survey opens into something that is not a street of the game
      const open = own.map((v, i) => {
        if (!v || v.kerb <= most) return false
        const p = g.pointAt(e, (e.len * i) / (n - 1)), d = Math.min(v.kerb, most + 3)
        return !otherRoad(e, p.x - p.tz * k * d, p.z + p.tx * k * d, links[i]!)
      })
      sides.set(e.id * 2 + s, { e, k, own, open, most, straight: own.map(() => undefined) })
    }
  }
  // A mouth can lie where two pieces meet, so walk on along the right side of a street as long as it goes straight.
  const start = (e: Edge, node: number) => { const p = g.pointAt(e, e.a === node ? 0 : e.len), k = e.a === node ? 1 : -1; return [p.tx * k, p.tz * k] as const }
  const next = (at: number): number | null => {
    const { e, k } = sides.get(at)!, node = k > 0 ? e.b : e.a, [bx, bz] = start(e, node)
    let ahead: Edge | null = null
    for (const id of g.byNode[node]!) {
      const o = g.edges[id]!, [x, z] = start(o, node)
      if (o === e) continue
      if (x * -bx + z * -bz > 0.9 && !ahead) ahead = o
      // Another street leaves on this side.
      else if (-bx * z + bz * x > 0) return null
    }
    return ahead && ahead.a !== ahead.b && sides.has(ahead.id * 2) ? ahead.id * 2 + (ahead.a === node ? 1 : 0) : null
  }
  const after = new Map([...sides.keys()].map((at) => [at, next(at)])), before = new Map<number, number>()
  for (const [at, to] of after) if (to !== null && !before.has(to)) before.set(to, at)
  const done = new Set<number>()
  for (const first of sides.keys()) {
    if (done.has(first)) continue
    let from = first
    for (let b = before.get(from); b !== undefined && b !== first && !done.has(b) && after.get(b) === from; b = before.get(from)) from = b
    const line: { side: Side; i: number; s: number }[] = []
    let s = 0
    for (let at: number | null = from; at !== null && !done.has(at); at = before.get(after.get(at) ?? -1) === at ? after.get(at)! : null) {
      done.add(at)
      const side: Side = sides.get(at)!, n = side.own.length
      for (let j = 0; j < n; j++) line.push({ side, i: side.k > 0 ? j : n - 1 - j, s: s + (side.e.len * j) / (n - 1) })
      s += side.e.len
    }
    // The strip between two directions is no mouth.
    const inner = ({ e, k }: Side) => e.twins.length > 0 && e.extra.side === k
    across(line.map(({ side, i }) => side.own[i]?.kerb ?? null), line.map(({ side, i }) => side.open[i]! && !inner(side)), line.map((p) => p.s))
      .forEach((v, j) => { line[j]!.side.straight[line[j]!.i] = v })
  }
  for (const [at, { e, k, own, open, most, straight }] of sides) {
    if (!own.some(Boolean)) continue
    if (e.bridge) {
      // All of a bridge or nothing, and only when the survey knows most of it.
      if ([own, sides.get(at ^ 1)!.own].some((l) => l.filter(Boolean).length < l.length * MOSTLY)) continue
      own.forEach((v, i) => {
        const guess = g.room(e, (e.len * i) / (own.length - 1), k), slot = kerbs.slot(e.id, i, k)
        // Both directions of a bridge meet in the middle.
        if (!v || (!e.raised && e.twins.length && e.extra.side === k)) { put(slot, guess + CAR_HALF, guess); return }
        const kerb = Math.min(open[i] ? most : v.kerb, straight[i] ?? Infinity)
        put(slot, kerb, Math.min(v.car, kerb - CAR_HALF))
      })
      continue
    }
    own.forEach((v, i) => {
      const slot = kerbs.slot(e.id, i, k)
      // Road on one side only: the line runs along the kerb.
      if (!v) { if (sides.get(at ^ 1)!.own[i]) put(slot, 0, 0); return }
      const kerb = Math.min(open[i] ? most : v.kerb, straight[i] ?? Infinity)
      put(slot, kerb, Math.min(v.car, kerb - CAR_HALF))
    })
  }
  for (let node = 0; node < g.byNode.length; node++) {
    const own = g.byNode[node]!.map((id) => g.edges[id]!).filter((e) => !e.tunnel)
    if (!own.length) continue
    const x = g.nodeX[node]!, z = g.nodeZ[node]!, ground = groundAt(x, z, own.some((e) => e.bridge)), links = linked(own[0]!, x, z)
    if (!ground) continue
    const walls = ground.around(x, z, FAR)
    const all = Array.from({ length: AROUND }, (_, i) => { const a = (i / AROUND) * 2 * Math.PI; return measure(x, z, Math.cos(a), Math.sin(a), ground, walls, links) })
    const closed = all.map(() => false)
    all.forEach((v, i) => {
      if (!v) return
      const wide = v.kerb
      // Driveways and car parks at a junction are no way on.
      const a = (i / AROUND) * 2 * Math.PI
      const roads = v.kerb > OPEN ? g.near(x, z, FAR).filter((o) => !o.tunnel && (!o.bridge || links.includes(o))) : []
      while (v.kerb > OPEN && !roads.some((o) => g.project(o, x + Math.cos(a) * v.kerb, z + Math.sin(a) * v.kerb).d < OPEN)) v.kerb--
      closed[i] = v.kerb < wide
    })
    acrossNode(all, closed)
    all.forEach((v, i) => put(kerbs.nodeSlot(node, i), v?.kerb ?? 0, v?.car ?? 0))
  }
  return kerbs
}

/**
 * The survey draws some streets right across a road below them, for example
 * where beams cover the way into a tunnel. This ends them where the ground
 * falls away. Above such a road, a street only keeps its lanes. `g` has the final ground and the kerbs that get corrected.
 */
export function stopAtCliffs(g: Graph, kerbs: Kerbs): number {
  let moved = 0
  const check = (slot: number, lanes: number, y: number, at: (o: number) => [number, number], height: (x: number, z: number) => number) => {
    const kerb = kerbs.data[slot]! / 10
    for (let o = LEAST; o < kerb; o += 0.5) {
      const [x, z] = at(o), h = height(x, z)
      if (y - h < CLIFF + o * SIDE_SLOPE && (o < lanes + 0.5 || h - g.terrain.at(x, z) < BELOW)) continue
      kerbs.data[slot] = Math.round(Math.max(LEAST, o - 0.5) * 10)
      kerbs.data[slot + 1] = Math.min(kerbs.data[slot + 1]!, kerbs.data[slot]! - CAR_HALF * 10)
      moved++
      return
    }
  }
  for (const e of g.edges) {
    if (e.bridge || e.tunnel) continue
    const n = kerbs.samples(e.id)
    for (let i = 0; i < n; i++) {
      const s = (e.len * i) / (n - 1), p = g.pointAt(e, s), y = g.heightOn(e, s, p.x, p.z)
      for (const k of [-1, 1]) check(kerbs.slot(e.id, i, k), e.sides[k < 0 ? 0 : 1] + CAR_HALF, y, (o) => [p.x - p.tz * k * o, p.z + p.tx * k * o], (x, z) => g.heightOn(e, s, x, z))
    }
  }
  for (let node = 0; node < g.byNode.length; node++) {
    const all = g.byNode[node]!.map((id) => g.edges[id]!), e = all.find((o) => !o.tunnel)
    // At the end of a bridge the ground always falls away.
    if (!e || all.some((o) => o.bridge)) continue
    const x = g.nodeX[node]!, z = g.nodeZ[node]!, s = e.a === node ? 0 : e.len, y = g.heightOn(e, s, x, z)
    for (let i = 0; i < AROUND; i++) {
      const a = (i / AROUND) * 2 * Math.PI
      check(kerbs.nodeSlot(node, i), OPEN, y, (o) => [x + Math.cos(a) * o, z + Math.sin(a) * o], (px, pz) => g.heightOn(e, s, px, pz))
    }
  }
  return moved
}

/**
 * Where a street runs beside another one on a different level, its kerbs can
 * reach across the wall between them. Lanes are flat, so they end at any wall.
 */
export function stopAtWalls(g: Graph, kerbs: Kerbs): number {
  let moved = 0
  for (const e of g.edges) {
    if (e.bridge || e.tunnel) continue
    const n = kerbs.samples(e.id)
    for (let i = 0; i < n; i++) for (const k of [-1, 1]) {
      const s = (e.len * i) / (n - 1), p = g.pointAt(e, s), slot = kerbs.slot(e.id, i, k), kerb = kerbs.data[slot]! / 10
      const height = (o: number) => g.heightOn(e, s, p.x - p.tz * k * o, p.z + p.tx * k * o)
      // The line of a wide street can run right beside a wall below it. It has enough room on the other side.
      const least = kerbs.data[kerbs.slot(e.id, i, -k)]! / 10 > ROOMY ? CLOSE : LEAST
      for (let o = 0; o + 0.5 < kerb; o += 0.5) {
        if (Math.abs(height(o + 0.5) - height(o)) < WALL * 0.5) continue
        // Closer than this it is the line on the map that is off, and a narrow road would only trap cars.
        if (o < least && least === LEAST) break
        const to = Math.max(o, least)
        if (to >= kerb) break
        kerbs.data[slot] = Math.round(to * 10)
        kerbs.data[slot + 1] = Math.min(kerbs.data[slot + 1]!, kerbs.data[slot]! - CAR_HALF * 10)
        moved++
        break
      }
    }
  }
  return moved
}

/**
 * Closes the mouths of side roads that are not in the game, straight from corner
 * to corner. Gives the new distance to the kerb where it changes.
 */
export function across(kerbs: (number | null)[], open: boolean[], at: number[]): (number | undefined)[] {
  const out: (number | undefined)[] = kerbs.map(() => undefined), n = kerbs.length
  for (let i = 0; i < n; i++) {
    if (!open[i]) continue
    let last = i
    while (open[last + 1]) last++
    /** Down the round corner, to where the kerb runs along the street again */
    const foot = (from: number, by: number): number | null => {
      let best: number | null = null
      for (let j = from + by; j >= 0 && j < n && Math.abs(at[j]! - at[from]!) <= CORNER && !open[j]; j += by) {
        const v = kerbs[j], low = best === null ? Infinity : kerbs[best]!
        if (v === null || v === undefined || v > low + 0.05) break
        if (v < low - 0.05) best = j
      }
      return best
    }
    if (at[last]! - at[i]! <= MOUTH) {
      const a = foot(i, -1), b = foot(last, 1)
      if (a !== null || b !== null) {
        // Next to a street of the game there may be only one corner.
        const ka = kerbs[a ?? b!]!, kb = kerbs[b ?? a!]!, from = a ?? i, to = b ?? last
        for (let j = from; j <= to; j++) out[j] = ka + ((kb - ka) * (at[j]! - at[from]!)) / Math.max(0.1, at[to]! - at[from]!)
      }
    }
    i = last
  }
  return out
}

/** The same around a junction, where the distances go around like a clock. */
function acrossNode(all: ({ kerb: number; car: number } | null)[], closed: boolean[]): void {
  const n = all.length, get = (i: number) => all[((i % n) + n) % n], shut = (i: number) => closed[((i % n) + n) % n]!
  const old = all.map((v) => v?.kerb ?? null), was = (i: number) => old[((i % n) + n) % n]!
  for (let i = 0; i < n; i++) {
    if (!shut(i) || shut(i - 1)) continue
    let a = i - 1, b = i
    while (shut(b) && b < i + n) b++
    // The corners are the closest spots right beside the mouth.
    for (let c = 0; c < 4 && was(a) && was(a - 1) && !shut(a - 1) && was(a - 1) < was(a); c++) a--
    for (let c = 0; c < 4 && was(b) && was(b + 1) && !shut(b + 1) && was(b + 1) < was(b); c++) b++
    if (!was(a) || !was(b) || (b - a) / n > 0.42) continue
    const angle = (k: number) => (k / n) * 2 * Math.PI, ra = was(a), rb = was(b)
    for (let k = a + 1; k < b; k++) {
      const v = get(k), t = angle(k - a), u = angle(b - k)
      // Where this direction meets the straight line between the corners
      const d = (ra * rb * Math.sin(t + u)) / (ra * Math.sin(t) + rb * Math.sin(u))
      if (v && d < v.kerb) { v.kerb = d; v.car = Math.min(v.car, d - CAR_HALF) }
    }
  }
}
