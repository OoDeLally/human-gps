import type { DebugOptions } from './debug/menu.ts'
import '@fontsource/barlow-semi-condensed/latin.css'
import '@fontsource/barlow-semi-condensed/latin-ext.css'
import '@fontsource/barlow-semi-condensed/latin-600.css'
import '@fontsource/barlow-semi-condensed/latin-ext-600.css'
import '@fontsource/barlow-semi-condensed/latin-700.css'
import '@fontsource/barlow-semi-condensed/latin-ext-700.css'
import './style.css'
import { cityFromHost } from './cities/index.ts'
import { Drive, type Controls } from './core/drive.ts'
import type { CityData } from './core/format.ts'
import { cityProjection } from './core/geo.ts'
import { Graph } from './core/graph.ts'
import { RoadShape } from './core/road-shape.ts'
import { unpackHeights } from './core/packed-heights.ts'
import { Terrain } from './core/terrain.ts'
import { arrived, BUST_COST, HINT_COST, nearestTarget, randomTrip, score, type Level, type Trip } from './core/trips.ts'
import { World } from './render/world.ts'
import { Sound } from './sound.ts'
import { clock, el, km } from './ui/dom.ts'
import { BEST, drawResultMap, YOURS } from './ui/result-map.ts'

const HINT_AFTER = 3
const HINT_FOR = 3
const POLICE_FOR = 2.6
const STEP = 1 / 60
/** The dial is easier to read when it does not flicker. */
const DIAL_EVERY_MS = 500

const city = cityFromHost(location.hostname)
const ui = document.querySelector<HTMLDivElement>('#ui')!
const canvas = document.querySelector<HTMLCanvasElement>('#view')!

// ---------- input ----------
const held = new Set<string>()
const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'])
addEventListener('keydown', (e) => {
  if (!GAME_KEYS.has(e.code)) return
  if (phase === 'drive' || phase === 'police') e.preventDefault()
  held.add(e.code)
})
addEventListener('keyup', (e) => held.delete(e.code))
addEventListener('blur', () => held.clear())
const on = (...codes: string[]) => codes.some((c) => held.has(c))
/** Some browsers count scrolling in lines. Pixels per line. */
const LINE = 33
// The wheel zooms. Dragging turns the view around the car. The pointer stays captured, so letting go outside of the window counts too.
function dragView(look: World['look']): void {
  let at: { id: number; x: number; y: number } | null = null
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || at) return
    at = { id: e.pointerId, x: e.clientX, y: e.clientY }
    canvas.setPointerCapture(e.pointerId)
    canvas.classList.add('held')
    look.grab()
  })
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== at?.id) return
    look.drag(e.clientX - at.x, e.clientY - at.y)
    at = { id: at.id, x: e.clientX, y: e.clientY }
  })
  // Comes after a normal release as well as when the browser takes the pointer away.
  canvas.addEventListener('lostpointercapture', (e) => {
    if (e.pointerId !== at?.id) return
    at = null
    canvas.classList.remove('held')
    look.release()
  })
  // Not passive, because pinching on a touchpad would zoom the whole page.
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault()
    look.scroll(e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE : 1))
  }, { passive: false })
}
let steer = 0
const sound = new Sound()

function controls(): Controls {
  const want = (on('ArrowRight', 'KeyD') ? 1 : 0) - (on('ArrowLeft', 'KeyA') ? 1 : 0)
  // A key is all or nothing, so ease into the turn like a real wheel.
  const rate = (want === 0 ? 9 : 5) * STEP
  steer += Math.max(-rate, Math.min(rate, want - steer))
  return { steer, gas: on('ArrowUp', 'KeyW'), brake: on('ArrowDown', 'KeyS'), handbrake: on('Space') }
}

// ---------- loading ----------
type Phase = 'menu' | 'drive' | 'police' | 'done'
let phase: Phase = 'menu'
const loading = el('div', { className: 'panel' }, el('h1', { textContent: 'Human GPS' }), el('p', { textContent: `Loading ${city.name}...` }))
ui.append(loading)

