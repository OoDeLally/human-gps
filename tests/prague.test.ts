import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { prague } from '../src/cities/prague.ts'
import { Drive, wrapAngle } from '../src/core/drive.ts'
import { ribs } from '../src/core/footbridges.ts'
import type { CityData } from '../src/core/format.ts'
import { cityProjection } from '../src/core/geo.ts'
import { roadAt } from '../src/debug/teleport.ts'
import { g } from './bot.ts'

const ends: [number, number][] = []

describe('Prague', () => {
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
