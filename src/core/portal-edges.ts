import { bankAt, HANGS_AT } from './banks.ts'
import type { Edge, Graph } from './graph.ts'

/** The edge runs this far outside the kerb */
const GAP = 0.4
/** Only the surroundings of a mouth are looked at, in metres */
const AROUND = 45
/** The portal is looked for from here to here, in metres into the tunnel */
const FROM = -8
const TO = 9
/** The road is cut free up to here. An edge further in would leave a slope on the road. */
const FREE = 4.5
/** A portal further in than that by more than this is left as it is */
const TOO_DEEP = 2.5
/** Another road this close to a wall, at the same level, means there is no wall. Two tubes side by side for example. */
const BESIDE = 1.5
const SAME_LEVEL = 2.5
/** A beam lower than this above the road is smeared by the height data. Then the ground behind it tells more, up to the same height. */
const BEAM = 5
/** That far behind the portal the ground is not smeared any more */
const BEHIND = 3
/** Portals side by side have one beam, if they are less than this apart in height */
const ONE_BEAM = 1.5
/** A portal may move this much further than a wall */
const FURTHER = 1.4
/** Distance of the height data from a straight line that still counts as straight */
const STRAIGHT = 1.2

/** At its far end a wall goes over to the kerb of the street above it within this distance */
const EASE_OUT = 18
/** With less than this it stays as it is */
const EASE_LEAST = 6
/** A street counts as above while it is this much higher */
const ABOVE = 0.6
/** Only a street this close behind the wall */
const BEHIND_WALL = 8
/** The way back runs this far inside of the street, where the bank is plain ground and has no visible edge */
const INSIDE = 2.5

/** Where the free space of an underpass ends at a spot. Negative in the free space, positive in the ground around it. */
interface Side {
  d: number
  /** Whether the closest end is the portal above the road, or the wall beside it */
  portal: boolean
}

interface Mouth {
  x: number
  z: number
  nx: number
  nz: number
  /** The portal is at `a + b * o` metres into the tunnel, `o` metres to the right */
  a: number
  b: number
  /** From the middle of the road to both walls, seen when driving in */
  left: number
  right: number
  level: number
  /** Height of the beam above the opening. It is level. */
  top: number
  tunnel: Edge
  roads: Edge[]
}

/**
 * The true shape of the ground around underpasses. The height data has no sharp
 * corners, but it is known where the road is: walls run along its kerb, and the
 * portal goes straight across.
 */
export class PortalEdges {
  private readonly mouths: Mouth[]
  private readonly g: Graph

  constructor(g: Graph) {
    this.g = g
    const found: Mouth[] = []
    g.byNode.forEach((ids, n) => {
      const all = ids.map((id) => g.edges[id]!), tunnels = all.filter((e) => e.tunnel), roads = all.filter((e) => !e.tunnel && !e.bridge)
      if (tunnels.length === 1 && roads.length) { const m = this.mouth(n, tunnels[0]!, roads); if (m) found.push(m) }
    })
    // Tubes side by side share one portal. When the data says two different things about it, neither can be trusted.
    this.mouths = found.filter((m) => found.every((o) => Math.hypot(o.x - m.x, o.z - m.z) > 20 || o.nx * m.nx + o.nz * m.nz < 0.8 || Math.abs(o.b - m.b) < 0.3))
    const tops = this.mouths.map((m) => Math.max(...this.mouths.filter((o) => Math.hypot(o.x - m.x, o.z - m.z) < 20 && o.nx * m.nx + o.nz * m.nz > 0.8 && Math.abs(o.top - m.top) < ONE_BEAM).map((o) => o.top)))
    this.mouths.forEach((m, i) => { m.top = tops[i]! })
  }

  /** Moves a spot of an edge onto the closest true one. Null where there is none within `most` metres. `nx`, `nz` point into the bank. */
  snap(x: number, z: number, nx: number, nz: number, most: number): { x: number; z: number; mouth: number; portal: boolean } | null {
    let best: { d: number; mouth: number; portal: boolean } | null = null
    this.mouths.forEach((m, mouth) => {
      if (Math.hypot(x - m.x, z - m.z) > AROUND) return
      const s = this.side(m, x, z, nx, nz)
      if (Math.abs(s.d) < (s.portal ? most * FURTHER : most) && (!best || Math.abs(s.d) < Math.abs(best.d))) best = { ...s, mouth }
    })
    if (!best) return null
    const { mouth, portal } = best as { mouth: number; portal: boolean }, m = this.mouths[mouth]!
    const [gx, gz] = this.slope(m, x, z, portal)
    // The far side of a hill is not the wall beside the road.
    if (gx * nx + gz * nz < 0.2) return null
    let [px, pz] = this.onto(m, x, z, portal)
    // Neither goes on past the corner, or the edge would turn back there.
    if ((portal ? this.wall(m, px, pz) : this.portal(m, px, pz)) > 0) [px, pz] = this.corner(mouth, px, pz)
    if (!portal && this.beside(m, px, pz)) return null
    if (Math.hypot(px - x, pz - z) > most * 1.5) return null
    // Along a wall it lets go bit by bit, or the edge would jump at its end.
    const t = portal ? 0 : Math.max(0, Math.abs((best as Side).d) / most - 0.6) / 0.4
    return { x: px + (x - px) * t, z: pz + (z - pz) * t, mouth, portal }
  }

