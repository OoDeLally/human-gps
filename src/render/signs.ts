import * as THREE from 'three'
import type { Edge, Graph } from '../core/graph.ts'
import { noEntries } from '../core/no-entry.ts'
import { Nearby } from './nearby.ts'

const RADIUS = 130
const PLATE = 2.7
/** Signs lean back so they can be read from the camera above. */
const PLATE_LEAN = -0.75
const DISC_LEAN = -0.38

interface Plate {
  name: string
  x: number
  y: number
  z: number
  yaw: number
}

const metal = new THREE.MeshLambertMaterial({ color: 0x5b6166 })
const post = new THREE.CylinderGeometry(0.08, 0.08, 1)

function pole(height: number, x: number, z: number): THREE.Mesh {
  const p = new THREE.Mesh(post, metal)
  p.scale.y = height
  p.position.set(x, height / 2, z)
  return p
}

/** Would a sign here stand where cars can drive? */
function onRoad(g: Graph, x: number, z: number): boolean {
  return g.near(x, z, 20).some((e) => {
    if (e.tunnel) return false
    const p = g.project(e, x, z)
    return p.d < g.room(e, p.along, p.side) + 1
  })
}

/** Red street plates at every junction, along both sides of the street they name. */
export class StreetSigns extends Nearby<Plate> {
  constructor(g: Graph, lift: number) {
    const textures = new Map<string, { map: THREE.CanvasTexture; ratio: number }>()
    const plane = new THREE.PlaneGeometry(1, 1)
    super(findPlates(g), RADIUS, 32, (s) => {
      let t = textures.get(s.name)
      if (!t) textures.set(s.name, (t = plateTexture(s.name)))
      const board = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: t.map, transparent: true, fog: false }))
      board.scale.set(PLATE * t.ratio, PLATE, 1)
      board.position.y = 2.6
      board.rotation.x = PLATE_LEAN
      board.renderOrder = 5
      const w = (PLATE * t.ratio) / 2 - 0.4
      const o = new THREE.Group()
      o.add(board, pole(2.5, -w, -0.1), pole(2.5, w, -0.1))
      o.position.set(s.x, s.y * lift, s.z)
      o.rotation.y = s.yaw
      return o
    })
  }
}

function findPlates(g: Graph): Plate[] {
  const plates: Plate[] = []
  const byName = new Map<string, Plate[]>()
  for (let n = 0; n < g.byNode.length; n++) {
    const arms = g.byNode[n]!.map((id) => g.edges[id]!)
    if (arms.length < 3 && new Set(arms.map((e) => e.name)).size < 2) continue
    const named = new Map<string, Edge[]>()
    for (const e of arms) if (e.name && !e.tunnel) named.set(e.name, [...(named.get(e.name) ?? []), e])
    for (const [name, own] of named) {
      own.sort((a, b) => b.len - a.len)
      const cross = Math.max(4, ...arms.filter((e) => e.name !== name).map((e) => e.half))
      const width = PLATE * (0.65 + name.length * 0.25)
      const mine = byName.get(name) ?? []
      byName.set(name, mine)
      for (const side of [1, -1]) for (const e of own) {
        const out = Math.min(e.len / 2, cross + width / 2 + 7)
        const s = e.a === n ? out : e.len - out
        const p = g.pointAt(e, s)
        // Same compass side of the street on every arm
        const flip = (e.a === n ? 1 : -1) * side
        const nx = p.tz * flip, nz = -p.tx * flip
        // Clear of the road edge, with room for the plate leaning back towards the street.
        const right = -p.tz * -nx + p.tx * -nz > 0 ? 1 : -1
        const o = g.room(e, s, right) + 3.4
        const x = p.x - nx * o, z = p.z - nz * o
        if (onRoad(g, x, z)) continue
        const yaw = Math.atan2(nx, nz)
        // Split junctions and dual carriageways would repeat the same plate.
        if (mine.some((m) => Math.hypot(m.x - x, m.z - z) < 45 && Math.cos(m.yaw - yaw) > 0.3)) break
        const plate = { name, x, z, yaw, y: g.heightOn(e, s, x, z) }
        mine.push(plate)
        plates.push(plate)
        break
      }
    }
  }
  return plates
}

function plateTexture(name: string) {
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')!
  const font = '600 66px "Barlow Semi Condensed", "Arial Narrow", sans-serif'
  ctx.font = font
  c.width = Math.ceil(ctx.measureText(name).width) + 72
  c.height = 112
  ctx.font = font
  ctx.fillStyle = '#b3161d'
  ctx.beginPath(); ctx.roundRect(0, 0, c.width, c.height, 12); ctx.fill()
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 5
  ctx.beginPath(); ctx.roundRect(9, 9, c.width - 18, c.height - 18, 7); ctx.stroke()
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(name, c.width / 2, c.height / 2 + 4)
  const map = new THREE.CanvasTexture(c)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8
  return { map, ratio: c.width / c.height }
}

/** No-entry discs on both sides of a one-way street's exit. */
export class NoEntrySigns extends Nearby<Plate> {
  constructor(g: Graph, lift: number) {
    const disc = new THREE.CircleGeometry(1.55, 40)
    const rim = new THREE.CircleGeometry(1.72, 40)
    const bar = new THREE.PlaneGeometry(2.2, 0.55)
    const flat = (color: number) => new THREE.MeshBasicMaterial({ color, fog: false })
    const red = flat(0xd0131c), white = flat(0xffffff)

    const spots = noEntries(g).flatMap(({ edge: e, along }) => {
      const p = g.pointAt(e, along)
      return [1, -1].flatMap((side): Plate[] => {
        const o = side * (g.room(e, along, side) + 2)
        const x = p.x - p.tz * o, z = p.z + p.tx * o
        if (onRoad(g, x, z)) return []
        // Turned slightly inwards, so crossing traffic sees the far one before turning.
        return [{ name: '', x, z, y: g.heightOn(e, along, x, z), yaw: Math.atan2(p.tx, p.tz) + side * 0.45 }]
      })
    })
    super(spots, RADIUS, 40, (s) => {
      const face = new THREE.Group()
      const parts = [new THREE.Mesh(rim, white), new THREE.Mesh(disc, red), new THREE.Mesh(bar, white)]
      parts.forEach((m, i) => { m.position.z = i * 0.04; m.renderOrder = 5 })
      const back = new THREE.Mesh(rim, metal)
      back.rotation.y = Math.PI
      face.add(back, ...parts)
      face.position.y = 3.6
      face.rotation.x = DISC_LEAN
      const o = new THREE.Group()
      o.add(face, pole(3.4, 0, -0.1))
      o.position.set(s.x, s.y * lift, s.z)
      o.rotation.y = s.yaw
      return o
    })
  }
}
