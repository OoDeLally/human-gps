import type { Projection } from '../core/geo.ts'
import type { Edge, Graph } from '../core/graph.ts'
import { CAR_HALF } from '../core/outline.ts'
import { tunnelOf } from '../core/portals.ts'
import type { Rgb } from './structures.ts'

/** Until the photos are in, and where there are none */
const ASPHALT: Rgb = [0.055, 0.056, 0.062]
/** Photos of this zoom have about 0.4 m per pixel, enough to stay between the kerbs */
const ZOOM = 18
/** The road is sampled this far in front of a mouth, in metres */
const FROM = 6
const TO = 45
/** Mouths this close share their samples, or the two directions would not match */
const SIDE_BY_SIDE = 30
/** One direction of a road can start this much later than the other and still count as the same road */
const LONGEST_LEAD = 18
/** Every tunnel road starts this far before its mouth, so it can fade in on flat ground */
const HEAD_START = 4
/** How much light is left deep inside, and how many metres it takes to get dark */
const DEEP = 0.35
const GETS_DARK = 25

/** Colour of the side of a bridge until the photos are in */
const SLAB: Rgb = [0.2, 0.2, 0.19]
/** The edge of a bridge is sampled this far along from each of its ends, in metres */
const ALONG_EDGE = 40

/** RGBA bytes of one photo tile */
export interface Pixels { width: number; height: number; data: ArrayLike<number> }
export type Load = (z: number, tx: number, ty: number) => Promise<Pixels>

/** How far a tunnel road starts before its mouth. The two directions of a road begin level with each other. */
export interface Lead {
  length: number
  /** Side of the other direction, seen when driving in: -1 left, 1 right, 0 if there is none */
  side: number
}

/** One connected tunnel */
interface Group {
  mouths: { color: Rgb | null; dist: Map<number, number> }[]
  /** Changes whenever a colour arrives */
  stamp: number
}

const linear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }

/** The median ignores cars and paint, as long as most samples are plain road. */
export function medianColor(samples: Rgb[]): Rgb | null {
  if (!samples.length) return null
  const middle = (k: number) => linear(samples.map((s) => s[k]!).sort((a, b) => a - b)[samples.length >> 1]!)
  return [middle(0), middle(1), middle(2)]
}

/** Gives tunnel roads the colour that the road has in the photo in front of each mouth, and the sides of bridges the colour of their edge. */
export class RoadColors {
  private readonly groups = new Map<Edge, Group>()
  private readonly sampled = new Map<number, Promise<Rgb | null>>()
  private readonly tiles = new Map<string, Promise<Pixels | null>>()
  private waiting = 0
  /** Colour at the edge of the bridges that meet at a node, once it is known */
  private readonly edges = new Map<number, { color: Rgb | null }>()
  private readonly mouths: number[] = []
  private readonly leads = new Map<number, Lead>()
  private readonly g: Graph
  private readonly proj: Projection
  private readonly load: Load

  constructor(g: Graph, proj: Projection, load: Load) {
    this.g = g
    this.proj = proj
    this.load = load
    g.byNode.forEach((ids, n) => { if (this.isMouth(ids)) this.mouths.push(n) })
  }

  /** Starts loading on the first call. Build again whatever used `at` or `side` when this number changes. */
  stamp(e: Edge): number {
    return e.bridge ? [e.a, e.b].filter((n) => this.edgeAt(n).color).length : this.group(e).stamp
  }

  /** Colour for the side of a bridge, taken from the edge of its lanes. Pieces that meet have the same colour there. */
  side(e: Edge, along: number): Rgb {
    const a = this.edgeAt(e.a).color, b = this.edgeAt(e.b).color, t = along / e.len
    if (!a || !b) return a ?? b ?? SLAB
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  }

