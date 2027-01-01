import * as THREE from 'three'
import { bankAt, HANGS_AT, type Banks } from '../core/banks.ts'
import type { Edge, Graph } from '../core/graph.ts'
import { CAR_HALF } from '../core/outline.ts'
import { HALFWAY, OUTSIDE, reachOutside } from '../core/portals.ts'
import { LIP } from './tiles.ts'
import type { RoadColors } from './road-colors.ts'
import { MERGE, RAIL, Shape, type Rgb, type Structures } from './structures.ts'

const RADIUS = 320
/** How far the road is drawn into the tunnel */
const DEPTH = 36
/** Height of the opening in metres, if the ground above leaves room for it */
const OPENING = 4.6
/** Smallest step in the ground that gets an entrance. Below that there is no wall to replace. */
const MIN_WALL = 2.5
/** Height of the beam above the opening. On a cliff the photo goes on above it. */
const BEAM = 1.3
/** This far behind the mouth the ground has reached the height of the beam */
const TOP_AT = 10
/** The frame is this much wider than the opening on each side */
const FRAME = 1.4
/** Where a bank hangs over the road, the wall behind it can be this far in */
const CUT = 24
/** Highest tunnel wall below a bank */
const TALL = 7
const CONCRETE: Rgb = [0.5, 0.49, 0.46]
const COPING: Rgb = [0.62, 0.61, 0.57]
const WALL: Rgb = [0.09, 0.09, 0.1]

/** Where the ground photo makes way for an entrance. */
export interface Cut {
  x: number
  z: number
  /** Direction into the tunnel */
  nx: number
  nz: number
  /** Reach to both sides, seen when driving in */
  left: number
  right: number
  /** The same in front of the mouth, `HALFWAY` and `OUTSIDE` metres out */
  halfway: [left: number, right: number]
  outside: [left: number, right: number]
  /**
   * Ground below this height goes, already exaggerated. Null where a bank hangs over
   * the road: then the ground below that bank goes, however high it is.
   */
  below: number | null
  /** Height of the road, already exaggerated */
  level: number
  /** Colour of the road at the mouth */
  color: Rgb
  length: number
}

interface Site {
  e: Edge
  fromA: boolean
  x: number
  z: number
}

interface Entrance {
  cut: Cut
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>
  /** Which road colours it was built with */
  stamp: number
}

