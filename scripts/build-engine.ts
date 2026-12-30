/**
 * Cuts dyno recordings into engine loops for the browser. Needs ffmpeg.
 * Put the previews of the Freesound sounds below in data/raw/engine/<id>.ogg.
 * All are CC0: "The Dyno Sessions: 190E" by Chippy569.
 *
 * Usage: node scripts/build-engine.ts
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'

const RATE = 44100
/** Each loop file has this much of itself repeated on both ends, so MP3 padding never reaches the loop. */
const MARGIN = 0.15

/** Exhaust and engine bay microphones of the same run, and the rough revs. */
const RUNS = [
  { name: 'idle', ids: [162515, 162516], rpm: 1000 },
  { name: 'coast-mid', ids: [162518, 162519], rpm: 2430 },
  { name: 'pull-mid', ids: [162509, 162510], rpm: 2560 },
]

const rms = (d: Float32Array, a = 0, b = d.length) => {
  let s = 0
  for (let i = a; i < b; i++) s += d[i]! ** 2
  return Math.sqrt(s / (b - a))
}

function decode(id: number): Float32Array {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', `data/raw/engine/${id}.ogg`, '-af', 'highpass=f=30', '-ac', '1', '-ar', `${RATE}`, '-f', 'f32le', '-'], { maxBuffer: 1e8 })
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
}

/** How alike the sound is at two places, -1 to 1. */
function likeness(d: Float32Array, a: number, b: number, n: number): number {
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < n; i += 2) { const x = d[a + i]!, y = d[b + i]!; ab += x * y; aa += x * x; bb += y * y }
  return ab / Math.sqrt(aa * bb || 1)
}

mkdirSync('public/sound', { recursive: true })
const info: Record<string, { rpm: number; seconds: number }> = {}
for (const { name, ids, rpm } of RUNS) {
  const mics = ids.map(decode)
  const len = Math.min(...mics.map((m) => m.length))
  const mix = new Float32Array(len)
  for (const m of mics) { const g = 1 / rms(m); for (let i = 0; i < len; i++) mix[i]! += m[i]! * g }

  // Length of one engine cycle (two turns of the crank)
  const guess = (RATE * 120) / rpm
  let cycle = guess, best = -1
  for (let lag = Math.round(guess * 0.88); lag <= guess * 1.12; lag++) {
    const l = likeness(mix, Math.round(len * 0.3), Math.round(len * 0.3) + lag, Math.round(guess * 4))
    if (l > best) { best = l; cycle = lag }
  }

  // The longest stretch whose end flows into its beginning
  const fade = Math.round(RATE * Math.min(0.25, len / RATE / 9))
  let loop = 0, match = -1
  for (let l = Math.round((len - fade) * 0.7); l < len - fade; l++) {
    const m = likeness(mix, 0, l, fade)
    if (m > match) { match = m; loop = l }
  }
  const out = mix.slice(0, loop)
  for (let i = 0; i < fade; i++) { const t = i / fade; out[i] = mix[i]! * t + mix[loop + i]! * (1 - t) }

  // Iron out slow swells, which the ear picks up as "wow wow" once looped.
  const win = Math.round(RATE * 0.12), all = rms(out), level = new Float32Array(Math.floor(loop / win))
  for (let i = 0; i < level.length; i++) level[i] = rms(out, i * win, (i + 1) * win)
  for (let i = 0; i < loop; i++) {
    const p = i / win - 0.5, a = Math.floor(p), t = p - a, n = level.length
    out[i]! *= (all / (level[(a + n) % n]! * (1 - t) + level[(a + 1) % n]! * t)) * (0.16 / all)
  }

  const pad = Math.round(RATE * MARGIN)
  const file = new Float32Array(loop + 2 * pad)
  for (let i = 0; i < file.length; i++) file[i] = Math.max(-1, Math.min(1, out[(i - pad + loop * 2) % loop]!))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', `${RATE}`, '-ac', '1', '-i', '-', '-b:a', '96k', `public/sound/${name}.mp3`], { input: Buffer.from(file.buffer) })
  const cycles = Math.round(loop / cycle)
  info[name] = { rpm: Math.round((cycles * 120 * RATE) / loop), seconds: Number((loop / RATE).toFixed(5)) }
  console.log(`${name}: ${info[name]!.rpm} rpm, ${info[name]!.seconds} s, cycle match ${best.toFixed(2)}, seam match ${match.toFixed(2)}`)
}
writeFileSync('src/engine-loops.json', `${JSON.stringify(info, null, 2)}\n`)
