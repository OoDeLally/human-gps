import * as THREE from 'three'
import { ribs, type Rib } from '../core/footbridges.ts'
import type { Footbridge } from '../core/format.ts'
import type { Projection } from '../core/geo.ts'
import type { Graph } from '../core/graph.ts'
import { halo } from './halo.ts'
import type { Load } from './road-colors.ts'
import { paint, Shape, type Deck, type Rgb } from './structures.ts'
import type { Patch, Photo } from './tiles.ts'

const RADIUS = 420
/** Photos for the road below are loaded from this far away */
const PATCH_RADIUS = 260
/** The deck runs on past its ends for this long, until it lies on the ground */
const LANDING = 5
/** The parapets end this far past the ends */
const PARAPET_END = 1.5
const SLAB = 0.9
const PARAPET = 1
const THICK = 0.25
const CONCRETE: Rgb = [0.5, 0.5, 0.48]
const COPING: Rgb = [0.7, 0.7, 0.67]
/** Detail of the repainted road in metres per pixel, as sharp as the photos */
const PIXEL = 0.1
/** The outline is not exact, so repaint a little more than that */
const MARGIN = 0.6

interface Live extends Deck {
  solid: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>
}

/** Bridges for pedestrians. They are only for show: the car always drives below them. */
export class Footbridges {
  readonly group = new THREE.Group()
  private readonly all: { ribs: Rib[]; x: number; z: number; live: Live | null; patch: Patch | null; asked: boolean }[]
  private readonly g: Graph
  private readonly proj: Projection
  private readonly lift: number
  private readonly load: Load
  private readonly zoom: number
  private readonly car: { value: THREE.Vector3 }

  constructor(list: Footbridge[], g: Graph, proj: Projection, exaggeration: number, load: Load, zoom: number, car: { value: THREE.Vector3 }) {
    this.g = g
    this.proj = proj
    this.lift = exaggeration
    this.load = load
    this.zoom = zoom
    this.car = car
    this.all = list.map((f) => {
      const r = ribs(f), m = r[Math.floor(r.length / 2)]!
      return { ribs: r, x: (m.left[0] + m.right[0]) / 2, z: (m.left[1] + m.right[1]) / 2, live: null, patch: null, asked: false }
    })
  }

  /** Returns the repainted ground below the bridges, closest first. */
  update(x: number, z: number, opacity: number, photos: Photo[]): Patch[] {
    this.group.visible = opacity > 0.01
    const far = (b: { x: number; z: number }) => Math.hypot(b.x - x, b.z - z)
    for (const b of this.all) {
      const d = far(b)
      if (d > RADIUS) {
        if (b.live) this.drop(b.live)
        b.live = null
        continue
      }
      if (!b.live) this.group.add((b.live = this.build(b.ribs)).group)
      paint(b.live, photos, this.car)
      b.live.solid.material.opacity = opacity
      for (const m of b.live.photos.values()) m.material.uniforms.opacity!.value = opacity
      if (d < PATCH_RADIUS && !b.asked) {
        b.asked = true
        // Without it the bridge is seen twice, which is no reason to stop the game.
        this.repaint(b.ribs, b.x, b.z).then((p) => { b.patch = p }, () => { setTimeout(() => { b.asked = false }, 10_000) })
      }
    }
    return this.all.filter((b) => b.patch && b.live).sort((a, b) => far(a) - far(b)).map((b) => b.patch!)
  }

  private drop(s: Live): void {
    this.group.remove(s.group)
    for (const m of s.photos.values()) m.material.dispose()
    s.deck.dispose()
    s.solid.geometry.dispose()
    s.solid.material.dispose()
  }

