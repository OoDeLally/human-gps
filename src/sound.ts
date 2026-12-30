import type { Drive } from './core/drive.ts'
import loops from './engine-loops.json'

/** Engine rpm per km/h in each gear of a lazy taxi automatic */
const GEARS = [120, 62, 38, 27]
const IDLE = 850
const REDLINE = 3400
/** Matches scripts/build-engine.ts */
const MARGIN = 0.15

type LoopName = keyof typeof loops
interface Layer {
  rpm: number
  source: AudioBufferSourceNode
  gain: GainNode
}

/**
 * A real Mercedes 190E on a dyno. Loops recorded at different revs are pitched
 * to the current revs and blended, one set for pulling and one for coasting.
 * Tyre squeal, thumps and road noise are synthetic. Browsers only allow sound
 * after a click, so call start() from one.
 */
export class Sound {
  muted = localStorage.getItem('muted') === '1'
  private ctx: AudioContext | null = null
  private master!: GainNode
  private engineGain!: GainNode
  private tone!: BiquadFilterNode
  private pull: Layer[] = []
  private coast: Layer[] = []
  private road!: GainNode
  private roadTone!: BiquadFilterNode
  private squeal!: GainNode
  private squealTone!: BiquadFilterNode
  private noise!: AudioBuffer
  private gear = 0
  private rpm = IDLE
  private load = 0
  /** Seconds since the last gear change */
  private sinceShift = 9
  /** 0 while working hard, 1 after a few seconds of steady cruising */
  private calm = 0
  private lastSpeed = 0

