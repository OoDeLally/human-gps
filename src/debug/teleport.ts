import type { Edge, Graph } from '../core/graph.ts'
import { el } from '../ui/dom.ts'
import './teleport.css'
import { parseLocations, type DebugLocation } from './locations.ts'

const API = '/__debug/locations'

export interface TeleportHost {
  here(): Omit<DebugLocation, 'name'>
  go(l: DebugLocation): void
  pause(on: boolean): void
}

/** The road at a spot. Height decides between a bridge and what is below it. */
export function roadAt(g: Graph, x: number, z: number, height: number): Edge | null {
  let best: Edge | null = null, cost = Infinity
  for (const e of g.near(x, z, 200)) {
    const p = g.project(e, x, z)
    const c = p.d + Math.abs(g.heightOn(e, p.along, p.x, p.z) - height) * 3
    if (c < cost) { cost = c; best = e }
  }
  return best
}

/** Debug menu on T. Only loaded by the dev server, see main.ts. */
export function installTeleport(host: TeleportHost): void {
  let list: DebugLocation[] = []
  const items = el('ul')
  const name = el('input', { placeholder: 'Name for this spot', required: true, maxLength: 80, ariaLabel: 'Name for this spot' })
  const status = el('p', { role: 'status' })
  const form = el('form', { onsubmit: (e) => { e.preventDefault(); void add() } }, name, el('button', { textContent: 'Add here' }))
  const panel = el('section', { className: 'teleport', hidden: true, ariaLabel: 'Debug locations' },
    el('h2', { textContent: 'Teleport' }), items, form, status)
  document.body.append(panel)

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
      el('button', { onclick: () => { open(false); host.go(l) } },
        l.name, el('small', { textContent: `${l.lat.toFixed(5)}, ${l.lon.toFixed(5)}` })),
      el('button', { className: 'remove', textContent: 'Remove', ariaLabel: `Remove ${l.name}`, onclick: () => void change((all) => all.filter((o) => o.name !== l.name)) }))))
    if (!list.length) items.append(el('li', { textContent: 'No locations yet.' }))
  }

  function open(on: boolean): void {
    panel.hidden = !on
    host.pause(on)
    if (!on) { (document.activeElement as HTMLElement | null)?.blur(); return }
    status.textContent = ''
    request().then(
      () => items.querySelector('button')?.focus(),
      (err: unknown) => { status.textContent = `Could not load the list. ${String(err)}` },
    )
  }

  // Typing a name must not drive the car or mute the sound.
  panel.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape' || (e.code === 'KeyT' && e.target !== name)) { e.preventDefault(); open(false) }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const stops = [...items.querySelectorAll<HTMLElement>('button:not(.remove)'), name]
    const at = stops.findIndex((s) => s === document.activeElement || s.parentElement?.contains(document.activeElement) && s !== name)
    stops[(at + (e.key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length]!.focus()
  })
  addEventListener('keydown', (e) => {
    // Focus can be anywhere, for example after removing the focused entry.
    if (e.key === 'Escape' && !panel.hidden) { open(false); return }
    if (e.code !== 'KeyT' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    open(!!panel.hidden)
  })
}
