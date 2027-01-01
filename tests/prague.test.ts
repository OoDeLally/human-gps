import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { prague } from '../src/cities/prague.ts'
import { Border } from '../src/core/border.ts'
import { Drive, WORLD_SPEED, wrapAngle } from '../src/core/drive.ts'
import { ribs } from '../src/core/footbridges.ts'
import type { CityData } from '../src/core/format.ts'
import { cityProjection } from '../src/core/geo.ts'
import { Banks, HANGS_AT } from '../src/core/banks.ts'
import { CAR_HALF } from '../src/core/outline.ts'
import { leanOf } from '../src/core/lean.ts'
import { PortalEdges } from '../src/core/portal-edges.ts'
import { between, findPlates, onRoad, opposite, plateWidth } from '../src/core/plates.ts'
import { roadAt } from '../src/debug/teleport.ts'
import { tunnelOf, HALFWAY, OUTSIDE, reachOutside } from '../src/core/portals.ts'
import { RoadWalls } from '../src/render/road-walls.ts'
import { isUnder, Structures } from '../src/render/structures.ts'
import { isFine } from '../src/render/tiles.ts'
import { g } from './bot.ts'

const ends: [number, number][] = []

it('draws no boundary walls for the streets on top of a tunnel', () => {
  const e = g.edges[8081]!, at = g.pointAt(e, 18), walls = new RoadWalls(g, 1)
  const d = new Drive(g, { edge: e.id, x: at.x, z: at.z, heading: 64 * Math.PI / 180 })
  walls.update(d, d.y, tunnelOf(g, e).portals, 0)
  const pos = walls.mesh.geometry.getAttribute('position'), seen = walls.mesh.geometry.getAttribute('seen')
  let own = 0, above = 0
  for (let i = 0; i < pos.count; i += 2) {
    const p = g.project(e, pos.getX(i), pos.getZ(i))
    if (p.along < 1 || p.along > e.len - 1) continue
    // The quay above runs right along the tunnel, so only the height tells them apart.
    const up = pos.getY(i) - g.heightOn(e, p.along, p.x, p.z)
    if (p.d < g.kerb(e, p, pos.getX(i), pos.getZ(i)) + 2.5 && up < 1.5) { own++; expect(seen.getX(i)).toBe(1) }
    if (up > 2.5) { above++; expect(seen.getX(i)).toBe(0) }
  }
  expect(own).toBeGreaterThan(40)
  expect(above).toBeGreaterThan(20)
})

it('has no tunnel that starts narrower than the road into it', () => {
  const steps: string[] = []
  g.byNode.forEach((ids, n) => {
    const all = ids.map((id) => g.edges[id]!), t = all.find((e) => e.tunnel), r = all.find((e) => !e.tunnel && !e.bridge)
    if (ids.length !== 2 || !t || !r) return
    const into = t.a === n ? 1 : -1, on = r.b === n ? 1 : -1
    for (const side of [-1, 1]) {
      const step = g.room(r, on > 0 ? r.len : 0, side * on) - g.room(t, into > 0 ? 0 : t.len, side * into)
      if (step > 0.15) steps.push(`${t.id} ${t.name}: ${step.toFixed(2)}`)
    }
  })
  // Two that have another tube right next to them
  expect(steps.length, steps.join(', ')).toBeLessThanOrEqual(2)
  // The underpass at nabrezi Edvarda Benese, where the road is wide on the right
  const e = g.edges.find((o) => o.tunnel && o.name === 'nábřeží Edvarda Beneše' && Math.abs(o.len - 42.5) < 0.1)!
  for (let s = 0; s < 6; s++) expect(g.room(e, s, 1)).toBeGreaterThan(4)
})

it('keeps the edge of a tunnel apart from the streets on top of it', () => {
  // The underpass at nabrezi Edvarda Benese. Stitched together, both edges go up and down all the time.
  const e = g.edges[8081]!
  for (const s of [5, 14.8, 25, 38]) {
    const border = new Border(g), p = g.pointAt(e, s)
    border.update(e, p.x, p.z)
    let spikes = 0
    for (const { points } of border.lines) points.forEach(([, y], i) => {
      const a = points[i - 1], b = points[i + 1]
      if (a && b && Math.abs(y - (a[1] + b[1]) / 2) > 0.5) spikes++
    })
    expect(spikes, `${s} m in`).toBeLessThan(8)
  }
})

it('keeps the foot of the glow level beside a retaining wall', () => {
  // Nabrezi Edvarda Benese: the lower road, seen from the street above
  const border = new Border(g), road = g.edges[20740]!
  border.update(g.edges[19717]!, -1278.5, -2115.1)
  let seen = 0
  for (const { points } of border.lines) points.forEach(([x, y, z], i) => {
    const q = g.project(road, x, z), before = points[i - 1]
    if (q.along < 1 || q.along > 38 || q.side > 0 || q.d > g.brink(road, q.along, -1) + 1.5 || Math.abs(y - g.heightOn(road, q.along, q.x, q.z)) > 2 || !before) return
    seen++
    // Nor does it bulge out onto the road.
    expect(q.d, `${q.along.toFixed(0)} m`).toBeGreaterThan(g.brink(road, q.along, -1) - 1.3)
    expect(Math.abs(y - before[1]), `${q.along.toFixed(0)} m`).toBeLessThan(0.6)
  })
  expect(seen).toBeGreaterThan(30)
})

