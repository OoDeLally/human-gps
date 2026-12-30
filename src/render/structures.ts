import * as THREE from 'three'
import type { Edge, Graph } from '../core/graph.ts'
import { CAR_HALF } from '../core/outline.ts'
import { REACH } from './road-walls.ts'
import type { Photo } from './tiles.ts'

const RADIUS = 420

type Rgb = [number, number, number]
const TUBE: Rgb = [0.2, 0.2, 0.21]
const TUBE_RAIL: Rgb = [0.9, 0.62, 0.25]
const RAIL: Rgb = [0.75, 0.74, 0.7]
const PAINT: Rgb = [0.92, 0.92, 0.9]

/** Collects triangles, then turns them into one geometry. */
class Shape {
  private readonly pos: number[] = []
  private readonly col: number[] = []
  private readonly index: number[] = []

  point(x: number, y: number, z: number, c: Rgb): number {
    this.pos.push(x, y, z)
    this.col.push(...c)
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
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setIndex(this.index)
    g.computeVertexNormals()
    g.computeBoundingBox()
    return g
  }
}

interface Structure {
  group: THREE.Group
  /** The road surface. Bridges get it painted with the photos below. */
  deck: THREE.BufferGeometry
  solid: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>
  photos: Map<THREE.Texture, THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>>
  opacity: number
}

/** Bridge decks, covered with the aerial photo beneath them, and tunnel tubes. */
export class Structures {
  readonly group = new THREE.Group()
  private readonly live = new Map<Edge, Structure>()
  private readonly g: Graph
  private readonly lift: number

  constructor(g: Graph, exaggeration: number) {
    this.g = g
    this.lift = exaggeration
  }

  update(x: number, z: number, carY: number, on: Edge, photos: Photo[]): void {
    const show = new Set(this.g.near(x, z, RADIUS).filter((e) => e.bridge || (e.tunnel && on.tunnel)))
    for (const [e, s] of this.live) if (!show.has(e)) {
      this.group.remove(s.group)
      for (const m of s.photos.values()) m.material.dispose()
      s.deck.dispose()
      s.solid.geometry.dispose()
      s.solid.material.dispose()
      this.live.delete(e)
    }
    for (const e of show) {
      let s = this.live.get(e)
      if (!s) {
        s = this.build(e)
        this.live.set(e, s)
        this.group.add(s.group)
      }
      if (e.bridge) this.paint(s, photos)

      // See through a deck that would hide the car.
      const p = this.g.project(e, x, z)
      const over = this.g.heightOn(e, p.along, p.x, p.z) - carY
      // Flat maps can give a bridge and the road below it the same height. If the
      // two are not connected, the car has to be underneath.
      const apart = e.bridge && !on.bridge && ![e.a, e.b].some((n) => n === on.a || n === on.b)
      const hides = (over > 2.5 && p.d < e.half + 60) || (apart && over > -1 && p.d < e.half + 25)
      s.opacity += ((hides ? 0.16 : 1) - s.opacity) * 0.15
      const opaque = s.opacity > 0.95
      s.solid.material.opacity = s.opacity
      s.solid.material.depthWrite = opaque
      for (const m of s.photos.values()) {
        m.material.uniforms.opacity!.value = s.opacity
        m.material.depthWrite = opaque
      }
    }
  }

