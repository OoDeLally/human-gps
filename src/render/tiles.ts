import * as THREE from 'three'
import type { Projection } from '../core/geo.ts'
import type { Portal } from '../core/portals.ts'
import type { Terrain } from '../core/terrain.ts'

const MAX_PORTALS = 8
const MAX_TUBE = 32
const ROOT = 16
const PARALLEL = 14
const KEEP_MS = 8000
/** Radius around the car that has any ground at all */
const HORIZON = 750

interface Tile {
  z: number
  tx: number
  ty: number
  x: number
  zz: number
  size: number
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> | null
  state: 'new' | 'loading' | 'ready' | 'failed'
  abort: AbortController | null
  used: number
  want: number
  children: Tile[] | null
}

/** A photo that is on screen right now, in world metres. */
export interface Photo {
  x: number
  z: number
  size: number
  map: THREE.Texture
}

/** Streams aerial photos around one point: sharp close to the car, coarse far away. */
export class TileGround {
  readonly group = new THREE.Group()
  /** Shared by every tile. Inside a tunnel only the ground beyond its mouths is drawn. */
  private readonly cut = {
    portals: { value: Array.from({ length: MAX_PORTALS }, () => new THREE.Vector4()) },
    portalCount: { value: -1 },
    /** Points along the tube: x, height, z, radius */
    tube: { value: Array.from({ length: MAX_TUBE }, () => new THREE.Vector4()) },
    tubeCount: { value: 0 },
  }
  private readonly roots = new Map<string, Tile>()
  private wanted: Tile[] = []
  private loading = 0
  private frame = 0

  private readonly proj: Projection
  private readonly terrain: Terrain
  private readonly url: string
  private readonly maxZoom: number
  private readonly lift: number

  constructor(proj: Projection, terrain: Terrain, url: string, maxZoom: number, exaggeration: number) {
    this.proj = proj
    this.terrain = terrain
    this.url = url
    this.maxZoom = maxZoom
    this.lift = exaggeration
  }

