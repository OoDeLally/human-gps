import { el } from '../ui/dom.ts'
import './menu.css'
import { installSources, type SourcesHost } from './sources.ts'
import { teleportSection, type TeleportHost } from './teleport.ts'

const KEY = 'debug-options'

/** Every switch in the menu. Add a line here to get a new one. */
const OPTIONS = {
  noPolice: { label: 'No police', help: 'Drive the wrong way without being stopped, and reverse at full speed' },
  info: { label: 'Show position', help: 'Keeps the exact spot and view on screen, for screenshots' },
  sources: { label: 'Show data sources', help: 'Draws the raw data of every source in its own colour, before our build changes it' },
  resume: { label: 'Resume after reload', help: 'Reloading the page continues the same trip where the car was' },
}
export type DebugOptions = Record<keyof typeof OPTIONS, boolean>

function load(): DebugOptions {
  let saved: Partial<DebugOptions> = {}
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<DebugOptions> } catch { /* Start clean */ }
  return Object.fromEntries(Object.keys(OPTIONS).map((k) => [k, saved?.[k as keyof DebugOptions] === true])) as DebugOptions
}

/** Debug menu on ~. Only loaded by the dev server, see main.ts. Returns the live options. */
export function installDebugMenu(host: TeleportHost & { pause(on: boolean): void; info(): string; sources: SourcesHost }): DebugOptions {
  const options = load()
  const badge = el('div', { className: 'debug-badge' })
  const info = el('div', { className: 'debug-info', hidden: true })
  /** Every frame, so it always belongs to the picture around it. */
  const follow = () => {
    info.hidden = !options.info
    if (!options.info) return
    info.textContent = host.info()
    requestAnimationFrame(follow)
  }
  const showSources = installSources(host.sources)
  const mark = () => {
    const on = Object.entries(OPTIONS).filter(([k]) => options[k as keyof DebugOptions]).map(([, o]) => o.label)
    badge.textContent = on.length ? `Debug: ${on.join(', ')}` : ''
  }
  const rows = Object.entries(OPTIONS).map(([k, o]) => {
    const id = k as keyof DebugOptions
    const box = el('input', { type: 'checkbox', checked: options[id], onchange: () => {
      options[id] = box.checked
      if (id === 'info' && box.checked) follow()
      if (id === 'sources') showSources(box.checked)
      localStorage.setItem(KEY, JSON.stringify(options))
      mark()
    } })
    return el('label', {}, box, el('span', {}, o.label, el('small', { textContent: o.help })))
  })
  const teleport = teleportSection(host, () => open(false))
  const panel = el('section', { className: 'debug-menu', hidden: true, ariaLabel: 'Debug menu' }, 
    el('div', { className: 'switches' }, el('h2', { textContent: 'Debug' }), ...rows), teleport.root)
  document.body.append(badge, info, panel)
  mark()
  follow()
  showSources(options.sources)

  function open(on: boolean): void {
    panel.hidden = !on
    host.pause(on)
    if (on) {
      teleport.refresh()
      panel.querySelector('input')?.focus()
    } else (document.activeElement as HTMLElement | null)?.blur()
  }
  // The physical key works on every layout, with or without Shift.
  const isKey = (e: KeyboardEvent) => e.code === 'Backquote' || e.key === '~'

  /** Up and down walk through the switches, the spots and the name field. */
  function step(by: number): void {
    const stops = [...panel.querySelectorAll<HTMLElement>('input, li button:not(.remove)')]
    const row = document.activeElement?.closest('li')
    const at = stops.findIndex((s) => s === document.activeElement || (row && row === s.closest('li')))
    stops[at < 0 ? 0 : (at + by + stops.length) % stops.length]?.focus()
  }

  // Capture, so no key reaches the car while the menu is open.
  addEventListener('keydown', (e) => {
    if (panel.hidden) {
      if (!isKey(e) || e.repeat) return
      open(true)
    } else {
      e.stopPropagation()
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') step(e.key === 'ArrowDown' ? 1 : -1)
      else {
        // On some keyboards this key is a letter, so it has to work in the name of a spot.
        const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== 'checkbox'
        if (e.repeat || (e.key !== 'Escape' && (!isKey(e) || typing))) return
        open(false)
      }
    }
    e.preventDefault()
    e.stopPropagation()
  }, { capture: true })
  return options
}