  /** Height of the level beam above the opening */
  top(mouth: number): number {
    return this.mouths[mouth]!.top
  }

  /** Height of the road at the mouth */
  level(mouth: number): number {
    return this.mouths[mouth]!.level
  }

  /** Width of the opening */
  width(mouth: number): number {
    return this.mouths[mouth]!.left + this.mouths[mouth]!.right
  }

  /**
   * How the edge goes on at the far end of a wall, when a street runs above it:
   * out along the wall and over to the kerb of that street, then back inside of
   * the street. `dx`, `dz` point away from the mouth.
   */
  easeOut(mouth: number, x: number, z: number, dx: number, dz: number, known: (x: number, z: number) => boolean): { out: [number, number][]; back: [number, number][] } | null {
    const m = this.mouths[mouth]!, steps: { x: number; z: number; up: { k: number; nx: number; nz: number } }[] = []
    for (let i = 0; i < EASE_OUT; i++) {
      const [px, pz] = this.onto(m, x + dx, z + dz, false), l = Math.hypot(px - x, pz - z)
      if (l < 0.3 || l > 2) break
      dx = (px - x) / l; dz = (pz - z) / l
      x = px; z = pz
      const up = this.above(m, x, z)
      if (!up || up.k > BEHIND_WALL || up.k < -1 || !known(x, z) || !known(x + up.nx * (up.k + INSIDE), z + up.nz * (up.k + INSIDE))) break
      steps.push({ x, z, up })
    }
    const n = steps.length
    if (n < EASE_LEAST) return null
    const at = ({ x, z, up }: (typeof steps)[number], d: number): [number, number] => [x + up.nx * d, z + up.nz * d]
    return {
      out: steps.map((s, i) => { const t = (i + 1) / n; return at(s, Math.max(0, s.up.k) * t * t * (3 - 2 * t)) }),
      back: steps.map((s) => at(s, Math.max(0, s.up.k) + INSIDE)).reverse(),
    }
  }

  /** The kerb of the closest street above the road into a tunnel: metres to it, negative on the street, and the direction towards the street */
  above(mouth: Mouth | number, x: number, z: number): { k: number; nx: number; nz: number } | null {
    const { g } = this, m = typeof mouth === 'number' ? this.mouths[mouth]! : mouth
    let low: { d: number; h: number } | null = null
    for (const e of m.roads) {
      const p = g.project(e, x, z)
      if (p.along > 0.01 && p.along < e.len - 0.01 && (!low || p.d < low.d)) low = { d: p.d, h: g.heightOn(e, p.along, p.x, p.z) }
    }
    if (!low) return null
    let best: { k: number; nx: number; nz: number } | null = null
    for (const e of g.near(x, z, 20)) {
      if (e.tunnel || e.bridge || m.roads.includes(e)) continue
      const p = g.project(e, x, z), k = p.d - g.brink(e, p.along, p.side)
      if (p.along < 0.01 || p.along > e.len - 0.01 || p.d < 0.01 || (best && k >= best.k)) continue
      if (g.heightOn(e, p.along, p.x, p.z) > low.h + ABOVE) best = { k, nx: (p.x - x) / p.d, nz: (p.z - z) / p.d }
    }
    return best
  }

  /** Whether a spot is right on the wall beside the road */
  onWall(mouth: number, x: number, z: number): boolean {
    return Math.abs(this.wall(this.mouths[mouth]!, x, z)) < 0.15
  }

  /** Whether a spot is right on the portal */
  onPortal(mouth: number, x: number, z: number): boolean {
    return Math.abs(this.portal(this.mouths[mouth]!, x, z)) < 0.6
  }

  private beside(m: Mouth, x: number, z: number): boolean {
    const { g } = this
    return g.near(x, z, 15).some((e) => {
      if (e === m.tunnel || m.roads.includes(e)) return false
      const p = g.project(e, x, z)
      // The next piece of the same road is no neighbour.
      if (p.along < 0.01 || p.along > e.len - 0.01) return false
      return p.d < g.brink(e, p.along, p.side) + BESIDE && Math.abs(g.heightOn(e, p.along, p.x, p.z) - m.level) < SAME_LEVEL
    })
  }

  /** Where the portal meets the wall, close to a spot. */
  corner(mouth: number, x: number, z: number): [number, number] {
    let p: [number, number] = [x, z]
    for (let i = 0; i < 12; i++) p = this.onto(this.mouths[mouth]!, ...p, i % 2 === 0)
    return p
  }