it('lets the edge of a wall run out along the street above it', () => {
  // Nabrezi Edvarda Benese again: from the wall of the lower road over to the kerb of the upper street
  const all = new Banks(g.terrain, new PortalEdges(g))
  const e = g.near(-1278.5, -2115.1, 30).map((v) => ({ e: v, p: g.project(v, -1278.5, -2115.1) }))
    .filter((v) => Math.abs(g.heightOn(v.e, v.p.along, v.p.x, v.p.z) - 195.8) < 0.5).sort((a, b) => a.p.d - b.p.d)[0]!.e
  const edge = Array.from({ length: 11 }, (_, i) => {
    const s = 4 + i * 2, q = g.pointAt(e, s)
    let o = g.brink(e, s, 1) - 1
    while (o < 9 && (all.at(q.x - q.tz * o, q.z + q.tx * o)?.rise ?? 0) >= HANGS_AT) o += 0.1
    return o - g.brink(e, s, 1)
  })
  const text = edge.map((v) => v.toFixed(1)).join(' ')
  expect(edge[0]!, text).toBeGreaterThan(2)
  expect(Math.abs(edge.at(-1)!), text).toBeLessThan(0.8)
  // No corner on the way
  for (let i = 1; i < edge.length; i++) expect(Math.abs(edge[i]! - edge[i - 1]!), text).toBeLessThan(0.8)
})

it('ends the beam of a portal at its corner where there is no wall', () => {
  // On the river side of this underpass the ground is at road level up to the portal.
  const e = g.edges[8081]!, banks = new Banks(g.terrain, new PortalEdges(g)), a = g.pointAt(e, 0), road = g.heightOn(e, 0, a.x, a.z)
  const top = (s: number, o: number) => banks.at(a.x + a.tx * s - a.tz * o, a.z + a.tz * s + a.tx * o)!.top - road
  for (let o = -3; o <= 5.5; o += 0.5) expect(top(4, o), `beam ${o} m to the side`).toBeCloseTo(5.3, 0)
  for (let s = -5; s <= 2; s += 0.5) expect(top(s, 6), `${-s} m before the tunnel`).toBeLessThan(0.7)
  // The other side has one, and its edge stays level.
  for (let s = -5; s <= 3; s += 0.5) expect(top(s, -4.2), `wall ${-s} m before the tunnel`).toBeGreaterThan(4.9)
})

it('keeps lanes flat across in the whole city', () => {
  let spots = 0, leaning = 0, steep = 0
  for (const e of g.edges) {
    if (e.tunnel || e.bridge) continue
    // Away from junctions, where a street has to follow the slope of the other one
    for (let s = 14; s < e.len - 14; s += 6) {
      const p = g.pointAt(e, s), l = g.room(e, s, -1), r = g.room(e, s, 1)
      let tilt = 0
      for (let i = 0; i <= 4; i++) {
        const [a, b] = [-0.9, 0.9].map((d) => { const o = -l + (i / 4) * (l + r) + d; return g.heightOn(e, s, p.x - p.tz * o, p.z + p.tx * o) }) as [number, number]
        tilt = Math.max(tilt, Math.abs(a - b) / 1.8)
      }
      spots++
      if (tilt > 0.08) leaning++
      if (tilt > 0.3) steep++
    }
  }
  expect(spots).toBeGreaterThan(100000)
  // The rest is where the map has two levels almost on top of each other.
  expect(leaning / spots).toBeLessThan(0.005)
  expect(steep / spots).toBeLessThan(0.0005)
})

it('keeps the car level right beside a retaining wall', () => {
  const e = g.edges[6223]!, x = -1386.7, z = -2062.1, { along } = g.project(e, x, z), { tx, tz } = g.pointAt(e, along)
  expect(Math.abs(leanOf(g, e, along, x, z, -tz, tx))).toBeLessThan(0.051)
  // Across a street that climbs it still follows the hill.
  const hill = g.edges.find((o) => !o.bridge && !o.tunnel && o.len > 80 && Math.abs(g.nodeH[o.a]! - g.nodeH[o.b]!) / o.len > 0.1)!, p = g.pointAt(hill, hill.len / 2)
  expect(Math.abs(leanOf(g, hill, hill.len / 2, p.x, p.z, p.tx, p.tz))).toBeGreaterThan(0.06)
})

it('has straight walls beside streets, without the steps of the height grid', () => {
  // For every 24 m of wall: how far its middle is off from where it is in the metres around
  const wobbles: number[] = []
  for (const e of g.edges) {
    if (e.tunnel || e.bridge) continue
    for (const side of [-1, 1]) for (let s = 10; s + 24 < e.len; s += 24) {
      const line: number[] = []
      for (let i = 0; i <= 24; i++) {
        const p = g.pointAt(e, s + i), h = (o: number) => g.terrain.at(p.x - p.tz * o * side, p.z + p.tx * o * side)
        const from = g.brink(e, s + i, side) - 1, a = h(from), b = h(from + 6)
        if (Math.abs(b - a) < 2.2) break
        let o = from
        while (o < from + 6 && (h(o) - (a + b) / 2) * (b - a) < 0) o += 0.1
        line.push(o)
      }
      if (line.length < 25) continue
      const off = line.slice(4, -4).map((o, i) => Math.abs(o - line.slice(i, i + 9).reduce((a, b) => a + b) / 9))
      wobbles.push(off.reduce((a, b) => a + b) / off.length)
    }
  }
  expect(wobbles.length).toBeGreaterThan(1000)
  // It was 0.23 m, and two thirds of the walls, before they were smoothed.
  expect(wobbles.reduce((a, b) => a + b) / wobbles.length).toBeLessThan(0.12)
  expect(wobbles.filter((w) => w > 0.2).length / wobbles.length).toBeLessThan(0.08)
})

