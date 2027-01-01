import { Border, MOST_IN } from './border.ts'
import { CAR_HALF, type Edge, type Graph, type Projected } from './graph.ts'
import type { RoadShape } from './road-shape.ts'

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
/** Half the width of the car. Its side touches the edge of the road, not its centre. */
export const CAR_SIDE = 0.85
/** The widths of the roads are made for a wider car, so this one gets closer to the kerb. */
const SLIM = CAR_HALF - CAR_SIDE
/** Metres between the axles of the model in render/car.ts */
const WHEELBASE = 2.49
/** Front wheels at full lock, in radians. Gives a turning circle of about 11 m. */
const FULL_LOCK = 0.447
/** Top speed backwards, in m/s */
const REVERSE = 7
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
  /** Switched off by the debug menu to allow driving the wrong way, and reversing as fast as driving forward */
  policed = true
  /** Where the front wheels point relative to the car, in radians. Positive is right. */
  wheelAngle = 0
  /** Rear tyres are sliding */
  skidding = false
  /** Speed lost in the last hit against the edge, m/s. The listener resets it. */
  bump = 0
  /** The edge of the road, which stops the car */
  readonly border: Border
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
    this.border = new Border(g)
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

    const v = Math.abs(this.speed)
    const locked = c.handbrake && v > 5
    // Full lock at walking pace. At speed the driver turns the wheel less.
    const sharpest = Math.min(Math.tan(FULL_LOCK), (WHEELBASE * 2.9) / (1 + v / 24) / Math.max(0.1, v * WORLD_SPEED))
    this.wheelAngle = c.steer * Math.atan(sharpest)
    // The rear wheels cannot move sideways, so the middle of the car drifts towards the turn.
    const drift = Math.atan(Math.tan(this.wheelAngle) / 2)

    // With grip the car goes where it points. Locked rear wheels let it slide on.
    const slide = wrapAngle(this.heading - this.course)
    const grip = locked ? 2 : Math.abs(slide) > 0.12 ? 7 : 50
    this.course = wrapAngle(this.course + slide * Math.min(1, grip * dt))
    this.skidding = v > 5 && (c.handbrake || Math.abs(slide) > 0.2)
    if (this.skidding) this.speed -= this.speed * Math.min(1, Math.abs(Math.sin(slide)) * 1.2 * dt)

    const ox = this.x, oz = this.z
    const step = this.speed * WORLD_SPEED * dt
    this.x += Math.sin(this.course + drift) * step
    this.z -= Math.cos(this.course + drift) * step

    let hits = this.hits(this.g.reachable(this.edge, this.x, this.z, REACH)), inside: Hit[], hit: Hit
    if (this.g.shape) ({ inside, hit } = this.keepInside(this.g.shape, hits, dt))
    else {
      // Smoothing never moves the edge further in than this, so most of the time it doesn't matter.
      const clear = hits.some((h) => h.p.d <= this.g.reach(h.e, h.p, this.x, this.z) - MOST_IN)
      if (!clear) {
        this.border.update(this.edge, this.x, this.z)
        // The same roads as the edge, or the car could cross an island to a road that is not in the list.
        hits = this.hits(this.border.roads)
      }
      const slack = clear ? 0 : this.border.slack(this.x, this.z, this.past(hits, this.x, this.z)) + SLIM
      inside = hits.filter((h) => h.p.d <= this.g.reach(h.e, h.p, this.x, this.z) + slack)
      hit = inside.length
        ? inside.reduce((a, b) => (this.cost(b) < this.cost(a) ? b : a))
        : hits.reduce((a, b) => (b.p.d - this.g.reach(b.e, b.p, this.x, this.z) < a.p.d - this.g.reach(a.e, a.p, this.x, this.z) ? b : a))
      if (inside.length) this.touching = false
      else this.scrape(hits, hit, slack, dt)
    }
    this.settle(hit)

    const moved = Math.hypot(this.x - ox, this.z - oz)
    this.driven += moved
    // Only rolling turns the car. Pushing against a wall does not.
    const rolled = Math.min(moved, Math.abs(step)) * Math.sign(step)
    this.heading = wrapAngle(this.heading + ((rolled * Math.cos(drift) * Math.tan(this.wheelAngle)) / WHEELBASE) * (locked ? 1.7 : 1))
    const n = this.trail.length
    if (Math.hypot(this.x - this.trail[n - 2]!, this.z - this.trail[n - 1]!) > 6) this.trail.push(this.x, this.z)
    return this.police(inside, moved)
  }

  /** Keeps the side of the car at the line that is drawn, and finds the road it is on. */
  private keepInside(shape: RoadShape, hits: Hit[], dt: number): { inside: Hit[]; hit: Hit } {
    const deep = (h: Hit) => shape.depth(h.e, h.p.along, this.x, this.z)
    const free = hits.some((h) => deep(h) > CAR_SIDE + 0.1) && !shape.islandsNear(this.x, this.z, 8).length
    if (!free) {
      this.border.update(this.edge, this.x, this.z)
      let nx = 0, nz = 0, touch = false
      for (let i = 0; i < 4; i++) {
        const at = this.border.nearest(this.x, this.y, this.z)
        if (!at || at.d >= CAR_SIDE - 0.005) break
        if (!touch) { nx = at.nx; nz = at.nz; touch = true }
        this.x -= at.nx * (CAR_SIDE - at.d)
        this.z -= at.nz * (CAR_SIDE - at.d)
      }
      if (touch) { this.rub(nx, nz, dt); hits = hits.map((h) => ({ e: h.e, p: this.g.project(h.e, this.x, this.z) })) }
      else this.touching = false
    } else this.touching = false
    // On the corner of a junction the car is on none of them. Then it is the closest one.
    const inside = hits.filter((h) => deep(h) > 0), among = inside.length ? inside : hits
    const hit = among.reduce((a, b) => (inside.length ? this.cost(b) < this.cost(a) : deep(b) > deep(a)) ? b : a)
    return { inside, hit }
  }

  /** The roads from a list that the car can be on here */
  private hits(roads: Edge[]): Hit[] {
    const near = roads.map((e): Hit => ({ e, p: this.g.project(e, this.x, this.z) }))
      .filter((h) => h.e === this.edge || this.throughMouth(h.e) || this.level(h))
    const open = near.filter((h) => !this.g.pastMouth(h.e, h.p, this.x, this.z))
    return open.length ? open : near
  }

  /** In or out of a tunnel. The ground beside a mouth can be metres higher, but this is still the way on. */
  private throughMouth(e: Edge): boolean {
    const o = this.edge
    return e.tunnel !== o.tunnel && (e.a === o.a || e.a === o.b || e.b === o.a || e.b === o.b)
  }

  /** Close enough in height to roll onto. */
  private level({ e, p }: Hit): boolean {
    return Math.abs(this.g.heightOn(e, p.along, p.x, p.z) - this.y) < 5
  }

  private place(p: Pose): void {
    this.x = p.x
    this.z = p.z
    this.heading = p.heading
    this.course = p.heading
    this.speed = 0
    this.wrong = this.wheelAngle = 0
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
      else if (this.policed) slowTo(-REVERSE, 9)
      else slowTo(-top, 15)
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

  /** How far a spot is outside of the plain widths of all these roads. Negative on the road. */
  private past(hits: Hit[], x: number, z: number): number {
    return Math.min(...hits.map((h) => {
      const q = this.g.project(h.e, x, z)
      return q.d - this.g.reach(h.e, q, x, z)
    }))
  }

  /** Holds the car at the edge of the road. Steering away is up to the driver. */
  private scrape(hits: Hit[], { e, p }: Hit, slack: number, dt: number): void {
    // How far a spot is outside of all roads here
    const island = this.border.onIsland(this.x, this.z)
    const over = (x: number, z: number) => {
      const past = this.past(hits, x, z)
      return past - (island ? this.border.slack(x, z, past) + SLIM : slack)
    }
    // Back at a right angle to the kerb, which can run at any angle to the road. So the car slides along it.
    let nx = (this.x - p.x) / (p.d || 1), nz = (this.z - p.z) / (p.d || 1), x = this.x, z = this.z, out = over(x, z)
    for (let i = 0; i < 4 && out > 0.01; i++) {
      const gx = (over(x + 0.2, z) - over(x - 0.2, z)) / 0.4, gz = (over(x, z + 0.2) - over(x, z - 0.2)) / 0.4, steep = Math.hypot(gx, gz)
      if (steep < 0.2) break
      if (i === 0) { nx = gx / steep; nz = gz / steep }
      x -= (gx / steep) * (out / Math.max(1, steep))
      z -= (gz / steep) * (out / Math.max(1, steep))
      out = over(x, z)
    }
    if (out > 0.1) {
      const room = this.g.reach(e, p, this.x, this.z) + slack
      nx = (this.x - p.x) / (p.d || 1)
      nz = (this.z - p.z) / (p.d || 1)
      x = p.x + nx * room
      z = p.z + nz * room
    }
    this.x = x
    this.z = z
    this.rub(nx, nz, dt)
  }

  /** Touching the edge costs speed. `nx`, `nz` point out of the road. */
  private rub(nx: number, nz: number, dt: number): void {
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
    // Either lane is fine where both directions form one street.
    const against = this.edge.oneway && !this.edge.twins.length && this.alignment(this.g.project(this.edge, this.x, this.z)) < -0.5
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