  /** One copy of the deck per photo below it. Each copy only draws its own square. */
  private paint(s: Structure, photos: Photo[]): void {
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
      const m = new THREE.Mesh(s.deck, photoMaterial(p))
      m.renderOrder = 1
      s.photos.set(map, m)
      s.group.add(m)
    }
  }

  private build(e: Edge): Structure {
    const deck = new Shape(), solid = new Shape()
    const surface = e.tunnel ? solid : deck
    const rail = e.tunnel ? TUBE_RAIL : RAIL
    const joined = (n: number) => this.g.byNode[n]!.length >= 3
    const steps = Math.max(2, Math.ceil(e.len / 4))
    let last: number[] | null = null
    for (let i = 0; i <= steps; i++) {
      const s = (i / steps) * e.len
      const p = this.g.pointAt(e, s)
      const y = this.g.heightOn(e, s, p.x, p.z) * this.lift + 0.08
      // The deck ends exactly where the car is stopped.
      const l = -this.g.room(e, s, -1) - CAR_HALF, r = this.g.room(e, s, 1) + CAR_HALF
      // Rails sink away at junctions to keep them open.
      const up = 0.7 * Math.min(1, joined(e.a) ? s / 18 : 1, joined(e.b) ? (e.len - s) / 18 : 1)
      // No rail where another road opens up, for example at a fork.
      const railAt = (o: number) => {
        if (this.opensAt(e, p.x - p.tz * o, p.z + p.tx * o, y / this.lift)) return [0, 0] as const
        return [Math.sign(o) * 0.3, up] as const
      }
      const [lOut, lUp] = railAt(l), [rOut, rUp] = railAt(r)
      const at = (shape: Shape, o: number, h: number, c: Rgb) => shape.point(p.x - p.tz * o, y + h, p.z + p.tx * o, c)
      const now = [
        at(surface, l, 0, TUBE), at(surface, r, 0, TUBE),
        at(solid, l + lOut, lUp, rail), at(solid, l, 0, rail), at(solid, r, 0, rail), at(solid, r + rOut, rUp, rail),
      ]
      if (last) {
        surface.quad(last[0]!, last[1]!, now[0]!, now[1]!)
        solid.quad(last[2]!, last[3]!, now[2]!, now[3]!)
        solid.quad(last[4]!, last[5]!, now[4]!, now[5]!)
      }
      last = now
    }
    this.addPads(e, surface)
    if (e.tunnel) this.addLaneLines(e, solid)

    const mesh = new THREE.Mesh(solid.build(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true }))
    mesh.renderOrder = 1
    const group = new THREE.Group()
    group.add(mesh)
    return { group, deck: deck.build(), solid: mesh, photos: new Map(), opacity: 1 }
  }

  /** Whether you can drive on from this spot onto another road. Same rules as the walls. */
  private opensAt(e: Edge, x: number, z: number, y: number): boolean {
    const over = this.g.near(x, z, 15).filter((o) => {
      if (o === e) return false
      const p = this.g.project(o, x, z)
      return p.d < this.g.room(o, p.along, p.side) + CAR_HALF - 0.2 && Math.abs(this.g.heightOn(o, p.along, p.x, p.z) - y) < 5
    })
    if (!over.length) return false
    const linked = new Set(this.g.reachable(e, x, z, REACH))
    return over.some((o) => linked.has(o))
  }

  /** Round pads fill the wedge where two pieces meet at an angle. */
  private addPads(e: Edge, shape: Shape): void {
    for (const n of [e.a, e.b]) {
      // Where a normal street joins, the photo already shows the ground.
      if (this.g.byNode[n]!.some((id) => !this.g.edges[id]!.bridge && !this.g.edges[id]!.tunnel)) continue
      const s = n === e.a ? 0 : e.len
      const r = Math.min(this.g.room(e, s, -1), this.g.room(e, s, 1)) + CAR_HALF
      const x = this.g.nodeX[n]!, z = this.g.nodeZ[n]!, y = this.g.heightOn(e, s, x, z) * this.lift + 0.06
      const centre = shape.point(x, y, z, TUBE)
      let last = -1
      for (let k = 0; k <= 28; k++) {
        const a = (k / 28) * Math.PI * 2
        const now = shape.point(x + Math.cos(a) * r, y, z + Math.sin(a) * r, TUBE)
        if (last >= 0) shape.triangle(centre, now, last)
        last = now
      }
    }
  }

  /** Dashes, the only thing that gives a sense of speed in a tunnel. */
  private addLaneLines(e: Edge, shape: Shape): void {
    const lanes = Math.max(2, Math.round((e.half * 2 - 4) / 3.4))
    for (let s = 3; s + 3 < e.len; s += 9) for (let k = 1; k < lanes; k++) {
      const o = -e.half + 2 + ((e.half * 2 - 4) * k) / lanes
      const [a, b, c, d] = ([[s, -0.09], [s, 0.09], [s + 3, -0.09], [s + 3, 0.09]] as const).map(([along, side]) => {
        const p = this.g.pointAt(e, along)
        return shape.point(p.x - p.tz * (o + side), this.g.heightOn(e, along, p.x, p.z) * this.lift + 0.14, p.z + p.tx * (o + side), PAINT)
      }) as [number, number, number, number]
      shape.quad(a, b, c, d)
    }
  }
}

/** Projects one photo straight down and draws nothing outside of it. */
function photoMaterial(p: Photo): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      photo: { value: p.map },
      corner: { value: new THREE.Vector2(p.x, p.z) },
      size: { value: p.size },
      opacity: { value: 1 },
    },
    vertexShader: `
      #include <fog_pars_vertex>
      uniform vec2 corner;
      uniform float size;
      varying vec2 at;
      void main() {
        at = (position.xz - corner) / size;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <fog_pars_fragment>
      uniform sampler2D photo;
      uniform float opacity;
      varying vec2 at;
      void main() {
        vec4 color = texture2D(photo, vec2(at.x, 1.0 - at.y));
        if (at.x < 0.0 || at.y < 0.0 || at.x >= 1.0 || at.y >= 1.0) discard;
        gl_FragColor = vec4(color.rgb, opacity);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  })
}