it('keeps a lane beside a retaining wall level, also far from the tunnel', () => {
  // The lower road of nabrezi Edvarda Benese. The normal grid smears the wall over it.
  const e = g.edges[6223]!
  for (const s of [55, 64, 75, 85]) {
    const p = g.pointAt(e, s), at = (o: number) => g.terrain.at(p.x - p.tz * o, p.z + p.tx * o)
    expect(Math.abs(at(4) - at(1)), `${s} m along`).toBeLessThan(0.3)
  }
})

it('draws the edge along a bumpy hillside without jumps in its height', () => {
  const e = g.edges[6223]!, border = new Border(g), p = g.pointAt(e, 64)
  border.update(e, -1434.5, -2036.5)
  const hill = border.lines.flatMap(({ points }) => points.slice(1).map((b, i) => [points[i]!, b] as const))
    .filter(([, [x, , z]]) => (x - p.x) * p.tz - (z - p.z) * p.tx > 8 && Math.abs((x - p.x) * p.tx + (z - p.z) * p.tz) < 35)
  expect(hill.length).toBeGreaterThan(50)
  for (const [a, b] of hill) expect(Math.abs(a[1] - b[1]), `at ${b[0].toFixed()}, ${b[2].toFixed()}`).toBeLessThan(0.3)
})

it('knows where the road goes in front of a tunnel mouth', () => {
  // From inside, the ground is only lit on that road. This one curves to the right on the way out.
  const e = g.edges[8081]!, m = g.pointAt(e, e.len)
  for (const far of [HALFWAY, OUTSIDE]) {
    const [left, right] = reachOutside(g, e, e.b, far)
    for (const [side, edge] of [[-1, left], [1, right]] as const) {
      const o = edge * side, x = m.x + m.tx * far - m.tz * o, z = m.z + m.tz * far + m.tx * o
      const past = Math.min(...g.near(x, z, 15).filter((r) => !r.tunnel && Math.abs(g.terrain.at(x, z) - g.heightOn(e, e.len, m.x, m.z)) < 2).map((r) => { const q = g.project(r, x, z); return Math.abs(q.d - g.room(r, q.along, q.side) - CAR_HALF) }))
      expect(past, `${far} m out, ${side < 0 ? 'left' : 'right'}`).toBeLessThan(0.5)
    }
  }
})

it('has no pit in the square on top of an underpass', () => {
  // The scan has no bridges, so it fell through to the road below Cechuv most.
  const e = g.edges[8081]!
  for (let s = 8; s <= 34; s++) for (const side of [-1, 1]) for (let o = 0; o <= g.brink(e, s, side); o++) {
    const p = g.pointAt(e, s), h = g.terrain.at(p.x - p.tz * o * side, p.z + p.tx * o * side) - g.heightOn(e, s, p.x, p.z)
    expect(h, `${s} m in, ${o * side} m to the side`).toBeGreaterThan(3.5)
  }
})

it('has no ditch between a street and the lower road next to it', () => {
  // Nabrezi Edvarda Benese, where the road out of the underpass comes up again
  const near = g.near(-1268.3, -2118.6, 30).map((e) => ({ e, p: g.project(e, -1268.3, -2118.6) }))
  const { e, p } = near.filter((v) => Math.abs(g.heightOn(v.e, v.p.along, v.p.x, v.p.z) - 195.5) < 0.5).sort((a, b) => a.p.d - b.p.d)[0]!
  expect(p.d).toBeLessThan(2)
  // The middle of the slope towards the river
  const walls = Array.from({ length: 7 }, (_, i) => {
    const q = g.pointAt(e, 15 + i * 3), h = (o: number) => g.terrain.at(q.x - q.tz * o, q.z + q.tx * o)
    let o = 0
    while (o < 12 && h(o) > (h(0) + h(12)) / 2) o += 0.1
    return o
  })
  expect(Math.min(...walls), walls.join(' ')).toBeGreaterThan(4)
  for (let i = 1; i < walls.length; i++) expect(Math.abs(walls[i]! - walls[i - 1]!), walls.join(' ')).toBeLessThan(2.2)
})

it('gives an underpass straight walls and a straight portal', () => {
  const banks = new Banks(g.terrain, new PortalEdges(g)), tunnel = g.edges[8081]!, road = g.edges[6223]!
  const hangs = (x: number, z: number) => (banks.at(x, z)?.rise ?? 0) >= HANGS_AT
  // The portal, looked for from the road into the tunnel
  const m = g.pointAt(tunnel, 0), portal = [-2, -1, 0, 1, 2, 3, 4].map((o) => {
    let s = -8
    while (s < 12 && !hangs(m.x + m.tx * s - m.tz * o, m.z + m.tz * s + m.tx * o)) s += 0.1
    return s
  })
  expect(Math.max(...portal) - Math.min(...portal)).toBeLessThan(0.5)
  expect(Math.min(...portal)).toBeGreaterThan(3)
  // Its beam is level, and the wall that leads to it has no dents.
  const beam = [-2, -1, 0, 1, 2, 3, 4].map((o, i) => { const s = portal[i]! + 0.1; return banks.at(m.x + m.tx * s - m.tz * o, m.z + m.tz * s + m.tx * o)!.top })
  expect(Math.max(...beam) - Math.min(...beam)).toBeLessThan(0.15)
  const tops = Array.from({ length: 12 }, (_, i) => {
    const p = g.pointAt(road, 148 + i * 2), o = g.brink(road, 148 + i * 2, -1) + 0.6
    return banks.at(p.x + p.tz * o, p.z - p.tx * o)!.top
  })
  for (let i = 1; i < tops.length - 1; i++) expect(Math.abs(tops[i]! - (tops[i - 1]! + tops[i + 1]!) / 2)).toBeLessThan(0.12)
  // The wall towards the quay follows the surveyed kerb, from where it is high enough to have an edge.
  for (let s = 148; s < 170; s += 3) {
    const p = g.pointAt(road, s), kerb = g.brink(road, s, -1)
    let o = 0
    while (o < 12 && !hangs(p.x + p.tz * o, p.z - p.tx * o)) o += 0.1
    expect(Math.abs(o - kerb), `at ${s} m`).toBeLessThan(1)
  }
})