  private edgeAt(node: number): { color: Rgb | null } {
    const known = this.edges.get(node)
    if (known) return known
    const { g } = this, found: { color: Rgb | null } = { color: null }, spots: [number, number][] = []
    this.edges.set(node, found)
    for (const id of g.byNode[node]!) {
      const e = g.edges[id]!
      if (!e.bridge) continue
      for (let d = 1; d < Math.min(e.len, ALONG_EDGE); d += 2) for (const side of [-1, 1]) for (const from of [0.4, 0.9]) {
        const s = e.a === node ? d : e.len - d, p = g.pointAt(e, s), o = side * (g.room(e, s, side) + CAR_HALF - from)
        spots.push([p.x - p.tz * o, p.z + p.tx * o])
      }
    }
    void this.median(spots).then((color) => { found.color = color })
    return found
  }

  private async median(spots: [number, number][]): Promise<Rgb | null> {
    return medianColor(await this.photo(spots))
  }

  /** What the photo shows at some spots, from 0 to 255. Empty where there is no photo. */
  async photo(spots: [number, number][]): Promise<Rgb[]> {
    this.waiting++
    const all = await Promise.all(spots.map(([x, z]) => this.pixel(x, z)))
    // The colours are kept, the photos are not needed again.
    if (!--this.waiting) this.tiles.clear()
    return all.filter((c) => c !== null)
  }

  /** Road colour at a spot in a tunnel: a blend of all its mouths, the closest one counting most. */
  at(e: Edge, along: number): Rgb {
    let total = 0, near = Infinity
    const sum: Rgb = [0, 0, 0]
    for (const { color, dist } of this.group(e).mouths) {
      const d = Math.min((dist.get(e.a) ?? Infinity) + along, (dist.get(e.b) ?? Infinity) + e.len - along)
      near = Math.min(near, d)
      if (!color) continue
      // Between two mouths this makes an even gradient.
      const w = 1 / Math.max(d, 0.01)
      total += w
      for (let k = 0; k < 3; k++) sum[k]! += color[k]! * w
    }
    if (!total) return ASPHALT
    const light = (DEEP + (1 - DEEP) * Math.exp(-near / GETS_DARK)) / total
    return [sum[0] * light, sum[1] * light, sum[2] * light]
  }

  /** The map can start the two directions of a road at different spots. This evens it out. */
  lead(node: number): Lead {
    const known = this.leads.get(node)
    if (known) return known
    const { g } = this, best: Lead = { length: 0, side: 0 }
    this.leads.set(node, best)
    // Tunnels are made of many pieces. Between two of them there is nothing to fade into.
    if (!this.isMouth(g.byNode[node]!)) return best
    best.length = HEAD_START
    const starts = (n: number) => g.byNode[n]!.map((id) => g.edges[id]!).filter((e) => e.tunnel).map((e) => {
      const at = e.a === n ? 0 : e.len, p = g.pointAt(e, at), s = e.a === n ? 1 : -1
      return { ...p, nx: p.tx * s, nz: p.tz * s, y: g.heightOn(e, at, p.x, p.z), half: e.half }
    })
    for (const me of starts(node)) for (const n of this.mouths) {
      if (n === node || Math.hypot(g.nodeX[n]! - me.x, g.nodeZ[n]! - me.z) > SIDE_BY_SIDE) continue
      for (const o of starts(n)) {
        const dx = o.x - me.x, dz = o.z - me.z
        const before = -(dx * me.nx + dz * me.nz), side = dz * me.nx - dx * me.nz
        if (me.nx * o.nx + me.nz * o.nz < 0.9 || Math.abs(o.y - me.y) > 1.5) continue
        if (Math.abs(side) > me.half + o.half + 3 || Math.abs(before) > LONGEST_LEAD) continue
        best.length = Math.max(best.length, before + HEAD_START)
        best.side = Math.sign(side)
      }
    }
    return best
  }

  private isMouth(ids: number[]): boolean {
    return ids.some((id) => this.g.edges[id]!.tunnel) && ids.some((id) => !this.g.edges[id]!.tunnel)
  }

