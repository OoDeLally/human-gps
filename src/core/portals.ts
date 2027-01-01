import type { Edge, Graph } from './graph.ts'
import { CAR_HALF } from './outline.ts'

/** A tunnel mouth. The direction points out of the tunnel. */
export interface Portal {
  x: number
  z: number
  nx: number
  nz: number
}

/** A portal with the size of its road. */
export interface Mouth extends Portal {
  /** Metres from the middle to the walls, seen when driving out */
  left: number
  right: number
  /** The same this far outside, `HALFWAY` and `OUTSIDE` metres in front of the mouth. The road can curve away there. */
  halfway: [left: number, right: number]
  outside: [left: number, right: number]
  /** Height of the road */
  y: number
}

export const HALFWAY = 6
export const OUTSIDE = 12

export interface Tunnel {
  portals: Mouth[]
  /** Every connected tunnel piece */
  edges: Edge[]
}

/**
 * Where the kerbs of the roads in front of a mouth are, `far` metres out. Seen
 * when driving out, from the line straight ahead. `e` is the tunnel, `n` its end.
 */
export function reachOutside(g: Graph, e: Edge, n: number, far: number): [left: number, right: number] {
  const at = n === e.a ? 0 : e.len, s = n === e.a ? -1 : 1, m = g.pointAt(e, at), nx = m.tx * s, nz = m.tz * s
  let left = -Infinity, right = -Infinity
  const walk = (from: number, seen: Edge[]) => {
    for (const id of g.byNode[from]!) {
      const o = g.edges[id]!, way = o.a === from ? 1 : -1
      if (o.tunnel || seen.includes(o)) continue
      let d = 0, out = -Infinity
      for (; d <= o.len; d += 0.5) {
        const p = g.pointAt(o, way > 0 ? d : o.len - d)
        out = (p.x - m.x) * nx + (p.z - m.z) * nz
        if (out < far) continue
        const side = (p.z - m.z) * nx - (p.x - m.x) * nz, along = way > 0 ? d : o.len - d
        left = Math.max(left, g.room(o, along, -way) + CAR_HALF - side)
        right = Math.max(right, g.room(o, along, way) + CAR_HALF + side)
        break
      }
      if (d > o.len && seen.length < 4) walk(way > 0 ? o.b : o.a, [...seen, o])
    }
  }
  walk(n, [e])
  return left + right > 0 ? [left, right] : [g.room(e, at, -s) + CAR_HALF, g.room(e, at, s) + CAR_HALF]
}

/** The whole tunnel this piece belongs to, with all its mouths. Tubes for both directions count as one, because the car can change between them. */
export function tunnelOf(g: Graph, from: Edge): Tunnel {
  const seen = new Set([from.id]), queue = [from], out: Mouth[] = []
  for (let i = 0; i < queue.length; i++) {
    const e = queue[i]!
    for (const n of [e.a, e.b]) {
      const others = g.byNode[n]!.filter((id) => id !== e.id).map((id) => g.edges[id]!)
      if (others.some((o) => !o.tunnel)) {
        const at = n === e.a ? 0 : e.len, p = g.pointAt(e, at), s = n === e.a ? -1 : 1
        out.push({ x: p.x, z: p.z, nx: p.tx * s, nz: p.tz * s, left: g.room(e, at, -s) + CAR_HALF, right: g.room(e, at, s) + CAR_HALF, halfway: reachOutside(g, e, n, HALFWAY), outside: reachOutside(g, e, n, OUTSIDE), y: g.heightOn(e, at, p.x, p.z) })
      }
      for (const o of others) if (o.tunnel && !seen.has(o.id)) { seen.add(o.id); queue.push(o) }
    }
    for (const id of e.twins) if (g.edges[id]!.tunnel && !seen.has(id)) { seen.add(id); queue.push(g.edges[id]!) }
  }
  return { portals: out, edges: queue }
}

/** A spot beside a mouth is deeper in than the distance says. Otherwise the mouth of the other tube, which can be further in, counts as the exit. */
const BESIDE = 3

/** Metres from a mouth for a spot in the tunnel, and 0 in front of it. It never jumps, whichever road the spot is on. */
export function depthIn(m: Mouth, x: number, z: number): number {
  const dx = x - m.x, dz = z - m.z, side = dz * m.nx - dx * m.nz
  return Math.hypot(Math.max(0, -(dx * m.nx + dz * m.nz)), BESIDE * Math.max(0, side - m.right, -side - m.left))
}

/** The view changes to the one inside the tunnel between these depths */
const FADE_FROM = 1
const FADE_TO = 28
/** Shortest fade, for hills so steep that the camera would be inside of them */
const FADE_LEAST = 6

/**
 * How deep the car is at each mouth when the view from inside has taken over.
 * Short tunnels are quicker. `clear` tells whether the hill leaves the car in
 * sight from outside, at a mouth and a depth.
 */
export function fadeEnds(g: Graph, { portals, edges }: Tunnel, clear: (m: Mouth, depth: number) => boolean): number[] {
  let deepest = 0
  for (const e of edges) for (let i = 0; i <= 40; i++) {
    const p = g.pointAt(e, (i / 40) * e.len)
    deepest = Math.max(deepest, Math.min(...portals.map((m) => depthIn(m, p.x, p.z))))
  }
  const most = Math.min(FADE_TO, deepest * 0.85)
  return portals.map((m) => {
    let to = Math.min(most, FADE_LEAST)
    while (to + 1 <= most && clear(m, to + 1)) to++
    return to
  })
}

/** 0 where the car is seen from outside, 1 where it is seen in the tunnel, and in between near a mouth. */
export function insideness(portals: Mouth[], ends: number[], x: number, z: number): number {
  return Math.min(1, ...portals.map((m, i) => {
    const to = ends[i]!, from = Math.min(FADE_FROM, to * 0.25)
    return Math.max(0, (depthIn(m, x, z) - from) / Math.max(0.1, to - from))
  }))
}

/** 0 inside the hill, 1 out in the open. The open area widens away from the mouth. */
export function openness(portals: Portal[], x: number, z: number): number {
  let best = 0
  for (const p of portals) {
    const dx = x - p.x, dz = z - p.z
    const out = dx * p.nx + dz * p.nz, side = Math.abs(dx * p.nz - dz * p.nx)
    if (out > 0 && side < 45 + out * 1.5) best = Math.max(best, Math.min(1, out / 10))
  }
  return best
}