it('fades boundary walls in and out', () => {
  const e = g.edges[6223]!, left = g.edges[18858]!, walls = new RoadWalls(g, 1)
  const d = new Drive(g, { edge: e.id, ...g.pointAt(e, 72), heading: 64 * Math.PI / 180 })
  const go = (s: number, dt: number) => { const p = g.pointAt(e, s); d.x = p.x; d.z = p.z; walls.update(d, d.y, null, dt) }
  /** How visible the walls are on both sides of the road, and at the far side of the other branch */
  const look = () => {
    const pos = walls.mesh.geometry.getAttribute('position'), seen = walls.mesh.geometry.getAttribute('seen')
    const own: number[] = [], other: number[] = []
    for (let i = 0; i < pos.count; i += 2) {
      const x = pos.getX(i), z = pos.getZ(i), p = g.project(e, x, z), q = g.project(left, x, z)
      if (p.along < 75 || p.along > 110) continue
      if (Math.abs(g.shape!.depth(e, p.along, x, z)) < 1) own.push(seen.getX(i))
      else if (p.d > 12 && Math.abs(q.d - g.kerb(left, q, x, z)) < 2) other.push(seen.getX(i))
    }
    return { own, other }
  }
  go(72, 0)
  expect(look().other.length).toBeGreaterThan(20)
  expect(look().other.every((v) => v === 1)).toBe(true)
  // The fork is now too far back, and the other branch no longer counts.
  go(88, 0.1)
  expect(look().other.length).toBeGreaterThan(20)
  for (const v of look().other) expect(v).toBeCloseTo(0.75, 5)
  expect(look().own.filter((v) => v === 1).length).toBeGreaterThan(40)
  go(88, 0.5)
  expect(look().other.every((v) => v === 0)).toBe(true)
  // And back again
  go(72, 0.1)
  expect(Math.max(...look().other)).toBeCloseTo(0.25, 5)
  go(72, 0.5)
  expect(look().own.every((v) => v === 1)).toBe(true)
})

describe('street name signs', () => {
  const plates = findPlates(g)
  const around = (x: number, z: number, r: number) => plates.filter((p) => Math.hypot(p.x - x, p.z - z) < r)

  it('stand around the crossing at Čechův most, not inside of it', () => {
    const here = around(-1300, -2110, 110), bridge = here.filter((p) => p.name === 'Čechův most')
    expect(new Set(here.map((p) => p.name))).toEqual(new Set(['Čechův most', 'nábřeží Edvarda Beneše']))
    expect(bridge.length).toBeGreaterThan(0)
    // The short piece of road between the two lines of the quay used to have one.
    for (const p of bridge) expect(Math.hypot(p.x + 1308, p.z + 2096)).toBeGreaterThan(15)
  })

  it('do not stand in each other or on a road', () => {
    const cells = new Map<string, typeof plates>()
    const key = (x: number, z: number) => `${Math.floor(x / 50)},${Math.floor(z / 50)}`
    for (const p of plates) cells.set(key(p.x, p.z), [...(cells.get(key(p.x, p.z)) ?? []), p])
    const near = (x: number, z: number) => [-50, 0, 50].flatMap((i) => [-50, 0, 50].flatMap((j) => cells.get(key(x + i, z + j)) ?? []))
    const crossed = plates.filter((p) => near(p.x, p.z).some((q) => q !== p && between(p, q) < 1))
    expect(crossed.length / plates.length).toBeLessThan(0.002)
    expect(plates.filter((p) => onRoad(g, p.x, p.z))).toEqual([])
  })

  it('show only the one across the street from the car', () => {
    const [p] = around(-1300, -2110, 110).filter((p) => p.name === 'Čechův most'), q = p!.mate!
    expect(q.name).toBe('Čechův most')
    expect(q.mate).toBe(p)
    const [north, south] = p!.z < q.z ? [p!, q] : [q, p!]
    const one = (x: number, z: number, now: typeof p | null) => [opposite(p!, q, x, z, now ?? null), opposite(q, p!, x, z, now ?? null)]
    // On the quay, before and after the bridge
    const quay = [-1342.9, -2080.5] as const, mid = [(p!.x + q.x) / 2, (p!.z + q.z) / 2] as const
    const far = one(...quay, null)[0]!, other = far === p ? q : p!
    expect(Math.hypot(far.x - quay[0], far.z - quay[1])).toBeGreaterThan(Math.hypot(other.x - quay[0], other.z - quay[1]))
    expect(one(...quay, other)).toEqual([far, far])
    // On the bridge nothing changes, and past it it is the other one.
    for (const now of [north, south]) expect(one(...mid, now)).toEqual([now, now])
    expect(one(2 * mid[0] - quay[0], 2 * mid[1] - quay[1], far)).toEqual([other, other])
  })

  it('name every street', () => {
    const named = new Set(plates.map((p) => p.name))
    const streets = new Set(g.edges.filter((e) => e.name && !e.tunnel).map((e) => e.name!))
    expect([...streets].filter((s) => !named.has(s)).length).toBeLessThanOrEqual(2)
    expect(plateWidth('Čechův most')).toBeGreaterThan(plateWidth('Růžová'))
  })
})

