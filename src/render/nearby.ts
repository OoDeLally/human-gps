import * as THREE from 'three'

interface Spot {
  x: number
  z: number
}

/** Keeps 3D objects alive only for the spots closest to the car. */
export class Nearby<T extends Spot> {
  readonly group = new THREE.Group()
  private readonly cells = new Map<string, T[]>()
  private readonly live = new Map<T, THREE.Object3D>()
  private readonly radius: number
  private readonly max: number
  private readonly build: (item: T) => THREE.Object3D

  constructor(items: T[], radius: number, max: number, build: (item: T) => THREE.Object3D) {
    this.radius = radius
    this.max = max
    this.build = build
    for (const i of items) {
      const k = this.cell(i.x, i.z), list = this.cells.get(k)
      if (list) list.push(i)
      else this.cells.set(k, [i])
    }
  }

  update(x: number, z: number): void {
    const near: [number, T][] = []
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++)
      for (const s of this.cells.get(this.cell(x + i * this.radius, z + j * this.radius)) ?? []) {
        const d = Math.hypot(s.x - x, s.z - z)
        if (d < this.radius) near.push([d, s])
      }
    const show = new Set(near.sort((a, b) => a[0] - b[0]).slice(0, this.max).map((n) => n[1]))
    for (const [s, o] of this.live) if (!show.has(s)) { this.group.remove(o); this.live.delete(s) }
    for (const s of show) if (!this.live.has(s)) {
      const o = this.build(s)
      this.live.set(s, o)
      this.group.add(o)
    }
  }

  /** Hides single items, for example the ones buried above a tunnel. */
  filter(visible: ((item: T) => boolean) | null): void {
    for (const [s, o] of this.live) o.visible = !visible || visible(s)
  }

  private cell(x: number, z: number) {
    return `${Math.floor(x / this.radius)},${Math.floor(z / this.radius)}`
  }
}