  private mouth(n: number, tunnel: Edge, roads: Edge[]): Mouth | null {
    const { g } = this, k = tunnel.a === n ? 1 : -1, at = k > 0 ? 0 : tunnel.len, p = g.pointAt(tunnel, at), nx = p.tx * k, nz = p.tz * k
    // Only above the lanes. Further out the height data is often smeared by a slope beside the road.
    const lanes = (side: number) => g.brink(tunnel, at, side) - g.flare(tunnel, n, side)
    const left = lanes(-k), right = lanes(k), spots: [number, number][] = []
    for (let o = -left * 0.85; o <= right * 0.85; o += 0.5) for (let s = FROM; s < TO; s += 0.25) {
      const b = bankAt(g.terrain, p.x + nx * s - nz * o, p.z + nz * s + nx * o)
      // High up already where the search starts says nothing about the portal.
      if (b && b.rise >= HANGS_AT) { if (s > FROM) spots.push([o, s]); break }
    }
    if (spots.length < ((left + right) * 0.85) / 0.5 * 0.6) return null
    // The line through most of the points, whatever single ones say
    const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]!
    const fit = (b: number) => { const a = mid(spots.map(([o, s]) => s - b * o)); return { a, b, off: mid(spots.map(([o, s]) => Math.abs(s - a - b * o))) } }
    // Nearly all go straight across. The data has to be clear about one that does not.
    let line = fit(0)
    if (line.off > STRAIGHT) line = fit(mid(spots.flatMap(([o, s], i) => spots.slice(i + 1).map(([u, v]) => (v - s) / (u - o)))))
    const { a, b } = line
    if (Math.abs(b) > 1 || line.off > STRAIGHT) return null
    const deepest = a + Math.max(-left * b, right * b)
    if (deepest > FREE + TOO_DEEP) return null
    // The map can have the tunnel narrower than the road in front of it, but the opening is as wide as that road.
    const wide = (side: number) => Math.max(g.brink(tunnel, at, side * k), ...roads.map((e) => (e.a === n ? g.brink(e, 0, -side) : g.brink(e, e.len, side))))
    // A road that starts here runs the other way, so its sides are swapped.
    const at0 = a - Math.max(0, deepest - FREE), level = g.heightOn(tunnel, at, p.x, p.z)
    const height = (back: number) => {
      const found: number[] = []
      for (let o = -left * 0.9; o <= right * 0.9; o += 0.5) {
        const s = at0 + b * o + back, v = bankAt(g.terrain, p.x + nx * s - nz * o, p.z + nz * s + nx * o)
        if (v) found.push(v.top)
      }
      return found.length ? mid(found) : level
    }
    const top = Math.max(height(0.3), Math.min(height(BEHIND), level + BEAM))
    if (top < level + HANGS_AT) return null
    return { x: p.x, z: p.z, nx, nz, a: at0, b, left: wide(-1), right: wide(1), level, top, tunnel, roads }
  }

  private wall(m: Mouth, x: number, z: number): number {
    const { g } = this, dx = x - m.x, dz = z - m.z, o = dz * m.nx - dx * m.nz
    // Only up to the portal. Further in there is ground above, and no edge.
    if (this.portal(m, x, z) > 6) return Infinity
    if (dx * m.nx + dz * m.nz > 0) return Math.max(-o - m.left, o - m.right) - GAP
    return Math.min(...m.roads.map((e) => { const p = g.project(e, x, z); return p.d - g.brink(e, p.along, p.side) - GAP }))
  }

  private portal({ x: mx, z: mz, nx, nz, a, b }: Mouth, x: number, z: number): number {
    const dx = x - mx, dz = z - mz
    return (dx * nx + dz * nz - a - b * (dz * nx - dx * nz)) / Math.hypot(1, b)
  }

  private side(m: Mouth, x: number, z: number, nx: number, nz: number): Side {
    const u = this.portal(m, x, z), f = this.wall(m, x, z)
    // An edge across the road is the portal, even if a wall is closer. In the middle of the road it is one even at an angle.
    if (f < 1 && nx * m.nx + nz * m.nz > (f < -1 ? 0.45 : 0.75)) return { d: u, portal: true }
    return { d: u > 0 && f > 0 ? Math.hypot(u, f) : Math.max(u, f), portal: u > f }
  }

  private slope(m: Mouth, x: number, z: number, portal: boolean): [number, number] {
    const f = (a: number, b: number) => (portal ? this.portal(m, a, b) : this.wall(m, a, b)), h = 0.1
    const gx = f(x + h, z) - f(x - h, z), gz = f(x, z + h) - f(x, z - h), l = Math.hypot(gx, gz) || 1
    return [gx / l, gz / l]
  }

  private onto(m: Mouth, x: number, z: number, portal: boolean): [number, number] {
    for (let i = 0; i < 3; i++) {
      const d = portal ? this.portal(m, x, z) : this.wall(m, x, z), [gx, gz] = this.slope(m, x, z, portal)
      x -= gx * d; z -= gz * d
    }
    return [x, z]
  }
}
