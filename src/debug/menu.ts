import { el } from '../ui/dom.ts'
import './menu.css'

const KEY = 'debug-options'

/** Every switch in the menu. Add a line here to get a new one. */
const OPTIONS = {
  noPolice: { label: 'No police', help: 'Drive the wrong way without being stopped' },
}
export type DebugOptions = Record<keyof typeof OPTIONS, boolean>

function load(): DebugOptions {
  let saved: Partial<DebugOptions> = {}
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<DebugOptions> } catch { /* Start clean */ }
  return Object.fromEntries(Object.keys(OPTIONS).map((k) => [k, saved?.[k as keyof DebugOptions] === true])) as DebugOptions
}

/** Debug menu on ~. Only loaded by the dev server, see main.ts. Returns the live options. */
export function installDebugMenu(pause: (on: boolean) => void): DebugOptions {
  const options = load()
  const badge = el('div', { className: 'debug-badge' })
  const mark = () => {
    const on = Object.entries(OPTIONS).filter(([k]) => options[k as keyof DebugOptions]).map(([, o]) => o.label)
    badge.textContent = on.length ? `Debug: ${on.join(', ')}` : ''
  }
  const rows = Object.entries(OPTIONS).map(([k, o]) => {
    const id = k as keyof DebugOptions
    const box = el('input', { type: 'checkbox', checked: options[id], onchange: () => {
      options[id] = box.checked
      localStorage.setItem(KEY, JSON.stringify(options))
      mark()
    } })
    return el('label', {}, box, el('span', {}, o.label, el('small', { textContent: o.help })))
  })
  const panel = el('section', { className: 'debug-menu', hidden: true, ariaLabel: 'Debug menu' }, el('h2', { textContent: 'Debug' }), ...rows)
  document.body.append(panel, badge)
  mark()

  function open(on: boolean): void {
    panel.hidden = !on
    pause(on)
    if (on) panel.querySelector('input')?.focus()
    else (document.activeElement as HTMLElement | null)?.blur()
  }
  // The physical key works on every layout, with or without Shift.
  const isKey = (e: KeyboardEvent) => e.code === 'Backquote' || e.key === '~'

  // Capture, so no key reaches the car or the other debug menu while this one is open.
  addEventListener('keydown', (e) => {
    if (panel.hidden) {
      const busy = document.querySelector('.teleport:not([hidden])')
      if (!isKey(e) || e.repeat || busy) return
      open(true)
    } else {
      e.stopPropagation()
      if (e.repeat || (!isKey(e) && e.key !== 'Escape')) return
      open(false)
    }
    e.preventDefault()
    e.stopPropagation()
  }, { capture: true })
  return options
}
