import * as THREE from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { Graph } from '../core/graph.ts'
import { el } from '../ui/dom.ts'
import { GROUPS, SOURCES, type Level, type SourceId, type Sources } from './source-list.ts'
import './sources.css'

const HIDDEN_KEY = 'debug-sources-hidden'
/** Metres around the car. The camera sees about 100 m ahead. */
const RADIUS = 130
/** New data is loaded after the car has moved this far */
const MOVED = 35
/** After a failed request */
const RETRY_MS = 3000
/** Long lines get a point at least this often, so they follow the ground */
const STEP = 4
const LINE_PX = 3
const POINT_PX = 4
const IDS = Object.keys(SOURCES) as SourceId[]

export interface SourcesHost {
  city: string
  graph: Graph
  /** Heights on screen are exaggerated by this much */
  lift: number
  car(): { x: number; z: number }
  scene: THREE.Group
}

/**
 * Height for a flat source. It lies on the road of its own level, so the
 * lines of a bridge and of the street below it stay apart.
 */
export function heightFor(g: Graph, x: number, z: number, level: Level): number {
  let best = Infinity, h: number | null = null
  for (const e of g.near(x, z, 12)) {
    if (level !== (e.tunnel ? -1 : e.bridge && !e.raised ? 1 : 0)) continue
    const p = g.project(e, x, z), past = p.d - g.brink(e, p.along, p.side)
    if (past > 2 || past >= best) continue
    best = past
    h = g.heightOn(e, p.along, x, z)
  }
  return h ?? g.terrain.bank(x, z) ?? g.terrain.at(x, z)
}

