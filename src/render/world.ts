import * as THREE from 'three'
import type { CityConfig } from '../cities/types.ts'
import { WORLD_SPEED, type Drive } from '../core/drive.ts'
import type { Footbridge } from '../core/format.ts'
import type { Projection } from '../core/geo.ts'
import type { Graph } from '../core/graph.ts'
import { leanOf } from '../core/lean.ts'
import { fadeEnds, insideness, openness, tunnelOf, type Mouth, type Tunnel } from '../core/portals.ts'
import { makeCar } from './car.ts'
import { Blend } from './blend.ts'
import { Entrances, type Cut } from './entrances.ts'
import { Footbridges } from './footbridges.ts'
import { Look } from './look.ts'
import { photoLoader, RoadColors } from './road-colors.ts'
import { RoadWalls } from './road-walls.ts'
import { NoEntrySigns, StreetSigns } from './signs.ts'
import { SkidMarks } from './skid-marks.ts'
import { Structures } from './structures.ts'
import { TileGround } from './tiles.ts'

const SKY = new THREE.Color(0xb9c4c9)
const DARK = new THREE.Color(0x14161a)
/** The normal view. The player can only change it for a moment, or the game would turn into a map. */
const CAM_UP = 33
const CAM_BACK = 26
const CAM_AHEAD = 9
/** Distance from the car, and angle above the horizon */
const CAM_FAR = Math.hypot(CAM_UP, CAM_BACK)
const CAM_TILT = Math.atan2(CAM_UP, CAM_BACK)
/** Dragging stops at these angles. Lower down it would look across the whole city. */
const TILT_LEAST = 0.44
const TILT_MOST = 1.5
/** A dragged camera stays this far above the ground, in metres on screen */
const CAM_CLEAR = 5.6
/** Signs above a tunnel are gone this much sooner than the hill they stand on */
const SIGNS_SOONER = 6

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
  /** Heights on screen are exaggerated by this much */
  readonly lift: number
  /** Empty, for the debug menu to draw in */
  readonly extra = new THREE.Group()
  private readonly graph: Graph
  private readonly blend = new Blend()
  /** The tunnel the car is in, or was in last */
  private tunnel: Tunnel | null = null
  private fadeEnds: number[] = []
  /** Direction and distance of the camera, and how far the view has changed to the one inside a tunnel. For the debug menu. */
  get view(): { yaw: number; tilt: number; zoom: number; inside: number } {
    return { yaw: this.yaw + this.look.yaw, tilt: CAM_TILT + this.look.tilt, zoom: this.look.zoom, inside: this.inside }
  }

  /** What the player drags and zooms with the mouse */
  readonly look = new Look(TILT_LEAST - CAM_TILT, TILT_MOST - CAM_TILT)
  private inside = 0
  private yaw = 0
  private y = 0
  private pitch = 0
  private roll = 0
  private spin = 0
  private fresh = true
  private hintBearing: number | null = null

  constructor(canvas: HTMLCanvasElement, city: CityConfig, graph: Graph, proj: Projection, footbridges: Footbridge[]) {
    this.lift = city.exaggeration
    this.graph = graph
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true })
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.ground = new TileGround(proj, graph, city.imagery.url, city.imagery.maxZoom, this.lift)
    this.signs = new StreetSigns(graph, this.lift)
    this.noEntry = new NoEntrySigns(graph, this.lift)
    this.walls = new RoadWalls(graph, this.lift)
    const colors = new RoadColors(graph, proj, photoLoader(city.imagery.url))
    this.structures = new Structures(graph, this.lift, colors, this.ground.car)
    this.entrances = new Entrances(graph, this.lift, colors, this.structures, this.ground.banks)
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
    this.scene.add(this.ground.group, this.signs.group, this.noEntry.group, this.structures.group, this.entrances.group, this.footbridges.group, this.walls.mesh, this.skids.mesh, this.taxi.root, this.police.root, this.arrow, this.goal, this.extra)
    this.resize()
    addEventListener('resize', () => this.resize())
  }

  /** Next frame jumps to the car instead of gliding there. */
  cut(): void {
    this.fresh = true
    this.look.reset()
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
    const ahead = 6.7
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
    const bank = Math.atan(leanOf(this.graph, d.edge, d.along, d.x, d.z, sx, sz) * this.lift)
    this.roll += (bank + steer * Math.min(1, Math.abs(d.speed) / 18) * 0.05 - this.roll) * ease(6)
    this.fresh = false

    const t = this.taxi
    t.root.position.set(d.x, this.y, d.z)
    t.root.rotation.set(this.pitch, -d.heading, this.roll)
    this.spin -= (d.speed * WORLD_SPEED * dt) / 0.3
    for (const w of t.wheels) w.rotation.x = this.spin
    for (const f of t.front) f.rotation.y = -d.wheelAngle
    t.brakes.color.setHex(braking ? 0xff2a1f : 0x7a1414)

    this.look.update(dt)
    const { yaw, tilt, zoom } = this.view, fx = Math.sin(yaw), fz = -Math.cos(yaw)
    const far = CAM_FAR * zoom, aim = CAM_AHEAD * zoom
    const back = Math.cos(tilt) * far, cx = d.x - fx * back, cz = d.z - fz * back
    this.camera.position.set(cx, this.y + Math.sin(tilt) * far, cz)
    // Dragged or zoomed next to a hill it would end up inside of it. Comes in softly, and a tunnel is always below a hill.
    const dragged = d.edge.tunnel ? 0 : Math.min(1, Math.hypot(this.look.yaw, this.look.tilt, Math.log(zoom)) / 0.3)
    if (dragged) {
      const { terrain } = this.graph, ground = (terrain.bank(cx, cz) ?? terrain.at(cx, cz)) * this.lift + CAM_CLEAR
      this.camera.position.y += Math.max(0, ground - this.camera.position.y) * dragged
    }
    this.camera.lookAt(d.x + fx * aim, this.y, d.z + fz * aim)

    if (d.edge.tunnel && !this.tunnel?.edges.includes(d.edge)) {
      this.tunnel = tunnelOf(this.graph, d.edge)
      this.fadeEnds = fadeEnds(this.graph, this.tunnel, (m, depth) => this.inSight(m, depth))
    }
    // Only the spot of the car counts, so the view changes as fast as the car moves, and never jumps.
    const inside = d.edge.tunnel && this.tunnel ? insideness(this.tunnel.portals, this.fadeEnds, d.x, d.z) : 0
    this.inside = inside
    const cuts = this.entrances.update(d.x, d.z)
    this.ground.carAt(d.x, this.y, d.z)

    // Look further ahead at speed, so the photo is sharp before the car gets there.
    const ahead = 40 + Math.max(0, d.speed) * 2.5
    this.ground.update(d.x + fx * ahead, d.z + fz * ahead)
    this.signs.update(d.x + fx * 25, d.z + fz * 25)
    this.signs.pick(d.x, d.z, dt)
    this.signs.face(this.camera)
    this.noEntry.update(d.x + fx * 25, d.z + fz * 25)
    this.walls.update(d, this.y, d.edge.tunnel && this.tunnel ? this.mouths(this.tunnel, d) : null, dt)
    this.skids.update(d.skidding, d.x, this.y, d.z, d.heading)
    const photos = this.ground.photos()
    this.structures.update(d.x, d.z, d.y, d.edge, photos, d.edge.tunnel)
    if (d.edge.tunnel) this.structures.fill(d.border)
    this.ground.patch(this.footbridges.update(d.x, d.z, photos))

    this.arrow.visible = this.hintBearing !== null
    if (this.hintBearing !== null) {
      const b = this.hintBearing
      this.arrow.position.set(d.x + Math.sin(b) * 10, this.y + 3, d.z - Math.cos(b) * 10)
      this.arrow.rotation.y = -b
    }
    const blink = Math.floor(performance.now() / 130) % 2
    this.police.beacons.forEach((m, i) => m.color.setHex(i === blink ? 0x3f78ff : 0x0b1c55))
    // Near a mouth both views are drawn, and the one from outside lies on top, more or less see-through.
    if (inside < 1) this.draw(null, d, cuts, 1 - inside * SIGNS_SOONER)
    if (inside > 0) {
      if (inside < 1) this.blend.keep(this.renderer)
      this.draw(this.tunnel, d, cuts, 0)
      if (inside < 1) this.blend.show(this.renderer, inside, new THREE.Vector3(d.x, this.y, d.z).project(this.camera))
    }
  }

  /** Whether the hill stays well below the camera for a car this deep in a tunnel. The way there is about straight. */
  private inSight(m: Mouth, depth: number): boolean {
    const { terrain } = this.graph
    return [0, 0.15, 0.3, 0.45].every((t) => {
      const back = depth + CAM_BACK * (1 - t), x = m.x - m.nx * back, z = m.z - m.nz * back
      return (terrain.bank(x, z) ?? terrain.at(x, z)) * this.lift < m.y * this.lift + CAM_UP * (1 - t) - CAM_CLEAR
    })
  }

  /** Draws the world as seen from inside a tunnel, or from outside. `above` is the opacity of signs that stand above the tunnel. */
  private draw(tunnel: Tunnel | null, d: Drive, cuts: Cut[], above: number): void {
    const inside = !!tunnel
    if (tunnel) this.cutGround(tunnel, d)
    else this.ground.tunnel(null)
    this.ground.entrances(cuts, !inside)
    this.ground.view(inside, DARK)
    this.entrances.group.visible = this.footbridges.group.visible = !inside
    this.walls.view(inside)
    this.sky.copy(inside ? DARK : SKY)
    this.fog.color.copy(this.sky)
    const portals = above < 1 && this.tunnel ? this.mouths(this.tunnel, d) : null
    this.structures.view(inside, inside && portals ? (s) => openness(portals, s.x, s.z) > 0.5 : null)
    const opacity = portals && ((s: { x: number; z: number }) => (openness(portals, s.x, s.z) > 0.5 ? 1 : Math.max(0, above)))
    this.signs.filter(opacity)
    this.noEntry.filter(opacity)
    this.renderer.render(this.scene, this.camera)
  }

  /** The mouths of a tunnel that the car can look out of, nearest first. */
  private mouths(t: Tunnel, d: Drive): Mouth[] {
    const far = (p: Mouth) => Math.hypot(p.x - d.x, p.z - d.z)
    // A mouth of another branch can open towards the car. That view is inside our hill.
    // The car also gets past the mouth beside its own before it is out itself, and that one has to stay.
    return t.portals.filter((p) => openness([p], d.x, d.z) === 0 || far(p) < 40).sort((a, b) => far(a) - far(b))
  }

  /** Shows the ground beyond the tunnel mouths. */
  private cutGround(t: Tunnel, d: Drive): void {
    const far = (p: { x: number; z: number }) => Math.hypot(p.x - d.x, p.z - d.z)
    const tube: { x: number; z: number; at: [number, number, number, number] }[] = []
    for (const e of t.edges) {
      const n = Math.max(1, Math.round(e.len / 11))
      for (let i = 0; i <= n; i++) {
        const s = (i / n) * e.len, p = this.graph.pointAt(e, s)
        if (far(p) < 190) tube.push({ x: p.x, z: p.z, at: [p.x, this.graph.heightOn(e, s, p.x, p.z) * this.lift, p.z, e.half + 9] })
      }
    }
    this.ground.tunnel(this.mouths(t, d), tube.sort((a, b) => far(a) - far(b)).map((p) => p.at))
  }

  private resize(): void {
    this.renderer.setSize(innerWidth, innerHeight, false)
    this.camera.aspect = innerWidth / innerHeight
    this.camera.updateProjectionMatrix()
  }
}
