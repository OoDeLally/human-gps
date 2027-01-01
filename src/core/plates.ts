import type { Edge, Graph } from './graph.ts'

/** A street name sign. It stands parallel to its street. */
export interface Plate {
  name: string
  x: number
  y: number
  z: number
  /** Direction its front faces, towards the street */
  yaw: number
  /** The plate with the same name on the other side of the street. Only one of the two is shown. */
  mate?: Plate
}

/** Height of a street plate in metres */
export const PLATE = 2.7
/** About how long the plate with this name is */
export const plateWidth = (name: string) => PLATE * (0.65 + name.length * 0.25)

/** Junctions this close along a street are one crossing. The map draws big ones as many small ones. */
const JOINED = 25
/** But a crossing never gets bigger than this, or dense streets would all become one */
const BIGGEST = 70
/** Free space between the crossing street and the plate */
const AWAY = 7
/** From the edge of the road to the plate, with room for it to lean over */
const BESIDE = 3.4
/** Two plates are at least this far apart, or one hides the other */
const GAP = 4
/** When the best spot is taken, the plate moves on along the street in these steps, up to this far */
const STEP = 4
const FURTHER = 24
/** The same name is not repeated within this distance */
const REPEAT = 45
const CELL = 50
/** Plates on two sides of a street belong together up to this distance */
const PAIR = 50

/** A street from one junction to the next, which can be many pieces of road on the map */
interface Path {
  from: number
  /** Null for a dead end, and where a tunnel starts */
  to: number | null
  parts: { e: Edge; forward: boolean; start: number }[]
  len: number
}

/** Would a sign here stand where cars can drive? */
export function onRoad(g: Graph, x: number, z: number, tunnels = false): boolean {
  return g.near(x, z, 20).some((e) => {
    if (e.tunnel && !tunnels) return false
    const p = g.project(e, x, z)
    return p.d < g.kerb(e, p, x, z)
  })
}

const armsOf = (g: Graph, n: number) => g.byNode[n]!.map((id) => g.edges[id]!)
/** Where streets meet, or one changes its name */
const isJunction = (arms: Edge[]) => arms.length > 2 || new Set(arms.map((e) => e.name)).size > 1

function follow(g: Graph, from: number, first: Edge, junction: boolean[]): Path {
  const parts: Path['parts'] = []
  for (let n = from, e = first, len = 0; ;) {
    const forward = e.a === n
    parts.push({ e, forward, start: len })
    len += e.len
    n = forward ? e.b : e.a
    if (junction[n] || n === from) return { from, to: n, parts, len }
    const next = armsOf(g, n).find((o) => o !== e)
    if (!next || next.tunnel !== e.tunnel) return { from, to: null, parts, len }
    e = next
  }
}

/** A spot on a path, with the direction away from its start */
function along(g: Graph, { parts }: Path, s: number) {
  const { e, forward, start } = parts.findLast((p) => p.start <= s) ?? parts[0]!
  const at = forward ? s - start : e.len - (s - start), p = g.pointAt(e, at), k = forward ? 1 : -1
  return { e, at, x: p.x, z: p.z, tx: p.tx * k, tz: p.tz * k, k }
}

/** Groups the junctions that are really one crossing. */
function crossings(g: Graph, paths: Path[][]): number[][] {
  const group = new Map<number, number[]>()
  paths.forEach((l, n) => { if (l.length) group.set(n, [n]) })
  const short = paths.flat().filter((p) => p.to !== null && p.to !== p.from && p.len <= JOINED && !p.parts[0]!.e.tunnel).sort((a, b) => a.len - b.len)
  for (const { from, to } of short) {
    const a = group.get(from)!, b = group.get(to!)!
    if (a === b || a.some((n) => b.some((m) => Math.hypot(g.nodeX[n]! - g.nodeX[m]!, g.nodeZ[n]! - g.nodeZ[m]!) > BIGGEST))) continue
    a.push(...b)
    for (const n of b) group.set(n, a)
  }
  return [...new Set(group.values())]
}

/** The two ends of a plate, seen from above */
function ends({ name, x, z, yaw }: Plate): [number, number, number, number] {
  const w = plateWidth(name) / 2, ux = Math.cos(yaw) * w, uz = -Math.sin(yaw) * w
  return [x - ux, z - uz, x + ux, z + uz]
}

/** Distance between two plates, seen from above */
export function between(p: Plate, q: Plate): number {
  const [ax, az, bx, bz] = ends(p), [cx, cz, dx, dz] = ends(q)
  const turn = (x0: number, z0: number, x1: number, z1: number, x: number, z: number) => (x1 - x0) * (z - z0) - (z1 - z0) * (x - x0)
  if (turn(ax, az, bx, bz, cx, cz) * turn(ax, az, bx, bz, dx, dz) < 0 && turn(cx, cz, dx, dz, ax, az) * turn(cx, cz, dx, dz, bx, bz) < 0) return 0
  const far = (x: number, z: number, x0: number, z0: number, x1: number, z1: number) => {
    const ux = x1 - x0, uz = z1 - z0, t = Math.min(1, Math.max(0, ((x - x0) * ux + (z - z0) * uz) / (ux * ux + uz * uz || 1)))
    return Math.hypot(x - x0 - ux * t, z - z0 - uz * t)
  }
  return Math.min(far(ax, az, cx, cz, dx, dz), far(bx, bz, cx, cz, dx, dz), far(cx, cz, ax, az, bx, bz), far(dx, dz, ax, az, bx, bz))
}

