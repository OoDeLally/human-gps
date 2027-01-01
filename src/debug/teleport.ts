import type { Edge, Graph } from '../core/graph.ts'
import { el } from '../ui/dom.ts'
import './teleport.css'
import { parseCoordinates, parseLocations, type DebugLocation, type Spot } from './locations.ts'

const API = '/__debug/locations'

export interface TeleportHost {
  here(): Omit<DebugLocation, 'name'>
  /** False if there is no road near that spot */
  go(l: Spot): boolean
}

/** The road at a spot. Height decides between a bridge and what is below it. Without one the closest road counts. */
export function roadAt(g: Graph, x: number, z: number, height?: number): Edge | null {
  let best: Edge | null = null, cost = Infinity
  for (const e of g.near(x, z, 200)) {
    const p = g.project(e, x, z)
    const c = p.d + (height === undefined ? 0 : Math.abs(g.heightOn(e, p.along, p.x, p.z) - height) * 3)
    if (c < cost) { cost = c; best = e }
  }
  return best
}

/** The list of saved spots, a part of the debug menu. `refresh` loads it again. */
export function teleportSection(host: TeleportHost, close: () => void): { root: HTMLElement; refresh: () => void } {
  let list: DebugLocation[] = []
  const items = el('ul')
  const name = el('input', { placeholder: 'Name for this spot', required: true, maxLength: 80, ariaLabel: 'Name for this spot' })
  const status = el('p', { role: 'status' })
  const form = el('form', { onsubmit: (e) => { e.preventDefault(); void add() } }, name, el('button', { textContent: 'Add here' }))
  const gps = el('input', { placeholder: '50.0754, 14.4458', required: true, ariaLabel: 'GPS coordinates', autocomplete: 'off', spellcheck: false })
  const jump = el('form', { onsubmit: (e) => { e.preventDefault(); paste() } }, gps, el('button', { textContent: 'Go' }))
  const root = el('div', { className: 'teleport' }, el('h2', { textContent: 'Teleport' }), jump, items, form, status)

  function paste(): void {
    const spot = parseCoordinates(gps.value)
    if (!spot) { status.textContent = 'Use latitude, longitude, such as 50.0754, 14.4458.'; return }
    if (!host.go(spot)) { status.textContent = 'There is no road near that spot.'; return }
    gps.value = ''
    close()
  }

  async function request(init?: RequestInit): Promise<void> {
    const res = await fetch(API, init)
    const body: unknown = await res.json()
    if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`)
    list = parseLocations(body)
    render()
  }

  /** Reloads first, so edits made to the file by hand are never overwritten. */
  async function change(edit: (l: DebugLocation[]) => DebugLocation[]): Promise<boolean> {
    try {
      await request()
      await request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edit(list)) })
      status.textContent = ''
      return true
    } catch (err) {
      status.textContent = `Not saved. ${String(err)}`
      return false
    }
  }

  async function add(): Promise<void> {
    const spot = { name: name.value.trim(), ...host.here() }
    if (!spot.name) return
    if (list.some((l) => l.name === spot.name)) { status.textContent = `"${spot.name}" already exists.`; return }
    if (await change((l) => [...l, spot])) name.value = ''
  }

  function render(): void {
    items.replaceChildren(...list.map((l) => el('li', {},
      el('button', { onclick: () => { if (host.go(l)) close(); else status.textContent = `There is no road near "${l.name}".` } },
        l.name, el('small', { textContent: `${l.lat.toFixed(5)}, ${l.lon.toFixed(5)}` })),
      el('button', { className: 'remove', textContent: 'Remove', ariaLabel: `Remove ${l.name}`, onclick: () => void change((all) => all.filter((o) => o.name !== l.name)) }))))
    if (!list.length) items.append(el('li', { textContent: 'No locations yet.' }))
  }

  return {
    root,
    refresh: () => {
      status.textContent = ''
      request().catch((err: unknown) => { status.textContent = `Could not load the list. ${String(err)}` })
    },
  }
}