  start(): void {
    if (this.ctx) { void this.ctx.resume(); return }
    const ctx = (this.ctx = new AudioContext())
    this.master = new GainNode(ctx, { gain: this.muted ? 0 : 1 })
    this.master.connect(ctx.destination)

    this.engineGain = new GainNode(ctx, { gain: 0 })
    this.tone = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 900, Q: 0.4 })
    this.tone.connect(this.engineGain).connect(this.master)
    void this.loadEngine(ctx)

    this.noise = new AudioBuffer({ length: ctx.sampleRate * 2, sampleRate: ctx.sampleRate })
    const n = this.noise.getChannelData(0)
    for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1
    const hiss = new AudioBufferSourceNode(ctx, { buffer: this.noise, loop: true })
    this.squeal = new GainNode(ctx, { gain: 0 })
    this.squealTone = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 950, Q: 9 })
    const upper = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 1900, Q: 7 })
    hiss.connect(this.squealTone).connect(this.squeal)
    hiss.connect(upper).connect(new GainNode(ctx, { gain: 0.35 })).connect(this.squeal)
    this.squeal.connect(this.master)
    this.road = new GainNode(ctx, { gain: 0 })
    this.roadTone = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 300, Q: 0.3 })
    hiss.connect(this.roadTone).connect(this.road).connect(this.master)
    hiss.start()

    document.addEventListener('visibilitychange', () => void (document.hidden ? ctx.suspend() : ctx.resume()))
  }

  toggle(): void {
    this.muted = !this.muted
    localStorage.setItem('muted', this.muted ? '1' : '0')
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.02)
  }

  update(d: Drive, gas: boolean, active: boolean, dt: number): void {
    if (!this.ctx) return
    const now = this.ctx.currentTime
    const kmh = Math.abs(d.speed) * 3.6
    const change = dt > 0 ? (kmh - this.lastSpeed) / dt : 0
    this.lastSpeed = kmh
    const steady = Math.abs(change) < 4
    this.calm += ((steady ? 1 : 0) - this.calm) * Math.min(1, dt * (steady ? 0.6 : 5))

    this.sinceShift += dt
    if (this.sinceShift > 0.55) {
      const revs = kmh * GEARS[this.gear]!, next = GEARS[this.gear + 1]
      const up = next && (revs > REDLINE || (steady && kmh * next > 1500))
      const down = this.gear > 0 && (revs < 1150 || (gas && change > 8 && revs < 1700)) && kmh * GEARS[this.gear - 1]! < 3000
      if (up || down) { this.gear += up ? 1 : -1; this.sinceShift = 0 }
    }
    const target = Math.max(IDLE + (gas ? 350 : 0), kmh * GEARS[this.gear]!)
    this.rpm += (target - this.rpm) * Math.min(1, dt * 9)
    // The clutch eases off for a moment during a change.
    const effort = gas ? (this.sinceShift < 0.18 ? 0.45 : 1) : 0
    this.load += (effort - this.load) * Math.min(1, dt * 8)

    this.blend(this.pull, Math.sin((this.load * Math.PI) / 2), now)
    this.blend(this.coast, Math.cos((this.load * Math.PI) / 2), now)
    const strain = 1 + Math.max(0, d.grade) * 2
    const loud = (0.3 + 0.4 * this.load * strain) * (1 - 0.5 * this.calm)
    this.engineGain.gain.setTargetAtTime(active ? loud : 0, now, 0.08)
    // From above and behind, so mostly the low end of the exhaust
    this.tone.frequency.setTargetAtTime(600 + this.rpm * 0.35 + 900 * this.load * (1 - 0.6 * this.calm), now, 0.08)
    this.road.gain.setTargetAtTime(active ? Math.min(0.1, kmh * 0.0011) : 0, now, 0.15)
    this.roadTone.frequency.setTargetAtTime(180 + kmh * 7, now, 0.15)

    const slide = active && d.skidding ? Math.min(1, kmh / 45) : 0
    this.squeal.gain.setTargetAtTime(slide * 0.55, now, slide ? 0.03 : 0.07)
    this.squealTone.frequency.setTargetAtTime(780 + kmh * 5, now, 0.05)

    if (d.bump > 0.8) this.thump(Math.min(1, d.bump / 9))
    d.bump = 0
  }

  private thump(strength: number): void {
    const ctx = this.ctx!, t = ctx.currentTime
    const src = new AudioBufferSourceNode(ctx, { buffer: this.noise })
    const low = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 160 + strength * 420 })
    const g = new GainNode(ctx, { gain: 0.25 + strength * 0.9 })
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16 + strength * 0.14)
    src.connect(low).connect(g).connect(this.master)
    src.start(t, Math.random(), 0.35)
  }
  /** Pitches every loop to the current revs and fades to the closest recording. */
  private blend(layers: Layer[], volume: number, now: number): void {
    layers.forEach((l, i) => {
      l.source.playbackRate.setTargetAtTime(this.rpm / l.rpm, now, 0.02)
      const below = layers[i - 1], above = layers[i + 1]
      // Short overlap around 1350 to 1650 rpm, which the gearbox avoids when
      // cruising. Two recordings playing for long at the same pitch would drift
      // in and out of phase and pulse.
      const share = (lo: Layer, hi: Layer) => {
        const t = Math.log(this.rpm / lo.rpm) / Math.log(hi.rpm / lo.rpm)
        return Math.min(1, Math.max(0, (t - 0.3) / 0.22))
      }
      const fadeIn = below ? Math.sin((share(below, l) * Math.PI) / 2) : 1
      const fadeOut = above ? Math.cos((share(l, above) * Math.PI) / 2) : 1
      l.gain.gain.setTargetAtTime(volume * fadeIn * fadeOut, now, 0.03)
    })
  }

  private async loadEngine(ctx: AudioContext): Promise<void> {
    const load = async (name: LoopName) => {
      const res = await fetch(`${import.meta.env.BASE_URL}sound/${name}.mp3`)
      if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
      return ctx.decodeAudioData(await res.arrayBuffer())
    }
    const names = Object.keys(loops) as LoopName[]
    try {
      const buffers = await Promise.all(names.map(load))
      const layer = (name: LoopName): Layer => {
        const gain = new GainNode(ctx, { gain: 0 })
        const source = new AudioBufferSourceNode(ctx, {
          buffer: buffers[names.indexOf(name)]!, loop: true, loopStart: MARGIN, loopEnd: MARGIN + loops[name].seconds,
        })
        source.connect(gain).connect(this.tone)
        source.start(0, MARGIN)
        return { rpm: loops[name].rpm, source, gain }
      }
      this.pull = [layer('idle'), layer('pull-mid')]
      this.coast = [layer('idle'), layer('coast-mid')]
    } catch (err) {
      console.warn('Engine sound unavailable', err)
    }
  }
}