describe('Prague', () => {
  it('keeps the shape of the ground when a sharper photo comes in', () => {
    const proj = cityProjection(prague.bbox), seen = new Set<boolean>()
    for (const e of g.edges) {
      const p = g.pointAt(e, e.len / 2)
      // The three sharpest photos. Bigger tiles are only used far from the car.
      const fine = [18, 19, 20].map((z) => isFine(proj, g.terrain, z, ...proj.tileAt(z, p.x, p.z)))
      expect(new Set(fine).size, `${e.name} at ${p.x.toFixed()},${p.z.toFixed()}`).toBe(1)
      seen.add(fine[0]!)
    }
    expect(seen.size).toBe(2)
  })

  it('has believable hills', () => {
    const river = g.edges.filter((e) => e.name === 'Smetanovo nábřeží')[0]!
    const hill = g.edges.filter((e) => e.name === 'Loretánské náměstí')[0]!
    const h = (e: typeof river) => g.terrain.at(e.pts[0]!, e.pts[1]!)
    expect(h(river)).toBeGreaterThan(180)
    expect(h(hill) - h(river)).toBeGreaterThan(60)
  })

  it('stays level in front of the tunnel at Tesnov, next to the bridge ramp', () => {
    const [x, z] = cityProjection(prague.bbox).fromLonLat(14.437682, 50.09393)
    const road = roadAt(g, x, z, 187)!
    const heights = Array.from({ length: 21 }, (_, i) => { const p = g.pointAt(road, road.len - i); return g.terrain.at(p.x, p.z) })
    expect(road.name).toBe('Těšnovský tunel')
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(1)
    // The road above keeps its height, only a few metres further on.
    expect(g.terrain.at(x - 30, z + 4)).toBeGreaterThan(191)
  })

  it('hangs the footbridge at nábřeží Ludvíka Svobody high above the road', () => {
    const city = JSON.parse(readFileSync('public/cities/prague/city.json', 'utf8')) as CityData
    expect(city.footbridges).toHaveLength(prague.footbridges.length)
    const all = ribs(city.footbridges[0]!), m = all[Math.floor(all.length / 2)]!
    expect(m.y - g.terrain.at((m.left[0] + m.right[0]) / 2, (m.left[1] + m.right[1]) / 2)).toBeGreaterThan(5)
  })

  it('lets you into that tunnel from every lane', () => {
    const [x, z] = cityProjection(prague.bbox).fromLonLat(14.437682, 50.09393)
    const road = roadAt(g, x, z, 187)!, p = g.pointAt(road, road.len - 25)
    for (const side of [-5, -2.5, 0, 2.5, 5]) for (const angle of [-0.25, 0, 0.25]) {
      const d = new Drive(g, { x: p.x - p.tz * side, z: p.z + p.tx * side, heading: Math.atan2(p.tx, -p.tz) + angle, edge: road.id })
      d.policed = false
      let top = 0
      for (let i = 0; i < 60 * 6; i++) { d.step(1 / 60, { steer: 0, gas: true, brake: false, handbrake: false }); top = Math.max(top, d.y) }
      expect(d.edge.tunnel, `from ${side} at ${angle}`).toBe(true)
      expect(top).toBeLessThan(188.5)
    }
  })

  // Both roads leave the city further on, and used to be dropped as dead ends.
  it.each([['left', -1], ['right', 1]] as const)('lets you take the %s branch on Barrandovsky most', (_, side) => {
    const [x, z] = cityProjection(prague.bbox).fromLonLat(14.40779, 50.03805)
    const road = roadAt(g, x, z, 199.5)!
    const p = g.project(road, x, z), at = g.pointAt(road, p.along)
    const d = new Drive(g, { x: p.x, z: p.z, heading: Math.atan2(at.tx, -at.tz), edge: road.id })
    const seen = new Set([road.id])
    for (let i = 0; i < 60 * 12; i++) {
      // Follow the road, and pick the wanted side wherever it splits.
      const e = d.edge, q = g.project(e, d.x, d.z), look = Math.min(14, e.len - q.along)
      const next = look < 14 ? g.byNode[e.b]!.map((id) => g.edges[id]!).filter((o) => o.a === e.b) : []
      const ahead = next.map((o) => g.pointAt(o, 14 - look)).concat(next.length ? [] : [g.pointAt(e, q.along + look)])
      // Before a split, keep to that side of the road like a driver picking a lane.
      const lane = next.length > 1 ? side * 2 : 0
      const turn = ahead.map((t) => wrapAngle(Math.atan2(t.x - t.tz * lane - d.x, -(t.z + t.tx * lane - d.z)) - d.heading)).sort((a, b) => (a - b) * -side)[0]!
      expect(d.step(1 / 60, { steer: Math.max(-1, Math.min(1, turn * 4)), gas: true, brake: false, handbrake: false })).toBe('none')
      seen.add(d.edge.id)
    }
    expect(d.driven).toBeGreaterThan(200)
    // The left branch is the main road, the right one is the exit ramp.
    const names = [...seen].map((id) => g.edges[id]!)
    expect(names.some((e) => e.cls === 0)).toBe(true)
    ends.push([d.x, d.z])
    if (ends.length === 2) expect(Math.hypot(ends[0]![0] - ends[1]![0], ends[0]![1] - ends[1]![1])).toBeGreaterThan(20)
  })
})

