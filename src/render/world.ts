import * as THREE from 'three'
import type { CityConfig } from '../cities/types.ts'
import { WORLD_SPEED, type Drive } from '../core/drive.ts'
import type { Footbridge } from '../core/format.ts'
import type { Projection } from '../core/geo.ts'
import type { Graph } from '../core/graph.ts'
import { openness, tunnelOf, type Mouth, type Portal, type Tunnel } from '../core/portals.ts'
import { makeCar } from './car.ts'
import { Entrances } from './entrances.ts'
import { Footbridges } from './footbridges.ts'
import { photoLoader, RoadColors } from './road-colors.ts'
import { RoadWalls } from './road-walls.ts'
import { NoEntrySigns, StreetSigns } from './signs.ts'
import { SkidMarks } from './skid-marks.ts'
import { Structures } from './structures.ts'
import { TileGround } from './tiles.ts'

const SKY = new THREE.Color(0xb9c4c9)
const DARK = new THREE.Color(0x14161a)
/** Locked on purpose. Zooming out would turn the game into a map. */
const CAM_UP = 47
const CAM_BACK = 37
const CAM_AHEAD = 13

export class World {
  readonly renderer: THREE.WebGLRenderer
  readonly ground: TileGround
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(46, 1, 1, 1400)
  private readonly fog = new THREE.Fog(SKY.clone(), 260, 720)
  private readonly sky = SKY.clone()
  private readonly signs: StreetSigns
  private readonly noEntry: NoEntrySigns
  private readonly walls: RoadWalls
  private readonly skids = new SkidMarks()
  private readonly structures: Structures
  private readonly entrances: Entrances
  private readonly footbridges: Footbridges
  private readonly taxi = makeCar('taxi')
  private readonly police = makeCar('police')
  private readonly arrow: THREE.Mesh
  private readonly goal: THREE.Mesh
  private readonly lift: number
  private readonly graph: Graph
  private portals: Portal[] | null = null
  private tunnel: Tunnel | null = null
  private tunnelFor = -1
  private yaw = 0
  private y = 0
  private pitch = 0
  private roll = 0
  private spin = 0
  private fresh = true
  /** 0 out in the open, 1 in a tunnel, and in between for a moment after a change */
  private dark = 0
  private hintBearing: number | null = null

