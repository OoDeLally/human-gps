import * as THREE from 'three'
import type { Drive } from '../core/drive.ts'
import type { Graph } from '../core/graph.ts'
import { roadOutline } from '../core/outline.ts'

export const REACH = 80
const REBUILD_AFTER = 12
const HEIGHT = 2.4
/** Leans outward, otherwise walls beside the car are seen edge-on and vanish. */
const FLARE = 1.3

/** A low glass wall along the line the car bumps into. It lights up when the car gets close. */
export class RoadWalls {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly g: Graph
  private readonly lift: number
  private at = { x: Infinity, z: Infinity, edge: -1 }

  constructor(g: Graph, lift: number) {
    this.g = g
    this.lift = lift
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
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
          vec3 color = mix(vec3(1.0), vec3(1.0, 0.45, 0.08), near * near);
          // Solid at the foot, fading to nothing at the top
          float glass = pow(1.0 - h, 1.4);
          gl_FragColor = vec4(color, glass * (0.34 * far + 0.5 * near));
          #include <colorspace_fragment>
        }`,
    }))
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 2
  }

  update(d: Drive, y: number): void {
    ;(this.mesh.material.uniforms.car!.value as THREE.Vector3).set(d.x, y, d.z)
    if (d.edge.id === this.at.edge && Math.hypot(d.x - this.at.x, d.z - this.at.z) < REBUILD_AFTER) return
    this.at = { x: d.x, z: d.z, edge: d.edge.id }
    this.rebuild(d)
  }

  private rebuild(d: Drive): void {
    const { segments, outward } = roadOutline(this.g, this.g.reachable(d.edge, d.x, d.z, REACH), d.x, d.z, REACH)
    const n = segments.length / 6
    const pos = new Float32Array(n * 12), up = new Float32Array(n * 4), index: number[] = []
    for (let i = 0; i < n; i++) {
      const [ax, ay, az, bx, by, bz] = segments.slice(i * 6, i * 6 + 6) as [number, number, number, number, number, number]
      const [ox, oz, qx, qz] = outward.slice(i * 4, i * 4 + 4) as [number, number, number, number]
      const a = ay * this.lift - 0.1, b = by * this.lift - 0.1
      pos.set([ax, a, az, bx, b, bz, ax + ox * FLARE, a + HEIGHT, az + oz * FLARE, bx + qx * FLARE, b + HEIGHT, bz + qz * FLARE], i * 12)
      up.set([0, 0, 1, 1], i * 4)
      const v = i * 4
      index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('up', new THREE.BufferAttribute(up, 1))
    geo.setIndex(index)
    this.mesh.geometry.dispose()
    this.mesh.geometry = geo
  }
}