it('both directions of Hlávkův most lie at the same height', () => {
  const a = g.edges.filter((e) => e.bridge && e.name === 'Hlávkův most' && e.twins.length)
  expect(a.length).toBeGreaterThan(2)
  let checked = 0
  for (const e of a) for (let s = 1; s < e.len; s += 4) {
    const m = g.middle(e, s)
    if (!m?.other.bridge) continue
    const p = g.pointAt(e, s), x = p.x - p.tz * m.offset, z = p.z + p.tx * m.offset
    const q = g.project(m.other, x, z)
    expect(Math.abs(g.heightOn(e, s, x, z) - g.heightOn(m.other, q.along, x, z))).toBeLessThan(0.1)
    checked++
  }
  expect(checked).toBeGreaterThan(50)
})

it('keeps both halves of a bridge solid at its end, and opens it from below', () => {
  const under = (id: string, on: string, x: number, z: number) => {
    const bridges = g.edges.filter((e) => e.bridge && e.name === id && g.project(e, x, z).d < 20)
    const road = g.near(x, z, 20).filter((e) => !e.bridge && e.name === on).sort((a, b) => g.project(a, x, z).d - g.project(b, x, z).d)[0]!
    const p = g.project(road, x, z), y = g.heightOn(road, p.along, x, z)
    expect(bridges.length).toBeGreaterThan(0)
    return bridges.map((e) => isUnder(g, e, road, x, z, y))
  }
  expect(under('Hlávkův most', 'Wilsonova', 157.2, -2118.7)).not.toContain(true)
  expect(under('Jiráskův most', 'Nábřežní', -1846, -29)).toContain(true)
})

it('has no dip in the street in front of a bridge', () => {
  // The bank of the river used to pull this end down by 2 m.
  const e = g.edges.find((o) => o.bridge && o.name === 'Hlávkův most' && g.project(o, 142.2, -2230.6).d < 10)!
  const heights: number[] = []
  for (let z = -2222; z >= -2260; z -= 2) {
    const on = g.near(142, z, 15).filter((o) => o.name === e.name || !o.bridge).sort((a, b) => g.project(a, 142, z).d - g.project(b, 142, z).d)[0]!
    heights.push(g.heightOn(on, g.project(on, 142, z).along, 142, z))
  }
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.8)
  for (let i = 1; i < heights.length; i++) expect(Math.abs(heights[i]! - heights[i - 1]!)).toBeLessThan(0.25)
})

it('keeps a street above a tunnel road on its own ground', () => {
  // Wilsonova runs along the way into Těšnovský tunel, 5 m further down.
  const e = g.near(165.2, -2106.8, 10).find((o) => o.name === 'Wilsonova' && !o.bridge && g.project(o, 165.2, -2106.8).d < 5)!
  const p = g.project(e, 165.2, -2106.8), y = g.heightOn(e, p.along, p.x, p.z)
  expect(g.terrain.at(165.2, -2106.8)).toBeLessThan(y - 1)
  expect(Math.abs(g.heightOn(e, p.along, 165.2, -2106.8) - y)).toBeLessThan(0.3)
  for (let s = 46; s < 70; s += 2) expect(g.room(e, s, 1)).toBeLessThan(4.5)
})

it('keeps Wilsonova level on its deck, which the map does not know', () => {
  // The bare ground dips to 186 m here. The road is at 191 m.
  const path = [[150.9, -2011.5], [158.5, -1979.2], [164.5, -1953.4]] as const
  for (const [x, z] of path) {
    const e = g.near(x, z, 10).filter((o) => o.name === 'Wilsonova').sort((a, b) => g.project(a, x, z).d - g.project(b, x, z).d)[0]!
    expect(e.raised, `${x}, ${z}`).toBe(true)
    const h = g.heightOn(e, g.project(e, x, z).along, x, z)
    expect(h).toBeGreaterThan(190.8)
    expect(h).toBeLessThan(192.2)
  }
})

it('leaves streets below trees on the ground', () => {
  for (const name of ['Horoměřická', 'Na Krocínce', 'Na Hubálce']) {
    const roads = g.edges.filter((e) => e.name === name)
    expect(roads.length).toBeGreaterThan(0)
    expect(roads.some((e) => e.raised), name).toBe(false)
  }
})

it('has no steep step on a raised road', () => {
  for (const e of g.edges.filter((o) => o.raised)) for (let s = 4; s < e.len; s += 4) {
    const [a, b] = [s - 4, s].map((v) => { const p = g.pointAt(e, v); return g.heightOn(e, v, p.x, p.z) }) as [number, number]
    expect(Math.abs(a - b) / 4, `${e.name} ${e.id} at ${s}`).toBeLessThan(0.25)
  }
})

it('draws no edge across the start of a bridge', () => {
  const e = g.near(162.3, -2114.9, 10).find((o) => o.name === 'Wilsonova' && (!o.bridge || o.raised) && g.project(o, 162.3, -2114.9).d < 5)!
  const bridges = g.edges.filter((o) => o.bridge && o.name === 'Hlávkův most')
  const border = new Border(g)
  border.update(e, 162.3, -2114.9)
  expect(border.lines.length).toBeGreaterThan(0)
  for (const l of border.lines) for (const [x, , z] of l.points) for (const b of bridges) {
    const p = g.project(b, x, z)
    if (p.along > 2 && p.along < b.len - 2) expect(p.d).toBeGreaterThan(g.room(b, p.along, p.side) - 0.3)
  }
})