  update(x: number, z: number): void {
    const now = performance.now()
    this.frame = now
    this.wanted = []
    const [i0, j0] = this.proj.tileAt(ROOT, x - HORIZON, z - HORIZON)
    const [i1, j1] = this.proj.tileAt(ROOT, x + HORIZON, z + HORIZON)
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = `${i}/${j}`
      let t = this.roots.get(k)
      if (!t) this.roots.set(k, (t = this.make(ROOT, i, j)))
      if (this.distance(t, x, z) < HORIZON) this.visit(t, x, z)
    }
    for (const [k, t] of this.roots) {
      this.sweep(t, now)
      if (now - t.used > KEEP_MS) this.roots.delete(k)
    }
    this.wanted.sort((a, b) => a.want - b.want)
    for (const t of this.wanted) {
      if (this.loading >= PARALLEL) break
      void this.load(t)
    }
  }

  /** The photos that currently make up the ground. They never overlap. */
  photos(): Photo[] {
    return this.group.children.filter((m) => m.visible).map((m) => m.userData.photo as Photo)
  }

  /**
   * Pass the mouths of the tunnel the car is in, or null out in the open. Ground
   * on top of the tube is always removed, so it can never bury the car.
   */
  tunnel(portals: Portal[] | null, tube: [number, number, number, number][] = []): void {
    this.cut.tubeCount.value = Math.min(MAX_TUBE, tube.length)
    tube.slice(0, MAX_TUBE).forEach((t, i) => this.cut.tube.value[i]!.set(...t))
    const near = portals?.slice(0, MAX_PORTALS) ?? []
    near.forEach((p, i) => this.cut.portals.value[i]!.set(p.x, p.z, p.nx, p.nz))
    this.cut.portalCount.value = portals ? near.length : -1
  }

  private material(map: THREE.Texture): THREE.MeshLambertMaterial {
    const m = new THREE.MeshLambertMaterial({ map })
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.cut)
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 groundPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ngroundPos = position;')
      // Same shape as openness() in core/portals.ts
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 groundPos;
          uniform vec4 tube[${MAX_TUBE}];
          uniform int tubeCount;
          uniform vec4 portals[${MAX_PORTALS}];
          uniform int portalCount;`)
        .replace('#include <opaque_fragment>', `
          if (portalCount >= 0) {
            float open = 0.0;
            for (int i = 0; i < ${MAX_PORTALS}; i++) {
              if (i >= portalCount) break;
              vec2 d = groundPos.xz - portals[i].xy;
              float along = dot(d, portals[i].zw);
              float side = abs(d.x * portals[i].w - d.y * portals[i].z);
              if (along > 0.0 && side < 45.0 + along * 1.5) open = max(open, min(1.0, along / 10.0));
            }
            for (int i = 0; i < ${MAX_TUBE}; i++) {
              if (i >= tubeCount) break;
              if (groundPos.y > tube[i].y + 3.0 && distance(groundPos.xz, tube[i].xz) < tube[i].w) open = 0.0;
            }
            if (open <= 0.0) discard;
            outgoingLight *= open;
          }
          #include <opaque_fragment>`)
    }
    return m
  }

  /** True once the ground right under the car is as sharp as it gets. */
  sharpAt(x: number, z: number): boolean {
    const [i, j] = this.proj.tileAt(ROOT, x, z)
    let t = this.roots.get(`${i}/${j}`)
    while (t?.children) {
      const h = t.size / 2
      t = t.children[(x >= t.x + h ? 1 : 0) + (z >= t.zz + h ? 2 : 0)]
    }
    return !!t && t.z >= this.maxZoom - 1 && t.state === 'ready'
  }

  private make(z: number, tx: number, ty: number): Tile {
    const [x, zz] = this.proj.tileOrigin(z, tx, ty)
    return { z, tx, ty, x, zz, size: this.proj.tileSize(z), mesh: null, state: 'new', abort: null, used: 0, want: 0, children: null }
  }

  private distance(t: Tile, x: number, z: number): number {
    return Math.hypot(Math.max(t.x - x, 0, x - t.x - t.size), Math.max(t.zz - z, 0, z - t.zz - t.size))
  }

  /** Shows the best available version of this square. Returns false if nothing is ready yet. */
  private visit(t: Tile, x: number, z: number): boolean {
    t.used = this.frame
    const d = this.distance(t, x, z)
    if (t.state === 'new') {
      t.want = d + (t.z - ROOT) * 30
      this.wanted.push(t)
    }
    let covered = false
    if (t.z < this.maxZoom && d < t.size * 0.75) {
      t.children ??= [0, 1, 2, 3].map((q) => this.make(t.z + 1, t.tx * 2 + (q & 1), t.ty * 2 + (q >> 1)))
      covered = t.children.map((c) => this.visit(c, x, z)).every(Boolean)
      if (!covered && t.state === 'ready') for (const c of t.children) this.hide(c)
    } else if (t.children) {
      for (const c of t.children) this.hide(c)
    }
    if (t.mesh) t.mesh.visible = !covered
    return covered || t.state === 'ready'
  }

  private hide(t: Tile): void {
    if (t.mesh) t.mesh.visible = false
    if (t.children) for (const c of t.children) this.hide(c)
  }

  private sweep(t: Tile, now: number): void {
    if (t.children) {
      for (const c of t.children) this.sweep(c, now)
      if (t.children.every((c) => now - c.used > KEEP_MS && !c.mesh && c.state !== 'loading')) t.children = null
    }
    if (t.used === now) return
    if (t.mesh) t.mesh.visible = false
    if (now - t.used < KEEP_MS) return
    t.abort?.abort()
    if (t.mesh) {
      this.group.remove(t.mesh)
      t.mesh.geometry.dispose()
      const map = t.mesh.material.map
      ;(map?.image as ImageBitmap | undefined)?.close()
      map?.dispose()
      t.mesh.material.dispose()
      t.mesh = null
    }
    if (t.state !== 'loading') t.state = 'new'
  }

  private async load(t: Tile): Promise<void> {
    t.state = 'loading'
    t.abort = new AbortController()
    this.loading++
    try {
      const url = this.url.replace('{z}', `${t.z}`).replace('{x}', `${t.tx}`).replace('{y}', `${t.ty}`)
      const res = await fetch(url, { signal: t.abort.signal })
      if (!res.ok) throw new Error(`tile ${res.status}`)
      const image = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY' })
      const map = new THREE.Texture(image)
      map.flipY = false
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = 8
      map.needsUpdate = true
      t.mesh = new THREE.Mesh(this.geometry(t), this.material(map))
      t.mesh.visible = false
      t.mesh.userData.photo = { x: t.x, z: t.zz, size: t.size, map } satisfies Photo
      this.group.add(t.mesh)
      t.state = 'ready'
    } catch {
      t.state = t.abort.signal.aborted ? 'new' : 'failed'
      // Outages pass, so give the tile another chance later.
      if (t.state === 'failed') setTimeout(() => { if (t.state === 'failed') t.state = 'new' }, 6000)
    } finally {
      t.abort = null
      this.loading--
    }
  }

  private geometry(t: Tile): THREE.BufferGeometry {
    const n = Math.max(3, Math.round(t.size / 8))
    const pos: number[] = [], uv: number[] = [], normal: number[] = [], index: number[] = []
    const h = (x: number, z: number) => this.terrain.at(x, z) * this.lift
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const x = t.x + (i / n) * t.size, z = t.zz + (j / n) * t.size
      pos.push(x, h(x, z), z)
      uv.push(i / n, 1 - j / n)
      const v = new THREE.Vector3(h(x - 6, z) - h(x + 6, z), 12, h(x, z - 6) - h(x, z + 6)).normalize()
      normal.push(v.x, v.y, v.z)
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, c = a + n + 1
      index.push(a, c, a + 1, a + 1, c, c + 1)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
    g.setIndex(index)
    return g
  }
}
