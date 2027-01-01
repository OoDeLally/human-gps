/** Radians per pixel of dragging */
const TURN = 0.005
/** How quickly the view comes back. It starts and ends softly, and takes about 2.5 seconds. */
const RETURN = 2
/** Zoom per pixel of scrolling. One notch of a wheel is about 100 pixels, or 16%. */
const ZOOM = 0.0015
/** How quickly the view follows the wheel */
const FOLLOW = 12
/** The zoom comes back after this many seconds without scrolling */
const WAIT = 3
/** Closest and furthest, compared to the normal distance. Further out it would be a map. */
const NEAREST = 0.4
const FURTHEST = 1.8
/** Below this offset it counts as back, in radians */
const DONE = 1e-4

/** A spring that is damped just enough to never swing past the middle. Gives the next offset and speed. */
function spring(x: number, v: number, rate: number, dt: number): [number, number] {
  const k = (v + rate * x) * dt, e = Math.exp(-rate * dt)
  return [(x + k) * e, (v - rate * k) * e]
}

/** How far the player has dragged and zoomed the view away from the normal one. Comes back by itself. */
export class Look {
  /** Offsets in radians. Up is positive for `tilt`. */
  yaw = 0
  tilt = 0
  held = false
  /** Logarithms, so every notch of the wheel looks the same. 0 is the normal distance. */
  private near = 0
  private nearTo = 0
  private nearSpeed = 0
  private wait = 0
  private yawSpeed = 0
  private tiltSpeed = 0
  /** Limits for `tilt` */
  private readonly low: number
  private readonly high: number

  constructor(low: number, high: number) {
    this.low = low
    this.high = high
  }

  /** Distance of the camera compared to the normal one */
  get zoom(): number {
    return Math.exp(this.near)
  }

  /** Pixels of scrolling. Down zooms out. */
  scroll(dy: number): void {
    // On its way back it goes on from where it is.
    const from = this.wait > 0 ? this.nearTo : this.near
    this.nearTo = Math.min(Math.log(FURTHEST), Math.max(Math.log(NEAREST), from + dy * ZOOM))
    this.wait = WAIT
  }

  grab(): void {
    this.held = true
    this.yawSpeed = this.tiltSpeed = 0
  }

  /** Pixels to the right and down. Turns the scene like a model on a table. */
  drag(dx: number, dy: number): void {
    if (!this.held) return
    this.yaw += dx * TURN
    this.tilt = Math.min(this.high, Math.max(this.low, this.tilt + dy * TURN))
  }

  release(): void {
    this.held = false
    // The short way back, also after several turns around the car
    this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw))
  }

  /** Back to normal at once. What is being dragged stays. */
  reset(): void {
    this.near = this.nearTo = this.nearSpeed = this.wait = 0
    if (!this.held) this.yaw = this.tilt = this.yawSpeed = this.tiltSpeed = 0
  }

  update(dt: number): void {
    // Holding the view holds the zoom too.
    if (!this.held) this.wait = Math.max(0, this.wait - dt)
    if (!this.wait) this.nearTo = 0
    const [off, speed] = spring(this.near - this.nearTo, this.nearSpeed, this.wait ? FOLLOW : RETURN, dt)
    const there = Math.hypot(off, speed) < DONE
    this.near = there ? this.nearTo : this.nearTo + off
    this.nearSpeed = there ? 0 : speed

    if (this.held || (!this.yaw && !this.tilt)) return
    ;[this.yaw, this.yawSpeed] = spring(this.yaw, this.yawSpeed, RETURN, dt)
    ;[this.tilt, this.tiltSpeed] = spring(this.tilt, this.tiltSpeed, RETURN, dt)
    if (Math.hypot(this.yaw, this.tilt) < DONE) this.yaw = this.tilt = this.yawSpeed = this.tiltSpeed = 0
  }
}