  constructor(canvas: HTMLCanvasElement, city: CityConfig, graph: Graph, proj: Projection, footbridges: Footbridge[]) {
    this.lift = city.exaggeration
    this.graph = graph
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true })
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.ground = new TileGround(proj, graph.terrain, city.imagery.url, city.imagery.maxZoom, this.lift)
    this.signs = new StreetSigns(graph, this.lift)
    this.noEntry = new NoEntrySigns(graph, this.lift)
    this.walls = new RoadWalls(this.lift)
    const colors = new RoadColors(graph, proj, photoLoader(city.imagery.url))
    this.structures = new Structures(graph, this.lift, colors)
    this.entrances = new Entrances(graph, this.lift, colors, this.structures)
    this.footbridges = new Footbridges(footbridges, graph, proj, this.lift, photoLoader(city.imagery.url), city.imagery.maxZoom, this.ground.car)

    // Flat ground ends up at the photo's own brightness. Slopes get lighter or darker.
    const sun = new THREE.DirectionalLight(0xffffff, Math.PI * 0.62)
    sun.position.set(-0.75, 1, -0.45)
    this.scene.add(new THREE.AmbientLight(0xffffff, Math.PI * 0.55), sun)
    this.scene.background = this.sky
    this.scene.fog = this.fog

    const shape = new THREE.Shape()
    for (const [x, y] of [[0, 3.4], [2.3, 0], [0.85, 0], [0.85, -3], [-0.85, -3], [-0.85, 0], [-2.3, 0]] as const)
      if (shape.curves.length || shape.currentPoint.x || shape.currentPoint.y) shape.lineTo(x, y)
      else shape.moveTo(x, y)
    this.arrow = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.5, bevelEnabled: false }).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, fog: false }),
    )
    this.arrow.renderOrder = 6
    this.arrow.visible = false
    this.goal = new THREE.Mesh(
      new THREE.CylinderGeometry(7, 7, 26, 40, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    )
    this.goal.visible = false
    this.police.root.visible = false
    this.scene.add(this.ground.group, this.signs.group, this.noEntry.group, this.structures.group, this.entrances.group, this.footbridges.group, this.walls.mesh, this.skids.mesh, this.taxi.root, this.police.root, this.arrow, this.goal)
    this.resize()
    addEventListener('resize', () => this.resize())
  }

  /** Next frame jumps to the car instead of gliding there. */
  cut(): void {
    this.fresh = true
    this.skids.update(false, 0, 0, 0, 0)
  }

  /** Fresh tarmac for a new trip. */
  clean(): void {
    this.skids.clear()
  }

  hint(bearing: number | null): void {
    this.hintBearing = bearing
  }

  showGoal(p: { x: number; y: number; z: number } | null): void {
    this.goal.visible = !!p
    if (p) this.goal.position.set(p.x, p.y * this.lift + 12, p.z)
  }

  showPolice(d: Drive | null): void {
    const c = this.police.root
    c.visible = !!d
    if (!d) return
    const ahead = 9.5
    c.position.set(d.x + Math.sin(d.heading) * ahead, d.y * this.lift, d.z - Math.cos(d.heading) * ahead)
    // Parked across the road
    c.rotation.y = -d.heading + Math.PI / 2 + 0.25
  }

  render(d: Drive, dt: number, steer: number, braking: boolean): void {
    const ease = (rate: number) => (this.fresh ? 1 : 1 - Math.exp(-rate * dt))
    const turn = Math.atan2(Math.sin(d.heading - this.yaw), Math.cos(d.heading - this.yaw))
    this.yaw += turn * ease(4.2)
    this.y += (d.y * this.lift - this.y) * ease(9)
    this.pitch += (Math.atan(d.grade * this.lift) - this.pitch) * ease(6)
    // Lean with ground that is higher on one side, or the wheels there disappear.
    const sx = Math.cos(d.heading), sz = Math.sin(d.heading)
    const side = (o: number) => this.graph.heightOn(d.edge, d.along, d.x + sx * o, d.z + sz * o)
    const bank = Math.atan(((side(1.5) - side(-1.5)) / 3) * this.lift)
    this.roll += (bank + steer * Math.min(1, Math.abs(d.speed) / 18) * 0.05 - this.roll) * ease(6)
    this.dark += ((d.edge.tunnel ? 1 : 0) - this.dark) * ease(7)
    this.fresh = false

    const t = this.taxi
    t.root.position.set(d.x, this.y, d.z)
    t.root.rotation.set(this.pitch, -d.heading, this.roll)
    this.spin -= (d.speed * WORLD_SPEED * dt) / 0.42
    for (const w of t.wheels) w.rotation.x = this.spin
    for (const f of t.front) f.rotation.y = -d.wheelAngle
    t.brakes.color.setHex(braking ? 0xff2a1f : 0x7a1414)

    const fx = Math.sin(this.yaw), fz = -Math.cos(this.yaw)
    this.camera.position.set(d.x - fx * CAM_BACK, this.y + CAM_UP, d.z - fz * CAM_BACK)
    this.camera.lookAt(d.x + fx * CAM_AHEAD, this.y, d.z + fz * CAM_AHEAD)

    const tunnel = d.edge.tunnel
    if (d.edge.id !== this.tunnelFor) {
      this.tunnelFor = d.edge.id
      this.tunnel = tunnel ? tunnelOf(this.graph, d.edge) : null
    }
    this.portals = this.tunnel ? this.cutGround(this.tunnel, d) : null
    // After a tunnel, its dark part stays where it was until it has faded out.
    if (!this.tunnel && this.dark < 0.01) this.ground.tunnel(null)
    this.ground.entrances(this.entrances.update(d.x, d.z, tunnel), !tunnel)
    this.ground.carAt(d.x, this.y, d.z)
    this.sky.lerpColors(SKY, DARK, 1 - (1 - this.dark) ** 2.2)
    this.ground.fade(this.dark, DARK, tunnel)
    this.fog.color.copy(this.sky)

    // Look further ahead at speed, so the photo is sharp before the car gets there.
    const ahead = 40 + Math.max(0, d.speed) * 2.5
    this.ground.update(d.x + fx * ahead, d.z + fz * ahead)
    this.signs.update(d.x + fx * 25, d.z + fz * 25)
    this.noEntry.update(d.x + fx * 25, d.z + fz * 25)
    const { portals } = this
    const outside = portals && ((s: { x: number; z: number }) => openness(portals, s.x, s.z) > 0.5)
    this.signs.filter(outside)
    this.noEntry.filter(outside)
    this.walls.update(d, this.y)
    this.skids.update(d.skidding, d.x, this.y, d.z, d.heading)
    const photos = this.ground.photos()
    this.structures.update(d.x, d.z, d.y, d.edge, photos)
    this.structures.fill(d.border, d.edge.tunnel)
    // They fade with the photo when the car goes into a tunnel.
    this.ground.patch(this.footbridges.update(d.x, d.z, 1 - this.dark, photos))

    this.arrow.visible = this.hintBearing !== null
    if (this.hintBearing !== null) {
      const b = this.hintBearing
      this.arrow.position.set(d.x + Math.sin(b) * 10, this.y + 3, d.z - Math.cos(b) * 10)
      this.arrow.rotation.y = -b
    }
    const blink = Math.floor(performance.now() / 130) % 2
    this.police.beacons.forEach((m, i) => m.color.setHex(i === blink ? 0x3f78ff : 0x0b1c55))
    this.renderer.render(this.scene, this.camera)
  }

  /** Shows the ground beyond the tunnel mouths and returns the mouths in use. */
  private cutGround(t: Tunnel, d: Drive): Mouth[] {
    const far = (p: { x: number; z: number }) => Math.hypot(p.x - d.x, p.z - d.z)
    // A mouth of another branch can open towards the car. That view is inside our hill.
    const portals = t.portals.filter((p) => openness([p], d.x, d.z) === 0).sort((a, b) => far(a) - far(b))
    const tube: { x: number; z: number; at: [number, number, number, number] }[] = []
    for (const e of t.edges) {
      const n = Math.max(1, Math.round(e.len / 11))
      for (let i = 0; i <= n; i++) {
        const s = (i / n) * e.len, p = this.graph.pointAt(e, s)
        if (far(p) < 190) tube.push({ x: p.x, z: p.z, at: [p.x, this.graph.heightOn(e, s, p.x, p.z) * this.lift, p.z, e.half + 9] })
      }
    }
    this.ground.tunnel(portals, tube.sort((a, b) => far(a) - far(b)).map((p) => p.at))
    return portals
  }

  private resize(): void {
    this.renderer.setSize(innerWidth, innerHeight, false)
    this.camera.aspect = innerWidth / innerHeight
    this.camera.updateProjectionMatrix()
  }
}
