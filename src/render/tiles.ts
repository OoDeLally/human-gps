import * as THREE from 'three'
import { Banks, HANGS_AT } from '../core/banks.ts'
import type { Graph } from '../core/graph.ts'
import { PortalEdges } from '../core/portal-edges.ts'
import type { Projection } from '../core/geo.ts'
import { HALFWAY, OUTSIDE, type Mouth } from '../core/portals.ts'
import type { Cut } from './entrances.ts'
import { halo } from './halo.ts'
import { MERGE } from './structures.ts'
import type { Terrain } from '../core/terrain.ts'

const MAX_PORTALS = 8
const MAX_TUBE = 48
const MAX_ENTRANCES = 10
const MAX_PATCHES = 4
const ROOT = 16
const PARALLEL = 14
const KEEP_MS = 8000
/** Radius around the car that has any ground at all */
const HORIZON = 750
/** Opacity of the photo around a tunnel while the car is in it */
const IN_TUNNEL = 0.05
/** The same where it lies above the tunnel road */
const ABOVE_ROAD = 0.1
/** Stencil value of the pixels that show a tunnel road */
export const TUNNEL_MARK = 1
/** Tiles hang down this far at their edges. Neighbours can be finer or coarser, which leaves gaps between them on a slope. */
const RIM = 5
/** Thickness of the edge of a bank above a road, in metres on screen */
export const LIP = 1.6
/** It gets thinner where there is little free space below, and ends at this much */
const THIN = 0.5
const CONCRETE = 0xb9b7b0
/** Ground this steep starts to count as a wall, and fully does from the second on. Slopes as they are on screen. */
const WALL_FROM = '0.6'
const WALL_TO = '1.1'
/** A wall gets the average colour of the photo this far around, in metres */
const PLAIN_OVER = '4.0'

/** Ground: the surface to drive on. Bank: what hangs over it at a tunnel mouth. Veil: the ground again, faintly on top of a tunnel road. */
type Layer = 'ground' | 'bank' | 'veil'

/** A spot on a bank. Heights are the ones on screen, `rise` and `gap` are real metres. */
interface Point {
  x: number
  z: number
  y: number
  rise: number
  gap: number
}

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

/** A picture that replaces the photo on a turned rectangle. Its first row starts at x, z and runs along ux, uz. */
export interface Patch {
  map: THREE.Texture
  x: number
  z: number
  ux: number
  uz: number
  w: number
  h: number
}

const NOTHING = new THREE.DataTexture(new Uint8Array(4), 1, 1)
NOTHING.needsUpdate = true

/** Tiles above this size never get the fine mesh, in metres */
const FINE_BELOW = 120

/**
 * Whether a tile gets the fine mesh that walls at tunnel mouths need. The biggest
 * tile that can have it decides for all the smaller ones inside of it. Otherwise the
 * ground would change its shape when a sharper photo comes in.
 */
export function isFine(proj: Projection, terrain: Terrain, z: number, tx: number, ty: number): boolean {
  if (proj.tileSize(z) >= FINE_BELOW) return false
  while (proj.tileSize(z - 1) < FINE_BELOW) { z--; tx >>= 1; ty >>= 1 }
  const [x, zz] = proj.tileOrigin(z, tx, ty)
  return terrain.sharpIn(x, zz, proj.tileSize(z))
}