it('follows the kerbs on Wilsonova, over the tram tracks and onto the ramp', () => {
  const e = g.near(164.5, -1953.4, 10).find((o) => o.name === 'Wilsonova' && g.project(o, 164.5, -1953.4).d < 2)!
  const border = new Border(g)
  border.update(e, 164.5, -1953.4)
  const gap = (x: number, z: number) => Math.min(...border.lines.flatMap((l) => l.points.map(([a, , b]) => Math.hypot(a - x, b - z))))
  // Corners of the surveyed kerb: the median, the outside of the ramp, and the inside of the ramp
  for (const [x, z] of [[166.7, -1958.3], [169.2, -1942.5], [171.1, -1933.2], [172, -1928.8], [157.7, -1929], [160.1, -1919.2], [148.1, -1953], [144.2, -1955.3]] as const)
    expect(gap(x, z), `${x}, ${z}`).toBeLessThan(1.3)
  // The striped area between the street and the ramp is open.
  for (const [x, z] of [[161, -1938], [157, -1940], [153, -1944]] as const) expect(gap(x, z), `${x}, ${z}`).toBeGreaterThan(2)
})

it('has no step between Wilsonova and the ramp that leaves it', () => {
  // Spots on the striped area, which belongs to both decks
  for (const [x, z] of [[156, -1992], [155, -1989], [154, -1986.5]] as const) {
    const heights = g.near(x, z, 15).filter((e) => e.bridge).map((e) => ({ e, p: g.project(e, x, z) }))
      .filter(({ e, p }) => p.along > 0.1 && p.along < e.len - 0.1 && p.d < g.kerb(e, p, x, z)).map(({ e, p }) => g.heightOn(e, p.along, x, z))
    expect(heights.length, `${x}, ${z}`).toBeGreaterThan(1)
    expect(Math.max(...heights) - Math.min(...heights), `${x}, ${z}`).toBeLessThan(0.1)
  }
})

it('stops the car along the outside of the curved ramp, not in waves beside it', () => {
  const e = g.near(143.2, -1973.7, 10).find((o) => o.bridge && g.project(o, 143.2, -1973.7).d < 3)!
  const border = new Border(g)
  border.update(e, 143.2, -1973.7)
  for (let s = 0; s < 20; s++) {
    const p = g.pointAt(e, s), o = g.brink(e, s, 1), x = p.x - p.tz * o, z = p.z + p.tx * o
    const gap = Math.min(...border.lines.flatMap((l) => l.points.map(([a, , b]) => Math.hypot(a - x, b - z))))
    // There is about one point per metre, so up to half a metre is along the line.
    expect(gap, `at ${s} m`).toBeLessThan(0.6)
  }
})

it('has no dent in the kerb where Wilsonova goes onto the bridge at a flat angle', () => {
  const kerb = (x: number, z: number) => {
    const e = g.near(x, z, 10).find((o) => o.name === 'Wilsonova' && g.project(o, x, z).d < 1)!
    return g.brink(e, g.project(e, x, z).along, -1)
  }
  // The survey has the kerb about 3.7 m from the middle all along here.
  for (const [x, z] of [[162.9, -1958.8], [163.4, -1954.8], [163.7, -1952.9], [164.4, -1949]] as const) expect(kerb(x, z), `${x}, ${z}`).toBeGreaterThan(3.45)
  // The outside of the ramp, high above another street
  const e = g.near(157.5, -1935.2, 10).find((o) => o.bridge && o.name !== 'Wilsonova' && g.project(o, 157.5, -1935.2).d < 0.5)!
  expect(g.brink(e, g.project(e, 157.5, -1935.2).along, 1)).toBeLessThan(4)
})

it('leaves no hole between the two halves of a bridge', () => {
  const e = g.near(168.2, -1297.2, 10).find((o) => o.name === 'Wilsonova' && g.project(o, 168.2, -1297.2).d < 2)!
  const decks = new Structures(g, 1.5, null as never, null as never)
  for (let s = 20; s < e.len - 20; s += 10) {
    const { offset, other, at } = g.middle(e, s)!, p = g.pointAt(e, s)
    const back = Math.sign((p.x - at.x) * -at.tz + (p.z - at.z) * at.tx)
    expect(decks.reach(e, s, Math.sign(offset)) + decks.reach(other, at.along, back), `at ${s} m`).toBeGreaterThan(2 * Math.abs(offset))
  }
})

it.each([['west', -1350.4, -2077.3], ['east', -611, -2275]] as const)('keeps the wall between the underpass at Čechův or Štefánikův most and the street above, %s', (_, x, z) => {
  // Both directions start side by side. Then one goes down, and the other stays 5 m above it.
  const e = g.near(x, z, 60).filter((o) => o.name === 'nábřeží Edvarda Beneše' && !o.tunnel && g.byNode[o.b]!.some((id) => g.edges[id]!.tunnel))
    .sort((a, b) => g.project(a, x, z).d - g.project(b, x, z).d)[0]!
  expect(e).toBeDefined()
  for (let s = e.len - 20; s < e.len; s += 2) {
    const p = g.pointAt(e, s), at = (o: number) => g.terrain.at(p.x - p.tz * o, p.z + p.tx * o)
    expect(g.brink(e, s, -1), `edge at ${s}`).toBeLessThan(3.5)
    for (const o of [-10, -12, -14]) expect(at(o) - at(0), `street above at ${s}`).toBeGreaterThan(3.5)
  }
  // The edge is one line on each side, not loops around pieces of the street above.
  const border = new Border(g), p = g.pointAt(e, e.len - 15)
  border.update(e, p.x, p.z)
  expect(border.lines.filter((l) => l.closed)).toHaveLength(0)
})

