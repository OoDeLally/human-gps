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
const CELL = 16

export interface Shape {
  kind: Kind
  level: number
  /** x,z pairs, outline first, then holes */
  rings: Float64Array[]
}

/** One height level of the city: where the surface is, and the line around it */
class Ground {
  private readonly shapes: { rings: Float64Array[]; box: [number, number, number, number]; rows: Map<number, number[]> }[] = []
  private readonly tiles = new Map<number, number[]>()
  private readonly walls = new Map<number, number[]>()
  private readonly key = (i: number, j: number) => (i + 5000) * 20000 + j + 5000

  constructor(shapes: Shape[]) {
    for (const { rings } of shapes) {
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
      const id = this.shapes.push({ rings, box: [x0, z0, x1, z1], rows }) - 1
      for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const list = this.tiles.get(this.key(i, j))
        if (list) list.push(id)
        else this.tiles.set(this.key(i, j), [id])
      }
    }
    // Lines between two pieces of road are no kerbs. Only keep those with road on one side.
    for (const { rings } of this.shapes) for (const r of rings) for (let i = 0; i + 3 < r.length; i += 2) {
      const ax = r[i]!, az = r[i + 1]!, bx = r[i + 2]!, bz = r[i + 3]!, l = Math.hypot(bx - ax, bz - az)
      if (l < 0.01) continue
      const n = Math.max(1, Math.ceil(l / 4)), nx = (-(bz - az) / l) * 0.12, nz = ((bx - ax) / l) * 0.12
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n, mx = ax + ((bx - ax) * (t0 + t1)) / 2, mz = az + ((bz - az) * (t0 + t1)) / 2
        if (this.has(mx + nx, mz + nz) && this.has(mx - nx, mz - nz)) continue
        const wall = [ax + (bx - ax) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, az + (bz - az) * t1]
        const c = this.key(Math.floor(mx / 8), Math.floor(mz / 8)), list = this.walls.get(c)
        if (list) list.push(...wall)
        else this.walls.set(c, wall)
      }
    }
  }

  has(x: number, z: number): boolean {
    for (const id of this.tiles.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const { box, rows } = this.shapes[id]!
      if (x < box[0] || z < box[1] || x > box[2] || z > box[3]) continue
      const e = rows.get(Math.floor(z / 4))
      if (!e) continue
      let odd = false
      for (let i = 0; i < e.length; i += 4) {
        const az = e[i + 1]!, bz = e[i + 3]!
        if (az > z !== bz > z && x < e[i]! + ((z - az) / (bz - az)) * (e[i + 2]! - e[i]!)) odd = !odd
      }
      if (odd) return true
    }
    return false
  }

  /** Kerbs that can matter along a line of length FAR */
  around(x: number, z: number, reach: number): number[] {
    const out: number[] = []
    for (let i = Math.floor((x - reach) / 8) - 1; i <= Math.floor((x + reach) / 8) + 1; i++)
      for (let j = Math.floor((z - reach) / 8) - 1; j <= Math.floor((z + reach) / 8) + 1; j++) {
        const list = this.walls.get(this.key(i, j))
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

export function measureKerbs(g: Graph, shapes: Shape[]): Kerbs {
  const levels = new Map<number, Shape[]>()
  for (const s of shapes) {
    if (s.kind === 'island' && !narrow(s.rings[0]!)) continue
    const list = levels.get(s.level)
    if (list) list.push(s)
    else levels.set(s.level, [s])
  }
  // The ground first. Other levels only count where the ground has no road.
  const grounds = [0, 1, -1, 2].flatMap((l) => (levels.has(l) ? [new Ground(levels.get(l)!)] : []))
  const kerbs = new Kerbs(g.edges.map((e) => e.len), g.byNode.length)
  const put = (slot: number, kerb: number, car: number) => {
    kerbs.data[slot] = Math.round(Math.max(LEAST, kerb) * 10)
    kerbs.data[slot + 1] = Math.round(Math.max(LEAST - CAR_HALF, Math.min(car, kerb - CAR_HALF)) * 10)
  }
  /** Kerb and room in one direction */
  const measure = (x: number, z: number, nx: number, nz: number, ground: Ground, walls: number[]) => {
    let from = 0
    while (from <= BESIDE && !ground.has(x + nx * from, z + nz * from)) from += 0.25
    if (from > BESIDE) return null
    const kerb = Math.min(FAR, from + look(walls, x + nx * from, z + nz * from, nx, nz))
    return { kerb, car: fits(walls, x, z, nx, nz, kerb) }
  }
  /** The level that has a road at a spot, or right beside it */
  const groundAt = (x: number, z: number) => grounds.find((l) => l.has(x, z))
    ?? grounds.find((l) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => l.has(x + Math.cos(k * 0.785) * BESIDE * 0.9, z + Math.sin(k * 0.785) * BESIDE * 0.9)))

  const otherRoad = (e: Edge, x: number, z: number) => g.near(x, z, 10).some((o) =>
    o !== e && !o.tunnel && !o.bridge && !(o.name === e.name && (o.a === e.b || o.b === e.a || o.a === e.a || o.b === e.b) && Math.abs(direction(o) - direction(e)) < 0.2)
    && g.project(o, x, z).d < 8)
  const direction = (e: Edge) => { const p = g.pointAt(e, e.len / 2); return ((Math.atan2(p.tz, p.tx) % Math.PI) + Math.PI) % Math.PI }

  for (const e of g.edges) {
    if (e.bridge || e.tunnel) continue
    const n = kerbs.samples(e.id), found: ({ kerb: number; car: number } | null)[][] = [[], []]
    for (let i = 0; i < n; i++) {
      const p = g.pointAt(e, (e.len * i) / (n - 1)), ground = groundAt(p.x, p.z), walls = ground?.around(p.x, p.z, FAR)
      for (const s of [0, 1]) {
        const k = s ? 1 : -1
        found[s]!.push(ground ? measure(p.x, p.z, -p.tz * k, p.tx * k, ground, walls!) : null)
      }
    }
    for (const s of [0, 1]) {
      const own = found[s]!, seen = own.flatMap((v) => (v ? [v.kerb] : []))
      if (!seen.length) continue
      const most = Math.min(FAR, median(seen) + BAY)
      for (let i = 0; i < n; i++) {
        const v = own[i], other = found[1 - s]![i]
        // Road on one side only: the line runs along the kerb.
        if (!v) { if (other) put(kerbs.slot(e.id, i, s ? 1 : -1), 0, 0); continue }
        let { kerb, car } = v
        if (kerb > most) {
          const p = g.pointAt(e, (e.len * i) / (n - 1)), k = s ? 1 : -1, d = Math.min(kerb, most + 3)
          if (!otherRoad(e, p.x - p.tz * k * d, p.z + p.tx * k * d)) { kerb = most; car = Math.min(car, most - CAR_HALF) }
        }
        put(kerbs.slot(e.id, i, s ? 1 : -1), kerb, car)
      }
    }
  }
  for (let node = 0; node < g.byNode.length; node++) {
    if (g.byNode[node]!.every((id) => g.edges[id]!.bridge || g.edges[id]!.tunnel)) continue
    const x = g.nodeX[node]!, z = g.nodeZ[node]!, ground = groundAt(x, z)
    if (!ground) continue
    const walls = ground.around(x, z, FAR)
    const all = Array.from({ length: AROUND }, (_, i) => { const a = (i / AROUND) * 2 * Math.PI; return measure(x, z, Math.cos(a), Math.sin(a), ground, walls) })
    all.forEach((v, i) => {
      if (!v) return
      // Driveways and car parks at a junction are no way on.
      const a = (i / AROUND) * 2 * Math.PI
      const roads = v.kerb > OPEN ? g.near(x, z, FAR).filter((o) => !o.tunnel && !o.bridge) : []
      while (v.kerb > OPEN && !roads.some((o) => g.project(o, x + Math.cos(a) * v.kerb, z + Math.sin(a) * v.kerb).d < OPEN)) v.kerb--
    })
    all.forEach((v, i) => put(kerbs.nodeSlot(node, i), v?.kerb ?? 0, v?.car ?? 0))
  }
  return kerbs
}
