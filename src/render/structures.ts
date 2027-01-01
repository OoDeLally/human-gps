import * as THREE from 'three'
import { laneEdge, laneLines, type Edge, type Graph } from '../core/graph.ts'
import { CAR_HALF, LEVEL } from '../core/outline.ts'
import type { RoadColors } from './road-colors.ts'
import { belowMaterial, groundBelow } from './below.ts'
import { halo, hole } from './halo.ts'
import { REACH, type Border } from '../core/border.ts'
import { TUNNEL_MARK, type Photo } from './tiles.ts'

const RADIUS = 420
/** Tunnel roads start see-through and get solid over this many metres, so they merge with the photo */
export const MERGE = 8
/** Shorter seen from inside a tunnel, so the road is solid at the mouth. The flat ground below ends soon after it. */
const MERGE_INSIDE = 4
/** Thickness of a bridge deck in metres */
const SLAB = 1.2
/** A bridge up to this high above dry ground stands on a wall, in metres. The photo on the ground shows the bridge again, and the wall hides that. */
const LOW = 6.5
/** Corners of two bridge pieces that meet are joined when they are closer than this */
const BEND = 2
/** The two halves of a bridge overlap this much, so no line shows between them */
const OVERLAP = 0.1
/** The wall has the colours that the photo shows this far outside of the lanes, where the parapet is */
const PARAPET = 0.4
/** An edge is open where another road reaches this far past it. Less is only a difference between two measurements. */
const OPEN = 0.6
/** How far the filling below the tunnel road reaches in from the edge */
const FILL = 6

export type Rgb = [number, number, number]
export const TUBE: Rgb = [0.055, 0.056, 0.062]
export const RAIL: Rgb = [0.75, 0.74, 0.7]
export const PAINT: Rgb = [0.92, 0.92, 0.9]

/** Collects triangles, then turns them into one geometry. */
export class Shape {
  private readonly pos: number[] = []
  private readonly col: number[] = []
  private readonly index: number[] = []

  point(x: number, y: number, z: number, c: Rgb, alpha = 1): number {
    this.pos.push(x, y, z)
    this.col.push(...c, alpha)
    return this.pos.length / 3 - 1
  }

  /** a-b and c-d are opposite sides. */
  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, b, d, c)
  }

  triangle(a: number, b: number, c: number): void {
    this.index.push(a, b, c)
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 4))
    g.setIndex(this.index)
    g.computeVertexNormals()
    g.computeBoundingBox()
    return g
  }
}

/** A surface painted with the photos below it */
export interface Deck {
  group: THREE.Group
  deck: THREE.BufferGeometry
  photos: Map<THREE.Texture, THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>>
}

/** Where a deck ends beside its line: the distance and direction from the line */
interface Corner { far: number; out: [number, number] }

interface Structure extends Deck {
  solid: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>
  /** Opacity of the part right in front of the car. The rest is always solid. */
  least: { value: number }
  /** Which road colours it was built with */
  stamp: number
}

/** A deck can hide the car a bit before the car is below it */
const NEAR_DECK = 3

/** Whether a bridge can hide a car that is on another road. */
export function isUnder(g: Graph, bridge: Edge, on: Edge, x: number, z: number, carY: number): boolean {
  const p = g.project(bridge, x, z), over = g.heightOn(bridge, p.along, p.x, p.z) - carY
  if (over > 2.5) return true
  // Flat maps can give a bridge and the road below it the same height. If the
  // car is below it and the two are not connected, it is that road. The two
  // directions of a street count as one, or half a bridge would vanish at its end.
  if (over <= -1 || on.bridge || p.along < 1 || p.along > bridge.len - 1) return false
  if (p.d > g.brink(bridge, p.along, p.side) + NEAR_DECK) return false
  const nodes = (e: Edge) => [e, ...e.twins.map((id) => g.edges[id]!)].flatMap((o) => [o.a, o.b])
  const own = nodes(on)
  return !nodes(bridge).some((n) => own.includes(n))
}