  private group(e: Edge): Group {
    const known = this.groups.get(e)
    if (known) return known
    const { edges } = tunnelOf(this.g, e)
    const nodes = [...new Set(edges.flatMap((o) => [o.a, o.b]))].filter((n) => this.isMouth(this.g.byNode[n]!))
    const group: Group = { stamp: 0, mouths: nodes.map((n) => ({ color: null, dist: this.distances(n, edges) })) }
    for (const o of edges) this.groups.set(o, group)
    nodes.forEach((n, i) => void this.sample(n).then((color) => {
      if (!color) return
      group.mouths[i]!.color = color
      group.stamp++
    }))
    return group
  }

  /** Metres from a mouth to every node of its tunnel. */
  private distances(from: number, edges: Edge[]): Map<number, number> {
    const dist = new Map([[from, this.lead(from).length]])
    for (let changed = true; changed;) {
      changed = false
      for (const e of edges) for (const [a, b] of [[e.a, e.b], [e.b, e.a]] as const) {
        const d = (dist.get(a) ?? Infinity) + e.len
        if (d < (dist.get(b) ?? Infinity)) { dist.set(b, d); changed = true }
      }
    }
    return dist
  }

  private sample(node: number): Promise<Rgb | null> {
    let color = this.sampled.get(node)
    if (!color) {
      const { nodeX, nodeZ } = this.g
      const beside = this.mouths.filter((n) => Math.hypot(nodeX[n]! - nodeX[node]!, nodeZ[n]! - nodeZ[node]!) < SIDE_BY_SIDE)
      color = this.median(beside.flatMap((n) => this.spots(n)))
      this.sampled.set(node, color)
    }
    return color
  }

  /** Spots on the lanes in front of a mouth. */
  private spots(node: number): [number, number][] {
    const { g } = this, out: [number, number][] = [], seen = new Set<Edge>()
    const walk = (n: number, done: number) => {
      for (const id of g.byNode[n]!) {
        const e = g.edges[id]!
        if (e.tunnel || seen.has(e)) continue
        seen.add(e)
        for (let s = Math.max(0, FROM - done); s < e.len && done + s < TO; s += 1.5) {
          const p = g.pointAt(e, e.a === n ? s : e.len - s)
          // A bank above the road is what the photo shows there.
          if ((g.terrain.bank(p.x, p.z) ?? 0) > g.terrain.at(p.x, p.z) + 1) continue
          for (const t of [-0.5, -0.25, 0, 0.25, 0.5]) out.push([p.x - p.tz * t * e.half, p.z + p.tx * t * e.half])
        }
        if (done + e.len < TO) walk(e.a === n ? e.b : e.a, done + e.len)
      }
    }
    walk(node, 0)
    return out
  }

  private async pixel(x: number, z: number): Promise<Rgb | null> {
    const [tx, ty] = this.proj.tileAt(ZOOM, x, z), key = `${tx}/${ty}`
    let tile = this.tiles.get(key)
    if (!tile) this.tiles.set(key, (tile = this.load(ZOOM, tx, ty).catch(() => null)))
    const p = await tile
    if (!p) return null
    const [x0, z0] = this.proj.tileOrigin(ZOOM, tx, ty), size = this.proj.tileSize(ZOOM)
    const i = Math.min(p.width - 1, Math.floor(((x - x0) / size) * p.width))
    const j = Math.min(p.height - 1, Math.floor(((z - z0) / size) * p.height))
    const o = (j * p.width + i) * 4
    return [p.data[o]!, p.data[o + 1]!, p.data[o + 2]!]
  }
}

/** Reads photo tiles from the map server. */
export function photoLoader(url: string): Load {
  return async (z, tx, ty) => {
    const res = await fetch(url.replace('{z}', `${z}`).replace('{x}', `${tx}`).replace('{y}', `${ty}`))
    if (!res.ok) throw new Error(`tile ${res.status}`)
    const image = await createImageBitmap(await res.blob())
    const { width, height } = image
    const canvas = new OffscreenCanvas(width, height).getContext('2d')!
    canvas.drawImage(image, 0, 0)
    image.close()
    return canvas.getImageData(0, 0, width, height)
  }
}