async function load() {
  const get = async (f: string) => {
    const r = await fetch(`${import.meta.env.BASE_URL}cities/${city.id}/${f}`)
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`)
    return r
  }
  const [data, bin, kerbs, roads] = await Promise.all([
    get('city.json').then((r) => r.json() as Promise<CityData>),
    get('heights.bin').then((r) => r.arrayBuffer()),
    get('kerbs.bin').then((r) => r.arrayBuffer()),
    get('roads.bin').then((r) => r.arrayBuffer()),
    document.fonts.load('600 66px "Barlow Semi Condensed"', 'Aěšč'),
  ])
  const graph = new Graph(data, new Terrain(data.heights, await unpackHeights(new Uint8Array(bin), data.heights)), new Uint8Array(kerbs))
  // To compare with the edge from before, add ?roads=old to the address.
  if (new URLSearchParams(location.search).get('roads') !== 'old') graph.shape = new RoadShape(graph, new Uint8Array(roads))
  const proj = cityProjection(city.bbox)
  return { data, graph, proj, world: new World(canvas, city, graph, proj, data.footbridges) }
}

load().then(run, (err: unknown) => {
  console.error(err)
  loading.lastElementChild!.textContent = 'The city could not be loaded. Check your connection and reload the page. The game also needs WebGL.'
})

function run({ data, graph, proj, world }: Awaited<ReturnType<typeof load>>) {
  dragView(world.look)
  let trip: Trip = randomTrip(graph, data.places, 'easy')
  let drive = new Drive(graph, trip.start)
  let seconds = 0, hints = 0, still = 0, hintLeft = 0, policeLeft = 0
  /** A stop only earns a hint after some real driving. */
  let sinceHint = 0
  let closeMap: (() => void) | null = null
  let paused = false
  let debug: DebugOptions | null = null

  // ---------- HUD ----------
  const jobText = el('p')
  const jobPlate = el('div', { className: 'plate' })
  const job = el('div', { className: 'job' }, jobText, jobPlate)
  const time = el('span')
  const quit = el('button', { textContent: 'Give up', onclick: () => finish(false) })
  const top = el('div', { className: 'clock' }, time, quit)
  const mute = el('button', { onclick: () => toggleSound() })
  const labelMute = () => { mute.textContent = sound.muted ? 'Sound on' : 'Sound off' }
  const toggleSound = () => { sound.toggle(); labelMute(); mute.blur() }
  labelMute()
  addEventListener('keydown', (e) => { if (e.code === 'KeyM' && !e.repeat) toggleSound() })
  top.insertBefore(mute, quit)
  const speed = el('b'), limit = el('div', { className: 'limit', title: 'Speed limit' })
  const dash = el('div', { className: 'dash' }, limit, el('div', {}, speed, ' km/h'))
  const toast = el('div', { className: 'toast', role: 'status' })
  const menu = el('div', { className: 'panel' },
    el('h1', { textContent: 'Human GPS' }),
    el('p', { textContent: `Drive a taxi across ${city.name} with no map and no arrow. You get street signs, the view around your car and whatever you remember.` }),
    el('div', { className: 'levels' },
      levelButton('easy', 'Easy', 'Stations and famous places'),
      levelButton('medium', 'Medium', 'Squares, theatres, museums and parks'),
      levelButton('hard', 'Hard', 'Any street in the city')),
    el('p', { className: 'keys' }, el('kbd', { textContent: 'Arrows' }), ' or ', el('kbd', { textContent: 'WASD' }), ' to drive, ', el('kbd', { textContent: 'Space' }), ' for the hand brake, ', el('kbd', { textContent: 'M' }), ` to mute. Drag with the mouse to look around, scroll to zoom. Stop for ${HINT_AFTER} seconds to get a hint (${HINT_COST} points).`),
  )
  const credit = el('div', { className: 'credit' },
    'Photo and terrain ', el('a', { href: city.imagery.creditUrl, target: '_blank', rel: 'noopener', textContent: city.imagery.credit }),
    ', roads ', el('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener', textContent: 'OpenStreetMap contributors' }),
    ...(city.survey ? [', kerbs ', el('a', { href: city.survey.creditUrl, target: '_blank', rel: 'noopener', textContent: city.survey.credit })] : []))
  let result: HTMLElement | null = null
  ui.replaceChildren(menu, job, top, dash, toast, credit)
  show('menu')

  function levelButton(level: Level, title: string, text: string) {
    return el('button', { className: level === 'easy' ? 'main' : '', onclick: () => begin(randomTrip(graph, data.places, level)) },
      title, el('small', { textContent: text }))
  }

  function show(p: Phase) {
    phase = p
    menu.hidden = p !== 'menu'
    job.hidden = top.hidden = dash.hidden = p === 'menu' || p === 'done'
    if (p !== 'police') toast.hidden = true
  }

  function say(text: string | null, police = false) {
    toast.hidden = !text
    toast.classList.toggle('police', police)
    if (text && toast.textContent !== text) toast.textContent = text
  }

  function begin(next: Trip) {
    closeMap?.()
    closeMap = null
    result?.remove()
    result = null
    trip = next
    drive = new Drive(graph, trip.start)
    seconds = hints = still = hintLeft = policeLeft = sinceHint = 0
    steer = 0
    held.clear()
    jobText.textContent = `You are at ${trip.fromName}. Take me to`
    jobPlate.textContent = trip.toName
    world.hint(null)
    world.showPolice(null)
    world.showGoal(null)
    world.cut()
    world.clean()
    sound.start()
    ;(document.activeElement as HTMLElement | null)?.blur()
    show('drive')
  }

  function finish(made: boolean) {
    if (phase !== 'drive' && phase !== 'police') return
    show('done')
    world.hint(null)
    world.showPolice(null)
    const s = score(trip, { driven: drive.driven, seconds, hints, busts: drive.busts })
    const row = (a: string, b: string, c: string) => el('tr', {}, el('td', { textContent: a }), el('td', { textContent: b }), el('td', { textContent: c }))
    const extra = drive.driven / trip.route.length - 1
    const verdict = !made ? 'Now you know where it was.'
      : extra < 0.05 ? 'You took the best route.'
      : `You drove ${Math.round(extra * 100)}% further than needed.`
    const map = el('canvas', { role: 'img', ariaLabel: `Map of your route and the best route from ${trip.fromName} to ${trip.toName}` })
    const again = el('button', { className: 'main', textContent: 'Next passenger', onclick: () => begin(randomTrip(graph, data.places, trip.level)) })
    const swatch = (c: string) => { const i = el('i'); i.style.background = c; return i }
    result = el('section', { className: 'result' },
      el('aside', {},
        el('h2', { textContent: made ? `${trip.toName}, we made it` : `You never reached ${trip.toName}` }),
        made ? el('div', { className: 'total' }, `${s.total}`, el('span', { textContent: ' / 1000' })) : null,
        el('p', { textContent: verdict }),
        el('table', {}, el('tbody', {},
          row('Distance', `${km(drive.driven)}, best ${km(trip.route.length)}`, made ? `${s.route}` : ''),
          row('Time', `${clock(seconds)}, target ${clock(trip.parSeconds)}`, made ? `${s.time}` : ''),
          hints ? row('Hints', `${hints} x ${HINT_COST}`, made ? `${s.hints}` : '') : null,
          drive.busts ? row('Police', `${drive.busts} x ${BUST_COST}`, made ? `${s.busts}` : '') : null)),
        el('div', { className: 'legend' }, el('span', {}, swatch(YOURS), 'You'), el('span', {}, swatch(BEST), 'Best route')),
        el('div', { className: 'row' }, again,
          el('button', { textContent: 'Same trip again', onclick: () => begin(trip) }),
          el('button', { textContent: 'Menu', onclick: () => { closeMap?.(); closeMap = null; result?.remove(); result = null; show('menu') } }))),
      map)
    ui.insertBefore(result, credit)
    again.focus()
    closeMap = drawResultMap(map, graph, proj, city.imagery.url, trip, [...drive.trail, drive.x, drive.z])
  }

  function tick() {
    if (phase === 'police') {
      policeLeft -= STEP
      if (policeLeft <= 0) {
        drive.rewind()
        world.showPolice(null)
        world.cut()
        still = 0
        show('drive')
      }
      return
    }
    if (phase !== 'drive') return

    const c = controls()
    const before = drive.driven
    if (import.meta.env.DEV) drive.policed = !debug?.noPolice
    const event = drive.step(STEP, c)
    if (drive.driven > 0) seconds += STEP
    if (event === 'busted') {
      policeLeft = POLICE_FOR
      hintLeft = 0
      world.hint(null)
      world.showPolice(drive)
      show('police')
      say(`Wrong way down a one-way street. Back you go (-${BUST_COST})`, true)
      return
    }
    if (arrived(graph, trip, drive)) return finish(true)

    sinceHint += drive.driven - before
    if (hintLeft > 0) {
      hintLeft -= STEP
      const t = nearestTarget(graph, trip, drive.x, drive.z)
      world.hint(hintLeft > 0 ? Math.atan2(t.x - drive.x, -(t.z - drive.z)) : null)
      say(hintLeft > 0 ? `${km(t.d)} that way` : null)
      return
    }
    still = Math.abs(drive.speed) < 0.3 && sinceHint > 25 ? still + STEP : 0
    if (still >= HINT_AFTER) {
      hints++
      sinceHint = still = 0
      hintLeft = HINT_FOR
    } else {
      say(still > 0.6 ? `Lost? Hint in ${Math.ceil(HINT_AFTER - still)}` : null)
    }
  }

  let last = performance.now(), owed = 0, dialAt = -Infinity
  function frame(now: number) {
    requestAnimationFrame(frame)
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    sound.update(drive, phase === 'drive' && on('ArrowUp', 'KeyW'), phase === 'drive' || phase === 'police', dt)
    if (phase === 'done') return
    owed = paused ? 0 : owed + dt
    while (owed >= STEP) { owed -= STEP; tick() }

    if (phase !== 'menu') {
      const goal = nearestTarget(graph, trip, drive.x, drive.z)
      world.showGoal(!trip.street && goal.d < 130 ? goal : null)
      if (now - dialAt >= DIAL_EVERY_MS) {
        dialAt = now
        speed.textContent = `${Math.round(Math.abs(drive.speed) * 3.6)}`
      }
      limit.textContent = `${Math.round(drive.topSpeed * 3.6)}`
      time.textContent = clock(seconds)
    }
    world.render(drive, dt, steer, phase === 'police' || on('ArrowDown', 'KeyS', 'Space'))
  }
  requestAnimationFrame(frame)

  // Vite removes this whole block, and the files it imports, from production builds.
  if (import.meta.env.DEV) {
    const pause = (on: boolean) => { paused = on; held.clear() }
    void Promise.all([import('./debug/menu.ts'), import('./debug/teleport.ts'), import('./debug/resume.ts'), import('./debug/info.ts')]).then(([{ installDebugMenu }, { roadAt }, { loadRide, saveRide }, { debugInfo }]) => {
      const here = () => {
        const [lon, lat] = proj.toLonLat(drive.x, drive.z)
        const round = (v: number, digits: number) => Number(v.toFixed(digits))
        return { lat: round(lat, 6), lon: round(lon, 6), heading: Math.round((drive.heading * 180) / Math.PI + 360) % 360, alt: round(drive.y, 1) }
      }
      debug = installDebugMenu({
        pause,
        here,
        sources: { city: city.id, graph, lift: world.lift, scene: world.extra, car: () => drive },
        info: () => debugInfo(here(), drive, world.view, steer, `${innerWidth}x${innerHeight} @${devicePixelRatio}`, `${data.builtFrom} ${data.edges.length}`),
        go: (l) => {
          const [x, z] = proj.fromLonLat(l.lon, l.lat)
          const road = roadAt(graph, x, z, l.alt)
          if (!road) return false
          // Pasted coordinates can be beside the road.
          const p = graph.project(road, x, z), onRoad = p.d <= graph.reach(road, p, x, z)
          const heading = l.heading === undefined ? Math.atan2(p.tx, -p.tz) : (l.heading * Math.PI) / 180
          if (phase !== 'drive') begin(trip)
          drive = new Drive(graph, { x: onRoad ? x : p.x, z: onRoad ? z : p.z, heading, edge: road.id })
          still = hintLeft = 0
          world.hint(null)
          world.cut()
          return true
        },
      })
      const stamp = `${city.id} ${data.builtFrom} ${data.edges.length}`
      const ride = debug.resume ? loadRide(stamp) : null
      if (ride && phase === 'menu') {
        begin(ride.trip)
        drive = new Drive(graph, ride.pose)
        drive.driven = ride.driven
        drive.busts = ride.busts
        drive.trail.splice(0, Infinity, ...ride.trail)
        ;({ seconds, hints, sinceHint } = ride)
        world.cut()
        // Browsers keep the sound off until a key is pressed.
        addEventListener('keydown', () => sound.start(), { once: true })
      }
      addEventListener('pagehide', () => {
        if (!debug?.resume || (phase !== 'drive' && phase !== 'police')) return saveRide(null)
        // Otherwise the car would be back in the street it was just stopped in.
        if (phase === 'police') drive.rewind()
        saveRide({
          city: stamp, trip, seconds, hints, sinceHint,
          pose: { x: drive.x, z: drive.z, heading: drive.heading, edge: drive.edge.id },
          driven: drive.driven, busts: drive.busts, trail: [...drive.trail],
        })
      })
    })
    Object.assign(window, { game: { sound, graph, data, world, begin, get drive() { return drive }, get trip() { return trip }, get phase() { return phase } } })
  }
}