/** Bridge decks, covered with the aerial photo beneath them, and tunnel tubes. */
export class Structures {
  readonly group = new THREE.Group()
  private readonly live = new Map<Edge, Structure>()
  private readonly g: Graph
  private readonly lift: number
  private readonly filling = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: true, polygonOffset: true, polygonOffsetUnits: -200,
    stencilWrite: true, stencilRef: TUNNEL_MARK, stencilZPass: THREE.ReplaceStencilOp,
  }))
  private filled = ''
  private readonly colors: RoadColors

  /** Ground below bridges, once it is ready. It does not change when a bridge is built again. */
  private readonly below = new Map<Edge, THREE.Mesh | null>()
  /** Kept when a bridge is built again, or it would hide the car for a moment */
  private readonly leasts = new Map<Edge, { value: number }>()
  private readonly car: { value: THREE.Vector3 }
  /** Results of `widest`, two per edge */
  private readonly widths = new Map<number, number>()

  constructor(g: Graph, exaggeration: number, colors: RoadColors, car: { value: THREE.Vector3 }) {
    this.g = g
    this.car = car
    this.colors = colors
    this.lift = exaggeration
    this.filling.frustumCulled = false
    this.filling.renderOrder = 1.2
    this.group.add(this.filling)
  }

  /** Tunnels are only seen from inside. From there, bridges are only seen where `open` says so. */
  view(inside: boolean, open: ((s: { x: number; z: number }) => boolean) | null): void {
    this.filling.visible = inside
    for (const [e, s] of this.live) {
      s.group.visible = e.tunnel ? inside : !open || open(this.g.pointAt(e, e.len / 2))
      const below = this.below.get(e)
      if (below) below.visible = s.group.visible
    }
  }

  update(x: number, z: number, carY: number, on: Edge, photos: Photo[], tunnels: boolean): void {
    const show = new Set(this.g.near(x, z, RADIUS).filter((e) => e.bridge || (e.tunnel && tunnels)))
    for (const [e, s] of this.live) if (!show.has(e) || s.stamp !== this.colors.stamp(e)) {
      this.group.remove(s.group)
      for (const m of s.photos.values()) m.material.dispose()
      s.deck.dispose()
      s.solid.geometry.dispose()
      s.solid.material.dispose()
      this.live.delete(e)
    }
    for (const [e, m] of this.below) if (m && !show.has(e)) {
      this.group.remove(m)
      m.geometry.dispose()
      this.below.delete(e)
    }
    for (const e of show) {
      let s = this.live.get(e)
      if (!s) {
        s = this.build(e)
        this.live.set(e, s)
        this.group.add(s.group)
      }
      if (!e.bridge) continue
      paint(s, photos, this.car, s.least)
      this.cover(e)

      // See through a deck above the car, but only where it hides the car.
      s.least.value += ((isUnder(this.g, e, on, x, z, carY) ? 0.16 : 1) - s.least.value) * 0.15
    }
  }

  /** Hides the copy of a bridge that the photo shows on the ground. */
  private cover(e: Edge): void {
    if (this.below.has(e)) return
    this.below.set(e, null)
    void groundBelow(this.g, e, this.lift, this.colors).then((shape) => {
      // The car can be far away by now.
      if (!shape || !this.live.has(e) || this.below.get(e)) { shape?.dispose(); if (!this.live.has(e)) this.below.delete(e); return }
      const mesh = new THREE.Mesh(shape, belowMaterial)
      mesh.renderOrder = 0.5
      this.below.set(e, mesh)
      this.group.add(mesh)
    })
  }

  /**
   * Fills the tunnel road up to its smooth edge. The pieces of road end at their
   * own plain edges, which leaves gaps where that edge was smoothed.
   */
  fill(border: Border): void {
    const near = new Set(border.lines.flatMap((l) => l.points.filter((_, i) => i % 8 === 0)).flatMap(([x, , z]) => this.g.near(x, z, 5).filter((e) => e.tunnel)))
    const key = `${border.version} ${[...near].map((e) => `${e.id}:${this.colors.stamp(e)}`).join()}`
    if (key === this.filled) return
    this.filled = key
    const shape = new Shape()
    for (const { points, outward, closed } of border.lines) {
      let last: number[] | null = null
      for (let i = 0; i < points.length + (closed ? 1 : 0); i++) {
        const [x, y, z] = points[i % points.length]!, [ox, oz] = outward[i % points.length]!
        let e: Edge | null = null, along = 0, gap = 2.5
        for (const o of near) {
          const p = this.g.project(o, x, z), d = p.d - this.g.kerb(o, p, x, z)
          if (d < gap && Math.abs(this.g.heightOn(o, p.along, p.x, p.z) - y) < 3) { gap = d; e = o; along = p.along }
        }
        if (!e) { last = null; continue }
        // Just below the road itself, which covers most of it
        const h = y * this.lift + 0.03, color = this.colors.at(e, along), alpha = this.merge(e, along)
        const now = [shape.point(x, h, z, color, alpha), shape.point(x - ox * FILL, h, z - oz * FILL, color, alpha)]
        if (last) shape.quad(last[0]!, last[1]!, now[0]!, now[1]!)
        last = now
      }
    }
    this.filling.geometry.dispose()
    this.filling.geometry = shape.build()
  }

  private build(e: Edge): Structure {
    const stamp = this.colors.stamp(e)
    const deck = new Shape(), solid = new Shape()
    const surface = e.tunnel ? solid : deck
    const joined = (n: number) => this.g.byNode[n]!.length >= 3
    const steps = Math.max(2, Math.ceil(e.len / (e.bridge ? 2 : 4)))
    let last: number[] | null = null
    for (let i = 0; i <= steps; i++) {
      const s = (i / steps) * e.len
      const p = this.g.pointAt(e, s)
      // At a bend the next piece starts at the same two corners, so no gap opens between them.
      const ends = i === 0 ? this.corners(e, e.a) : i === steps ? this.corners(e, e.b) : null
      const spot = (o: number) => {
        const [ox, oz] = ends?.[o < 0 ? 0 : 1].out ?? (o < 0 ? [p.tz, -p.tx] : [-p.tz, p.tx])
        return [p.x + ox! * Math.abs(o), p.z + oz! * Math.abs(o)] as const
      }
      const heightAt = (o: number) => this.g.heightOn(e, s, ...spot(o)) * this.lift + 0.08
      const y = heightAt(0)
      // The deck ends exactly where the car is stopped.
      const l = -(ends?.[0].far ?? this.reach(e, s, -1)), r = ends?.[1].far ?? this.reach(e, s, 1)
      // Rails sink away at junctions to keep them open.
      const up = 0.7 * Math.min(1, joined(e.a) ? s / 18 : 1, joined(e.b) ? (e.len - s) / 18 : 1)
      // No rail where another road opens up, for example at a fork.
      const railAt = (o: number) => {
        if (this.opensAt(e, ...spot(o), y / this.lift)) return [0, 0] as const
        return [Math.sign(o) * 0.3, up] as const
      }
      const alpha = this.merge(e, s)
      const floor = e.tunnel ? this.colors.at(e, s) : TUBE
      const [lOut, lUp] = railAt(l), [rOut, rUp] = railAt(r), yl = heightAt(l) - y, yr = heightAt(r) - y
      const at = (shape: Shape, o: number, h: number, c: Rgb) => { const [x, z] = spot(o); return shape.point(x, y + h, z, c, alpha) }
      const now = [
        at(surface, l, yl, floor), at(surface, r, yr, floor),
        at(solid, l + lOut, yl + lUp, RAIL), at(solid, l, yl, RAIL), at(solid, r, yr, RAIL), at(solid, r + rOut, yr + rUp, RAIL),
      ]
      if (e.bridge) {
        const side = this.colors.side(e, s), low = -SLAB * this.lift
        now.push(at(solid, l + lOut, yl + lUp, side), at(solid, l + lOut, yl + low, side), at(solid, r + rOut, yr + rUp, side), at(solid, r + rOut, yr + low, side), lOut ? 1 : 0, rOut ? 1 : 0)
        // The two directions only lean from their centre lines on.
        now.push(at(surface, 0, 0, floor))
        const foot = (o: number, yo: number) => {
          const w = o + Math.sign(o) * PARAPET, down = this.wallTo(e, ...spot(w), (y + yo) / this.lift)
          now.push(at(surface, w, yo, floor), at(surface, w, down === null ? yo : down * this.lift - y - 0.3, floor), down === null ? 0 : 1)
        }
        foot(l, yl)
        foot(r, yr)
      }
      if (last) {
        if (e.bridge) {
          surface.quad(last[0]!, last[12]!, now[0]!, now[12]!)
          surface.quad(last[12]!, last[1]!, now[12]!, now[1]!)
        } else surface.quad(last[0]!, last[1]!, now[0]!, now[1]!)
        // Tunnels have no rails, the glow of the road walls marks their edges.
        if (e.bridge) {
          // Rails and the side of the deck, but not where it goes on as another road
          for (const [rail, side, edge, inner, wall] of [[2, 6, 10, 0, 13], [4, 8, 11, 1, 16]] as const) {
            if (!last[edge] || !now[edge]) continue
            solid.quad(last[rail]!, last[rail + 1]!, now[rail]!, now[rail + 1]!)
            if (last[wall + 2] && now[wall + 2]) {
              surface.quad(last[inner]!, last[wall]!, now[inner]!, now[wall]!)
              surface.quad(last[wall]!, last[wall + 1]!, now[wall]!, now[wall + 1]!)
            } else solid.quad(last[side]!, last[side + 1]!, now[side]!, now[side + 1]!)
          }
        }
      }
      last = now
    }
    this.addPads(e, surface)
    if (e.tunnel) {
      this.addLaneLines(e, solid)
      this.addApron(e, true, solid, MERGE_INSIDE)
      this.addApron(e, false, solid, MERGE_INSIDE)
    }

    const mesh = new THREE.Mesh(solid.build(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, polygonOffset: e.tunnel, polygonOffsetUnits: -400 }))
    // Marks the road on screen, for the photo above it.
    if (e.tunnel) Object.assign(mesh.material, { stencilWrite: true, stencilRef: TUNNEL_MARK, stencilZPass: THREE.ReplaceStencilOp })
    const least = this.leasts.get(e) ?? { value: 1 }
    this.leasts.set(e, least)
    if (e.bridge) mesh.material.onBeforeCompile = (s) => {
      s.uniforms.car = this.car
      s.uniforms.least = least
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 spot;').replace('#include <begin_vertex>', '#include <begin_vertex>\nspot = position;')
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 spot;\nuniform vec3 car;\nuniform float least;')
        .replace('#include <opaque_fragment>', `${hole('spot', 'diffuseColor.a', 'least')}\n#include <opaque_fragment>`)
    }
    mesh.material.customProgramCacheKey = () => (e.bridge ? 'bridge' : 'tunnel')
    mesh.renderOrder = 1
    const group = new THREE.Group()
    group.add(mesh)
    return { group, deck: deck.build(), solid: mesh, photos: new Map(), least, stamp }
  }

  /** 0 where a tunnel meets a normal road, 1 further along. Bridges show the same photo as the ground, so they need no merging. */
  private merge(e: Edge, along: number): number {
    if (e.bridge) return 1
    const open = (n: number) => this.g.byNode[n]!.some((id) => !this.g.edges[id]!.tunnel)
    const over = Math.min(MERGE_INSIDE, e.len / 3)
    const lead = (n: number) => this.colors.lead(n).length
    return Math.min(1, open(e.a) ? (along + lead(e.a)) / over : 1, open(e.b) ? (e.len - along + lead(e.b)) / over : 1)
  }

  /** Whether you can drive on from this spot onto another road. Same rules as the walls. */
  opensAt(e: Edge, x: number, z: number, y: number): boolean {
    return this.roadsAt(e, x, z, y).length > 0
  }

  /** Left and right corner of a bridge at a node where only one other piece goes on: halfway between the corners of both */
  private corners(e: Edge, n: number): [Corner, Corner] | null {
    const ids = this.g.byNode[n]!, o = this.g.edges[ids.find((id) => id !== e.id) ?? e.id]!
    if (ids.length !== 2 || o === e || !e.bridge || !o.bridge) return null
    // Left and right swap when the other piece runs the other way.
    const turn = (e.b === n) === (o.a === n) ? 1 : -1
    const corner = (v: Edge, side: number) => {
      const s = v.a === n ? 0 : v.len, p = this.g.pointAt(v, s), out = side * this.reach(v, s, side)
      return [-p.tz * out, p.tx * out] as const
    }
    const both = [-1, 1].map((side) => {
      const a = corner(e, side), other = corner(o, side * turn)
      // Far apart, one of them is much wider, for example at a fork.
      const b = Math.hypot(a[0] - other[0], a[1] - other[1]) < BEND ? other : a
      const cx = (a[0] + b[0]) / 2, cz = (a[1] + b[1]) / 2, far = Math.hypot(cx, cz)
      return { far, out: [cx / far, cz / far] as [number, number] }
    })
    return both.every((c) => c.far > 1) ? both as [Corner, Corner] : null
  }

  /** From the line of a road to the edge of its deck. The two halves of a bridge meet in the middle. */
  reach(e: Edge, along: number, side: number): number {
    const kerb = this.g.brink(e, along, side), m = e.bridge ? this.g.middle(e, along) : null
    if (m && m.offset * side > 0 && kerb > Math.abs(m.offset)) return Math.abs(m.offset) + OVERLAP
    return Math.min(this.widest(e, side), kerb)
  }

  /** Width of a bridge where it has an edge of its own. At a fork the kerb is the one of the other road, and the deck must not cover that. */
  private widest(e: Edge, side: number): number {
    if (!e.bridge) return Infinity
    const at = e.id * 2 + (side < 0 ? 0 : 1), known = this.widths.get(at)
    if (known !== undefined) return known
    let most = e.half + CAR_HALF
    for (let s = 0; s <= e.len; s += 2) {
      const p = this.g.pointAt(e, s), o = this.g.brink(e, s, side), out = side * (o + 0.5), x = p.x - p.tz * out, z = p.z + p.tx * out
      if (o > most && !this.g.near(x, z, 15).some((v) => v !== e && !e.twins.includes(v.id) && this.g.project(v, x, z).d < v.half + CAR_HALF + 1.5)) most = o
    }
    this.widths.set(at, most)
    return most
  }

  /** Height of the ground at the foot of a bridge, or null where it is too high for a wall or another road passes below. */
  private wallTo(e: Edge, x: number, z: number, y: number): number | null {
    const ground = this.g.terrain.at(x, z)
    if (y - ground > LOW) return null
    const below = this.g.near(x, z, 20).some((o) => {
      if (o === e || o.tunnel) return false
      const p = this.g.project(o, x, z)
      return p.d < this.g.kerb(o, p, x, z) + 1 && y - this.g.heightOn(o, p.along, p.x, p.z) > 2.5
    })
    return below ? null : Math.min(ground, y)
  }

  /** The roads you can drive on to from this spot */
  private roadsAt(e: Edge, x: number, z: number, y: number): Edge[] {
    const over = this.g.near(x, z, 15).filter((o) => {
      if (o === e) return false
      const p = this.g.project(o, x, z)
      return !this.g.pastMouth(o, p, x, z) && p.d < this.g.kerb(o, p, x, z) - OPEN && Math.abs(this.g.heightOn(o, p.along, p.x, p.z) - y) < LEVEL
    })
    if (!over.length) return []
    const linked = new Set(this.g.reachable(e, x, z, REACH))
    return over.filter((o) => linked.has(o))
  }

  /** Round pads fill the wedge where two pieces meet at an angle. */
  private addPads(e: Edge, shape: Shape): void {
    for (const n of [e.a, e.b]) {
      // Where a normal street joins, the photo already shows the ground.
      if (this.g.byNode[n]!.some((id) => !this.g.edges[id]!.bridge && !this.g.edges[id]!.tunnel)) continue
      const s = n === e.a ? 0 : e.len
      const r = Math.min(this.g.brink(e, s, -1), this.g.brink(e, s, 1))
      const x = this.g.nodeX[n]!, z = this.g.nodeZ[n]!, y = this.g.heightOn(e, s, x, z) * this.lift + 0.06
      const color = e.tunnel ? this.colors.at(e, s) : TUBE
      const centre = shape.point(x, y, z, color)
      let last = -1
      for (let k = 0; k <= 28; k++) {
        const a = (k / 28) * Math.PI * 2
        const now = shape.point(x + Math.cos(a) * r, y, z + Math.sin(a) * r, color)
        if (last >= 0) shape.triangle(centre, now, last)
        last = now
      }
    }
  }

  /** Dashes between lanes, the only thing that gives a sense of speed in a tunnel, and solid lines around them. */
  addLaneLines(e: Edge, shape: Shape, from = 0, to = e.len, alpha = (along: number) => this.merge(e, along)): void {
    const point = (along: number, o: number, y: number) => {
      const p = this.g.pointAt(e, along), x = p.x - p.tz * o, z = p.z + p.tx * o
      return shape.point(x, this.topFloor(x, z, y) * this.lift + 0.14, z, PAINT, alpha(along))
    }
    const height = (along: number) => { const p = this.g.pointAt(e, along); return this.g.heightOn(e, along, p.x, p.z) }
    for (let s = 3; s + 3 < e.len; s += 9) for (const o of laneLines(e.lanes)) {
      if (s < from || s + 3 > to) continue
      const a = height(s), b = height(s + 3)
      shape.quad(point(s, o - 0.09, a), point(s, o + 0.09, a), point(s + 3, o - 0.09, b), point(s + 3, o + 0.09, b))
    }

    // Solid lines where the lanes end, so the margin beside them does not look like a wider lane.
    const n = Math.max(1, Math.ceil(e.len / 3)), edge = laneEdge(e.lanes)
    for (const side of [-1, 1]) {
      let last: [number, number] | null = null
      for (let i = 0; i <= n; i++) {
        const s = (i / n) * e.len, m = this.g.middle(e, s)
        if (s < from || s > to) { last = null; continue }
        const y = height(s)
        let o = side * edge, draw = true
        if (m && Math.sign(m.offset) === side && Math.abs(m.offset) < edge + 0.4) {
          // No room for a strip between the directions, so they share one line. Only one of them draws it.
          o = m.offset
          draw = m.other.id > e.id
        } else draw = !this.onLanes(e, s, o, y)
        if (!draw) { last = null; continue }
        const now: [number, number] = [point(s, o - 0.09, y), point(s, o + 0.09, y)]
        if (last) shape.quad(last[0], last[1], now[0], now[1])
        last = now
      }
    }
  }

  /** Extends a tunnel road out of its mouth, where it fades in. */
  addApron(e: Edge, fromA: boolean, shape: Shape, over: number): void {
    const { g } = this, { length, side } = this.colors.lead(fromA ? e.a : e.b)
    if (!length) return
    const k = fromA ? 1 : -1, end = fromA ? 0 : e.len, p = g.pointAt(e, end)
    const nx = p.tx * k, nz = p.tz * k, y = g.heightOn(e, end, p.x, p.z)
    // On the lanes of another tunnel it would hide them.
    const mx = p.x - nx * length / 2, mz = p.z - nz * length / 2
    if (g.near(mx, mz, 15).some((o) => {
      const v = g.project(o, mx, mz)
      return o !== e && o.tunnel && v.along > 1 && v.along < o.len - 1 && v.d < o.half && Math.abs(g.heightOn(o, v.along, v.x, v.z) - y) < 2
    })) return
    // s metres before the mouth, o metres to the right when driving in
    const at = (s: number, o: number, h: number, c: Rgb, alpha: number) => {
      const cx = p.x - nx * s, cz = p.z - nz * s
      const ground = Math.min(y + 0.5, Math.max(y - 0.5, g.terrain.at(cx, cz)))
      return shape.point(cx - nz * o, ground * this.lift + h, cz + nx * o, c, alpha * Math.min(1, (length - s) / Math.min(over, length)))
    }
    const l = -g.room(e, end, -k) - CAR_HALF, r = g.room(e, end, k) + CAR_HALF
    // The side away from the other direction gets a soft edge.
    const across: [number, number][] = [[l, side < 0 ? 1 : 0], [l + 1.5, 1], [r - 1.5, 1], [r, side > 0 ? 1 : 0]]
    const n = Math.ceil(length / 2)
    let last: number[] | null = null
    for (let i = 0; i <= n; i++) {
      // Reaches a bit into the tunnel, so there is no gap between the two.
      const s = i ? (i / n) * length : -0.4, c = this.colors.at(e, end - s * k)
      const now = across.map(([o, alpha]) => at(s, o, 0.08, c, i ? alpha : 1))
      if (last) for (let j = 0; j < 3; j++) shape.quad(last[j]!, last[j + 1]!, now[j]!, now[j + 1]!)
      last = now
    }
    const strip = (s0: number, s1: number, o: number) => shape.quad(
      at(s0, o - 0.09, 0.14, PAINT, 1), at(s0, o + 0.09, 0.14, PAINT, 1), at(s1, o - 0.09, 0.14, PAINT, 1), at(s1, o + 0.09, 0.14, PAINT, 1))
    for (let i = 0; i < n; i++) for (const o of [-1, 1]) strip((i / n) * length, ((i + 1) / n) * length, o * laneEdge(e.lanes))
    // Dashes go on in the same rhythm.
    const first = fromA ? 3 : ((3 - (e.len % 9)) + 9) % 9
    for (let s = first; s + 3 <= length; s += 9) for (const o of laneLines(e.lanes)) strip(s, s + 3, o)
  }

  /** Tunnel floors overlap at forks and between directions. Paint goes on the highest, or it gets covered. */
  private topFloor(x: number, z: number, y: number): number {
    let top = y
    for (const o of this.g.near(x, z, 15)) {
      if (!o.tunnel) continue
      const q = this.g.project(o, x, z), h = this.g.heightOn(o, q.along, q.x, q.z)
      if (h > top && h < y + 2 && q.d < this.g.room(o, q.along, q.side) + CAR_HALF + 0.2) top = h
    }
    return top
  }

  /** Whether a spot beside this tunnel is on the lanes of another one, for example at a fork. */
  private onLanes(e: Edge, along: number, offset: number, y: number): boolean {
    const p = this.g.pointAt(e, along), x = p.x - p.tz * offset, z = p.z + p.tx * offset
    return this.g.near(x, z, 15).some((o) => {
      if (o === e || !o.tunnel) return false
      const q = this.g.project(o, x, z)
      return q.d < laneEdge(o.lanes) - 0.2 && q.along > 0.01 && q.along < o.len - 0.01
        && Math.abs(this.g.heightOn(o, q.along, q.x, q.z) - y) < 2
    })
  }
}

