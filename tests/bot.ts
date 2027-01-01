import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Drive, WORLD_SPEED, wrapAngle } from '../src/core/drive.ts'
import type { CityData } from '../src/core/format.ts'
import { Graph } from '../src/core/graph.ts'
import { RoadShape } from '../src/core/road-shape.ts'
import { unpackHeights } from '../src/core/packed-heights.ts'
import { Terrain } from '../src/core/terrain.ts'
import { arrived, randomTrip, score, type Level } from '../src/core/trips.ts'

const data = JSON.parse(readFileSync('public/cities/prague/city.json', 'utf8')) as CityData
const bin = readFileSync('public/cities/prague/heights.bin')
export const g = new Graph(data, new Terrain(data.heights, await unpackHeights(new Uint8Array(bin), data.heights)), readFileSync('public/cities/prague/kerbs.bin'))
g.shape = new RoadShape(g, readFileSync('public/cities/prague/roads.bin'))

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A bot that knows the best route should be able to drive it with the same
 * controls as a player. Split over several files so the trips run in parallel.
 */
export function botTrips(shard: number, shards: number, total = 150) {
  const seeds = Array.from({ length: total }, (_, i) => i).filter((i) => i % shards === shard)
  it.each(seeds)('bot finishes trip %i', (seed) => {
    const level = (['easy', 'medium', 'hard'] as Level[])[seed % 3]!
    const trip = randomTrip(g, data.places, level, seeded(seed + 1))
    const d = new Drive(g, trip.start)
    // The route as a point every 2 m
    const line: [number, number][] = []
    const path = trip.route.path
    for (let q = 0; q + 3 < path.length; q += 2) {
      const dx = path[q + 2]! - path[q]!, dz = path[q + 3]! - path[q + 1]!
      const n = Math.ceil(Math.hypot(dx, dz) / 2)
      for (let k = 0; k < n; k++) line.push([path[q]! + (dx * k) / n, path[q + 1]! + (dz * k) / n])
    }
    line.push([path.at(-2)!, path.at(-1)!])
    // The route to a street ends at its corner. Turn in, because only that counts.
    if (trip.street) {
      const [x, z] = line.at(-1)!
      const e = g.near(x, z, 5).filter((o) => o.name === trip.street && o.len > 10)
        .map((o) => ({ o, p: g.project(o, x, z) })).filter(({ o, p }) => p.d < 4 && !(o.oneway && p.along > o.len / 2))[0]
      // A route that already ends inside the street goes on the same way, not back out of it.
      const inside = e && e.p.along > 2 && e.p.along < e.o.len - 2, before = line[Math.max(0, line.length - 3)]!
      const on = e && (inside ? (x - before[0]) * e.p.tx + (z - before[1]) * e.p.tz > 0 : e.p.along < e.o.len / 2)
      if (e) for (let s = 2; s <= Math.min(20, e.o.len); s += 2) {
        const p = g.pointAt(e.o, on ? e.p.along + s : e.p.along - s)
        line.push([p.x, p.z])
      }
    }
    const bearing = (k: number) => {
      const p = line[Math.min(line.length - 1, k)]!
      return wrapAngle(Math.atan2(p[0] - d.x, -(p[1] - d.z)) - d.heading)
    }
    // Turn the car if the route leaves the other way.
    d.heading = wrapAngle(d.heading + bearing(3))
    let t = 0, at = 0
    const dt = 1 / 60
    while (!arrived(g, trip, d) && t < 900) {
      const off = (k: number) => Math.hypot(line[k]![0] - d.x, line[k]![1] - d.z)
      for (let k = at; k < Math.min(line.length, at + 20); k++) if (off(k) < off(at)) at = k
      const diff = bearing(at + 3 + Math.round(Math.abs(d.speed) * WORLD_SPEED * 0.15))
      // Brake for corners within the next 30 m, like a sensible driver.
      const bend = Math.max(...[3, 6, 9, 12, 15].map((k) => Math.abs(bearing(at + k))))
      const want = bend > 0.8 ? 4.5 : bend > 0.35 ? 9 : 99
      const ev = d.step(dt, { steer: Math.max(-1, Math.min(1, diff * 4)), gas: d.speed < want, brake: d.speed > want + 2, handbrake: false })
      expect(ev, `busted on ${d.edge.name} at ${d.x.toFixed()},${d.z.toFixed()}`).toBe('none')
      t += dt
    }
    expect(t, `stuck on ${d.edge.name} at ${d.x.toFixed()},${d.z.toFixed()} heading to ${trip.toName}`).toBeLessThan(900)
    const s = score(trip, { driven: d.driven, seconds: t, hints: 0, busts: 0 })
    console.log(`${level} ${trip.fromName} to ${trip.toName}: best ${trip.route.length.toFixed()} m, drove ${d.driven.toFixed()} m in ${t.toFixed()} s (par ${trip.parSeconds.toFixed()}), ${s.total}`)
    expect(d.driven / trip.route.length).toBeLessThan(1.1)
    expect(s.total).toBeGreaterThan(850)
  })
}
