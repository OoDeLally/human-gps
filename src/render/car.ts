import * as THREE from 'three'

const lambert = (color: number) => new THREE.MeshLambertMaterial({ color })

function box(w: number, h: number, l: number, m: THREE.Material, x = 0, y = 0, z = 0) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m)
  b.position.set(x, y, z)
  return b
}

/** Tapered cabin, narrower at the roof. */
function cabin(m: THREE.Material) {
  const g = new THREE.BoxGeometry(1.7, 0.62, 2.5)
  const p = g.attributes.position!
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setXYZ(i, p.getX(i) * 0.82, p.getY(i), p.getZ(i) * 0.68)
  g.computeVertexNormals()
  const c = new THREE.Mesh(g, m)
  c.position.set(0, 1.28, 0.25)
  return c
}

/** The model is built a bit bigger than the cars in the photo. This makes it as long as them, about 3.9 m. */
export const CAR_SIZE = 0.875

export interface CarModel {
  root: THREE.Group
  front: THREE.Object3D[]
  wheels: THREE.Object3D[]
  brakes: THREE.MeshBasicMaterial
  beacons: THREE.MeshBasicMaterial[]
}

/** Faces north (-z). The parts below add up to 4.5 m, then `CAR_SIZE` scales them. */
export function makeCar(kind: 'taxi' | 'police'): CarModel {
  const root = new THREE.Group()
  const body = new THREE.Group()
  const taxi = kind === 'taxi'
  const paint = lambert(taxi ? 0xffc21a : 0xf4f6f8)
  const glass = lambert(0x1c2730), dark = lambert(0x16181a)

  body.add(box(1.86, 0.55, 4.5, paint, 0, 0.7, 0))
  body.add(box(1.9, 0.16, 4.54, dark, 0, 0.42, 0))
  body.add(cabin(glass))
  body.add(box(1.34, 0.07, 1.68, paint, 0, 1.61, 0.25))
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff6d8 })
  const brakes = new THREE.MeshBasicMaterial({ color: 0x7a1414 })
  for (const s of [-1, 1]) {
    body.add(box(0.42, 0.16, 0.06, lamp, s * 0.66, 0.78, -2.26))
    body.add(box(0.42, 0.16, 0.06, brakes, s * 0.66, 0.78, 2.26))
  }

  const beacons: THREE.MeshBasicMaterial[] = []
  if (taxi) {
    body.add(box(0.9, 0.24, 0.34, new THREE.MeshBasicMaterial({ color: 0xffffff }), 0, 1.76, 0.2))
    // Checker strip along the doors
    for (let i = 0; i < 8; i++) for (const s of [-1, 1])
      body.add(box(0.03, 0.14, 0.24, i % 2 ? dark : lamp, s * 0.94, 0.82 - (i % 2) * 0.0, -1 + i * 0.26))
  } else {
    const blue = lambert(0x1d4fa8), lime = lambert(0xc9e14a)
    for (const s of [-1, 1]) {
      body.add(box(0.03, 0.22, 4.1, blue, s * 0.94, 0.8, 0))
      body.add(box(0.035, 0.1, 4.1, lime, s * 0.94, 0.62, 0))
    }
    body.add(box(1.2, 0.03, 0.8, blue, 0, 1, -1.6))
    for (const s of [-1, 1]) {
      const m = new THREE.MeshBasicMaterial({ color: 0x2a5bff })
      beacons.push(m)
      body.add(box(0.55, 0.2, 0.32, m, s * 0.32, 1.75, 0.2))
    }
  }

  const tyre = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 14).rotateZ(Math.PI / 2)
  const wheels: THREE.Object3D[] = [], front: THREE.Object3D[] = []
  for (const [x, z] of [[-0.86, -1.42], [0.86, -1.42], [-0.86, 1.42], [0.86, 1.42]] as const) {
    const pivot = new THREE.Group()
    const w = new THREE.Mesh(tyre, dark)
    pivot.position.set(x, 0.34, z)
    pivot.add(w)
    body.add(pivot)
    wheels.push(w)
    if (z < 0) front.push(pivot)
  }

  const c = document.createElement('canvas')
  c.width = c.height = 64
  const ctx = c.getContext('2d')!
  const grad = ctx.createRadialGradient(32, 32, 8, 32, 32, 32)
  grad.addColorStop(0, 'rgba(0,0,0,.6)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 64, 64)
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(3.2, 6).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
  )
  shadow.position.y = 0.12
  body.scale.setScalar(CAR_SIZE)
  shadow.scale.setScalar(CAR_SIZE)
  root.add(shadow, body)
  root.traverse((o) => { o.renderOrder = 3 })
  root.rotation.order = 'YXZ'
  return { root, front, wheels, brakes, beacons }
}
