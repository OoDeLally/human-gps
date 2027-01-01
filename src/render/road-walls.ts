import * as THREE from 'three'
import type { Border, Line } from '../core/border.ts'
import type { Drive } from '../core/drive.ts'
import type { Graph } from '../core/graph.ts'
import { openness, type Portal } from '../core/portals.ts'

const HEIGHT = 2.4
/** Just above the ground, or bumps cut the wall into pieces */
const FOOT = 0.15
/** Leans outward, otherwise walls beside the car are seen edge-on and vanish. */
const FLARE = 1.3
/** A wall belongs to a road up to this far from its kerb, and above or below it */
const OWN = 3
const OWN_LEVEL = 2
/** Opacity of a wall right at the car */
const STRONGEST = 0.95
/** Standard deviation of the glow around the car, in metres. At twice this distance 14% is left, at three times 1%. */
const SPREAD = 20
/** Seconds for a wall to appear or to go away */
const FADE = 0.4
/** Points of the old and the new walls this close together are the same wall. They are about a metre apart. */
const SAME = 1.5

/** A piece of wall on screen */
interface Strip extends Pick<Line, 'points' | 'outward' | 'closed'> {
  /** How visible each point is now, from 0 to 1 */
  shown: Float32Array
  /** Points on streets on top of the tunnel the car is in, or null if there are none */
  above: boolean[] | null
  /** No longer there, and only fading out */
  gone: boolean
}

/**
 * A low glass wall along the line the car bumps into. It fades out away from the road, and with the distance to the car.
 *
 * At a sharp turn the wall folds over itself, and painted directly it would shine
 * twice as bright there. So it is drawn in two steps. The first only notes how
 * much of the ground stays visible, in the alpha of the picture, which is 1
 * everywhere else. Where the wall overlaps, the strongest glow counts. The second
 * step paints that, and sets alpha back to 1, so a second layer changes nothing.
 */
export class RoadWalls {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly paint: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly g: Graph
  private readonly lift: number
  private strips: Strip[] = []
  private border: Border | null = null
  private version = -1

