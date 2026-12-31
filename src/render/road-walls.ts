import * as THREE from 'three'
import type { Border, Line } from '../core/border.ts'
import type { Drive } from '../core/drive.ts'

const HEIGHT = 2.4
/** Just above the ground, or bumps cut the wall into pieces */
const FOOT = 0.15
/** Leans outward, otherwise walls beside the car are seen edge-on and vanish. */
const FLARE = 1.3

/** A low glass wall along the line the car bumps into. It fades out away from the road, and gets stronger when the car is close. */
export class RoadWalls {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly lift: number
  private border: Border | null = null
  private version = -1

  constructor(lift: number) {
    this.lift = lift
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      // The ground on screen is coarser than the line, and must not cut into it.
      polygonOffset: true, polygonOffsetUnits: -3000,
      uniforms: { car: { value: new THREE.Vector3() } },
      vertexShader: `
        attribute float up;
        varying float h;
        varying vec3 p;
        void main() { p = position; h = up; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 car;
        varying float h;
        varying vec3 p;
        void main() {
          float d = distance(p.xz, car.xz);
          float near = 1.0 - smoothstep(1.5, 13.0, d);
          float far = 1.0 - smoothstep(35.0, 75.0, d);
          // Strongest at the road, fading to nothing away from it
          float glass = pow(1.0 - h, 1.4);
          gl_FragColor = vec4(vec3(1.0), glass * (0.65 * far + 0.3 * near));
          #include <colorspace_fragment>
        }`,
    }))
    this.mesh.frustumCulled = false
    this.view(false)
  }

  update(d: Drive, y: number): void {
    ;(this.mesh.material.uniforms.car!.value as THREE.Vector3).set(d.x, y, d.z)
    d.border.update(d.edge, d.x, d.z)
    if (d.border === this.border && d.border.version === this.version) return
    this.border = d.border
    this.version = d.border.version
    this.rebuild(d.border.lines)
  }

  view(inside: boolean): void {
    // After the ground above cut roads (2), which would be painted over the glow of a street on top of it.
    // Inside a tunnel that ground is only a backdrop, so the glow comes even later.
    this.mesh.renderOrder = inside ? 2.5 : 2.2
  }

  private rebuild(lines: Line[]): void {
    const pos: number[] = [], up: number[] = [], index: number[] = []
    for (const { points, outward, closed } of lines) {
      const first = pos.length / 3, n = points.length
      points.forEach(([x, y, z], i) => {
        const [ox, oz] = outward[i]!, foot = y * this.lift + FOOT
        pos.push(x, foot, z, x + ox * FLARE, foot + HEIGHT, z + oz * FLARE)
        up.push(0, 1)
        if (i === n - 1 && !closed) return
        const v = first + i * 2, w = first + ((i + 1) % n) * 2
        index.push(v, w, v + 1, w, w + 1, v + 1)
      })
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('up', new THREE.Float32BufferAttribute(up, 1))
    geo.setIndex(index)
    this.mesh.geometry.dispose()
    this.mesh.geometry = geo
  }
}
