import type { Edge, Graph, Projected } from './graph.ts'

export interface Controls {
  /** -1 left to 1 right */
  steer: number
  gas: boolean
  brake: boolean
  handbrake: boolean
}

export interface Pose {
  x: number
  z: number
  /** Bearing in radians: 0 north, clockwise */
  heading: number
  edge: number
}

export type DriveEvent = 'none' | 'busted'

/**
 * The car covers ground this many times faster than the dial says. The dial
 * shows honest city speeds, the trip stays short. All `speed` values are dial
 * speeds in m/s.
 */
export const WORLD_SPEED = 2

const GRAVITY = 9.81
const REACH = 55
const WRONG_WAY_LIMIT = 14
/** After a police stop you go back at least this far before the bad turn. */
const REWIND = 18

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

interface Hit {
  e: Edge
  p: Projected
}

export class Drive {
  x = 0
  z = 0
  heading = 0
  /** What the dial shows, in m/s */
  speed = 0
  edge: Edge
  along = 0
  y = 0
  /** Slope in the direction the car faces, positive is uphill */
  grade = 0
  driven = 0
  busts = 0
  /** Switched off by the debug menu to allow driving the wrong way */
  policed = true
  /** Rear tyres are sliding */
  skidding = false
  /** Speed lost in the last hit against the edge, m/s. The listener resets it. */
  bump = 0
  /** Every few metres, for the results map */
  readonly trail: number[] = []

  private readonly g: Graph
  /** Direction of travel. Differs from the heading while sliding. */
  private course = 0
  private touching = false
  /** Slope the engine has got used to. It lags behind the real one. */
  private settled = 0
  private wrong = 0
  private legal: (Pose & { at: number })[] = []

  constructor(g: Graph, start: Pose) {
    this.g = g
    this.edge = g.edges[start.edge]!
    this.place(start)
    this.trail.push(this.x, this.z)
  }

  get topSpeed(): number {
    return this.edge.limit
  }

  /** Puts the car back where it was before it entered the one-way street. */
  rewind(): void {
    const now = this.legal.at(-1)?.at ?? 0
    const back = this.legal.findLast((p) => now - p.at >= REWIND) ?? this.legal[0]!
    this.legal = [back]
    this.place(back)
    this.trail.push(this.x, this.z)
  }

  step(dt: number, c: Controls): DriveEvent {
    this.accelerate(dt, c)

    // Tight at walking pace, wide at speed.
    const v = Math.abs(this.speed)
    const locked = c.handbrake && v > 5
    const turn = c.steer * Math.min(1, v / 2.5) * (2.9 / (1 + v / 24)) * (locked ? 1.7 : 1) * Math.sign(this.speed || 1)
    this.heading = wrapAngle(this.heading + turn * dt)

    // With grip the car goes where it points. Locked rear wheels let it slide on.
    const slide = wrapAngle(this.heading - this.course)
    const grip = locked ? 2 : Math.abs(slide) > 0.12 ? 7 : 50
    this.course = wrapAngle(this.course + slide * Math.min(1, grip * dt))
    this.skidding = v > 5 && (c.handbrake || Math.abs(slide) > 0.2)
    if (this.skidding) this.speed -= this.speed * Math.min(1, Math.abs(Math.sin(slide)) * 1.2 * dt)

    const ox = this.x, oz = this.z
    this.x += Math.sin(this.course) * this.speed * WORLD_SPEED * dt
    this.z -= Math.cos(this.course) * this.speed * WORLD_SPEED * dt

    const hits = this.g.reachable(this.edge, this.x, this.z, REACH)
      .map((e): Hit => ({ e, p: this.g.project(e, this.x, this.z) }))
      .filter((h) => h.e === this.edge || Math.abs(this.g.heightOn(h.e, h.p.along, h.p.x, h.p.z) - this.y) < 5)
    const inside = hits.filter((h) => h.p.d <= this.g.room(h.e, h.p.along, h.p.side))
    const hit = inside.length
      ? inside.reduce((a, b) => (this.cost(b) < this.cost(a) ? b : a))
      : hits.reduce((a, b) => (b.p.d - this.g.room(b.e, b.p.along, b.p.side) < a.p.d - this.g.room(a.e, a.p.along, a.p.side) ? b : a))
    if (inside.length) this.touching = false
    else this.scrape(hit, dt)
    this.settle(hit)

    const moved = Math.hypot(this.x - ox, this.z - oz)
    this.driven += moved
    const n = this.trail.length
    if (Math.hypot(this.x - this.trail[n - 2]!, this.z - this.trail[n - 1]!) > 6) this.trail.push(this.x, this.z)
    return this.police(inside, moved)
  }

  private place(p: Pose): void {
    this.x = p.x
    this.z = p.z
    this.heading = p.heading
    this.course = p.heading
    this.speed = 0
    this.wrong = 0
    this.skidding = this.touching = false
    this.settled = 0
    this.edge = this.g.edges[p.edge]!
    const pr = this.g.project(this.edge, p.x, p.z)
    this.settle({ e: this.edge, p: pr })
    if (!this.legal.length) this.legal.push({ ...p, at: this.driven })
  }

