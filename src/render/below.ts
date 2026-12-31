import * as THREE from 'three'
import type { Edge, Graph } from '../core/graph.ts'
import { CAR_HALF } from '../core/outline.ts'
import { medianColor, type RoadColors } from './road-colors.ts'
import { Shape, type Rgb } from './structures.ts'

/** Bridges are wider in the photo than their lanes, because of pavements and railings */
const BESIDE = 6.5
/** The colours fade into the photo over this many metres */
const SOFT = 1.5
/** Distance between two cuts across the bridge */
const STEP = 4
const ACROSS = 10
/** Water is this dark in the photo, from 0 to 255, and varies this little. Trees are as dark, but never as smooth. */
const DARK = 72
const SMOOTH = 5
/** Beside a weir it can drop this far below the bridge, in metres */
const DROP = 5.5
const DROP_OVER = 24
/** Shadows can be dark and smooth too. So somewhere this share of the cuts within `NEARBY` metres has to look like water. From there it reaches as far as `REST` of them do. */
const SHARE = 0.5
const REST = 0.3
const NEARBY = 24
/** Shadows and boats hide the water close to a bridge, so it is looked for at several distances, in metres from the first clear ground */
const LOOK_AT = [0, 6, 12, 18, 24]
/** Quays and boats hide the water at the banks. It goes on for this many more cuts there, while the ground is as low. */
const TO_BANK = 3
const AS_LOW = 1.5
/** Clear ground is looked for this far from the bridge */
const FARTHEST = 60
/** Close to the ground the deck hides its own copy. The colours come in between these heights. */
const LOW = 1.5
const HIGH = 3.5

const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t) }

/**
 * The photo shows the bridge on the water, so it would be seen twice. This covers
 * the lower copy with the colour of the water beside the bridge. On land it would
 * only be a blur between sharp photos, so there the copy stays.
 */
export async function groundBelow(g: Graph, e: Edge, lift: number, colors: RoadColors): Promise<THREE.BufferGeometry | null> {
  const n = Math.max(1, Math.ceil(e.len / STEP)), rows: { x: number; z: number; alpha: number }[][] = []
  const lows: number[] = []
  /** For every cut and side: the groups of spots where water could be */
  const beside: [number, number][][][][] = []
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * e.len, p = g.pointAt(e, s), top = g.heightOn(e, s, p.x, p.z), low = g.terrain.at(p.x, p.z)
    const at = (o: number, on = 0) => [p.x - p.tz * o + p.tx * on, p.z + p.tx * o + p.tz * on] as [number, number]
    const reach = (side: number) => side * (g.room(e, s, side) + CAR_HALF + BESIDE), l = reach(-1), r = reach(1)
    lows.push(low)
    rows.push(Array.from({ length: ACROSS + 1 }, (_, k) => {
      const o = l + ((r - l) * k) / ACROSS, [x, z] = at(o)
      // Roads on an embankment are for driving.
      const road = Math.min(...g.near(x, z, 20).filter((v) => !v.bridge && !v.tunnel).map((v) => { const q = g.project(v, x, z); return q.d - g.kerb(v, q, x, z) }))
      return { x, z, alpha: smooth(0, SOFT, Math.min(o - l, r - o)) * smooth(LOW, HIGH, top - g.terrain.at(x, z)) * smooth(0.5, 3, road) }
    }))
    beside.push([-1, 1].map((side) => {
      if (top - low < LOW) return []
      for (let o = Math.abs(reach(side)) + 1; o < FARTHEST; o += 3) {
        const [x, z] = at(side * (o + 2))
        if (g.near(x, z, 25).some((v) => { const q = g.project(v, x, z); return v.bridge && q.d < g.room(v, q.along, q.side) + CAR_HALF + BESIDE + 2 })) continue
        for (let far = o; far < o + DROP_OVER; far += 4) if (Math.abs(g.terrain.at(...at(side * far)) - low) > DROP) return []
        // Further out it can be the river next to a bridge on land, but then the ground here is higher.
        const same = LOOK_AT.filter((far) => !far || Math.abs(g.terrain.at(...at(side * (o + far + 2))) - low) < AS_LOW)
        return same.map((far) => [0, 2, 4].flatMap((d) => [-2, -0.7, 0.7, 2].map((on) => at(side * (o + far + d), on))))
      }
      return []
    }))
  }
  const sides = await Promise.all([0, 1].map(async (side) => {
    // Colour of the water at each cut, where there is any
    const water = await Promise.all(beside.map(async (cut) => {
      for (const spots of cut[side]!) {
        const pixels = await colors.photo(spots)
        if (isWater(pixels)) return medianColor(pixels)
      }
      return null
    }))
    const near = water.map((_, i) => water.slice(Math.max(0, i - NEARBY / STEP), i + NEARBY / STEP + 1))
    const parts = near.map((c) => c.filter(Boolean).length / c.length), any = parts.some((v) => v >= SHARE)
    const wet = parts.map((v) => (any && v >= REST ? 1 : 0) as number)
    const sure = [...wet]
    for (const [from, by] of [[0, 1], [wet.length - 1, -1]] as const) for (let i = from, left = 0; wet[i] !== undefined; i += by) {
      // Walks away from the water it has just passed.
      if (sure[i]) { left = TO_BANK; continue }
      if (left-- > 0 && Math.abs(lows[i]! - lows[i - by]!) < AS_LOW) wet[i] = 1
      else left = 0
    }
    return near.map((_, i) => {
      // At the bank there may be none close by.
      const found = water.slice(Math.max(0, i - NEARBY / STEP - TO_BANK), i + NEARBY / STEP + TO_BANK + 1).filter((c) => c !== null)
      return {
        // Fades in from the bank
        share: Math.min(wet[i]!, ((wet[i - 1] ?? wet[i]!) + wet[i]! + (wet[i + 1] ?? wet[i]!)) / 3),
        color: [0, 1, 2].map((k) => found.reduce((sum, c) => sum + c[k]!, 0) / (found.length || 1)) as Rgb,
      }
    })
  }))
  const [left, right] = sides as [typeof sides[0], typeof sides[0]]
  if (!sides.some((side) => side.some((c) => c.share))) return null
  const shape = new Shape()
  let last: number[] | null = null
  rows.forEach((row, i) => {
    const l = left[i]!, r = right[i]!
    if (!l.share && !r.share) { last = null; return }
    const now = row.map(({ x, z, alpha }, k) => {
      // Where only one side is water, the change is below the middle of the bridge.
      const t = smooth(0.3, 0.7, k / ACROSS), part = t * r.share, all = part + (1 - t) * l.share
      const color = [0, 1, 2].map((c) => (all ? (r.color[c]! * part + l.color[c]! * (all - part)) / all : 0)) as Rgb
      return shape.point(x, g.terrain.at(x, z) * lift + 0.3, z, color, alpha * all)
    })
    if (last) for (let k = 0; k < ACROSS; k++) shape.quad(last[k]!, last[k + 1]!, now[k]!, now[k + 1]!)
    last = now
  })
  return shape.build()
}

/** Whether these pixels, from 0 to 255, could be water. One or two may show something else. */
export function isWater(pixels: Rgb[]): boolean {
  const light = pixels.map((c) => (c[0] + c[1] + c[2]) / 3).sort((a, b) => a - b), n = light.length
  return n > 8 && light[n >> 1]! < DARK && light[n - 2]! - light[1]! < SMOOTH
}

/** For all of them. The ground is coarser than this in places, and must not stick out. */
export const belowMaterial = new THREE.MeshBasicMaterial({
  vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -400,
})