/** Streams aerial photos around one point: sharp close to the car, coarse far away. */
export class TileGround {
  readonly group = new THREE.Group()
  /** Shared by every tile. Inside a tunnel only the ground beyond its mouths is drawn. */
  private readonly cut = {
    portals: { value: Array.from({ length: MAX_PORTALS }, () => new THREE.Vector4()) },
    /** Reach of the road to the left and right, seen when driving out, and its height at each mouth */
    portalSizes: { value: Array.from({ length: MAX_PORTALS }, () => new THREE.Vector3()) },
    /** Left and right `HALFWAY` and `OUTSIDE` metres in front of each mouth */
    portalsBeyond: { value: Array.from({ length: MAX_PORTALS }, () => new THREE.Vector4()) },
    portalCount: { value: -1 },
    /** Points along the tube: x, height, z, radius */
    tube: { value: Array.from({ length: MAX_TUBE }, () => new THREE.Vector4()) },
    tubeCount: { value: 0 },
    /** x, z, direction into the tunnel */
    entrances: { value: Array.from({ length: MAX_ENTRANCES }, () => new THREE.Vector4()) },
    /** Reach to the left and right, height below which the ground goes (or -1 below a bank), length */
    entranceSizes: { value: Array.from({ length: MAX_ENTRANCES }, () => new THREE.Vector4()) },
    /** Colour of the road, and its height at the mouth */
    entranceColors: { value: Array.from({ length: MAX_ENTRANCES }, () => new THREE.Vector4()) },
    entrancesBeyond: { value: Array.from({ length: MAX_ENTRANCES }, () => new THREE.Vector4()) },
    entranceCount: { value: 0 },
    cutting: { value: true },
    car: { value: new THREE.Vector3() },
    patches: { value: Array.from({ length: MAX_PATCHES }, (): THREE.Texture => NOTHING) },
    patchBoxes: { value: Array.from({ length: MAX_PATCHES }, () => new THREE.Vector4()) },
    /** Width and height, 0 if unused */
    patchSizes: { value: Array.from({ length: MAX_PATCHES }, () => new THREE.Vector2()) },
    /** How much of the photo makes way for the dark */
    dark: { value: 0 },
    night: { value: new THREE.Color() },
    inside: { value: false },
  }
  private readonly roots = new Map<string, Tile>()
  private wanted: Tile[] = []
  private loading = 0
  private frame = 0

  private readonly proj: Projection
  private readonly terrain: Terrain
  readonly banks: Banks
  private readonly url: string
  private readonly maxZoom: number
  private readonly lift: number