  private accelerate(dt: number, c: Controls): void {
    const top = this.topSpeed
    // The start of a climb costs speed. Then the driver shifts down and the car
    // works its way back up to the limit.
    this.settled += (this.grade - this.settled) * Math.min(1, dt / 1.6)
    const strain = Math.max(0, this.grade - Math.max(0, this.settled))
    const pace = top * (1 - Math.min(0.22, strain * 2))
    const pull = -GRAVITY * (this.grade > 0 ? this.grade * 0.6 : this.grade * 1.4)
    const slowTo = (target: number, rate: number) => {
      this.speed = this.speed > target ? Math.max(target, this.speed - rate * dt) : Math.min(target, this.speed + rate * dt)
    }
    if (c.handbrake) slowTo(0, 13)
    else if (c.brake) {
      if (this.speed > 0) slowTo(0, 30 - pull)
      else slowTo(-7, 9)
    } else if (c.gas) {
      if (this.speed < 0) slowTo(0, 30)
      else if (this.speed > top) slowTo(top, 14)
      else if (this.speed > pace) slowTo(pace, 5)
      else this.speed = Math.min(pace, this.speed + Math.max(2.5, 15 * (1 - (this.speed / top) ** 3) + 1 + pull) * dt)
    } else {
      const rolling = Math.abs(this.speed) > 1 ? pull * dt : 0
      slowTo(0, 4.5 + Math.abs(this.speed) * 0.15)
      if (this.speed) this.speed += rolling
      if (this.speed > top) slowTo(top, 14)
    }
  }

  /** Cosine between where the car is going and the edge direction. */
  private alignment(p: Projected): number {
    const dir = this.speed < -0.1 ? -1 : 1
    return (Math.sin(this.heading) * p.tx - Math.cos(this.heading) * p.tz) * dir
  }

  private isLegal(h: Hit): boolean {
    return !h.e.oneway || this.alignment(h.p) > -0.2
  }

  private cost(h: Hit): number {
    return h.p.d / h.e.half + (1 - Math.abs(this.alignment(h.p))) * 1.4
      + (this.isLegal(h) ? 0 : 0.6) - (h.e === this.edge ? 0.2 : 0)
  }

  /** Holds the car at the edge of the road. Steering away is up to the driver. */
  private scrape({ e, p }: Hit, dt: number): void {
    const room = this.g.room(e, p.along, p.side)
    const nx = (this.x - p.x) / (p.d || 1), nz = (this.z - p.z) / (p.d || 1)
    this.x = p.x + nx * room
    this.z = p.z + nz * room
    const dir = this.speed < 0 ? -1 : 1
    const into = Math.max(0, (Math.sin(this.course) * nx - Math.cos(this.course) * nz) * dir)
    const before = Math.abs(this.speed)
    if (!this.touching) this.speed *= 1 - into * 0.7
    // A little speed is left so the car can scrape along and steer out.
    if (Math.abs(this.speed) > 2.5) this.speed *= Math.max(0, 1 - (0.6 + into * 5) * dt)
    if (!this.touching && before > 3) this.bump = Math.max(this.bump, before * into)
    this.touching = true
  }

  private settle(h: Hit): void {
    this.edge = h.e
    this.along = h.p.along
    // Under the car itself. Wide roads on a slope are metres higher on one side.
    this.y = this.g.heightOn(h.e, h.p.along, this.x, this.z)
    const probe = 8
    const a = this.g.pointAt(h.e, h.p.along - probe), b = this.g.pointAt(h.e, h.p.along + probe)
    const lo = Math.max(0, h.p.along - probe), hi = Math.min(h.e.len, h.p.along + probe)
    const rise = this.g.heightOn(h.e, hi, b.x, b.z) - this.g.heightOn(h.e, lo, a.x, a.z)
    const facing = Math.sin(this.heading) * h.p.tx - Math.cos(this.heading) * h.p.tz
    // Very short pieces give noisy slopes, so measure over at least 6 m.
    const target = clamp((rise / Math.max(6, hi - lo)) * facing, -0.25, 0.25)
    this.grade += (target - this.grade) * 0.12
  }

  private police(inside: Hit[], moved: number): DriveEvent {
    const against = this.edge.oneway && this.alignment(this.g.project(this.edge, this.x, this.z)) < -0.5
    const excused = inside.some((h) => Math.abs(this.alignment(h.p)) > 0.5 && this.isLegal(h))
    if (against && !excused) {
      if (!this.policed) { this.wrong = 0; return 'none' }
      this.wrong += moved
      if (this.wrong > WRONG_WAY_LIMIT) {
        this.busts++
        this.speed = 0
        return 'busted'
      }
      return 'none'
    }
    this.wrong = 0
    const last = this.legal.at(-1)
    // Only remember spots that are safe to be sent back to.
    const here = this.g.project(this.edge, this.x, this.z)
    const facing = Math.sin(this.heading) * here.tx - Math.cos(this.heading) * here.tz
    if ((!this.edge.oneway || facing > 0.5) && (!last || this.driven - last.at > 3)) {
      this.legal.push({ x: this.x, z: this.z, heading: this.heading, edge: this.edge.id, at: this.driven })
      if (this.legal.length > 40) this.legal.shift()
    }
    return 'none'
  }
}
