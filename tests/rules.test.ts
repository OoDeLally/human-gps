import { describe, expect, it } from 'vitest'
import { cityProjection } from '../src/core/geo.ts'
import { parseLocations } from '../src/debug/locations.ts'
import { Drive } from '../src/core/drive.ts'
import { FLAG, type PackedEdge } from '../src/core/format.ts'
import { Graph } from '../src/core/graph.ts'
import { noEntries } from '../src/core/no-entry.ts'
import { CAR_HALF, roadOutline } from '../src/core/outline.ts'
import { openness, tunnelOf } from '../src/core/portals.ts'
import { shortestRoute } from '../src/core/routing.ts'
import { Terrain } from '../src/core/terrain.ts'

// A 200 m square. Bottom, right and top are two-way, the left side is one-way north.
//   3 --- 2
//   ^     |
//   0 --- 1
function square(slope = 0, half = 55, kmh = 50) {
  const meta = { x0: -1000, z0: -1000, dx: 1000, dz: 1000, w: 3, h: 3 }
  const h = Int16Array.from({ length: 9 }, (_, i) => ((i % 3) - 1) * 1000 * slope * 10 + 5000)
  const edges: PackedEdge[] = [
    [0, 1, 0, 4, 0, half, kmh], [1, 2, 1, 4, 0, half, kmh], [2, 3, 2, 4, 0, half, kmh], [0, 3, 3, 4, FLAG.oneway, half, kmh],
  ]
  return new Graph({
    names: ['Bottom', 'Right', 'Top', 'Left'], nodes: [0, 0, 2000, 0, 2000, -2000, 0, -2000],
    nodeHeights: [0, 0, 0, 0], edges,
  }, new Terrain(meta, h))
}
const gas = { steer: 0, gas: true, brake: false, handbrake: false }
const run = (d: Drive, seconds: number, c = gas) => {
  for (let i = 0; i < seconds * 60; i++) if (d.step(1 / 60, c) === 'busted') return 'busted'
  return 'none'
}

describe('speed', () => {
  it('reaches the limit and never more', () => {
    for (const kmh of [30, 50, 80]) for (const slope of [0, 0.12, -0.1]) {
      const h = Int16Array.from({ length: 9 }, (_, i) => (i % 3) * 1000 * slope * 10 + 5000)
      const g = new Graph({
        names: [], nodes: [0, 0, 20000, 0], nodeHeights: [0, 0], edges: [[0, 1, -1, 4, 0, 55, kmh]],
      }, new Terrain({ x0: 0, z0: -1000, dx: 1000, dz: 1000, w: 3, h: 3 }, h))
      const d = new Drive(g, { x: 5, z: 0, heading: Math.PI / 2, edge: 0 })
      let top = 0
      for (let i = 0; i < 15 * 60; i++) { d.step(1 / 60, gas); top = Math.max(top, d.speed * 3.6) }
      expect(top).toBeGreaterThan(kmh - 0.5)
      expect(top).toBeLessThan(kmh + 0.01)
    }
  })
  it('covers ground at twice the dial speed', () => {
    const d = new Drive(square(), { x: 5, z: 0, heading: Math.PI / 2, edge: 0 })
    run(d, 2.5)
    const x = d.x, speed = d.speed
    run(d, 1)
    expect((d.x - x) / speed).toBeCloseTo(2, 1)
  })
  it('dips at the start of a climb, then recovers fully', () => {
    // Flat for 1000 m, then 12% uphill to the east
    const h = Int16Array.from({ length: 27 }, (_, i) => Math.max(0, (i % 9) - 4) * 250 * 0.12 * 10)
    const g = new Graph({
      names: [], nodes: [0, 0, 20000, 0], nodeHeights: [0, 0], edges: [[0, 1, -1, 4, 0, 55, 50]],
    }, new Terrain({ x0: 0, z0: -1000, dx: 250, dz: 1000, w: 9, h: 3 }, h))
    const d = new Drive(g, { x: 900, z: 0, heading: Math.PI / 2, edge: 0 })
    let dip = Infinity
    for (let i = 0; i < 20 * 60; i++) {
      d.step(1 / 60, gas)
      if (d.x > 1000 && d.x < 1100) dip = Math.min(dip, d.speed * 3.6)
    }
    expect(d.x).toBeGreaterThan(1150)
    expect(dip).toBeLessThan(47)
    expect(dip).toBeGreaterThan(39)
    expect(d.speed * 3.6).toBeCloseTo(50, 0)
  })
  it('changes acceleration on a slope', () => {
    const go = (slope: number) => {
      const d = new Drive(square(slope), { x: 5, z: 0, heading: Math.PI / 2, edge: 0 })
      run(d, 0.6)
      const early = d.speed
      run(d, 4)
      return [early, d.speed] as const
    }
    const [up, flat, down] = [go(0.1), go(0), go(-0.1)]
    expect(up[0]).toBeLessThan(flat[0])
    expect(flat[0]).toBeLessThan(down[0])
  })
})