it('never pairs a street in front of a tunnel with one at another level', () => {
  let pairs = 0
  for (const e of g.edges) for (const id of e.twins) {
    const o = g.edges[id]!
    if (e.tunnel || e.bridge || o.tunnel || o.bridge || ![e.a, e.b].some((n) => g.byNode[n]!.some((i) => g.edges[i]!.tunnel))) continue
    pairs++
    for (let s = 1; s < e.len; s += 5) {
      const p = g.pointAt(e, s), m = g.middle(e, s)
      if (m?.other === o) expect(Math.abs(g.heightOn(o, m.at.along, m.at.x, m.at.z) - g.heightOn(e, s, p.x, p.z)), `${e.name} ${e.id}`).toBeLessThan(3.1)
    }
  }
  expect(pairs).toBeGreaterThan(8)
})

it('stops the car at a thin island without throwing it back', () => {
  // At nabrezi Edvarda Benese the two lanes meet 67 m further back, and a barrier starts right behind the island.
  const from = (x: number, z: number, heading: number) => {
    const d = new Drive(g, { edge: 18858, x, z, heading: heading * Math.PI / 180 })
    let jump = 0
    for (let i = 0; i < 150; i++) {
      const ox = d.x, oz = d.z, v = Math.abs(d.speed)
      d.step(1 / 60, { steer: 0, gas: true, brake: false, handbrake: false })
      jump = Math.max(jump, Math.hypot(d.x - ox, d.z - oz) - Math.max(v, Math.abs(d.speed)) * WORLD_SPEED / 60)
    }
    return { d, jump }
  }
  const { d, jump } = from(-1440.4, -2043.3, 107)
  expect(jump).toBeLessThan(0.3)
  expect(d.edge.id).toBe(18858)
  // Before the tip of the island it is one road, and the car can change over.
  const e = g.edges[18858]!, open = g.pointAt(e, 30)
  const over = from(open.x, open.z, Math.atan2(open.tx, -open.tz) * 180 / Math.PI + 25)
  expect(over.jump).toBeLessThan(0.3)
  expect(over.d.edge.id).toBe(6223)
  // Other ways into it, also right into the tip of the barrier
  for (const [s, turn] of [[50, 25], [58, 15], [58, 40], [62, 25], [66, 60], [90, 160]] as const) {
    const p = g.pointAt(e, s), heading = Math.atan2(p.tx, -p.tz) * 180 / Math.PI + turn
    expect(from(p.x, p.z, heading).jump, `${s} m, ${turn} degrees`).toBeLessThan(0.5)
  }
})

it('follows the real corners above the underpass at Cechuv most', () => {
  // The survey draws the underpass right across the junction, and that made the edge bulge out by metres.
  const border = new Border(g)
  border.update(g.edges[18876]!, -1321.8, -2093.8)
  const edge = border.lines.flatMap((l) => l.points.filter((p) => p[1] > 195))
  for (const [x, z] of [[-1324.4, -2087.6], [-1327.4, -2089.2], [-1310, -2090], [-1308.6, -2098.1]] as const)
    expect(Math.min(...edge.map((p) => Math.hypot(p[0] - x, p[2] - z))), `${x}, ${z}`).toBeLessThan(2)
})

it('has no gap in the edge of a street above a tunnel mouth', () => {
  // The underpass at Cechuv most. Its own edge used to take over that of the street above, right over the portal.
  // These are spots on the surveyed kerb.
  for (const id of [21443, 18877, 18876, 18868, 18862]) {
    const e = g.edges[id]!, border = new Border(g), p = g.pointAt(e, 3)
    border.update(e, p.x, p.z)
    expect(border.roads.some((r) => r.id === 8081)).toBe(true)
    const street = border.lines.flatMap((l) => l.points.filter((q) => q[1] > 195.5))
    for (const [x, z] of [[-1337.7, -2089.9], [-1338.6, -2089.5], [-1339.5, -2089.1]] as const)
      expect(Math.min(...street.map((q) => Math.hypot(q[0] - x, q[2] - z))), `${x}, ${z} from ${id}`).toBeLessThan(1)
  }
})

it('keeps the ground off the lanes between the last street and the portal of a tunnel', () => {
  // The map starts a tunnel a few metres before its portal. At Cechuv most a slope lay over the left lane there.
  const mouths = [[6223, 8081, 1], [20740, 8081, -1]] as const
  for (const [street, tunnel, k] of mouths) {
    const e = g.edges[tunnel]!, road = g.edges[street]!
    expect([road.a, road.b]).toContain(k > 0 ? e.a : e.b)
    for (let s = 0; s <= 2.5; s += 0.5) for (const side of [-1, 1]) {
      const along = k > 0 ? s : e.len - s, p = g.pointAt(e, along), h = g.heightOn(e, along, p.x, p.z)
      for (let o = 0; o < g.brink(e, along, side) - 0.2; o += 0.4)
        expect(g.terrain.at(p.x - p.tz * o * side, p.z + p.tx * o * side) - h, `${street}: ${s} m in, ${o * side} m to the side`).toBeLessThan(0.35)
    }
  }
})

it('keeps a street above a tunnel mouth from dipping into the cut below it', () => {
  for (const id of [18858, 18868, 22155, 13610, 11206]) {
    const e = g.edges[id]!, at = (s: number) => { const p = g.pointAt(e, s); return g.heightOn(e, s, p.x, p.z) }
    for (let s = 0.5; s <= e.len; s += 0.5) expect(Math.abs(at(s) - at(s - 0.5)), `${id} at ${s}`).toBeLessThan(0.35)
  }
})