  constructor(proj: Projection, g: Graph, url: string, maxZoom: number, exaggeration: number) {
    this.proj = proj
    this.terrain = g.terrain
    this.banks = new Banks(g.terrain, new PortalEdges(g))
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
  tunnel(portals: Mouth[] | null, tube: [number, number, number, number][] = []): void {
    this.cut.tubeCount.value = Math.min(MAX_TUBE, tube.length)
    tube.slice(0, MAX_TUBE).forEach((t, i) => this.cut.tube.value[i]!.set(...t))
    const near = portals?.slice(0, MAX_PORTALS) ?? []
    near.forEach((p, i) => {
      this.cut.portals.value[i]!.set(p.x, p.z, p.nx, p.nz)
      this.cut.portalSizes.value[i]!.set(p.left, p.right, p.y * this.lift)
      this.cut.portalsBeyond.value[i]!.set(...p.halfway, ...p.outside)
    })
    this.cut.portalCount.value = portals ? near.length : -1
  }

  /** Pass the entrances around the car, and whether they are drawn. Then the walls above them go. */
  entrances(cuts: Cut[], drawn: boolean): void {
    this.cut.cutting.value = drawn
    const near = cuts.slice(0, MAX_ENTRANCES)
    near.forEach((c, i) => {
      this.cut.entrances.value[i]!.set(c.x, c.z, c.nx, c.nz)
      this.cut.entranceSizes.value[i]!.set(c.left, c.right, c.below ?? -1, c.length)
      this.cut.entranceColors.value[i]!.set(...c.color, c.level)
      this.cut.entrancesBeyond.value[i]!.set(...c.halfway, ...c.outside)
    })
    this.cut.entranceCount.value = near.length
  }

  /** Inside a tunnel the photo makes way for `color`. */
  view(inside: boolean, color: THREE.Color): void {
    for (const m of this.group.children) m.userData.veil.visible = inside
    this.cut.inside.value = inside
    this.cut.dark.value = inside ? 1 - IN_TUNNEL : 0
    this.cut.night.value.copy(color)
  }

  /** Shared with everything else that turns see-through above the car. */
  get car(): { value: THREE.Vector3 } {
    return this.cut.car
  }

  /** Paints over the photo, closest patches first. */
  patch(list: Patch[]): void {
    for (let i = 0; i < MAX_PATCHES; i++) {
      const p = list[i]
      this.cut.patches.value[i] = p?.map ?? NOTHING
      if (p) this.cut.patchBoxes.value[i]!.set(p.x, p.z, p.ux, p.uz)
      this.cut.patchSizes.value[i]!.set(p?.w ?? 0, p?.h ?? 0)
    }
  }

  /** Banks turn see-through where they would hide the car. */
  carAt(x: number, y: number, z: number): void {
    this.cut.car.value.set(x, y, z)
  }

  private material(map: THREE.Texture | null, layer: Layer = 'ground'): THREE.MeshLambertMaterial {
    const bank = layer === 'bank', veil = layer === 'veil'
    const m = new THREE.MeshLambertMaterial(map ? { map } : { color: CONCRETE, side: THREE.DoubleSide })
    if (bank) Object.assign(m, { transparent: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
    // One layer of ground per pixel, and only on the road. It lies above the road, so depth doesn't matter.
    if (veil) Object.assign(m, {
      transparent: true, depthTest: false, depthWrite: false,
      stencilWrite: true, stencilRef: TUNNEL_MARK, stencilFunc: THREE.EqualStencilFunc, stencilZPass: THREE.ZeroStencilOp,
    })
    // The layers share the code below, so three.js cannot tell them apart by itself.
    m.customProgramCacheKey = () => layer
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.cut)
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 groundPos;\nattribute vec2 under;\nattribute float rim;\nvarying vec2 covered;\nvarying float hanging;\nvarying float steep;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ngroundPos = position;\ncovered = under;\nhanging = rim;\nsteep = length(normal.xz) / max(0.05, normal.y);')
      // Same shape as openness() in core/portals.ts
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 groundPos;
          varying vec2 covered;
          varying float hanging;
          varying float steep;
          uniform vec3 car;
          uniform float dark;
          uniform vec3 night;
          uniform bool inside;
          uniform vec4 tube[${MAX_TUBE}];
          uniform int tubeCount;
          uniform vec4 portals[${MAX_PORTALS}];
          uniform int portalCount;
          uniform vec4 entrances[${MAX_ENTRANCES}];
          uniform vec4 entranceSizes[${MAX_ENTRANCES}];
          uniform vec4 entranceColors[${MAX_ENTRANCES}];
          uniform int entranceCount;
          uniform bool cutting;
          uniform vec3 portalSizes[${MAX_PORTALS}];
          uniform vec4 portalsBeyond[${MAX_PORTALS}];
          uniform vec4 entrancesBeyond[${MAX_ENTRANCES}];
          // How much a spot belongs to the road at a mouth: out is metres in front of it, off is the height above the road.
          float onLane(float out_, float side, float off, vec2 size, vec4 beyond) {
            size = out_ < ${HALFWAY}.0 ? mix(size, beyond.xy, max(0.0, out_) / ${HALFWAY}.0) : mix(beyond.xy, beyond.zw, min(1.0, (out_ - ${HALFWAY}.0) / ${OUTSIDE - HALFWAY}.0));
            float past = max(side - size.y, -side - size.x);
            // Narrow right at the mouth, where the walls of the tunnel end.
            float lit = out_ > -0.3 ? 1.0 - smoothstep(0.0, mix(0.2, 1.5, clamp(out_ / ${HALFWAY}.0, 0.0, 1.0)), past) : 1.0 - smoothstep(0.0, 1.5, past + 1.5);
            // It ends softly, or the bumps of a slope beside the road would show as its edge.
            return out_ < 0.0 ? lit : lit * (1.0 - smoothstep(0.7, 1.5, abs(off))) * (1.0 - smoothstep(${OUTSIDE - 3}.0, ${OUTSIDE}.0, out_));
          }
          ${bank ? '' : `
          uniform sampler2D patches[${MAX_PATCHES}];
          uniform vec4 patchBoxes[${MAX_PATCHES}];
          uniform vec2 patchSizes[${MAX_PATCHES}];`}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          ${map && !veil ? `
          // From straight above, a wall is just a thin line in the photo. Stretched over its whole height that looks torn, so
          // walls get the plain colour around them. Green slopes keep the photo.
          float wall = smoothstep(${WALL_FROM}, ${WALL_TO}, steep);
          if (wall > 0.0) {
            float size = float(textureSize(map, 0).x), metre = length(vec2(dFdx(vMapUv.x), dFdy(vMapUv.x))) / max(1e-6, length(vec2(dFdx(groundPos.x), dFdy(groundPos.x))));
            // Less far across the edge of a tile, because the next one is another picture. So both have the same colour there.
            vec2 reach = min(vec2(${PLAIN_OVER} * metre), min(vMapUv, 1.0 - vMapUv));
            vec3 plain = vec3(0.0);
            for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++)
              plain += textureLod(map, vMapUv + vec2(i, j) * 0.5 * reach, max(0.0, log2(size * metre * 0.8))).rgb / 25.0;
            float green = (plain.g - max(plain.r, plain.b)) / max(plain.g, 0.001);
            diffuseColor.rgb = mix(diffuseColor.rgb, plain, wall * (1.0 - smoothstep(0.03, 0.12, green)));
          }` : ''}
          ${bank ? '' : Array.from({ length: MAX_PATCHES }, (_, i) => `{
            vec2 d = groundPos.xz - patchBoxes[${i}].xy, u = patchBoxes[${i}].zw;
            vec2 q = vec2(dot(d, u), d.y * u.x - d.x * u.y) / max(patchSizes[${i}], vec2(0.001));
            vec4 p = texture2D(patches[${i}], q);
            if (patchSizes[${i}].x > 0.0 && q == clamp(q, 0.0, 1.0)) diffuseColor.rgb = mix(diffuseColor.rgb, p.rgb, p.a);
          }`).join('\n')}`)
        .replace('#include <opaque_fragment>', `
          // From inside a tunnel the ground ends in the dark, where the rims would stick out.
          if (hanging > 0.0 && inside) discard;
          vec3 road = vec3(0.05, 0.051, 0.057);
          float closest = 1e9, onRoad = 0.0, atMouth = 0.0;
          for (int i = 0; i < ${MAX_ENTRANCES}; i++) {
            if (i >= entranceCount) break;
            vec2 d = groundPos.xz - entrances[i].xy;
            if (dot(d, d) < closest) { closest = dot(d, d); road = entranceColors[i].rgb; }
            float into = dot(d, entrances[i].zw);
            float side = d.y * entrances[i].z - d.x * entrances[i].w;
            vec4 size = entranceSizes[i];
            float off = max(side - size.y, -side - size.x);
            if (into > -40.0 && into < 40.0) onRoad = max(onRoad, 1.0 - smoothstep(0.0, 1.5, off));
            if (into < 40.0 && off < 30.0) atMouth = max(atMouth, smoothstep(-14.0, -9.0, into));
            if (!cutting || into < 0.3 || into > size.w) continue;
            // The flat part stays, because the road fades in on top of it.
            float over = groundPos.y - entranceColors[i].w;
            if (over < 0.1) continue;
            bool between = side > -size.x && side < size.y;
            if (size.z > 0.0) { if (between && groundPos.y < size.z) discard; }
            ${bank ? '' : `
            // Beside the lanes the slope stays. It closes the gap between the wall in the open and the one in the tunnel.
            // Where the bank lies right on the ground it stays as well, because their edges do not match exactly.
            else if (side > -size.x - 0.3 && side < size.y + 0.3 && covered.y > -4.5 && covered.x > 0.0 && over < 7.0) discard;`}
          }
          ${bank ? `
          ${halo('groundPos', 'diffuseColor.a')}` : `
          // The photo shows the top of the bank, not the road below it. Walls and slopes beside the mouth keep it.
          // Further out it would only repeat what is on the bank.
          ${veil ? '' : 'outgoingLight = mix(outgoingLight, road, covered.x * max(onRoad, 1.0 - atMouth));'}
          `}
          gl_FragDepth = gl_FragCoord.z;
          if (portalCount >= 0) {
            float open = 0.0;
            ${bank ? `
            // Banks would end in a hard edge at the mouth. They fade out before it instead.
            float seenAt = 0.0;
            for (int i = 0; i < ${MAX_PORTALS}; i++) {
              if (i >= portalCount) break;
              seenAt = max(seenAt, smoothstep(18.0, 50.0, dot(groundPos.xz - portals[i].xy, portals[i].zw)));
            }
            for (int i = 0; i < ${MAX_TUBE}; i++) {
              if (i >= tubeCount) break;
              seenAt = min(seenAt, smoothstep(tube[i].w, tube[i].w + 25.0, distance(groundPos.xz, tube[i].xz)));
            }
            diffuseColor.a *= seenAt;` : ''}
            for (int i = 0; i < ${MAX_PORTALS}; i++) {
              if (i >= portalCount) break;
              vec2 d = groundPos.xz - portals[i].xy;
              float along = dot(d, portals[i].zw);
              float side = abs(d.x * portals[i].w - d.y * portals[i].z);
              if (along > 0.0 && side < 45.0 + along * 1.5) open = max(open, min(1.0, along / 10.0));
            }
            for (int i = 0; i < ${MAX_TUBE}; i++) {
              if (i >= tubeCount) break;
              open = min(open, max(1.0 - smoothstep(2.0, 4.0, groundPos.y - tube[i].y), smoothstep(tube[i].w, tube[i].w + 8.0, distance(groundPos.xz, tube[i].xz))));
            }
            ${bank ? '' : '// Below a bank there is only made up ground.\nopen *= 1.0 - covered.x;'}
            ${veil ? `diffuseColor.a = ${ABOVE_ROAD} * dark * (1.0 - open);` : `
            // The road itself runs on into the mouth, where the tunnel road fades in on top of it.
            // Past the mouth it is lit only below the road, and stays behind it, or bumps in the ground stick out of the tunnel road.
            float front = open;
            for (int i = 0; i < ${MAX_PORTALS}; i++) {
              if (i >= portalCount) break;
              vec2 d = groundPos.xz - portals[i].xy;
              float along = dot(d, portals[i].zw);
              float side = d.y * portals[i].z - d.x * portals[i].w;
              if (along > -${MERGE + 2}.0 && along < ${OUTSIDE}.0 && abs(groundPos.y - portalSizes[i].z) < (along < 0.0 ? 0.2 : 1.5)) {
                float lit = onLane(along, side, groundPos.y - portalSizes[i].z, portalSizes[i].xy, portalsBeyond[i]);
                open = max(open, lit);
                if (along > -0.3) front = max(front, lit);
              }
            }
            for (int i = 0; i < ${MAX_ENTRANCES}; i++) {
              if (i >= entranceCount) break;
              vec2 d = groundPos.xz - entrances[i].xy;
              float into = dot(d, entrances[i].zw);
              float side = d.y * entrances[i].z - d.x * entrances[i].w;
              if (into > -${OUTSIDE}.0 && into < ${MERGE + 2}.0 && abs(groundPos.y - entranceColors[i].w) < (into > 0.0 ? 0.2 : 1.5)) {
                float lit = onLane(-into, side, groundPos.y - entranceColors[i].w, entranceSizes[i].xy, entrancesBeyond[i]);
                open = max(open, lit);
                if (into < 0.3) front = max(front, lit);
              }
            }
            // Inside, the photo is only a backdrop behind the tunnel and the car.
            // On the way out it is normal ground again, just still dark.
            if (front < 0.5 && inside) gl_FragDepth = 0.9999 + gl_FragCoord.z * 0.00009;
            // Mixed the way eyes see it, like the opacity of anything else on the page
            vec3 seen = pow(max(outgoingLight, 0.0), vec3(1.0 / 2.2));
            outgoingLight = pow(mix(seen, pow(night, vec3(1.0 / 2.2)), dark * (1.0 - open)), vec3(2.2));`}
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
      for (const c of t.mesh.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]) {
        c.geometry.dispose()
        c.material.dispose()
      }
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
      const bank = this.bankGrid(t)
      t.mesh = new THREE.Mesh(this.geometry(t, bank?.grid), this.material(map))
      t.mesh.visible = false
      t.mesh.userData.photo = { x: t.x, z: t.zz, size: t.size, map } satisfies Photo
      if (bank) this.addBank(t, bank, t.mesh, map)
      const veil = new THREE.Mesh(t.mesh.geometry, this.material(map, 'veil'))
      veil.renderOrder = 1.5
      veil.visible = false
      t.mesh.userData.veil = veil
      t.mesh.add(veil)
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

  private isFine(t: Tile): boolean {
    return isFine(this.proj, this.terrain, t.z, t.tx, t.ty)
  }

  /** The bank on a grid of `n` steps, or null if this tile has none. */
  private bankGrid(t: Tile): { n: number; grid: (Point | null)[] } | null {
    if (!this.isFine(t)) return null
    const n = 2 ** Math.round(Math.log2(t.size))
    const grid = Array.from({ length: (n + 1) ** 2 }, (_, k): Point | null => {
      const x = t.x + ((k % (n + 1)) / n) * t.size, z = t.zz + (Math.floor(k / (n + 1)) / n) * t.size
      const b = this.banks.at(x, z)
      return b && { x, z, y: b.top * this.lift, rise: b.rise, gap: b.gap }
    })
    return grid.some((p) => p && p.rise > HANGS_AT) ? { n, grid } : null
  }

  /** The ground that hangs over the road at a tunnel mouth, cut off where it gets too low, with a concrete edge. */
  private addBank(t: Tile, bank: { n: number; grid: (Point | null)[] }, ground: THREE.Mesh, map: THREE.Texture): void {
    const { n, grid } = bank, { lift } = this
    const top = { pos: [] as number[], uv: [] as number[] }, lip: number[] = []
    const mix = (a: Point, b: Point): Point => {
      const f = (HANGS_AT - a.rise) / (b.rise - a.rise), m = (k: keyof Point) => a[k] + (b[k] - a[k]) * f
      return { x: m('x'), z: m('z'), y: m('y'), rise: HANGS_AT, gap: m('gap') }
    }
    const triangle = (...p: (Point | null)[]) => {
      if (p.some((q) => !q)) return
      const kept: Point[] = [], edge: Point[] = []
      p.forEach((q, i) => {
        const a = q!, b = p[(i + 1) % 3]!
        if (a.rise >= HANGS_AT) kept.push(a)
        if (a.rise >= HANGS_AT !== b.rise >= HANGS_AT) { const c = mix(a, b); kept.push(c); edge.push(c) }
      })
      for (let i = 2; i < kept.length; i++) for (const q of [kept[0]!, kept[i - 1]!, kept[i]!]) {
        top.pos.push(q.x, q.y, q.z)
        top.uv.push((q.x - t.x) / t.size, 1 - (q.z - t.zz) / t.size)
      }
      // Without free space below, the edge lies on the ground and needs no lip.
      const [a, b] = edge
      if (a && b && Math.max(a.gap, b.gap) > THIN) {
        const low = (q: Point) => q.y - Math.min(LIP, Math.max(0, (q.gap - THIN) * 1.5 * lift))
        lip.push(a.x, a.y, a.z, a.x, low(a), a.z, b.x, b.y, b.z, b.x, b.y, b.z, a.x, low(a), a.z, b.x, low(b), b.z)
      }
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, c = a + n + 1
      triangle(grid[a]!, grid[c]!, grid[a + 1]!)
      triangle(grid[a + 1]!, grid[c]!, grid[c + 1]!)
    }
    const add = (pos: number[], uv: number[] | null) => {
      if (!pos.length) return
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
      if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
      g.setAttribute('under', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2))
      g.computeVertexNormals()
      if (uv) {
        // Same light as the ground around it, or the bank would stand out as a patch.
        const normal = g.getAttribute('normal')
        const h = (x: number, z: number) => (this.terrain.bank(x, z) ?? this.terrain.at(x, z)) * lift
        for (let i = 0; i < normal.count; i++) {
          const x = pos[i * 3]!, z = pos[i * 3 + 2]!
          const v = new THREE.Vector3(h(x - 2, z) - h(x + 2, z), 4, h(x, z - 2) - h(x, z + 2)).normalize()
          normal.setXYZ(i, v.x, v.y, v.z)
        }
      }
      const mesh = new THREE.Mesh(g, this.material(uv ? map : null, 'bank'))
      mesh.renderOrder = 2
      ground.add(mesh)
    }
    add(top.pos, top.uv)
    add(lip, null)
  }

  private geometry(t: Tile, bank?: (Point | null)[]): THREE.BufferGeometry {
    // Walls at tunnel mouths need more points than hills do. A power of two makes
    // the points of big and small tiles meet, or there would be gaps in the wall.
    const fine = this.isFine(t)
    const n = fine ? 2 ** Math.round(Math.log2(t.size / 2)) : Math.max(3, Math.round(t.size / 8)), r = fine ? 2 : 6
    const pos: number[] = [], uv: number[] = [], normal: number[] = [], under: number[] = [], index: number[] = []
    const h = (x: number, z: number) => this.terrain.at(x, z) * this.lift
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const x = t.x + (i / n) * t.size, z = t.zz + (j / n) * t.size
      pos.push(x, h(x, z), z)
      uv.push(i / n, 1 - j / n)
      const v = new THREE.Vector3(h(x - r, z) - h(x + r, z), r * 2, h(x, z - r) - h(x, z + r)).normalize()
      normal.push(v.x, v.y, v.z)
      const b = bank?.[j * 2 * (n * 2 + 1) + i * 2]
      under.push(b ? Math.min(1, Math.max(0, (b.rise - HANGS_AT + 1.5) / 2)) * Math.min(1, Math.max(0, b.gap - 0.5)) : 0, b ? b.rise - HANGS_AT : -9)
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, c = a + n + 1
      index.push(a, c, a + 1, a + 1, c, c + 1)
    }
    // The rim: every edge again, and once more further down
    const rim: number[] = Array(pos.length / 3).fill(0)
    const hang = (at: (i: number) => number) => {
      for (let i = 0; i <= n; i++) {
        const k = at(i)
        for (const down of [0, RIM]) {
          pos.push(pos[k * 3]!, pos[k * 3 + 1]! - down, pos[k * 3 + 2]!)
          uv.push(uv[k * 2]!, uv[k * 2 + 1]!)
          normal.push(normal[k * 3]!, normal[k * 3 + 1]!, normal[k * 3 + 2]!)
          under.push(under[k * 2]!, under[k * 2 + 1]!)
          rim.push(1)
        }
        const v = pos.length / 3 - 2
        if (i) index.push(v - 2, v - 1, v, v, v - 1, v + 1)
      }
    }
    // Each one faces away from the tile.
    hang((i) => n - i)
    hang((i) => i * (n + 1))
    hang((i) => n * (n + 1) + i)
    hang((i) => (n - i) * (n + 1) + n)
    const g = new THREE.BufferGeometry()
    g.setAttribute('rim', new THREE.Float32BufferAttribute(rim, 1))
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
    g.setAttribute('under', new THREE.Float32BufferAttribute(under, 2))
    g.setIndex(index)
    return g
  }
}