describe('car control', () => {
  const at50 = () => {
    const d = new Drive(square(), { x: 5, z: 0, heading: Math.PI / 2, edge: 0 })
    run(d, 2.5)
    return d
  }
  it('hand brake skids to a stop and never reverses', () => {
    const d = at50()
    d.step(1 / 60, { ...gas, gas: false, handbrake: true })
    expect(d.skidding).toBe(true)
    run(d, 3, { ...gas, gas: false, handbrake: true })
    expect(d.speed).toBe(0)
    expect(d.skidding).toBe(false)
  })
  it('hand brake makes the car slide wide', () => {
    const turn = (handbrake: boolean) => {
      const d = at50(), x = d.x
      run(d, 0.5, { steer: 1, gas: false, brake: false, handbrake })
      return { ahead: d.x - x, turned: d.heading }
    }
    expect(Math.abs(turn(true).turned)).toBeGreaterThan(Math.abs(turn(false).turned))
  })
  it('does not steer for you', () => {
    const d = new Drive(square(), { x: 20, z: 0, heading: Math.PI / 2 + 0.05, edge: 0 })
    run(d, 6)
    expect(d.heading).toBeCloseTo(Math.PI / 2 + 0.05, 5)
  })
})

describe('two-way streets', () => {
  const C = { steer: 0, gas: false, brake: false, handbrake: false }
  /** A street mapped as two one-way lines, `gap` metres between the centre lines. */
  const split = (gap: number, cls: 0 | 4) => new Graph({
    names: ['Split'], nodes: [0, 0, 3000, 0, 3000, -gap * 10, 0, -gap * 10], nodeHeights: [0, 0, 0, 0],
    edges: [[0, 1, 0, cls, FLAG.oneway, 55, 50], [2, 3, 0, cls, FLAG.oneway, 55, 50]],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  const uTurn = (g: Graph) => {
    const d = new Drive(g, { x: 100, z: 0, heading: Math.PI / 2, edge: 0 })
    for (let i = 0; i < 900; i++) {
      const back = Math.cos(d.heading + Math.PI / 2) > 0.97
      if (d.step(1 / 60, { ...C, steer: back ? 0 : -1, gas: d.speed < 6 }) === 'busted') return 'busted'
      if (back && d.edge.id === 1 && d.x < 85) return 'turned'
    }
    return 'stuck'
  }
  it('allow U-turns when the map splits them around a tram track', () => {
    expect(uTurn(split(12, 4))).toBe('turned')
    expect(uTurn(split(17, 4))).toBe('turned')
  })
  it('stay split when there is a wide gap or a main highway', () => {
    expect(uTurn(split(24, 4))).not.toBe('turned')
    expect(uTurn(split(12, 0))).not.toBe('turned')
  })
  it('allow reversing', () => {
    const d = new Drive(square(), { x: 100, z: 0, heading: Math.PI / 2, edge: 0 })
    expect(run(d, 5, { ...C, brake: true })).toBe('none')
    expect(d.x).toBeLessThan(80)
  })
})

it('opens the view only beyond the tunnel mouths', () => {
  // Road, tunnel of 200 m, road, all heading east
  const g = new Graph({
    names: [], nodes: [0, 0, 1000, 0, 2000, 0, 3000, 0, 4000, 0], nodeHeights: [0, 0, 0, 0, 0],
    edges: [[0, 1, -1, 4, 0, 55, 50], [1, 2, -1, 4, FLAG.tunnel, 55, 50], [2, 3, -1, 4, FLAG.tunnel, 55, 50], [3, 4, -1, 4, 0, 55, 50]],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  const { portals: p, edges } = tunnelOf(g, g.edges[1]!)
  expect(edges.map((e) => e.id)).toEqual([1, 2])
  expect(p.map((q) => [q.x, q.nx])).toEqual([[100, -1], [300, 1]])
  expect([50, 200, 350].map((x) => openness(p, x, 0))).toEqual([1, 0, 1])
})

describe('debug locations', () => {
  it('survive a round trip through GPS coordinates', () => {
    const p = cityProjection([50.035, 14.35, 50.115, 14.52])
    const [x, z] = p.fromLonLat(...p.toLonLat(-1453.2, 588.4))
    expect(x).toBeCloseTo(-1453.2, 3)
    expect(z).toBeCloseTo(588.4, 3)
  })
  it('reject broken entries', () => {
    const ok = { name: ' A ', lat: 50, lon: 14, heading: 0, alt: 200 }
    expect(parseLocations([ok])[0]!.name).toBe('A')
    expect(() => parseLocations([{ ...ok, lat: null }])).toThrow()
    expect(() => parseLocations([{ ...ok, name: ' ' }])).toThrow()
    expect(() => parseLocations({})).toThrow()
  })
})

describe('road outline', () => {
  it('is closed and sits where the car is stopped', () => {
    const g = square()
    const { segments } = roadOutline(g, g.edges, 100, -100, 160)
    const ends = new Map<string, number>()
    for (let i = 0; i < segments.length; i += 3) {
      const [x, , z] = segments.slice(i, i + 3) as [number, number, number]
      const k = `${x.toFixed(4)},${z.toFixed(4)}`
      ends.set(k, (ends.get(k) ?? 0) + 1)
      const gap = Math.min(...g.edges.map((e) => { const p = g.project(e, x, z); return p.d - g.room(e, p.along, p.side) - CAR_HALF }))
      expect(Math.abs(gap)).toBeLessThan(0.3)
    }
    expect(segments.length).toBeGreaterThan(1000)
    expect([...ends.values()].every((n) => n === 2)).toBe(true)
  })
})

describe('one-way streets', () => {
  it('stops a wrong-way driver and puts them back before the turn', () => {
    const g = square()
    const d = new Drive(g, { x: 100, z: -200, heading: -Math.PI / 2, edge: 2 })
    let guard = 0
    while (d.x > 3 && guard++ < 2000) d.step(1 / 60, gas)
    d.heading = Math.PI
    expect(run(d, 10)).toBe('busted')
    expect(d.edge.name).toBe('Left')
    d.rewind()
    expect(d.edge.name).toBe('Top')
    expect(d.x).toBeGreaterThan(15)
    expect(d.speed).toBe(0)
    expect(d.busts).toBe(1)
  })
  it('are signed where you could turn in by mistake', () => {
    expect(noEntries(square()).map((n) => n.edge.name)).toEqual(['Left'])
  })
  it('are not signed at a fork or merge of one-way streets', () => {
    // 0 -> 1 splits into 1 -> 2 and 1 -> 3, which join again at 4 -> 5
    const g = new Graph({
      names: [], nodes: [0, 0, 500, 0, 1000, 250, 1000, -250, 1500, 0, 2000, 0], nodeHeights: [0, 0, 0, 0, 0, 0],
      edges: [[0, 1], [1, 2], [1, 3], [2, 4], [3, 4], [4, 5]].map(([a, b]) => [a!, b!, -1, 4, FLAG.oneway, 45, 50]),
    }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
    expect(noEntries(g)).toEqual([])
  })
  it('leaves legal drivers alone', () => {
    expect(run(new Drive(square(), { x: 0, z: -5, heading: 0, edge: 3 }), 8)).toBe('none')
  })
  it('are respected by the best route', () => {
    const g = square()
    expect(shortestRoute(g, { edge: 0, along: 0 }, [{ edge: 3, along: 200 }])!.length).toBeCloseTo(200)
    expect(shortestRoute(g, { edge: 2, along: 200 }, [{ edge: 0, along: 0 }])!.length).toBeCloseTo(600)
  })
})

it('never routes through a hairpin at a merge', () => {
  // A one-way slip road joins a one-way main road from almost the same direction,
  // and the target is back up the main road. 0 -> 1 -> 2, slip 3 -> 1, back 1 -> 4
  const meta = { x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }
  const g = new Graph({
    names: [], nodes: [0, 0, 2000, 0, 4000, 0, 0, 200, 0, -300], nodeHeights: [0, 0, 0, 0, 0],
    edges: [[0, 1, -1, 4, 1, 55, 50], [1, 2, -1, 4, 1, 55, 50], [3, 1, -1, 4, 1, 55, 50], [1, 4, -1, 4, 1, 55, 50]],
  }, new Terrain(meta, new Int16Array(9)))
  expect(shortestRoute(g, { edge: 2, along: 0 }, [{ edge: 3, along: 50 }])).toBeNull()
  expect(shortestRoute(g, { edge: 2, along: 0 }, [{ edge: 1, along: 50 }])).not.toBeNull()
})

it('keeps the car on the road', () => {
  const g = square()
  const d = new Drive(g, { x: 50, z: 0, heading: Math.PI / 4, edge: 0 })
  for (let i = 0; i < 1200; i++) {
    d.step(1 / 60, { steer: Math.sin(i / 20), gas: true, brake: false, handbrake: false })
    expect(g.project(d.edge, d.x, d.z).d).toBeLessThanOrEqual(d.edge.half + 0.01)
  }
})
