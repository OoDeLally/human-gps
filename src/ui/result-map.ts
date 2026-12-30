import type { Projection } from '../core/geo.ts'
import type { Graph } from '../core/graph.ts'
import type { Trip } from '../core/trips.ts'

export const BEST = '#ffc21a'
export const YOURS = '#38a3ff'

/** The one time you get to see the map: aerial photo, your route and the best one. */
export function drawResultMap(canvas: HTMLCanvasElement, g: Graph, proj: Projection, tileUrl: string, trip: Trip, trail: number[]): () => void {
  let alive = true
  const images = new Map<string, HTMLImageElement>()

  const draw = () => {
    if (!alive) return
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    const dpr = Math.min(devicePixelRatio, 2)
    canvas.width = w * dpr
    canvas.height = h * dpr
    const ctx = canvas.getContext('2d')!
    ctx.scale(dpr, dpr)

    const all = [...trip.route.path, ...trail]
    const xs = all.filter((_, i) => i % 2 === 0), zs = all.filter((_, i) => i % 2 === 1)
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs)
    const s = Math.min(w / (x1 - x0 + 700), h / (z1 - z0 + 500))
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
    const X = (x: number) => w / 2 + (x - cx) * s
    const Z = (z: number) => h / 2 + (z - cz) * s

    ctx.fillStyle = '#3a4144'
    ctx.fillRect(0, 0, w, h)
    const zoom = Math.min(17, Math.max(11, Math.round(Math.log2((proj.tileSize(0) * s * dpr) / 256))))
    const size = proj.tileSize(zoom)
    const [i0, j0] = proj.tileAt(zoom, cx - w / 2 / s, cz - h / 2 / s)
    const [i1, j1] = proj.tileAt(zoom, cx + w / 2 / s, cz + h / 2 / s)
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = `${zoom}/${i}/${j}`
      let img = images.get(k)
      if (!img) {
        img = new Image()
        img.onload = schedule
        img.src = tileUrl.replace('{z}', `${zoom}`).replace('{x}', `${i}`).replace('{y}', `${j}`)
        images.set(k, img)
      }
      const [tx, tz] = proj.tileOrigin(zoom, i, j)
      if (img.complete && img.naturalWidth) ctx.drawImage(img, X(tx), Z(tz), size * s + 0.5, size * s + 0.5)
    }
    ctx.fillStyle = 'rgb(20 24 27 / 0.55)'
    ctx.fillRect(0, 0, w, h)

    const line = (pts: ArrayLike<number>, color: string, width: number) => {
      ctx.beginPath()
      for (let i = 0; i < pts.length; i += 2) ctx.lineTo(X(pts[i]!), Z(pts[i + 1]!))
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.stroke()
    }
    ctx.lineJoin = ctx.lineCap = 'round'
    for (const e of g.edges) if (e.cls <= 3 && !e.tunnel) line(e.pts, 'rgb(255 255 255 / 0.3)', e.cls <= 1 ? 2.2 : 1.1)
    line(trip.route.path, '#16181a', 11)
    line(trip.route.path, BEST, 7)
    line(trail, '#16181a', 5.5)
    line(trail, YOURS, 3)

    // Name the longest streets of the best route.
    const byName = new Map<string, { len: number; id: number }>()
    for (const id of trip.route.edges) {
      const e = g.edges[id]!
      if (!e.name) continue
      const old = byName.get(e.name)
      byName.set(e.name, { len: (old?.len ?? 0) + e.len, id: old && g.edges[old.id]!.len > e.len ? old.id : id })
    }
    const boxes: [number, number, number, number][] = []
    const label = (text: string, x: number, y: number, font: string, bg: string, fg: string, force = false) => {
      ctx.font = font
      const tw = ctx.measureText(text).width + 16, th = 26
      const lx = Math.min(w - tw - 6, Math.max(6, x + 12)), ly = Math.min(h - th - 6, Math.max(6, y - th / 2))
      if (!force && boxes.some(([a, b, c, d]) => lx < a + c + 4 && a < lx + tw + 4 && ly < b + d + 4 && b < ly + th + 4)) return
      boxes.push([lx, ly, tw, th])
      ctx.fillStyle = bg
      ctx.beginPath(); ctx.roundRect(lx, ly, tw, th, 4); ctx.fill()
      ctx.fillStyle = fg
      ctx.textBaseline = 'middle'
      ctx.fillText(text, lx + 8, ly + th / 2 + 1)
    }
    const p = trip.route.path
    const ends = [[p[0]!, p[1]!, trip.fromName], [p.at(-2)!, p.at(-1)!, trip.toName]] as const
    const bold = '700 18px "Barlow Semi Condensed", sans-serif'
    for (const [x, z, name] of ends) {
      ctx.fillStyle = '#fff'
      ctx.strokeStyle = '#16181a'
      ctx.lineWidth = 3
      ctx.beginPath(); ctx.arc(X(x), Z(z), 8, 0, 7); ctx.fill(); ctx.stroke()
      label(name, X(x), Z(z), bold, '#fff', '#16181a', true)
    }
    for (const [name, { id }] of [...byName].sort((a, b) => b[1].len - a[1].len).slice(0, 9)) {
      const e = g.edges[id]!, m = g.pointAt(e, e.len / 2)
      label(name, X(m.x), Z(m.z), '600 16px "Barlow Semi Condensed", sans-serif', '#b3161d', '#fff')
    }
  }

  let queued = 0
  const schedule = () => { cancelAnimationFrame(queued); queued = requestAnimationFrame(draw) }
  addEventListener('resize', schedule)
  schedule()
  return () => { alive = false; removeEventListener('resize', schedule) }
}
