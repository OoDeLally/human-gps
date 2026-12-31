import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { prague } from '../src/cities/prague.ts'
import { Border } from '../src/core/border.ts'
import { Drive, wrapAngle } from '../src/core/drive.ts'
import { ribs } from '../src/core/footbridges.ts'
import type { CityData } from '../src/core/format.ts'
import { cityProjection } from '../src/core/geo.ts'
import { roadAt } from '../src/debug/teleport.ts'
import { isUnder, Structures } from '../src/render/structures.ts'
import { isFine } from '../src/render/tiles.ts'
import { g } from './bot.ts'

const ends: [number, number][] = []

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
