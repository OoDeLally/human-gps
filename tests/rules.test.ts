import { describe, expect, it, vi } from 'vitest'
import { cityProjection } from '../src/core/geo.ts'
import { debugInfo } from '../src/debug/info.ts'
import { parseCoordinates, parseLocations } from '../src/debug/locations.ts'
import { CAR_SIDE, Drive, wrapAngle } from '../src/core/drive.ts'
import { FLAG, type PackedEdge } from '../src/core/format.ts'
import { across, measureKerbs, type Shape } from '../scripts/measure-kerbs.ts'
import { closeUnderpasses } from '../scripts/underpasses.ts'
import { parkingOf, roadSides } from '../scripts/road-sides.ts'
import { Graph, type Edge, halfWidth, laneEdge, laneLines } from '../src/core/graph.ts'
import { noEntries } from '../src/core/no-entry.ts'
import { smoothOutline } from '../src/core/border.ts'
import { CAR_HALF, roadOutline } from '../src/core/outline.ts'
import { fadeEnds, insideness, openness, tunnelOf } from '../src/core/portals.ts'
import { shortestRoute } from '../src/core/routing.ts'
import { packHeights, unpackHeights } from '../src/core/packed-heights.ts'
import { Terrain } from '../src/core/terrain.ts'
import { bankAt, Banks, HANGS_AT } from '../src/core/banks.ts'
import { beside, curveThrough, ribs } from '../src/core/footbridges.ts'
import { lineAngle } from '../src/render/footbridges.ts'
import { smoothCurve } from '../src/core/smooth.ts'
import { Euler, PerspectiveCamera, Vector3 } from 'three'
import { leanTo, upright } from '../src/render/signs.ts'
import { Look } from '../src/render/look.ts'
import { isWater } from '../src/render/below.ts'
import { medianColor, RoadColors } from '../src/render/road-colors.ts'
import type { Rgb } from '../src/render/structures.ts'
import { sharpenMouths, tunnelMouths } from '../scripts/tunnel-mouths.ts'
import { openTracks } from '../scripts/tram-tracks.ts'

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
  it('reverses slowly, and at full speed without police', () => {
    const back = (policed: boolean) => {
      const d = new Drive(square(0, 400), { x: 300, z: 0, heading: Math.PI / 2, edge: 0 })
      d.policed = policed
      run(d, 2.5, { ...gas, gas: false, brake: true })
      return d.speed
    }
    expect(back(true)).toBeCloseTo(-7, 5)
    expect(back(false)).toBeCloseTo(-50 / 3.6, 1)
  })
  it('hand brake makes the car slide wide', () => {
    const turn = (handbrake: boolean) => {
      const d = at50(), x = d.x
      run(d, 0.5, { steer: 1, gas: false, brake: false, handbrake })
      return { ahead: d.x - x, turned: d.heading }
    }
    expect(Math.abs(turn(true).turned)).toBeGreaterThan(Math.abs(turn(false).turned))
  })
  it('cannot turn without rolling', () => {
    const still = new Drive(square(), { x: 100, z: 0, heading: Math.PI / 2, edge: 0 })
    run(still, 2, { steer: 1, gas: false, brake: false, handbrake: false })
    expect(still.heading).toBeCloseTo(Math.PI / 2, 9)
    expect(still.wheelAngle).toBeGreaterThan(0.4)
    // Nose against the wall, full throttle: the wheels cannot roll either.
    const stuck = new Drive(square(), { x: 100, z: 0, heading: 0, edge: 0 })
    run(stuck, 3)
    const before = stuck.heading
    run(stuck, 0.2, { ...gas, steer: 1 })
    expect(Math.abs(stuck.heading - before)).toBeLessThan(0.1)
  })
  it('turns as far as the front wheels point, also in reverse', () => {
    const turn = (c: Partial<typeof gas>) => {
      const d = new Drive(square(0, 400), { x: 100, z: -20, heading: 0, edge: 0 })
      let turned = 0
      for (let i = 0; i < 40; i++) {
        const h = d.heading
        d.step(1 / 60, { ...gas, gas: Math.abs(d.speed) < 2 && !c.brake, steer: 1, ...c, ...(c.brake && d.speed < -2 ? { brake: false } : {}) })
        turned += wrapAngle(d.heading - h)
      }
      return { radius: d.driven / Math.abs(turned), turned }
    }
    const ahead = turn({}), back = turn({ brake: true })
    expect(ahead.radius).toBeGreaterThan(5)
    expect(ahead.radius).toBeLessThan(6)
    expect(ahead.turned).toBeGreaterThan(0)
    expect(back.turned).toBeLessThan(0)
    expect(back.radius).toBeCloseTo(ahead.radius, 1)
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
  it('allow the wrong lane on split streets, bridges and tunnels', () => {
    const wrongLane = (flag: number, cls: 0 | 4, up = 0) => {
      const g = new Graph({
        names: ['Split'], nodes: [0, 0, 3000, 0, 3000, -120, 0, -120], nodeHeights: [0, 0, up, up],
        edges: [[0, 1, 0, cls, FLAG.oneway | flag, 55, 50], [2, 3, 0, cls, FLAG.oneway | flag, 55, 50]],
      }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
      // Drives east on the half that goes west.
      const d = new Drive(g, { x: 50, z: -12, heading: Math.PI / 2, edge: 1 })
      return run(d, 5)
    }
    expect(wrongLane(0, 4)).toBe('none')
    for (const flag of [FLAG.bridge, FLAG.tunnel]) for (const cls of [0, 4] as const) expect(wrongLane(flag, cls)).toBe('none')
    // Main highways keep their barrier, and stacked decks are not one street.
    expect(wrongLane(0, 0)).toBe('busted')
    expect(wrongLane(FLAG.bridge, 4, 40)).toBe('busted')
  })
  it('allow reversing', () => {
    const d = new Drive(square(), { x: 100, z: 0, heading: Math.PI / 2, edge: 0 })
    expect(run(d, 5, { ...C, brake: true })).toBe('none')
    expect(d.x).toBeLessThan(80)
  })
})

it('knows the lanes from the stored width, and keeps a small margin beside them', () => {
  const road = (lanes: number, flag: number) => new Graph({
    names: [], nodes: [0, 0, 1000, 0, 3000, 0], nodeHeights: [0, 0, 0],
    // The file keeps one decimal.
    edges: [[0, 1, -1, 4, 0, Math.round(halfWidth(lanes) * 10), 50], [1, 2, -1, 4, flag, Math.round(halfWidth(lanes) * 10), 50]],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  for (const lanes of [1, 2, 3, 4, 5]) for (const flag of [0, FLAG.tunnel]) {
    const e = road(lanes, flag).edges[1]!
    expect(e.lanes).toBe(lanes)
    expect(laneLines(lanes)).toHaveLength(lanes - 1)
    // The side of the car gets just past the last lane, but not onto the pavement.
    expect(e.half + CAR_HALF).toBeGreaterThan(laneEdge(lanes) + 0.6)
    expect(e.half + CAR_HALF).toBeLessThan(laneEdge(lanes) + 1.6)
  }
  expect(laneEdge(2) - laneLines(2)[0]!).toBeCloseTo(3.3)
  // As wide as the road outside
  const g = road(2, FLAG.tunnel), [open, tunnel] = g.edges as [typeof g.edges[0], typeof g.edges[0]]
  expect(g.room(tunnel!, 0, 1)).toBeCloseTo(g.room(open!, 100, 1))
  expect(g.room(tunnel!, 50, 1)).toBeCloseTo(g.room(open!, 50, 1))
})

it('gives each side of a street its own width', () => {
  const data = {
    names: ['Long'], nodes: [0, 0, 1000, 0, 2000, 0], nodeHeights: [0, 0, 0],
    // The second piece is drawn the other way round.
    edges: [[0, 1, 0, 4, 0, 29, 50], [2, 1, 0, 4, 0, 29, 50]], sides: [20, 50, 50, 20],
  }
  const g = new Graph(data, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  const [one, two] = g.edges as [typeof g.edges[0], typeof g.edges[0]]
  for (const s of [50, 95, 100]) {
    expect(g.room(one!, s, -1)).toBeCloseTo(2)
    expect(g.room(one!, s, 1)).toBeCloseTo(5)
    expect(g.room(two!, s, 1)).toBeCloseTo(2)
    expect(g.room(two!, s, -1)).toBeCloseTo(5)
  }
})

describe('view at a tunnel mouth', () => {
  // A tunnel for each direction, 8 m apart, and one mouth 10 m further out than the other.
  const g = new Graph({
    names: ['Tube'], nodes: [-500, 0, 0, 0, 2000, 0, 2500, 0, 2500, 80, 2100, 80, 0, 80, -500, 80], nodeHeights: Array(8).fill(0),
    edges: [[0, 1, 0, 4, FLAG.oneway, 29, 50], [1, 2, 0, 4, FLAG.oneway | FLAG.tunnel, 29, 50], [2, 3, 0, 4, FLAG.oneway, 29, 50],
      [4, 5, 0, 4, FLAG.oneway, 29, 50], [5, 6, 0, 4, FLAG.oneway | FLAG.tunnel, 29, 50], [6, 7, 0, 4, FLAG.oneway, 29, 50]] as PackedEdge[],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  const t = tunnelOf(g, g.edges[1]!), ends = fadeEnds(g, t, () => true)

  it('knows the mouths of both tubes', () => {
    expect(t.portals).toHaveLength(4)
    expect(tunnelOf(g, g.edges[4]!).portals).toHaveLength(4)
  })

  it('changes little by little, in every lane and across them', () => {
    for (const z of [0, 2, 4, 6, 8]) {
      expect(insideness(t.portals, ends, 100, z)).toBe(1)
      expect(insideness(t.portals, ends, 215, z)).toBe(0)
      for (let x = 100; x < 215; x += 0.5) {
        const here = insideness(t.portals, ends, x, z)
        expect(Math.abs(insideness(t.portals, ends, x + 0.5, z) - here)).toBeLessThan(0.05)
        expect(Math.abs(insideness(t.portals, ends, x, z + 0.25) - here)).toBeLessThan(0.05)
      }
    }
  })

  it('is quicker below a steep hill', () => {
    expect(Math.max(...fadeEnds(g, t, () => false))).toBeLessThan(10)
    expect(Math.min(...ends)).toBeGreaterThan(20)
  })
})

describe('measured kerbs', () => {
  const box = (x0: number, z0: number, x1: number, z1: number) => Float64Array.from([x0, z0, x1, z0, x1, z1, x0, z1, x0, z0])
  const road = (...rings: Float64Array[]): Shape => ({ kind: 'road', level: 0, rings })
  const flat = new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9))
  // 100 m going east, in dm
  const data = { names: ['Long'], nodes: [0, 0, 1000, 0], nodeHeights: [0, 0], edges: [[0, 1, 0, 4, 0, 29, 50]] as PackedEdge[] }
  const build = (shapes: Shape[]) => new Graph(data, flat, measureKerbs(new Graph(data, flat), shapes).data)

  it('puts the edge on the kerb, and ignores the seam between two pieces', () => {
    const g = build([road(box(-10, -3, 50, 4)), road(box(50, -3, 110, 4)), { kind: 'parking', level: 0, rings: [box(20, 4, 80, 6)] }]), e = g.edges[0]!
    for (const [x, z, kerb] of [[10, -2, 3], [10, 2, 4], [50, 2, 6], [50, -2, 3]] as const) {
      expect(g.kerb(e, g.project(e, x, z), x, z)).toBeCloseTo(kerb, 1)
      expect(g.reach(e, g.project(e, x, z), x, z)).toBeCloseTo(kerb - CAR_HALF, 1)
    }
  })

  it('falls back to the lanes where nobody measured', () => {
    const g = build([]), e = g.edges[0]!
    expect(g.measured(e, 50)).toBe(false)
    expect(g.room(e, 50, 1)).toBeCloseTo(e.half)
  })

  it('does not turn a car park beside the street into road', () => {
    const g = build([road(box(-10, -4, 110, 4)), { kind: 'parking', level: 0, rings: [box(48, 4, 56, 30)] }]), e = g.edges[0]!
    expect(g.kerb(e, g.project(e, 52, 2), 52, 2)).toBeLessThan(9.5)
  })

  it('lets the car slide along a kerb that runs at an angle to the road', () => {
    // The south side closes in from 12 m to 3 m.
    const g = build([road(Float64Array.from([-10, -4, 110, -4, 110, 3, 60, 3, 40, 12, -10, 12, -10, -4]))])
    const d = new Drive(g, { x: 30, z: 9, heading: Math.PI / 2, edge: 0 })
    for (let i = 0; i < 600 && d.x < 90; i++) d.step(1 / 60, { steer: 0, gas: true, brake: false, handbrake: false })
    expect(d.x).toBeGreaterThan(89)
  })

  it('leaves out thin traffic islands, and lets the car drive over them', () => {
    // Two one-way roads 8 m apart that meet at one end, with an island between them
    const pair = (cls: 0 | 1) => ({ names: [], nodes: [0, 0, 1000, 0, 1000, 80, 0, 80], nodeHeights: [0, 0, 0, 0],
      edges: [[0, 1, -1, cls, FLAG.oneway, 29, 50], [2, 3, -1, cls, FLAG.oneway, 29, 50], [1, 2, -1, cls, 0, 29, 50]] as PackedEdge[] })
    const across = (cls: 0 | 1, width: number) => {
      const plain = new Graph(pair(cls), flat), island = box(35, 4 - width / 2, 65, 4 + width / 2)
      const g = new Graph(pair(cls), flat, measureKerbs(plain, [road(box(-10, -4, 110, 12), island)]).data)
      const d = new Drive(g, { x: 50, z: 0, heading: Math.PI, edge: 0 })
      const drawn = smoothOutline(g, g.edges, 50, 0, 80).some((l) => !l.thin && l.points.some(([x, , z]) => x > 40 && x < 60 && z > 1 && z < 7))
      for (let i = 0; i < 240 && d.z < 9; i++) d.step(1 / 60, { ...gas, gas: d.speed < 6 })
      return { drawn, crossed: d.z >= 9 }
    }
    expect(across(1, 1.5)).toEqual({ drawn: false, crossed: true })
    expect(across(1, 5)).toEqual({ drawn: true, crossed: false })
    // Between both directions of a highway there is a barrier.
    expect(across(0, 1.5)).toEqual({ drawn: true, crossed: false })
  })

  it('stops at a crash barrier in the middle of the road', () => {
    const g = build([road(box(-10, -4, 110, 12)), { kind: 'barrier', level: 0, rings: [Float64Array.from([-10, 5, 110, 5])] }]), e = g.edges[0]!
    expect(g.kerb(e, g.project(e, 50, 2), 50, 2)).toBeCloseTo(5, 1)
  })

  it('keeps both directions of a highway apart, but leaves crossings open', () => {
    // Two carriageways 12 m apart, and a road across both at 200 m.
    const highway = { names: ['Fast', 'Across'], nodes: [0, 0, 4000, 0, 4000, 120, 0, 120, 2000, -500, 2000, 800], nodeHeights: [0, 0, 0, 0, 0, 0],
      edges: [[0, 1, 0, 0, FLAG.oneway, 29, 80], [2, 3, 0, 0, FLAG.oneway, 29, 80], [4, 5, 1, 4, 0, 29, 50]] as PackedEdge[] }
    const plain = new Graph(highway, flat), g = new Graph(highway, flat, measureKerbs(plain, [road(box(-10, -5, 410, 17))]).data), e = g.edges[0]!
    expect(g.kerb(e, g.project(e, 100, 2), 100, 2)).toBeCloseTo(6, 1)
    expect(g.kerb(e, g.project(e, 200, 2), 200, 2)).toBeGreaterThan(10)
  })

  it('goes on where the survey changes to another level, but not to a road below', () => {
    const up = (r: Shape): Shape => ({ ...r, level: 1 })
    // The upper level starts at 50 m, along a slanted line. A road passes below it, and sticks out to the south.
    const g = build([road(Float64Array.from([-10, -4, 45, -4, 55, 5, -10, 5, -10, -4])), up(road(Float64Array.from([45, -4, 110, -4, 110, 5, 55, 5, 45, -4]))), road(box(80, -30, 90, 30))])
    const e = g.edges[0]!
    for (const x of [30, 46, 50, 54, 70, 85]) {
      expect(g.kerb(e, g.project(e, x, 2), x, 2), `south at ${x}`).toBeCloseTo(5, 0)
      expect(g.kerb(e, g.project(e, x, -2), x, -2), `north at ${x}`).toBeCloseTo(4, 0)
    }
  })

  it('ends an underpass at its mouths, unless a street above has nothing else', () => {
    // A tunnel going east from 0 to 60 m, drawn as one surface with the roads on both sides. A street crosses above, and is 8 m wide.
    const under = { names: ['Under', 'Over'], nodes: [-500, 0, 0, 0, 600, 0, 1100, 0, 300, -500, 300, 500], nodeHeights: [0, 0, 0, 0, 0, 0],
      edges: [[0, 1, 0, 4, 0, 29, 50], [1, 2, 0, 4, FLAG.tunnel, 29, 50], [2, 3, 0, 4, 0, 29, 50], [4, 5, 1, 4, 0, 29, 50]] as PackedEdge[] }
    const plain = new Graph(under, flat), below = road(box(-60, -20, 120, 20)), over = road(box(26, -60, 34, 60))
    const kerb = (shapes: Shape[]) => new Graph(under, flat, measureKerbs(plain, shapes).data).brink(plain.edges[3]!, 50, 1)
    expect(kerb([below, over])).toBeGreaterThan(6)
    expect(kerb(closeUnderpasses(plain, [below, over]))).toBeCloseTo(4, 1)
    const g = new Graph(under, flat, measureKerbs(plain, closeUnderpasses(plain, [below, over])).data)
    // The road in front of the mouth keeps its kerbs.
    expect(g.brink(g.edges[0]!, 10, 1)).toBeCloseTo(16, 1)
    expect(closeUnderpasses(plain, [below])[0]).toBe(below)
  })

  it('measures bridges too', () => {
    const bridge = { ...data, edges: [[0, 1, 0, 4, FLAG.bridge, 29, 50]] as PackedEdge[] }, plain = new Graph(bridge, flat)
    const g = new Graph(bridge, flat, measureKerbs(plain, [{ ...road(box(-10, -3, 110, 7)), level: 1 }, road(box(-50, -40, 150, 40))]).data)
    expect(g.brink(g.edges[0]!, 50, 1)).toBeCloseTo(7, 1)
    expect(g.brink(g.edges[0]!, 50, -1)).toBeCloseTo(3, 1)
    const unknown = new Graph(bridge, flat, measureKerbs(plain, []).data)
    expect(unknown.room(unknown.edges[0]!, 50, 1)).toBeCloseTo(2.9)
  })

  it('refuses kerbs of another road map', () => {
    expect(() => new Graph(data, flat, new Uint8Array(5))).toThrow(/npm run city/)
  })
})

it('keeps a wide street wide where it splits, but not where it ends at a narrow one', () => {
  const at = (ends: number[], turned = false) => new Graph({
    names: [], nodes: [0, 0, 1000, 0, ...ends], nodeHeights: [0, 0, 0, 0, 0],
    edges: [turned ? [1, 0, -1, 4, 0, 62, 50] : [0, 1, -1, 4, 0, 62, 50], [1, 2, -1, 4, 0, 20, 50], [1, 3, -1, 4, 0, 29, 50], [1, 4, -1, 4, 0, 20, 50]],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  for (const turned of [false, true]) {
    // South is right when driving east.
    const g = at([1900, 400, 2000, 0, 1900, -400], turned), [wide, right, middle, left] = g.edges as typeof g.edges & Record<0 | 1 | 2 | 3, typeof g.edges[0]>
    for (const side of [-1, 1]) expect(g.room(wide!, turned ? 0 : 100, side)).toBeCloseTo(6.2)
    expect(g.room(right!, 0, 1)).toBeCloseTo(6.2)
    expect(g.room(right!, 0, -1)).toBeCloseTo(2)
    expect(g.room(right!, 40, 1)).toBeCloseTo(2)
    expect(g.room(left!, 0, -1)).toBeCloseTo(6.2)
    expect(g.room(middle!, 0, 1)).toBeCloseTo(2.9)
  }
  const g = at([1000, 1000, 1700, 900, 1000, -1000])
  expect(g.room(g.edges[0]!, 100, 1)).toBeCloseTo(2.9)
})

it('takes the kerb from pavements, mapped kerbs and parked cars', () => {
  const g = square()
  const plain = roadSides(g, { walks: [], kerbs: [] }, g.edges.map(() => [0, 0]))
  expect(plain[0]).toBe(plain[1])
  const e = g.edges[0]!, at = (d: number): [number, number][] => [0.02, 0.98].map((t) => {
    const p = g.pointAt(e, e.len * t)
    return [p.x - p.tz * d, p.z + p.tx * d]
  })
  const near = roadSides(g, { walks: [at(3.5)], kerbs: [] }, g.edges.map(() => [0, 0]))
  expect(near[1]).toBeLessThan(plain[1]!)
  expect(near[0]).toBeCloseTo(plain[0]!, -1)
  const cars = roadSides(g, { walks: [], kerbs: [] }, g.edges.map((o) => (o === e ? [0, 4.8] : [0, 0])))
  expect(cars[1]).toBeGreaterThan(plain[1]! + 20)
  const p = g.pointAt(e, e.len / 2)
  const kerb = roadSides(g, { walks: [], kerbs: [[p.x + p.tz * 6, p.z - p.tx * 6]] }, g.edges.map(() => [0, 0]))
  expect(Math.abs(kerb[0]! / 10 + CAR_HALF - 6)).toBeLessThan(0.5)
  expect(parkingOf({ 'parking:right': 'lane', 'parking:right:orientation': 'diagonal' })).toEqual([0, 4.3])
})

it('finds the middle between two directions from both sides', () => {
  const g = new Graph({
    names: ['Split'], nodes: [0, 0, 1000, 0, 1000, -100, 0, -100], nodeHeights: [0, 0, 0, 0],
    edges: [[0, 1, 0, 4, FLAG.oneway | FLAG.tunnel, 55, 50], [2, 3, 0, 4, FLAG.oneway | FLAG.tunnel, 55, 50]],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  for (const e of g.edges) expect(g.middle(e, 50)!.offset).toBeCloseTo(-5)
  expect(square().edges.map((e) => square().middle(e, 50))).toEqual([null, null, null, null])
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

it('drives into a tunnel at any angle, never onto the ground above', () => {
  // Same shape as below: 200 m high up to the mouth at x = 100, then 206 m on top of the tunnel
  const h = Int16Array.from({ length: 101 * 101 }, (_, k) => (-100 + (k % 101) * 2 <= 100 ? 2000 : 2060))
  const g = new Graph({
    names: [], nodes: [0, 0, 1000, 0, 3000, 0], nodeHeights: [2000, 2000, 2000],
    edges: [[0, 1, -1, 4, 0, 55, 50], [1, 2, -1, 4, FLAG.tunnel, 55, 50]],
  }, new Terrain({ x0: -100, z0: -100, dx: 2, dz: 2, w: 101, h: 101 }, h))
  for (const z of [-5.4, -3, 0, 3, 5.4]) for (const angle of [-0.3, 0, 0.3]) {
    const d = new Drive(g, { x: 70, z, heading: Math.PI / 2 + angle, edge: 0 })
    let top = 0
    for (let i = 0; i < 360; i++) { d.step(1 / 60, gas); top = Math.max(top, d.y) }
    expect(d.edge.tunnel, `from ${z} at ${angle}`).toBe(true)
    expect(top).toBeLessThan(201)
  }
})

it('does not climb the wall above a tunnel before going in', () => {
  // Flat road east at 200 m, then a tunnel under ground at 206 m. The map puts
  // the mouth 2 m behind the wall, and the normal grid smears that wall.
  const wall = (x: number) => (x < 98 ? 200 : 206)
  const meta = { x0: -400, z0: -400, dx: 8, dz: 8, w: 101, h: 101 }
  const grid = Int16Array.from({ length: 101 * 101 }, (_, k) => {
    const x = -400 + (k % 101) * 8
    return Math.round(((wall(x - 8) + 2 * wall(x) + wall(x + 8)) / 4) * 10)
  })
  const build = (t: Terrain) => new Graph({
    names: [], nodes: [0, 0, 1000, 0, 3000, 0], nodeHeights: [2000, 2000, 2000],
    edges: [[0, 1, -1, 4, 0, 55, 50], [1, 2, -1, 4, FLAG.tunnel, 55, 50]],
  }, t)
  const coarse = build(new Terrain(meta, grid))
  const mouths = tunnelMouths(coarse)
  expect(mouths.map((m) => m.x)).toEqual([100])
  const t = sharpenMouths(coarse, grid, mouths, (gi) => wall(-400 + gi * 2))
  const highest = (h: Terrain) => Math.max(...Array.from({ length: 41 }, (_, i) => h.at(60 + i, 0)))
  expect(highest(coarse.terrain)).toBeGreaterThan(202)
  expect(highest(t)).toBeLessThan(200.5)
  // The ground above and the ground far away stay as they were.
  expect(t.at(108, 0)).toBeCloseTo(206, 1)
  expect(t.at(-200, 50)).toBe(coarse.terrain.at(-200, 50))
  expect(t.sharpIn(90, 0, 10)).toBe(true)
  expect(t.sharpIn(-300, 0, 10)).toBe(false)
  // The real bank is kept, and hangs over the flat road.
  expect(t.at(102, 0)).toBeLessThan(200.5)
  expect(t.bank(102, 0)).toBeCloseTo(206, 1)
  const over = bankAt(t, 102, 0)!
  expect(over.gap).toBeGreaterThan(5.5)
  expect(over.rise).toBeGreaterThan(HANGS_AT)
  expect(bankAt(t, 85, 0)?.gap ?? 0).toBeCloseTo(0, 1)
  expect(t.bank(-300, 0)).toBeNull()
})

it('takes the colour of a tunnel road from the photo in front of each mouth', async () => {
  const flat = new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9))
  const g = new Graph({
    names: [], nodes: [-5000, 0, 0, 0, 4000, 0, 9000, 0], nodeHeights: [0, 0, 0, 0],
    edges: [[0, 1, -1, 4, 0, 55, 50], [1, 2, -1, 4, FLAG.tunnel, 55, 50], [2, 3, -1, 4, 0, 55, 50]],
  }, flat)
  const p = cityProjection([50.035, 14.35, 50.115, 14.52])
  // Red road in the west, blue in the east, and a white car on every fifth pixel.
  const colors = new RoadColors(g, p, async (z, tx, ty) => {
    const west = p.tileOrigin(z, tx, ty)[0] < 150, data: number[] = []
    for (let i = 0; i < 256 * 256; i++) data.push(...(i % 5 ? (west ? [200, 0, 0] : [0, 0, 200]) : [255, 255, 255]), 255)
    return { width: 256, height: 256, data }
  })
  const tunnel = g.edges[1]!
  const before = colors.stamp(tunnel)
  await vi.waitFor(() => expect(colors.stamp(tunnel)).toBe(before + 2))
  const [start, middle, end] = [0, 200, 400].map((s) => colors.at(tunnel, s)) as [Rgb, Rgb, Rgb]
  expect(start[0]).toBeGreaterThan(0.5)
  expect(start[2]).toBeLessThan(0.01)
  expect(end[2]).toBeGreaterThan(0.5)
  expect(middle[0]).toBeCloseTo(middle[2], 3)
  // Darker deep inside
  expect(middle[0] + middle[2]).toBeLessThan(start[0] * 0.5)
  expect(medianColor([])).toBeNull()
})

it('gives the side of a bridge the colour of its edge', async () => {
  const flat = new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9))
  // Two pieces of one bridge going east, 100 m each
  const g = new Graph({ names: [], nodes: [0, 0, 1000, 0, 2000, 0], nodeHeights: [0, 0, 0], edges: [[0, 1, -1, 1, FLAG.bridge, 55, 50], [1, 2, -1, 1, FLAG.bridge, 55, 50]] }, flat)
  const p = cityProjection([50.035, 14.35, 50.115, 14.52])
  // Red in the middle of the road, grey at its edges, and getting lighter towards the east
  const colors = new RoadColors(g, p, async (z, tx, ty) => {
    const [x0, z0] = p.tileOrigin(z, tx, ty), size = p.tileSize(z), data: number[] = []
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const x = x0 + (i / 256) * size, grey = x < 50 ? 100 : x < 150 ? 130 : 160
      data.push(...(Math.abs(z0 + (j / 256) * size) < 4 ? [200, 0, 0] : [grey, grey, grey]), 255)
    }
    return { width: 256, height: 256, data }
  })
  const [first, second] = g.edges as [Edge, Edge]
  expect(colors.stamp(first)).toBe(0)
  await vi.waitFor(() => expect(colors.stamp(first)).toBe(2))
  colors.stamp(second)
  await vi.waitFor(() => expect(colors.stamp(second)).toBe(2))
  const [r, green, b] = colors.side(first, 0)
  expect([green, b]).toEqual([r, r])
  expect(colors.side(first, first.len)).toEqual(colors.side(second, 0))
  expect(colors.side(second, second.len)[0]).toBeGreaterThan(r)
})

it('tells water from trees and roads in the photo', () => {
  const pixels = (light: (i: number) => number) => Array.from({ length: 12 }, (_, i): Rgb => [light(i) - 5, light(i), light(i) + 5])
  expect(isWater(pixels((i) => 55 + (i % 3)))).toBe(true)
  // A boat
  expect(isWater(pixels((i) => (i ? 55 : 200)))).toBe(true)
  expect(isWater(pixels((i) => 40 + i * 3))).toBe(false)
  expect(isWater(pixels(() => 110))).toBe(false)
  expect(isWater([])).toBe(false)
})

it('starts both directions of a tunnel road level with each other', () => {
  const flat = new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9))
  // Eastbound goes in at x = 0, westbound comes out at x = 90 dm, 7 m to the left.
  const g = new Graph({
    names: [], nodes: [-2000, 0, 0, 0, 4000, 0, -2000, -70, 90, -70, 4000, -70], nodeHeights: [0, 0, 0, 0, 0, 0],
    edges: [
      [0, 1, -1, 1, FLAG.oneway, 55, 50], [1, 2, -1, 1, FLAG.oneway | FLAG.tunnel, 55, 50],
      [4, 3, -1, 1, FLAG.oneway, 55, 50], [5, 4, -1, 1, FLAG.oneway | FLAG.tunnel, 55, 50],
    ],
  }, flat)
  const colors = new RoadColors(g, cityProjection([50.035, 14.35, 50.115, 14.52]), () => Promise.reject(new Error('no photos')))
  const early = colors.lead(1), late = colors.lead(4)
  expect(late.length - early.length).toBeCloseTo(9, 1)
  expect(early.side).toBe(-1)
  expect(late.side).toBe(1)
  // Deep inside there is nothing to start early for.
  expect(colors.lead(2).length).toBe(0)
})

describe('smooth bank edges', () => {
  it('keeps the long curve and drops dents and waves', () => {
    const hill = (i: number) => 5 * Math.sin(i / 40)
    const rough = Array.from({ length: 200 }, (_, i) => [hill(i) + 0.3 * Math.sin(i) + (i > 98 && i < 102 ? -3 : 0)])
    const off = smoothCurve(rough, 28, 0.4).map((v, i) => Math.abs(v[0]! - hill(i)))
    expect(Math.max(...off.slice(10, 190))).toBeLessThan(0.4)
  })

  it('goes round a closed line without a seam', () => {
    const ring = Array.from({ length: 120 }, (_, i) => [20 * Math.cos((i / 60) * Math.PI), 20 * Math.sin((i / 60) * Math.PI)])
    for (const [x, z] of smoothCurve(ring, 28, 1, true)) expect(Math.abs(Math.hypot(x!, z!) - 20)).toBeLessThan(0.6)
  })

  it('gives one straight, level edge for a jagged wall', () => {
    // A wall across the road at z = 0, moved back and forth by a metre or two, with a dent on top.
    const w = 9, meta = { x0: -36, z0: -36, dx: 8, dz: 8, w: w + 1, h: w + 1 }, cells: number[] = []
    const put = (height: (x: number, z: number) => number) => {
      for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
        cells.push(i, j)
        for (let b = 0; b < 5; b++) for (let a = 0; a < 5; a++) cells.push(Math.round(height(-36 + i * 8 + a * 2, -36 + j * 8 + b * 2) * 10))
      }
    }
    put(() => 200)
    put((x, z) => (z < 0.5 * Math.sin(x * 1.3) ? 200 : Math.abs(x) < 3 ? 205.2 : 206))
    const t = new Terrain({ ...meta, sharp: w * w, banks: w * w }, Int16Array.from([...Array((w + 1) ** 2).fill(2000), ...cells]))
    const banks = new Banks(t), line: number[] = [], tops: number[] = []
    for (let x = -20; x <= 20; x += 2) {
      let z = -10
      while (z < 10 && banks.at(x, z)!.rise < HANGS_AT) z += 0.1
      line.push(z)
      tops.push(banks.at(x, z)!.top)
    }
    expect(Math.max(...line) - Math.min(...line)).toBeLessThan(1)
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(0.5)
  })
})

it('describes the spot and the view for a screenshot', () => {
  const d = new Drive(square(), { x: 50, z: 1, heading: Math.PI / 2, edge: 0 })
  const text = debugInfo({ lat: 50.1, lon: 14.4, alt: 500, heading: 90 }, d, { yaw: -Math.PI / 2, tilt: Math.PI / 4, zoom: 1.5, inside: 0.256 }, -0.5, '800x600 @2', 'v1')
  expect(text.split('\n')).toEqual([
    'gps 50.100000, 14.400000  alt 500.0  heading 90',
    'edge 0 at 50.0 of 200.0 m  Bottom',
    'x 50.0  z 1.0  speed 0  steer -0.5  camera 270/45  zoom 1.50  inside 0.26',
    'screen 800x600 @2  map v1',
  ])
})

describe('street plates', () => {
  const axis = (v: Vector3, lean: number, yaw: number) => v.applyEuler(new Euler(lean, yaw, 0, 'YXZ'))
  it('tilt to the best angle', () => {
    for (const yaw of [0.7, 0.7 + Math.PI]) for (const [x, y, z] of [[0, 47, 37], [-60, 30, 5], [20, 59, -3], [0, 12, -40]] as const) {
      const to = new Vector3(x, y, z).normalize(), lean = leanTo(yaw, x, y, z)
      const facing = (l: number) => axis(new Vector3(0, 0, 1), l, yaw).dot(to)
      for (let l = -Math.PI; l < Math.PI; l += 0.01) expect(facing(l)).toBeLessThanOrEqual(facing(lean) + 1e-9)
    }
  })
  // The normal view, with the car at 0, 0 going north
  const camera = new PerspectiveCamera(46, 1.6, 1, 1400)
  camera.position.set(0, 33, 26)
  camera.lookAt(0, 0, -9)
  camera.updateMatrixWorld()
  const toTheRight = (yaw: number, at: Vector3) => {
    const [a, b] = [-1, 1].map((s) => new Vector3(at.x + Math.cos(yaw) * s, at.y + 2.6, at.z - Math.sin(yaw) * s).project(camera)) as [Vector3, Vector3]
    return b.x - a.x
  }
  it('are never upside down on screen, wherever they stand', () => {
    for (let x = -60; x <= 60; x += 15) for (let z = -90; z <= 15; z += 15) for (let yaw = 0; yaw < 6.3; yaw += 0.1) {
      const at = new Vector3(x, 0, z), now = upright(yaw, at, camera, true)
      expect(Math.abs(Math.sin(now - yaw))).toBeLessThan(1e-9)
      expect(toTheRight(now, at), `${x}, ${z} at ${yaw}`).toBeGreaterThan(-1e-6)
    }
  })
  it('only turn around once they are clearly upside down', () => {
    // Right in the middle, where perspective does not lean them
    const at = new Vector3(0, 0, -40), up = Math.PI / 2
    expect(upright(up + 0.03, at, camera, false)).toBe(up + 0.03)
    expect(upright(up + 0.03, at, camera, true)).toBe(up + 0.03 + Math.PI)
    expect(upright(up + 0.3, at, camera, false)).toBe(up + 0.3 + Math.PI)
  })
})

describe('dragging the view', () => {
  it('stays while held, then comes back softly and without swinging past', () => {
    const look = new Look(-0.5, 0.6)
    look.grab()
    look.drag(200, 1000)
    for (let i = 0; i < 300; i++) look.update(1 / 60)
    expect([look.yaw, look.tilt]).toEqual([1, 0.6])
    look.release()
    let last = look.yaw
    for (let i = 0; i < 60 * 8; i++) {
      look.update(1 / 60)
      expect(look.yaw).toBeLessThanOrEqual(last)
      expect(look.yaw).toBeGreaterThanOrEqual(0)
      if (i === 5) expect(look.yaw).toBeGreaterThan(0.97)
      if (i === 60) expect(look.yaw).toBeGreaterThan(0.3)
      if (i === 180) expect(look.yaw).toBeLessThan(0.03)
      last = look.yaw
    }
    expect([look.yaw, look.tilt]).toEqual([0, 0])
  })
  it('takes the short way back after a full turn', () => {
    const look = new Look(-0.5, 0.6)
    look.grab()
    look.drag(1300, 0)
    look.release()
    expect(look.yaw).toBeCloseTo(6.5 - 2 * Math.PI, 9)
  })
})

describe('zooming the view', () => {
  const run = (look: Look, seconds: number) => { for (let i = 0; i < seconds * 60; i++) look.update(1 / 60) }
  it('follows the wheel, waits, then comes back softly and without swinging past', () => {
    const look = new Look(-0.5, 0.6)
    look.scroll(200)
    expect(look.zoom).toBe(1)
    run(look, 2)
    expect(look.zoom).toBeCloseTo(Math.exp(0.3), 3)
    run(look, 0.9)
    expect(look.zoom).toBeCloseTo(Math.exp(0.3), 3)
    let last = look.zoom
    for (let i = 0; i < 60 * 9; i++) {
      look.update(1 / 60)
      expect(look.zoom).toBeLessThanOrEqual(last + 1e-9)
      expect(look.zoom).toBeGreaterThanOrEqual(1)
      expect(last - look.zoom).toBeLessThan(0.01)
      last = look.zoom
    }
    expect(look.zoom).toBe(1)
  })
  it('has limits, and stays while the view is held', () => {
    const look = new Look(-0.5, 0.6)
    look.scroll(1e5)
    look.grab()
    run(look, 10)
    expect(look.zoom).toBeCloseTo(1.8, 3)
    look.scroll(-1e5)
    run(look, 10)
    expect(look.zoom).toBeCloseTo(0.4, 3)
    look.release()
    look.reset()
    expect(look.zoom).toBe(1)
  })
})

describe('footbridges', () => {
  it('traces the sides of a bridge along its line', () => {
    // Heading east, so the right side is south.
    const line = [[0, 0], [10, 0], [20, 0]] as const
    expect(beside(line, [[-2, 3], [15, -1], [22, 0]])).toEqual([[-2, 3], [15, -1], [22, 0]])
    const side = curveThrough([[0, 4], [10, 2], [20, 4]], 10)
    expect(side).toHaveLength(11)
    expect(side[5]![1]).toBeCloseTo(2, 1)
    expect(side[10]).toEqual([20, 4])
  })

  it('hangs the deck between both ends', () => {
    const all = ribs({ left: [0, -20, 100, -20, 200, -20], right: [0, 20, 100, 20, 200, 20], ends: [1900, 1920] })
    expect(all.map((r) => r.y)).toEqual([190, 191, 192])
    expect(all[1]).toMatchObject({ left: [10, -2], right: [10, 2] })
  })

  it('finds the angle of the lane lines on both sides', () => {
    const w = 160, h = 200, slope = Math.tan((5 * Math.PI) / 180), data = new Uint8Array(w * h * 4), covered = new Uint8Array(w * h)
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const v = j - i * slope, line = [40, 75, 130].some((l) => Math.abs(v - l) < 2)
      data.fill(line ? 220 : i < 60 ? 50 : 110, (j * w + i) * 4, (j * w + i) * 4 + 3)
      covered[j * w + i] = i > 50 && i < 110 ? 255 : 0
    }
    expect(Math.abs((lineAngle({ data, covered, w, h }) * 180) / Math.PI - 5)).toBeLessThan(1)
  })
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
  it('read pasted coordinates', () => {
    const spot = { lat: 50.075363, lon: 14.445835 }
    for (const text of ['50.075363, 14.445835', ' 50.075363 14.445835\n', '50.075363,14.445835', '50.075363N, 14.445835E', '50.075363° N, 14.445835° E']) expect(parseCoordinates(text)).toEqual(spot)
    expect(parseCoordinates('gps 50.093475, 14.432341  alt 183.2  heading 85')).toEqual({ lat: 50.093475, lon: 14.432341, alt: 183.2, heading: 85 })
    for (const text of ['', 'Korunní', '50.075363', '50,075363', '95, 14', '50.1, 14.4, 3']) expect(parseCoordinates(text)).toBeNull()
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
      // Round kerbs at the inside of corners, exact everywhere else
      const corner = Math.max(Math.min(Math.abs(x), Math.abs(x - 200)), Math.min(Math.abs(z), Math.abs(z + 200))) < 14
      expect(gap).toBeGreaterThan(-0.3)
      expect(gap).toBeLessThan(corner ? 2.6 : 0.3)
    }
    expect(segments.length).toBeGreaterThan(1000)
    expect([...ends.values()].every((n) => n === 2)).toBe(true)
  })
})