/** Tunnel entrances seen from outside: a concrete frame, and the lanes running into the dark. */
export class Entrances {
  readonly group = new THREE.Group()
  private readonly sites: Site[] = []
  private readonly live = new Map<Site, Entrance | null>()
  private readonly g: Graph
  private readonly lift: number
  private readonly material = new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: true,
    // The road lies on the ground here and there, and has to win.
    polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -400,
  })

  private readonly colors: RoadColors
  private readonly structures: Structures
  /** The banks as they are drawn */
  private readonly banks: Banks

  constructor(g: Graph, exaggeration: number, colors: RoadColors, structures: Structures, banks: Banks) {
    this.banks = banks
    this.g = g
    this.colors = colors
    this.structures = structures
    this.lift = exaggeration
    for (const e of g.edges) if (e.tunnel) for (const n of [e.a, e.b])
      if (g.byNode[n]!.some((id) => !g.edges[id]!.tunnel)) this.sites.push({ e, fromA: n === e.a, x: g.nodeX[n]!, z: g.nodeZ[n]! })
  }

  /** Returns the cuts for the ground, closest first. */
  update(x: number, z: number): Cut[] {
    const far = (s: { x: number; z: number }) => Math.hypot(s.x - x, s.z - z)
    for (const s of this.sites) {
      const near = far(s) < RADIUS, now = this.live.get(s)
      if (near && now && now.stamp !== this.colors.stamp(s.e)) {
        this.group.remove(now.mesh)
        now.mesh.geometry.dispose()
        this.live.delete(s)
      }
      if (near && !this.live.has(s)) {
        const made = this.build(s)
        this.live.set(s, made)
        if (made) this.group.add(made.mesh)
      } else if (!near && this.live.has(s)) {
        const old = this.live.get(s)
        if (old) { this.group.remove(old.mesh); old.mesh.geometry.dispose() }
        this.live.delete(s)
      }
    }
    return [...this.live.values()].flatMap((v) => (v ? [v.cut] : [])).sort((a, b) => far(a) - far(b))
  }

  private build({ e, fromA, x, z }: Site): Entrance | null {
    const { g, lift } = this
    // Everything below is seen when driving in: s metres deep, o metres to the right.
    const k = fromA ? 1 : -1
    const along = (s: number) => (fromA ? s : e.len - s)
    const start = g.pointAt(e, along(0)), nx = start.tx * k, nz = start.tz * k
    const floor = (s: number) => { const p = g.pointAt(e, along(s)); return g.heightOn(e, along(s), p.x, p.z) }
    const ground = (s: number, o: number) => g.terrain.at(x + nx * s - nz * o, z + nz * s + nx * o)
    const reach = (s: number, side: number) => g.room(e, along(s), side * k) + CAR_HALF
    const left = reach(0, -1), right = reach(0, 1), level = floor(0)

    // The middle of five spots, because one side is often a slope down to a river or a side street.
    const across = (s: number) => [-0.9, -0.45, 0, 0.45, 0.9].map((t) => ground(s, t * (t < 0 ? left : right))).sort((a, b) => a - b)
    // The real bank is drawn above the road where it is known, and needs no frame.
    const bank = (s: number, o: number) => bankAt(g.terrain, x + nx * s - nz * o, z + nz * s + nx * o)
    let edge = 0
    const beside = (s: number, ts: number[]) => ts.map((t) => bank(s, t * (t < 0 ? left : right)))
    // Along a river the ground is high above the water, but not above the road.
    const hangs = (s: number) => beside(s, [-0.6, -0.3, 0, 0.3, 0.6]).every((b) => b && b.rise > HANGS_AT && b.top > level + HANGS_AT)
    while (edge < CUT && !hangs(edge)) edge++
    const banked = edge < TOP_AT + 4
    const wall = banked ? TALL : across(TOP_AT)[2]! - level
    if (wall < MIN_WALL) return null
    const open = Math.min(OPENING, wall - 0.8), top = level + Math.min(wall, open + BEAM)
    // The frame stands where the ground really goes up, but never in the way of the car's nose.
    let face = 3.5, back = 3.5
    while (face < TOP_AT - 1 && across(face)[2]! < level + (top - level) * 0.6) face += 0.5
    while (back < TOP_AT && (back < face + 1 || across(back)[1]! < top - 0.1)) back += 0.5
    if (banked) {
      back = edge + 1
      while (back < CUT && beside(back, [-1, -0.5, 0, 0.5, 1]).some((b) => b && b.gap > 0.3)) back++
      back = Math.min(CUT, back + 1)
    }

    const shape = new Shape()
    // A short tunnel is open on the far side, so both entrances meet halfway.
    const through = g.byNode[fromA ? e.b : e.a]!.some((id) => !g.edges[id]!.tunnel)
    const deep = Math.min(DEPTH, through ? e.len / 2 : e.len), steps = Math.ceil(deep / 3)
    const dim = (c: Rgb, s: number): Rgb => { const f = Math.max(0, 1 - s / DEPTH) ** 1.3; return [c[0] * f, c[1] * f, c[2] * f] }
    const lead = this.colors.lead(fromA ? e.a : e.b).length
    const solid = (s: number) => Math.min(1, (s + lead) / Math.min(MERGE, deep / 2 + lead))
    const inside = (s: number, o: number, h: number, c: Rgb, exact = false) => {
      const p = g.pointAt(e, along(s))
      return shape.point(p.x - p.tz * k * o, floor(s) * lift + h, p.z + p.tx * k * o, exact ? c : dim(c, s), c === WALL ? 1 : solid(s))
    }
    // The other direction may lie on this side. Then there is no wall, the floors just meet.
    const shared = (s: number, side: number) => {
      const m = g.middle(e, along(s))
      if (m && Math.sign(m.offset) === side * k) return true
      // It can also start a little earlier or later than this one.
      const p = g.pointAt(e, along(s)), o = (reach(s, side) + 0.2) * side * k
      return this.structures.opensAt(e, p.x - p.tz * o, p.z + p.tx * o, floor(s))
    }
    /** Free height at the side of the lanes. In front of a bank there is no wall at all. */
    const height = (s: number, o: number) => {
      if (!banked) return open
      const p = g.pointAt(e, along(s)), px = p.x - p.tz * k * o, pz = p.z + p.tx * k * o
      // The edge of the bank can run right along this wall, a little further out. Then it goes up to that edge.
      const out = Math.sign(o) * k, near = [0, 0.5, 1].map((d) => this.banks.at(px - p.tz * out * d, pz + p.tx * out * d))
      const b = near.find((v) => v && v.rise >= HANGS_AT) ?? near[0]
      // Deep inside, the hill is closed again and no bank hangs there either. But that needs a wall.
      const buried = g.terrain.at(px, pz) > floor(s) + MIN_WALL
      if (!buried && (b ? b.rise < HANGS_AT : s < edge)) return 0.5
      // Never through the ground above, not even on a steep slope
      const above = Math.min(...[[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([a, c]) => {
        const v = this.banks.at(px + a!, pz + c!)
        return v ? (v.rise < HANGS_AT ? [b?.top ?? v.top] : [v.top]) : [g.terrain.bank(px + a!, pz + c!) ?? g.terrain.at(px + a!, pz + c!)]
      }))
      // The concrete edge hangs down right beside the wall, and must not be covered by it.
      // This mesh is drawn in front of things up to a metre closer, so that counts too.
      const under = near[0] && near[0].rise < HANGS_AT + 1 ? LIP / lift - 0.15 : 0.1
      return Math.max(0.5, Math.min(TALL, above - floor(s) - under))
    }
    // Ground behind and below everything, or the sky shows where the slope was removed.
    // It comes first, because the road on top is see-through at the start.
    const wide = banked ? 8 : 0
    for (let s = 0; s < (banked ? CUT + 8 : back + 2); s++) for (let o = -left - wide; o < right + wide; o++) {
      const corner = (a: number, b: number) => [x + nx * a - nz * b, z + nz * a + nx * b] as const
      const c = [corner(s, o), corner(s, o + 1), corner(s + 1, o), corner(s + 1, o + 1)]
      // Only where the ground buries it
      if (!c.every((p) => (g.terrain.bank(...p) ?? g.terrain.at(...p)) > level - 0.15)) continue
      // Below every tunnel road here, because the one next to ours can be lower
      const [cx, cz] = c[0]!
      const roads = g.near(cx, cz, 8).flatMap((o) => {
        const v = g.project(o, cx, cz)
        return o.tunnel && v.d < o.half + CAR_HALF + 1 ? [g.heightOn(o, v.along, v.x, v.z)] : []
      })
      const low = Math.min(level, ...roads), color = roads.length ? this.colors.at(e, along(0)) : WALL
      const [p, q, r, t] = c.map((v) => shape.point(v[0], low * lift - 1.2, v[1], color))
      shape.quad(p!, q!, r!, t!)
    }

    let last: number[] | null = null
    // Close together at the mouth, because the walls go up in one step below the edge of the bank.
    const rows = Array.from({ length: steps + 1 }, (_, i) => (i / steps) * deep)
    if (banked) for (let s = 0.2; s < Math.min(deep, CUT / 2); s += 0.2) rows.push(s)
    for (const s of rows.sort((a, b) => a - b)) {
      const l = -reach(s, -1), r = reach(s, 1)
      const color = this.colors.at(e, along(s))
      const now = [inside(s, l, 0.05, color, true), inside(s, r, 0.05, color, true)]
      for (const [o, side] of [[l, -1], [r, 1]] as const)
        now.push(inside(s, o, 0.05, RAIL), inside(s, o, 0.75, WALL), inside(s, o, 0.75, WALL), inside(s, o, height(s, o) * lift, WALL), shared(s, side) ? 1 : 0)
      if (last) {
        shape.quad(last[0]!, last[1]!, now[0]!, now[1]!)
        for (const b of [2, 7]) if (!now[b + 4] && !last[b + 4]) {
          shape.quad(last[b]!, last[b + 1]!, now[b]!, now[b + 1]!)
          shape.quad(last[b + 2]!, last[b + 3]!, now[b + 2]!, now[b + 3]!)
        }
      }
      last = now
    }
    // The opening can be wider than the lanes. Beside them the portal is closed.
    if (banked) for (const side of [-1, 1]) {
      let last: [number, number] | null = null
      for (let w = 0; w <= 6; w += 0.5) {
        const o = side * (reach(0, side) + w)
        let s = 0
        while (s < CUT / 2 && (this.banks.at(x + nx * s - nz * o, z + nz * s + nx * o)?.rise ?? 0) < HANGS_AT) s += 0.1
        if (s >= CUT / 2 || s < 0.1 || shared(s, side)) break
        const px = x + nx * (s + 0.1) - nz * o, pz = z + nz * (s + 0.1) + nx * o, top = this.banks.at(px, pz)!.top * lift - 0.1
        const now: [number, number] = [shape.point(px, level * lift - 0.3, pz, CONCRETE), shape.point(px, top, pz, CONCRETE)]
        if (last) shape.quad(last[0], last[1], now[0], now[1])
        last = now
      }
    }
    // The end is black, so nothing behind it shows through.
    if (last && (deep === DEPTH || !through)) {
      const l = -reach(deep, -1), r = reach(deep, 1), black = (o: number, h: number) => {
        const p = g.pointAt(e, along(deep))
        return shape.point(p.x - p.tz * k * o, floor(deep) * lift + h, p.z + p.tx * k * o, [0, 0, 0])
      }
      shape.quad(black(l, 0), black(l, Math.min(open, height(deep, l)) * lift), black(r, 0), black(r, Math.min(open, height(deep, r)) * lift))
    }

    // The same lines as inside the tunnel, or they would jump when the car goes in.
    const range = fromA ? [0, deep] as const : [e.len - deep, e.len] as const
    this.structures.addLaneLines(e, shape, ...range, (a) => solid(fromA ? a : e.len - a))
    this.structures.addApron(e, fromA, shape, MERGE)

    // The frame: posts beside the opening, a beam above it, and a ledge back to the ground on top.
    const l = -reach(face, -1), r = reach(face, 1)
    const outside = (s: number, o: number, y: number, c: Rgb) => shape.point(x + nx * s - nz * o, y, z + nz * s + nx * o, c)
    const panel = (o0: number, o1: number, foot: number | null) => {
      // A little higher than the ground behind it, like a real parapet.
      const y = top * lift + 0.5
      const base = foot ?? level * lift - 0.3
      shape.quad(outside(face, o0, base, CONCRETE), outside(face, o1, base, CONCRETE), outside(face, o0, y, CONCRETE), outside(face, o1, y, CONCRETE))
      shape.quad(outside(face, o0, y, COPING), outside(face, o1, y, COPING), outside(back, o0, y, COPING), outside(back, o1, y, COPING))
    }
    const beam = (level + open) * lift
    if (!banked) {
      panel(l, r, beam)
      if (!shared(face, -1)) panel(l - FRAME, l, null)
      if (!shared(face, 1)) panel(r, r + FRAME, null)
    }

    const mesh = new THREE.Mesh(shape.build(), this.material)
    mesh.renderOrder = 1
    // Seen when driving in, so the sides are swapped.
    const beyond = (far: number): [number, number] => { const [l, r] = reachOutside(g, e, fromA ? e.a : e.b, far); return [r, l] }
    return { cut: { x, z, nx, nz, left: left - 0.1, right: right - 0.1, halfway: beyond(HALFWAY), outside: beyond(OUTSIDE), below: banked ? null : top * lift + 0.45, length: back, level: level * lift, color: this.colors.at(e, along(0)) }, mesh, stamp: this.colors.stamp(e) }
  }
}