/** Draws every source in its own colour, on top of everything, with a legend to pick from. */
export function installSources(host: SourcesHost): (on: boolean) => void {
  const { graph: g, lift, scene } = host
  let hidden = new Set<string>()
  try { hidden = new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as string[]) } catch { /* Show all */ }
  let on = false, busy = false, retryAt = 0, at: { x: number; z: number } | null = null
  const groups = new Map(IDS.map((id) => [id, new THREE.Group()]))
  const counts = new Map(IDS.map((id) => [id, el('small')]))
  scene.add(...groups.values())
  scene.visible = false
  const status = el('p', { role: 'status' })
  /** The checkbox of every source */
  const boxes = new Map<SourceId, HTMLInputElement>()
  const set = (ids: SourceId[], visible: boolean) => {
    for (const id of ids) {
      if (visible) hidden.delete(id)
      else hidden.add(id)
      groups.get(id)!.visible = boxes.get(id)!.checked = visible
    }
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]))
  }
  const syncs: (() => void)[] = [], sync = () => { for (const s of syncs) s() }
  /** One checkbox for several sources. Half on shows as a dash, and a click then switches all of them on. */
  const allOf = (ids: SourceId[], title: string, className: string) => {
    const all = el('input', { type: 'checkbox', onchange: () => { set(ids, all.checked); sync(); all.blur() } })
    syncs.push(() => {
      const shown = ids.filter((id) => !hidden.has(id)).length
      all.checked = shown === ids.length
      all.indeterminate = shown > 0 && shown < ids.length
    })
    return el('label', { className }, all, el('span', { textContent: title }))
  }
  const rows = Object.entries(GROUPS).map(([group, title]) => {
    const ids = IDS.filter((id) => SOURCES[id].group === group)
    const list = ids.map((id) => {
      const { label, css } = SOURCES[id]
      groups.get(id)!.visible = !hidden.has(id)
      // Without blur, Space would switch it again instead of braking.
      const box = el('input', { type: 'checkbox', checked: !hidden.has(id), onchange: () => { set([id], box.checked); sync(); box.blur() } })
      boxes.set(id, box)
      const swatch = el('i')
      swatch.style.background = css
      return el('label', {}, box, swatch, el('span', { textContent: label }), counts.get(id)!)
    })
    return el('div', { role: 'group', ariaLabel: title }, allOf(ids, title, 'all'), ...list)
  })
  const legend = el('section', { className: 'debug-sources', hidden: true, ariaLabel: 'Data sources' }, allOf(IDS, 'All sources', 'all every'), ...rows, status)
  sync()
  document.body.append(legend)

  // On top of everything, because the point is to see where the ground is wrong.
  const look = { depthTest: false, depthWrite: false, transparent: true, fog: false }
  const lineMaterials = new Map(IDS.map((id) => [id, new LineMaterial({ color: SOURCES[id].css, linewidth: LINE_PX, ...look })]))
  const pointMaterials = new Map(IDS.map((id) => [id, new THREE.PointsMaterial({ color: SOURCES[id].css, size: POINT_PX * Math.min(devicePixelRatio, 2), sizeAttenuation: false, ...look })]))

  function show(data: Sources, x: number, z: number): void {
    const segments = new Map<SourceId, number[]>(), dots = new Map<SourceId, number[]>()
    const list = (m: Map<SourceId, number[]>, id: SourceId) => { if (!m.has(id)) m.set(id, []); return m.get(id)! }
    const near = (px: number, pz: number) => Math.abs(px - x) < RADIUS && Math.abs(pz - z) < RADIUS
    for (const { source, level, points: p } of data.lines) {
      const y = (px: number, pz: number) => heightFor(g, px, pz, level) * lift
      if (p.length === 2) { if (near(p[0]!, p[1]!)) list(dots, source).push(p[0]!, y(p[0]!, p[1]!), p[1]!); continue }
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = p[i]!, az = p[i + 1]!, vx = p[i + 2]! - ax, vz = p[i + 3]! - az, n = Math.max(1, Math.ceil(Math.hypot(vx, vz) / STEP))
        for (let k = 0; k < n; k++) {
          const x0 = ax + (vx * k) / n, z0 = az + (vz * k) / n, x1 = ax + (vx * (k + 1)) / n, z1 = az + (vz * (k + 1)) / n
          if (near(x0, z0)) list(segments, source).push(x0, y(x0, z0), z0, x1, y(x1, z1), z1)
        }
      }
      // The corners are the real data points, the line between them is not.
      if (source === 'osmRoad') for (let i = 0; i < p.length; i += 2) if (near(p[i]!, p[i + 1]!)) list(dots, source).push(p[i]!, y(p[i]!, p[i + 1]!), p[i + 1]!)
    }
    for (const id of IDS) for (let p = data.points[id] ?? [], i = 0; i < p.length; i += 3) list(dots, id).push(p[i]!, p[i + 2]! * lift, p[i + 1]!)
    for (const e of g.near(x, z, RADIUS)) for (const side of [-1, 1]) {
      let last: number[] | null = null
      for (let i = 0, n = Math.max(1, Math.ceil(e.len / 2)); i <= n; i++) {
        const s = (i / n) * e.len, p = g.pointAt(e, s), o = g.brink(e, s, side) * side, px = p.x - p.tz * o, pz = p.z + p.tx * o
        const now: number[] | null = near(px, pz) ? [px, g.heightOn(e, s, p.x, p.z) * lift, pz] : null
        if (last && now) list(segments, 'used').push(...last, ...now)
        last = now
      }
    }

    for (const id of IDS) {
      const group = groups.get(id)!, lines = segments.get(id), spots = dots.get(id)
      clear(group)
      if (lines) {
        const mesh = new LineSegments2(new LineSegmentsGeometry().setPositions(lines), lineMaterials.get(id)!)
        mesh.renderOrder = 8
        mesh.frustumCulled = false
        group.add(mesh)
      }
      if (spots) {
        const mesh = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(spots, 3)), pointMaterials.get(id)!)
        mesh.renderOrder = 7
        mesh.frustumCulled = false
        group.add(mesh)
      }
      counts.get(id)!.textContent = lines || spots ? '' : 'none here'
    }
  }

  function clear(group: THREE.Group): void {
    for (const o of group.children) (o as THREE.Mesh).geometry.dispose()
    group.clear()
  }

  async function refresh(x: number, z: number): Promise<void> {
    busy = true
    status.textContent = at ? '' : 'Loading...'
    try {
      const res = await fetch(`/__debug/sources?${new URLSearchParams({ city: host.city, x: x.toFixed(1), z: z.toFixed(1), r: `${RADIUS}` })}`)
      const body = (await res.json()) as Sources & { error?: string }
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      show(body, x, z)
      at = { x, z }
      status.textContent = ''
    } catch (err) {
      retryAt = performance.now() + RETRY_MS
      status.textContent = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }

  function follow(): void {
    if (!on) return
    requestAnimationFrame(follow)
    const { x, z } = host.car()
    if (!busy && performance.now() > retryAt && (!at || Math.hypot(x - at.x, z - at.z) > MOVED)) void refresh(x, z)
  }

  return (next) => {
    legend.hidden = !next
    scene.visible = next
    if (next === on) return
    on = next
    follow()
  }
}