describe('road border', () => {
  // A straight street in pieces of 25 m that are wide and narrow in turn
  const uneven = () => new Graph({
    names: [], nodes: Array.from({ length: 13 }, (_, i) => [i * 250, 0]).flat(), nodeHeights: Array(13).fill(0),
    edges: Array.from({ length: 12 }, (_, i): PackedEdge => [i, i + 1, -1, 4, 0, i % 2 ? 55 : 45, 50]),
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  const side = (lines: ReturnType<typeof smoothOutline>) =>
    lines.flatMap((l) => l.points).filter(([x, , z]) => x > 100 && x < 200 && z > 0).sort((a, b) => a[0] - b[0])

  it('is smooth where the widths in the map jump', () => {
    const g = uneven(), line = side(smoothOutline(g, g.edges, 150, 0, 80))
    const bends = line.slice(2).map((p, i) => {
      const a = line[i]!, b = line[i + 1]!
      return Math.abs(Math.atan2(p[2] - b[2], p[0] - b[0]) - Math.atan2(b[2] - a[2], b[0] - a[0]))
    })
    expect(line.length).toBeGreaterThan(80)
    expect(Math.max(...bends)).toBeLessThan(0.03)
  })
  it('stops the car right where it is drawn', () => {
    const g = uneven(), d = new Drive(g, { x: 105, z: 5, heading: Math.PI / 2, edge: 4 })
    let most = 0
    for (let i = 0; i < 600 && d.x < 195; i++) {
      d.step(1 / 60, { ...gas, steer: 0.25 })
      if (d.x < 125 || d.z < 3) continue
      const drawn = side(d.border.lines).reduce((a, b) => (Math.abs(b[0] - d.x) < Math.abs(a[0] - d.x) ? b : a))[2]
      most = Math.max(most, d.z + CAR_SIDE - drawn)
    }
    expect(d.x).toBeGreaterThan(125)
    expect(most).toBeLessThan(0.15)
  })
  it('runs straight past a side street, and keeps the corners tight', () => {
    // Main street from west to east, side street going south from its middle
    const g = new Graph({
      names: [], nodes: [0, 0, 1000, 0, 2000, 0, 1000, 1000], nodeHeights: [0, 0, 0, 0],
      edges: [[0, 1, -1, 4, 0, 45, 50], [1, 2, -1, 4, 0, 45, 50], [1, 3, -1, 4, 0, 88, 50]],
    }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
    const points = smoothOutline(g, g.edges, 100, 0, 80).flatMap((l) => l.points)
    const far = points.filter(([x, , z]) => x > 50 && x < 150 && z < 0)
    expect(far.length).toBeGreaterThan(80)
    for (const [, , z] of far) expect(Math.abs(z + 4.5 + CAR_HALF)).toBeLessThan(0.3)
    // Nothing further into the block than the kerb needs
    const block = points.filter(([x, , z]) => x > 120 && x < 150 && z > 0)
    for (const [, , z] of block) expect(z).toBeLessThan(4.5 + CAR_HALF + 0.5)
  })
  it('keeps corners in place', () => {
    const g = square()
    for (const l of smoothOutline(g, g.edges, 100, -100, 160)) l.points.forEach(([x, , z], i) =>
      expect(Math.hypot(x - l.from[i]![0], z - l.from[i]![1])).toBeLessThan(2.01))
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
    expect(g.project(d.edge, d.x, d.z).d).toBeLessThanOrEqual(d.edge.half + 0.5)
  }
})

it('the two directions of a bridge are one level road', () => {
  // The far end is 1 m higher on one side.
  const g = new Graph({
    names: ['Split'], nodes: [0, 0, 1000, 0, 1000, -100, 0, -100], nodeHeights: [0, 0, 10, 0],
    edges: [[0, 1, 0, 1, FLAG.bridge | FLAG.oneway, 29, 50], [2, 3, 0, 1, FLAG.bridge | FLAG.oneway, 29, 50]],
  }, new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9)))
  const [a, b] = g.edges as [Edge, Edge]
  expect(a.twins).toEqual([b.id])
  // No streets here, so nothing holds the ends either.
  for (const x of [5, 30, 50, 70, 95]) {
    expect(Math.abs(g.heightOn(a, x, x, 0) - g.heightOn(b, 100 - x, x, -10))).toBeLessThan(0.1)
    expect(g.heightOn(a, x, x, -5)).toBeCloseTo(g.heightOn(b, 100 - x, x, -5), 5)
  }
})

it('closes the mouth of a side road straight from corner to corner', () => {
  const kerbs = [4, 4, 4.5, 6, 16, 16, 6, 5, 5, 5], at = kerbs.map((_, i) => i * 2), wide = kerbs.map((k) => k === 16)
  const closed = across(kerbs, wide, at).map((v, i) => v ?? kerbs[i]!)
  expect(Math.max(...closed)).toBeLessThanOrEqual(5.01)
  closed.forEach((v, i) => { if (i) expect(v).toBeGreaterThanOrEqual(closed[i - 1]! - 0.01) })
  // A long opening is a square, and nothing else changes.
  const square = [4, 4, ...Array<number>(20).fill(16), 4, 4]
  expect(across(square, square.map((k) => k === 16), square.map((_, i) => i * 2)).some((v) => v !== undefined)).toBe(false)
  expect(across(kerbs, kerbs.map(() => false), at).some((v) => v !== undefined)).toBe(false)
})

it('opens tram tracks to cars only with rails in the lanes, and at crossings', () => {
  // Two one-way halves 12 m apart with tracks between them, and a street across at 100 m
  const flat = new Terrain({ x0: -5000, z0: -5000, dx: 5000, dz: 5000, w: 3, h: 3 }, new Int16Array(9))
  const data = { names: ['Main', 'Side'], nodes: [0, 0, 2000, 0, 2000, 120, 0, 120, 1000, -400, 1000, 500], nodeHeights: [0, 0, 0, 0, 0, 0],
    edges: [[0, 1, 0, 4, FLAG.oneway, 29, 50], [2, 3, 0, 4, FLAG.oneway, 29, 50], [4, 5, 1, 4, 0, 29, 50]] as PackedEdge[] }
  const box = (x0: number, z0: number, x1: number, z1: number) => Float64Array.from([x0, z0, x1, z0, x1, z1, x0, z1, x0, z0])
  const plain = new Graph(data, flat)
  const room = (rails: boolean, only: boolean, mapped = true) => {
    const shapes: Shape[] = [box(-10, -4, 210, 3), box(-10, 9, 210, 16), box(95, -50, 105, -4), box(95, 16, 105, 60)].map((r) => ({ kind: 'road', level: 0, rings: [r] }))
    shapes.push({ kind: 'tram', level: 0, rings: [box(-10, 3, 210, 9)] })
    const tracks = mapped ? [{ ax: -10, az: 6, bx: 210, bz: 6, only }] : []
    const kerbs = measureKerbs(plain, openTracks(plain, shapes, [rails, rails, false], tracks))
    return [50, 100].map((x) => kerbs.beside(0, x / 200, 1, false)!)
  }
  // Its own tracks: closed along the street, open where the other one crosses
  for (const [beside, crossing] of [room(false, false), room(false, false, false), room(true, true)]) {
    expect(beside).toBeCloseTo(3, 0)
    expect(crossing).toBeGreaterThan(10)
  }
  expect(room(true, false)[0]).toBeGreaterThan(10)
})

it('gets the same heights back from the packed file', async () => {
  const w = 5, h = 4, cells = [[1, 2], [3, 0]], size = w * h + cells.length * 27
  const data = Int16Array.from({ length: size }, (_, i) => Math.round(Math.sin(i * 7.3) * 32767))
  cells.forEach((c, n) => data.set(c, w * h + n * 27))
  const meta = { x0: 0, z0: 0, dx: 8, dz: 8, w, h, sharp: 1, banks: 1, fine: 50 }
  expect(await unpackHeights(new Uint8Array(await packHeights(data, meta)), meta)).toEqual(data)
})
