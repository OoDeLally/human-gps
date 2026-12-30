import type { Place } from './format.ts'
import { WORLD_SPEED, type Pose } from './drive.ts'
import type { Graph } from './graph.ts'
import { shortestRoute, type Route, type Spot } from './routing.ts'

export type Level = 'easy' | 'medium' | 'hard'

export interface Trip {
  level: Level
  fromName: string
  toName: string
  start: Pose
  /** Any of these counts. A street has one per road piece. */
  targets: Spot[]
  /** Set when any part of the named street is fine */
  street: string | null
  route: Route
  parSeconds: number
}

export const ARRIVE_RADIUS = 40
export const HINT_COST = 50
export const BUST_COST = 100

const MIN_KM = 1.5
const MAX_KM = 5.5

export function buildTrip(g: Graph, level: Level, from: Place, to: { name: string; targets: Spot[]; street: boolean }): Trip | null {
  const e = g.edges[from.edge]!
  const p = g.pointAt(e, from.along)
  const spot: Spot = { edge: e.id, along: from.along }
  const route = shortestRoute(g, spot, to.targets)
  if (!route) return null
  const par = route.edges.reduce((s, id) => s + g.edges[id]!.len / g.edges[id]!.limit, 0)
  return {
    level, fromName: from.name, toName: to.name, targets: to.targets, street: to.street ? to.name : null, route,
    start: { x: p.x, z: p.z, heading: Math.atan2(p.tx, -p.tz), edge: e.id },
    // Room for corners, a wrong guess or two and a moment to think.
    parSeconds: (par / WORLD_SPEED) * 1.5 + 25,
  }
}

export function randomTrip(g: Graph, places: Place[], level: Level, rnd: () => number = Math.random): Trip {
  const pick = <T>(l: T[]) => l[Math.floor(rnd() * l.length)]!
  const easy = places.filter((p) => p.level === 'easy')
  const goals = level === 'easy' ? easy : places.filter((p) => p.level === 'medium')
  for (let tries = 0; tries < 200; tries++) {
    const from = pick(easy)
    let to: { name: string; targets: Spot[]; street: boolean }
    if (level === 'hard') {
      const name = pick(g.edges).name
      if (!name) continue
      to = streetTarget(g, name)
    } else {
      const goal = pick(goals)
      if (goal.name === from.name) continue
      to = { name: goal.name, targets: [{ edge: goal.edge, along: goal.along }], street: false }
    }
    const trip = buildTrip(g, level, from, to)
    if (trip && trip.route.length > MIN_KM * 1000 && trip.route.length < MAX_KM * 1000) return trip
  }
  throw new Error('No suitable trip found')
}

export function streetTarget(g: Graph, name: string) {
  // A little way in, so the route really enters the street instead of just touching its corner.
  const targets = g.edges.filter((e) => e.name === name).flatMap((e) => {
    const inside = Math.min(15, e.len / 2)
    return [{ edge: e.id, along: inside }, { edge: e.id, along: e.len - inside }]
  })
  return { name, targets, street: true }
}

/** Closest point of the destination, for arrival checks and the hint arrow. */
export function nearestTarget(g: Graph, t: Trip, x: number, z: number): { x: number; z: number; y: number; d: number } {
  let best = { x: 0, z: 0, y: 0, d: Infinity }
  for (const s of t.targets) {
    const e = g.edges[s.edge]!
    const p = g.pointAt(e, s.along)
    const d = Math.hypot(p.x - x, p.z - z)
    if (d < best.d) best = { x: p.x, z: p.z, y: g.heightOn(e, s.along, p.x, p.z), d }
  }
  return best
}

export function arrived(g: Graph, t: Trip, car: { x: number; z: number; y: number; edge: { name: string | null } }): boolean {
  if (t.street) return car.edge.name === t.street
  const n = nearestTarget(g, t, car.x, car.z)
  return n.d < ARRIVE_RADIUS && Math.abs(n.y - car.y) < 8
}

export interface Score {
  total: number
  route: number
  time: number
  hints: number
  busts: number
}

export function score(t: Trip, r: { driven: number; seconds: number; hints: number; busts: number }): Score {
  const route = Math.round(700 * Math.min(1, t.route.length / Math.max(1, r.driven)))
  const time = Math.round(300 * Math.min(1, t.parSeconds / Math.max(1, r.seconds)))
  const hints = r.hints * HINT_COST, busts = r.busts * BUST_COST
  return { total: Math.max(0, route + time - hints - busts), route, time, hints: -hints, busts: -busts }
}