/** One copy of the deck per photo below it. Each copy only draws its own square, and lets the car shine through. Bridges say with `least` how much. */
export function paint(s: Deck, photos: Photo[], car: { value: THREE.Vector3 }, least?: { value: number }): void {
  const box = s.deck.boundingBox!
  const wanted = new Map(photos
    .filter((p) => p.x < box.max.x && p.x + p.size > box.min.x && p.z < box.max.z && p.z + p.size > box.min.z)
    .map((p) => [p.map, p]))
  for (const [map, m] of s.photos) if (!wanted.has(map)) {
    s.group.remove(m)
    m.material.dispose()
    s.photos.delete(map)
  }
  for (const [map, p] of wanted) if (!s.photos.has(map)) {
    const m = new THREE.Mesh(s.deck, photoMaterial(p, car, least))
    m.renderOrder = least ? 1 : 2
    s.photos.set(map, m)
    s.group.add(m)
  }
}

/** Projects one photo straight down and draws nothing outside of it. */
function photoMaterial(p: Photo, car: { value: THREE.Vector3 }, least?: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      photo: { value: p.map },
      corner: { value: new THREE.Vector2(p.x, p.z) },
      size: { value: p.size },
      // After the spread, because every bridge has to follow the same car.
      car,
      least: least ?? { value: 1 },
    },
    vertexShader: `
      #include <fog_pars_vertex>
      uniform vec2 corner;
      uniform float size;
      attribute vec4 color;
      varying vec2 at;
      varying float merge;
      varying vec3 spot;
      void main() {
        merge = color.a;
        spot = position;
        at = (position.xz - corner) / size;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <fog_pars_fragment>
      uniform sampler2D photo;
      uniform float least;
      varying vec2 at;
      varying float merge;
      varying vec3 spot;
      uniform vec3 car;
      void main() {
        vec4 color = texture2D(photo, vec2(at.x, 1.0 - at.y));
        if (at.x < 0.0 || at.y < 0.0 || at.x >= 1.0 || at.y >= 1.0) discard;
        gl_FragColor = vec4(color.rgb, merge);
        ${least ? hole('spot', 'gl_FragColor.a', 'least') : halo('spot', 'gl_FragColor.a')}
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  })
}