  private build(list: Rib[]): Live {
    const deck = new Shape(), solid = new Shape(), { lift } = this
    const first = list[0]!, last = list[list.length - 1]!
    // `out` is how far a cut lies past the end of the bridge.
    const cuts: { rib: Rib; out: number }[] = list.map((rib) => ({ rib, out: 0 }))
    const beyond = (end: Rib, inner: Rib, out: number): Rib => {
      const dx = (end.left[0] + end.right[0] - inner.left[0] - inner.right[0]) / 2, dz = (end.left[1] + end.right[1] - inner.left[1] - inner.right[1]) / 2
      const f = out / Math.hypot(dx, dz)
      return { left: [end.left[0] + dx * f, end.left[1] + dz * f], right: [end.right[0] + dx * f, end.right[1] + dz * f], y: end.y }
    }
    for (let out = 0.5; out <= LANDING; out += 0.5) {
      cuts.unshift({ rib: beyond(first, list[1]!, out), out })
      cuts.push({ rib: beyond(last, list[list.length - 2]!, out), out })
    }
    const across = 6
    let before: { deck: number[]; sides: number[][] } | null = null
    for (const { rib, out } of cuts) {
      const land = out / LANDING, down = land * land * (3 - 2 * land)
      const alpha = Math.min(1, (LANDING - out) / 3)
      const spot = (t: number) => {
        const x = rib.left[0] + (rib.right[0] - rib.left[0]) * t, z = rib.left[1] + (rib.right[1] - rib.left[1]) * t
        const ground = this.g.terrain.at(x, z)
        // Never below the ground, or holes appear where it is higher than the deck.
        return { x, z, y: Math.max(rib.y + (ground - rib.y) * down, ground) * lift + 0.15 }
      }
      const now = { deck: [] as number[], sides: [] as number[][] }
      for (let i = 0; i <= across; i++) { const p = spot(i / across); now.deck.push(deck.point(p.x, p.y, p.z, COPING, alpha)) }
      const width = Math.hypot(rib.right[0] - rib.left[0], rib.right[1] - rib.left[1])
      for (const side of [0, 1]) {
        const o = spot(side), i = spot(side ? 1 - THICK / width : THICK / width), up = out < PARAPET_END ? PARAPET * (1 - out / PARAPET_END) : -0.15
        // Separate points for each face, so the edges stay crisp.
        now.sides.push([
          solid.point(o.x, o.y - SLAB * lift, o.z, CONCRETE, alpha), solid.point(o.x, o.y + up, o.z, CONCRETE, alpha),
          solid.point(o.x, o.y + up, o.z, COPING, alpha), solid.point(i.x, i.y + up, i.z, COPING, alpha),
          solid.point(i.x, i.y + up, i.z, CONCRETE, alpha), solid.point(i.x, i.y, i.z, CONCRETE, alpha),
        ])
      }
      if (before) {
        for (let i = 0; i < across; i++) deck.quad(before.deck[i]!, before.deck[i + 1]!, now.deck[i]!, now.deck[i + 1]!)
        now.sides.forEach((s, n) => { for (const k of [0, 2, 4]) solid.quad(before!.sides[n]![k]!, before!.sides[n]![k + 1]!, s[k]!, s[k + 1]!) })
      }
      before = now
    }
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true })
    material.customProgramCacheKey = () => 'footbridge'
    material.onBeforeCompile = (s) => {
      s.uniforms.car = this.car
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 spot;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nspot = position;')
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 spot;\nuniform vec3 car;')
        .replace('#include <opaque_fragment>', `${halo('spot', 'diffuseColor.a')}\n#include <opaque_fragment>`)
    }
    const mesh = new THREE.Mesh(solid.build(), material), group = new THREE.Group()
    mesh.renderOrder = 2
    group.add(mesh)
    return { group, deck: deck.build(), solid: mesh, photos: new Map() }
  }

  /** The photo shows the bridge on the road. This paints the road there, from what it looks like on both sides. */
  private async repaint(list: Rib[], x: number, z: number): Promise<Patch> {
    const road = this.g.near(x, z, 40).filter((e) => !e.tunnel && !e.bridge).map((e) => ({ e, p: this.g.project(e, x, z) }))
      // The widest road below sets the direction, not a ramp that joins it there.
      .filter(({ p }) => p.d < 12).sort((a, b) => b.e.half - a.e.half || a.p.d - b.p.d)[0]
    const dir = road ? this.g.pointAt(road.e, road.p.along) : { tx: 1, tz: 0 }
    const tiles = new Map<string, Awaited<ReturnType<Load>>>()
    const first = await this.picture(list, x, z, dir.tx, dir.tz, tiles)
    // The map is a few degrees off. The lane lines tell the real direction.
    const turn = lineAngle(first), c = Math.cos(turn), s = Math.sin(turn)
    const { data, covered, w, h, u0, v0, ux, uz, world } = await this.picture(list, x, z, dir.tx * c - dir.tz * s, dir.tz * c + dir.tx * s, tiles)
    const heights = list.reduce((s, r) => s + r.y, 0) / list.length
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (covered[j * w + i]! < 128) continue
      let end = i
      while (end < w && covered[j * w + end]! >= 128) end++
      const left = mean(data, j * w + i - 8, 8), right = mean(data, j * w + end, 8)
      // A shadow beside the bridge ends soon below it, because it falls from high up.
      const darkness = (c: Rgb) => c[0] + c[1] + c[2] + 1, bias = Math.min(3, Math.max(1 / 3, darkness(right) / darkness(left)))
      for (let k = i; k < end; k++) {
        const t = ((k - i + 0.5) / (end - i)) ** (1 / bias), f = t * t * (3 - 2 * t), o = (j * w + k) * 4, grain = (Math.random() - 0.5) * 7
        const [px, pz] = world(k, j), free = heights - this.g.terrain.at(px, pz)
        for (const c of [0, 1, 2] as const) data[o + c] = Math.min(255, Math.max(0, left[c] + (right[c] - left[c]) * f + grain))
        // At its ends the bridge lies on the ground, and the photo is right.
        data[o + 3] = 255 * Math.min(1, Math.max(0, (free - 0.2) / 0.8))
      }
      i = end
    }
    const map = new THREE.DataTexture(data, w, h)
    Object.assign(map, { colorSpace: THREE.SRGBColorSpace, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true })
    return { map, x: x + u0 * ux - v0 * uz, z: z + u0 * uz + v0 * ux, ux, uz, w: w * PIXEL, h: h * PIXEL }
  }

  /** The photo around a bridge, turned so that its rows run along `ux`, `uz`, and which pixels the bridge covers. */
  private async picture(list: Rib[], x: number, z: number, ux: number, uz: number, tiles: Map<string, Awaited<ReturnType<Load>>>) {
    const flat = (p: readonly [number, number]) => [(p[0] - x) * ux + (p[1] - z) * uz, -(p[0] - x) * uz + (p[1] - z) * ux] as const
    const outline = [...list.map((r) => flat(r.left)), ...list.map((r) => flat(r.right)).reverse()]
    const pad = 2.5
    const u0 = Math.min(...outline.map((p) => p[0])) - pad, v0 = Math.min(...outline.map((p) => p[1])) - pad
    const w = Math.ceil((Math.max(...outline.map((p) => p[0])) + pad - u0) / PIXEL), h = Math.ceil((Math.max(...outline.map((p) => p[1])) + pad - v0) / PIXEL)
    const world = (i: number, j: number) => {
      const u = u0 + (i + 0.5) * PIXEL, v = v0 + (j + 0.5) * PIXEL
      return [x + u * ux - v * uz, z + u * uz + v * ux] as const
    }

    const size = this.proj.tileSize(this.zoom), wanted = new Map<string, [number, number]>()
    for (let j = 0; j <= h; j += 20) for (let i = 0; i <= w; i += 20) {
      const t = this.proj.tileAt(this.zoom, ...world(Math.min(i, w), Math.min(j, h)))
      if (!tiles.has(t.join('/'))) wanted.set(t.join('/'), [t[0], t[1]])
    }
    await Promise.all([...wanted].map(async ([key, [i, j]]) => { tiles.set(key, await this.load(this.zoom, i, j)) }))

    const mask = new OffscreenCanvas(w, h).getContext('2d')!
    mask.beginPath()
    for (const [u, v] of outline) mask.lineTo((u - u0) / PIXEL, (v - v0) / PIXEL)
    mask.closePath()
    mask.lineWidth = (MARGIN * 2) / PIXEL
    mask.lineJoin = 'round'
    mask.fill()
    mask.stroke()
    const covered = mask.getImageData(0, 0, w, h).data.filter((_, i) => i % 4 === 3)

    const data = new Uint8Array(w * h * 4)
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const [px, pz] = world(i, j), [tx, ty] = this.proj.tileAt(this.zoom, px, pz), tile = tiles.get(`${tx}/${ty}`)
      if (!tile) continue
      const [x0, z0] = this.proj.tileOrigin(this.zoom, tx, ty)
      const a = Math.min(tile.width - 1, Math.floor(((px - x0) / size) * tile.width)), b = Math.min(tile.height - 1, Math.floor(((pz - z0) / size) * tile.height))
      for (const c of [0, 1, 2]) data[(j * w + i) * 4 + c] = tile.data[(b * tile.width + a) * 4 + c]!
    }
    return { data, covered, w, h, u0, v0, ux, uz, world }
  }
}