  constructor(g: Graph, lift: number) {
    this.g = g
    this.lift = lift
    const note = new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.MinEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
      depthWrite: false,
      side: THREE.DoubleSide,
      // The ground on screen is coarser than the line, and must not cut into it.
      polygonOffset: true, polygonOffsetUnits: -3000,
      uniforms: { car: { value: new THREE.Vector3() } },
      vertexShader: `
        attribute float up;
        attribute float seen;
        varying float h;
        varying float shown;
        varying vec3 p;
        void main() { p = position; h = up; shown = seen; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 car;
        varying float h;
        varying float shown;
        varying vec3 p;
        void main() {
          float d = distance(p.xz, car.xz);
          // A bell curve around the car
          float near = exp(-d * d / (2.0 * ${SPREAD.toFixed(1)} * ${SPREAD.toFixed(1)}));
          // Strongest at the road, fading to nothing away from it
          // At its very edge h can end up just above 1, and the power of a negative number is no number.
          float glass = pow(clamp(1.0 - h, 0.0, 1.0), 1.4);
          gl_FragColor = vec4(vec3(1.0), 1.0 - shown * glass * ${STRONGEST.toFixed(2)} * near);
        }`,
    })
    const paint = note.clone()
    paint.setValues({
      blendSrc: THREE.OneMinusDstAlphaFactor, blendDst: THREE.DstAlphaFactor,
      blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
      fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
    })
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), note)
    this.paint = new THREE.Mesh(this.mesh.geometry, paint)
    this.paint.frustumCulled = false
    this.mesh.add(this.paint)
    this.mesh.frustumCulled = false
    this.view(false)
  }

  /**
   * The roads on top of a tunnel are close, but the car only gets there through a
   * mouth. In a tunnel, pass the mouths it can look out of, and only the walls out
   * there are drawn. Pass null out in the open.
   */
  update(d: Drive, y: number, portals: Portal[] | null, dt: number): void {
    ;(this.mesh.material.uniforms.car!.value as THREE.Vector3).set(d.x, y, d.z)
    d.border.update(d.edge, d.x, d.z)
    let jump = false
    if (d.border !== this.border || d.border.version !== this.version) {
      this.border = d.border
      this.version = d.border.version
      jump = !this.replace(d.border.lines, d.edge.tunnel)
      this.rebuild()
    }
    this.fade(portals, jump ? Infinity : dt / FADE)
  }

  /** Takes over new lines. Walls that were there already stay as visible as they are, and old ones stay until they have faded out. False if nothing is left of the old ones, like after a jump across the city. */
  private replace(lines: Line[], tunnel: boolean): boolean {
    const before = this.strips
    const fresh = lines.map(({ points, outward, closed }): Strip => ({
      points, outward, closed, gone: false, shown: new Float32Array(points.length),
      above: tunnel ? points.map(([x, y, z]) => !this.inTunnel(x, y, z)) : null,
    }))
    const old = finder(before), now = finder(fresh)
    let kept = false
    for (const s of fresh) s.points.forEach((p, i) => {
      for (const [o, k] of old(p, s.outward[i]!)) { s.shown[i] = Math.max(s.shown[i]!, o.shown[k]!); kept = true }
    })
    this.strips = fresh
    if (!kept) return false
    for (const o of before) {
      const n = o.points.length, left = o.points.map((p, i) => o.shown[i]! > 0 && !now(p, o.outward[i]!).length)
      // One more point on both sides, so no gap opens next to the wall that stays.
      const keep = left.map((l, i) => l || left[o.closed ? (i + n - 1) % n : i - 1] || left[o.closed ? (i + 1) % n : i + 1])
      if (keep.every((k) => k)) { this.strips.push({ ...o, above: null, gone: true }); continue }
      // Starts in a gap, so a piece of a closed line is not cut in two.
      const from = o.closed ? keep.indexOf(false) : 0
      let piece: number[] = []
      for (let j = 0; j <= n; j++) {
        const i = (from + j) % n
        if (j < n && keep[i]) { piece.push(i); continue }
        if (piece.length > 1) this.strips.push({
          points: piece.map((k) => o.points[k]!), outward: piece.map((k) => o.outward[k]!), closed: false,
          shown: Float32Array.from(piece, (k) => o.shown[k]!), above: null, gone: true,
        })
        piece = []
      }
    }
    return true
  }

  /** Brings every point closer to how visible it should be. */
  private fade(portals: Portal[] | null, most: number): void {
    const seen = this.mesh.geometry.getAttribute('seen') as THREE.BufferAttribute
    let v = 0
    for (const { points, shown, above, gone } of this.strips) points.forEach(([x, , z], i) => {
      const goal = gone ? 0 : portals && above?.[i] ? openness(portals, x, z) : 1, was = shown[i]!
      const k = was + Math.max(-most, Math.min(most, goal - was))
      if (k !== was) {
        shown[i] = k
        seen.setX(v, k)
        seen.setX(v + 1, k)
        seen.needsUpdate = true
      }
      v += 2
    })
  }

  /** Whether a spot is at the edge of a tunnel road, or of a road that leads straight into one. */
  private inTunnel(x: number, y: number, z: number): boolean {
    const g = this.g
    return g.near(x, z, 20).some((e) => {
      if (!e.tunnel && ![e.a, e.b].some((n) => g.byNode[n]!.some((id) => g.edges[id]!.tunnel))) return false
      const p = g.project(e, x, z)
      return p.d < g.kerb(e, p, x, z) + OWN && Math.abs(g.heightOn(e, p.along, p.x, p.z) - y) < OWN_LEVEL
    })
  }

  view(inside: boolean): void {
    // After the ground above cut roads (2), which would be painted over the glow of a street on top of it.
    // Inside a tunnel that ground is only a backdrop, so the glow comes even later.
    this.mesh.renderOrder = inside ? 2.5 : 2.2
    this.paint.renderOrder = this.mesh.renderOrder + 0.01
  }

  private rebuild(): void {
    const pos: number[] = [], up: number[] = [], seen: number[] = [], index: number[] = []
    for (const { points, outward, closed, shown } of this.strips) {
      const first = pos.length / 3, n = points.length
      points.forEach(([x, y, z], i) => {
        const [ox, oz] = outward[i]!, foot = y * this.lift + FOOT
        pos.push(x, foot, z, x + ox * FLARE, foot + HEIGHT, z + oz * FLARE)
        up.push(0, 1)
        seen.push(shown[i]!, shown[i]!)
        if (i === n - 1 && !closed) return
        const v = first + i * 2, w = first + ((i + 1) % n) * 2
        index.push(v, w, v + 1, w, w + 1, v + 1)
      })
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('up', new THREE.Float32BufferAttribute(up, 1))
    geo.setAttribute('seen', new THREE.Float32BufferAttribute(seen, 1))
    geo.setIndex(index)
    this.mesh.geometry.dispose()
    this.mesh.geometry = this.paint.geometry = geo
  }
}

/** Looks up the points of walls that are close to a spot and face the same way. */
function finder(strips: Strip[]): (p: Line['points'][number], out: [number, number]) => [Strip, number][] {
  const cells = new Map<string, [Strip, number][]>(), cell = (v: number) => Math.floor(v / SAME)
  for (const s of strips) s.points.forEach(([x, , z], i) => {
    const k = `${cell(x)},${cell(z)}`, list = cells.get(k)
    if (list) list.push([s, i])
    else cells.set(k, [[s, i]])
  })
  return ([x, y, z], [ox, oz]) => [-1, 0, 1].flatMap((a) => [-1, 0, 1].flatMap((b) => cells.get(`${cell(x) + a},${cell(z) + b}`) ?? [])).filter(([s, i]) => {
    const [u, v, w] = s.points[i]!, [ux, uz] = s.outward[i]!
    return Math.hypot(u - x, w - z) < SAME && Math.abs(v - y) < OWN_LEVEL && ux * ox + uz * oz > 0
  })
}
