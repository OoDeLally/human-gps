import * as THREE from 'three'

interface Spot {
  x: number
  z: number
}

/** Keeps 3D objects alive only for the spots closest to the car. */
export class Nearby<T extends Spot> {
  readonly group = new THREE.Group()
  private readonly cells = new Map<string, T[]>()
  protected readonly live = new Map<T, THREE.Object3D>()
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
    for (const [s, o] of this.live) if (!show.has(s)) { fade(o, 1); this.group.remove(o); this.live.delete(s) }
    for (const s of show) if (!this.live.has(s)) {
      const o = this.build(s)
      this.live.set(s, o)
      this.group.add(o)
    }
  }

  /** Hides single items or makes them see-through, for example the ones buried above a tunnel. 0 is hidden, 1 is solid. */
  filter(opacity: ((item: T) => number) | null): void {
    for (const [s, o] of this.live) {
      const k = opacity ? opacity(s) : 1
      o.visible = k > 0
      if (k > 0) fade(o, k)
    }
  }

  private cell(x: number, z: number) {
    return `${Math.floor(x / this.radius)},${Math.floor(z / this.radius)}`
  }
}

/** Items share their materials, so one that is see-through gets its own for that time. */
function fade(o: THREE.Object3D, opacity: number): void {
  o.traverse((m) => {
    if (!(m instanceof THREE.Mesh)) return
    const solid = m.userData.solid as THREE.Material | undefined
    if (opacity < 1) {
      if (!solid) {
        m.userData.solid = m.material
        m.material = m.material.clone()
        m.material.transparent = true
      }
      m.material.opacity = opacity
    } else if (solid) {
      m.material.dispose()
      m.material = solid
      delete m.userData.solid
    }
  })
}