/** Angle between the rows and the lane lines: the one where the lines on both sides of the bridge meet best. */
export function lineAngle({ data, covered, w, h }: { data: Uint8Array; covered: ArrayLike<number>; w: number; h: number }): number {
  // Brightness beside the bridge in each row, compared to the rows around it. Lines stand out, shadows don't.
  const rows = Array.from({ length: h }, (_, j) => {
    let from = 0, to = w - 1
    while (from < w && covered[j * w + from]! < 128) from++
    while (to > from && covered[j * w + to]! < 128) to--
    if (from < 12 || to > w - 13 || from >= to) return null
    const light = (i: number) => { const c = mean(data, j * w + i, 12); return Math.log(c[0] + c[1] + c[2] + 30) }
    return { from, to, left: light(from - 12), right: light(to + 1) }
  })
  const sharp = (side: 'left' | 'right') => rows.map((r, j) => {
    if (!r) return 0
    const near = rows.slice(Math.max(0, j - 10), j + 11).filter((o) => o !== null)
    return r[side] - near.reduce((s, o) => s + o[side], 0) / near.length
  })
  const left = sharp('left'), right = sharp('right')
  let best = 0, most = 0.25
  for (let deg = -12; deg <= 12; deg += 0.5) {
    const slope = Math.tan((deg * Math.PI) / 180)
    let both = 0, a = 0, b = 0
    rows.forEach((r, j) => {
      const k = r ? Math.round(j + slope * (r.to - r.from + 12)) : -1
      if (!r || !rows[k]) return
      both += left[j]! * right[k]!; a += left[j]! ** 2; b += right[k]! ** 2
    })
    // If nothing really matches, the map is the better guess.
    const score = both / Math.sqrt(a * b || 1) - Math.abs(deg) * 0.005
    if (score > most) { most = score; best = deg }
  }
  return (best * Math.PI) / 180
}

function mean(data: Uint8Array, from: number, count: number): Rgb {
  const out: Rgb = [0, 0, 0]
  for (let i = from; i < from + count; i++) for (const c of [0, 1, 2] as const) out[c] += data[i * 4 + c]! / count
  return out
}
