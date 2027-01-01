import * as THREE from 'three'
import type { Graph } from '../core/graph.ts'
import { noEntries } from '../core/no-entry.ts'
import { findPlates, onRoad, opposite, PLATE, type Plate } from '../core/plates.ts'
import { Nearby } from './nearby.ts'

const RADIUS = 130
/** Height of the middle of a plate above the ground */
const PLATE_UP = 2.6
/** A name that runs up or down the screen only turns around once it is clearly upside down. The sine of that angle. */
const STICK = 0.1
/** Seconds it takes to change to the plate on the other side of the street */
const FADE = 0.3
/** No-entry signs lean back so they can be seen from the camera above. */
const DISC_LEAN = -0.38

const metal = new THREE.MeshLambertMaterial({ color: 0x5b6166 })
const post = new THREE.CylinderGeometry(0.08, 0.08, 1)

function pole(height: number, x: number, z: number): THREE.Mesh {
  const p = new THREE.Mesh(post, metal)
  p.scale.y = height
  p.position.set(x, height / 2, z)
  return p
}

/** Red street plates at every junction, on both sides of the street they name. Each panel tilts on its posts towards the camera. */
export class StreetSigns extends Nearby<Plate> {
  /** How much of every plate near the car is shown, from 0 to 1 */
  private shown = new Map<Plate, number>()
  /** The plates of a pair that were picked last */
  private readonly picked = new Set<Plate>()

  constructor(g: Graph, lift: number) {
    const textures = new Map<string, { map: THREE.CanvasTexture; ratio: number }>()
    const plane = new THREE.PlaneGeometry(1, 1)
    super(findPlates(g), RADIUS, 32, (s) => {
      let t = textures.get(s.name)
      if (!t) textures.set(s.name, (t = plateTexture(s.name)))
      const board = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: t.map, transparent: true, fog: false }))
      board.scale.set(PLATE * t.ratio, PLATE, 1)
      board.position.y = PLATE_UP
      board.renderOrder = 5
      const w = (PLATE * t.ratio) / 2 - 0.4
      const o = new THREE.Group()
      o.add(board, pole(2.5, -w, -0.1), pole(2.5, w, -0.1))
      o.position.set(s.x, s.y * lift, s.z)
      o.userData.yaw = s.yaw
      return o
    })
  }

  /** Of two plates on both sides of a street, shows only the one across the street from the car. */
  pick(x: number, z: number, dt: number): void {
    const before = this.shown
    this.shown = new Map()
    for (const p of this.live.keys()) {
      const q = p.mate
      if (q) {
        const now = this.picked.has(p) ? p : this.picked.has(q) ? q : null, one = opposite(p, q, x, z, now)
        this.picked.delete(one === p ? q : p)
        this.picked.add(one)
      }
      const goal = !q || this.picked.has(p) ? 1 : 0, was = before.get(p) ?? goal
      this.shown.set(p, was + Math.max(-dt / FADE, Math.min(dt / FADE, goal - was)))
    }
  }

  override filter(opacity: ((item: Plate) => number) | null): void {
    super.filter((p) => (this.shown.get(p) ?? 1) * (opacity ? opacity(p) : 1))
  }

  /** Tilts every panel to where its name is easiest to read. The posts stay parallel to the street. */
  face(camera: THREE.Camera): void {
    const { x, y, z } = camera.position
    for (const o of this.group.children) {
      const yaw = o.userData.yaw = upright(o.userData.yaw as number, o.position, camera, !o.userData.seen)
      o.userData.seen = true
      o.rotation.y = yaw
      o.children[0]!.rotation.x = leanTo(yaw, x - o.position.x, y - o.position.y - PLATE_UP, z - o.position.z)
    }
  }
}

/** The lean that turns a panel as far towards a direction as its level axis along the street allows. */
export const leanTo = (yaw: number, x: number, y: number, z: number): number => -Math.atan2(y, x * Math.sin(yaw) + z * Math.cos(yaw))

/**
 * The writing runs along the street one way or the other. Turns it around when it
 * is upside down on screen. Perspective counts: beside the car, a street that
 * runs straight ahead leans towards the middle of the picture.
 */
export function upright(yaw: number, at: THREE.Vector3, camera: THREE.Camera, fresh: boolean): number {
  const toView = camera.quaternion.clone().invert()
  const p = new THREE.Vector3(at.x, at.y + PLATE_UP, at.z).sub(camera.position).applyQuaternion(toView)
  // Behind the camera nobody sees it.
  if (p.z > -1) return yaw
  const along = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)).applyQuaternion(toView)
  // Which way a step along the writing moves on screen
  const right = along.z * p.x - along.x * p.z, up = along.z * p.y - along.y * p.z
  return right / (Math.hypot(right, up) || 1) < (fresh ? 0 : -STICK) ? yaw + Math.PI : yaw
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
