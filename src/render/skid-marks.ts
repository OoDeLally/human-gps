import * as THREE from 'three'

const MAX = 900
const WIDTH = 0.17
const TRACK = 1.05
const REAR = 1.75

/** Rubber left behind by the rear tyres. Old marks are overwritten. */
export class SkidMarks {
  readonly mesh: THREE.Mesh
  private readonly pos = new Float32Array(MAX * 12)
  private readonly geo = new THREE.BufferGeometry()
  private next = 0
  private last: [number, number, number][] | null = null

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage))
    const index: number[] = []
    for (let i = 0; i < MAX; i++) index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2)
    this.geo.setIndex(index)
    this.mesh = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({
      color: 0x0c0d0e, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }))
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1
  }

  clear(): void {
    this.pos.fill(0)
    this.geo.attributes.position!.needsUpdate = true
    this.last = null
  }

  update(on: boolean, x: number, y: number, z: number, heading: number): void {
    if (!on) { this.last = null; return }
    const sx = Math.sin(heading), sz = -Math.cos(heading)
    const at = (side: number): [number, number, number] => [x - sx * REAR - sz * side, y + 0.15, z - sz * REAR + sx * side]
    const wheels = [at(-TRACK - WIDTH), at(-TRACK + WIDTH), at(TRACK - WIDTH), at(TRACK + WIDTH)]
    if (!this.last) { this.last = wheels; return }
    if (Math.hypot(wheels[0]![0] - this.last[0]![0], wheels[0]![2] - this.last[0]![2]) < 0.35) return
    for (const w of [0, 2]) {
      this.pos.set([...this.last[w]!, ...this.last[w + 1]!, ...wheels[w]!, ...wheels[w + 1]!], this.next * 12)
      this.next = (this.next + 1) % MAX
    }
    this.last = wheels
    this.geo.attributes.position!.needsUpdate = true
  }
}