/**
 * Street name signs around every crossing, on both sides of the streets that
 * leave it. They stand clear of the crossing, of every road and of each other.
 */
export function findPlates(g: Graph): Plate[] {
  const junction = g.byNode.map((_, n) => isJunction(armsOf(g, n)))
  const paths = g.byNode.map((_, n) => (junction[n] ? armsOf(g, n).map((e) => follow(g, n, e, junction)) : []))
  const plates: Plate[] = [], cells = new Map<string, Plate[]>()
  const near = (p: Plate) => [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => cells.get(`${Math.floor(p.x / CELL) + i},${Math.floor(p.z / CELL) + j}`) ?? []))
  const add = (p: Plate) => {
    const k = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`, list = cells.get(k)
    plates.push(p)
    if (list) list.push(p)
    else cells.set(k, [p])
  }

  for (const nodes of crossings(g, paths)) {
    const inside = new Set(nodes), streets = new Map<string, Path[]>()
    for (const p of nodes.flatMap((n) => paths[n]!)) {
      const { name, tunnel } = p.parts[0]!.e
      if (name && !tunnel) streets.set(name, [...(streets.get(name) ?? []), p])
    }
    for (const [name, all] of streets) {
      const leaving = all.filter((p) => p.to === null || !inside.has(p.to))
      // A street that is only a piece of this crossing still gets its name.
      const own = (leaving.length ? leaving : all).sort((a, b) => b.len - a.len)
      let named = false
      /** Spots for a plate on one side of a street, the best one first */
      function* spots(path: Path, side: number): Generator<Plate> {
        const cross = Math.max(4, ...armsOf(g, path.from).filter((e) => e.name !== name).flatMap((e) => e.sides))
        const want = cross + plateWidth(name) / 2 + AWAY, most = path.to === null ? path.len : path.len / 2
        for (let s = Math.min(want, most); s <= Math.min(most, want + FURTHER); s += STEP) {
          const p = along(g, path, s), nx = p.tz * side, nz = -p.tx * side
          const o = g.room(p.e, p.at, side * p.k) + BESIDE, x = p.x - nx * o, z = p.z - nz * o
          if (!onRoad(g, x, z)) yield { name, x, z, yaw: Math.atan2(nx, nz), y: g.heightOn(p.e, p.at, x, z) }
        }
      }
      const free = (p: Plate) => near(p).every((o) => between(p, o) >= GAP)
      /** No part of the plate hangs over a road, however it tilts. Next to an underpass the ground can also cut it off. */
      const clear = (p: Plate) => {
        const [ax, az, bx, bz] = ends(p), lx = Math.sin(p.yaw) * PLATE / 2, lz = Math.cos(p.yaw) * PLATE / 2
        return [0, 0.5, 1].every((t) => [1, -1].every((k) => !onRoad(g, ax + (bx - ax) * t + lx * k, az + (bz - az) * t + lz * k, true)))
      }
      const repeats = (p: Plate) => near(p).some((m) => m.name === name && Math.hypot(m.x - p.x, m.z - p.z) < REPEAT && Math.cos(m.yaw - p.yaw) > 0.3)
      for (const side of [1, -1]) for (const path of own) {
        let spot: Plate | null = null, first = true, repeated = false
        for (const p of spots(path, side)) {
          if (first && (repeated = repeats(p))) break
          first = false
          if (free(p) && clear(p)) { spot = p; break }
        }
        if (repeated) { named = true; if (nodes.length > 1) continue; break }
        if (!spot) continue
        add(spot)
        named = true
        // A big crossing gets signs on every way out, as far as they are not repeated.
        if (nodes.length === 1) break
      }
      // Better too close to the crossing, or in the way of another sign, than no name at all.
      if (!named) {
        const last = [...own.flatMap((p) => [p, { ...p, len: p.len / 2, to: null }]), ...all.map((p) => ({ ...p, len: p.len / 2, to: null }))]
          .flatMap((p) => [1, -1].flatMap((side) => spots(p, side).next().value ?? []))
        const spot = last.find(free) ?? last[0]
        if (spot && !repeats(spot)) add(spot)
      }
    }
  }
  pair(plates, near)
  return plates
}

/** Brings the plates together that name the same street from its two sides, the closest ones first. */
function pair(plates: Plate[], near: (p: Plate) => Plate[]): void {
  const pairs: [number, Plate, Plate][] = []
  for (const p of plates) for (const q of near(p)) {
    const d = Math.hypot(q.x - p.x, q.z - p.z)
    if (q.name === p.name && d < PAIR && Math.cos(q.yaw - p.yaw) < -0.3 && across(p, q.x, q.z) > 0) pairs.push([d, p, q])
  }
  for (const [, p, q] of pairs.sort((a, b) => a[0] - b[0])) if (!p.mate && !q.mate) { p.mate = q; q.mate = p }
}

/** How far a point is in front of a plate. The street is in front of it. */
const across = (p: Plate, x: number, z: number) => (x - p.x) * Math.sin(p.yaw) + (z - p.z) * Math.cos(p.yaw)

/**
 * Which plate of a pair to show to a car: the one on the other side of the street.
 * While the car is on the street itself it stays the one it was.
 */
export function opposite(p: Plate, q: Plate, x: number, z: number, now: Plate | null): Plate {
  const a = across(p, x, z), b = across(q, x, z)
  if (now && a > 0 && b > 0) return now
  return a > b ? p : q
}
