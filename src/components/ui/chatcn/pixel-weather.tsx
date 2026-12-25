"use client"

import * as React from "react"
import { Button } from "@/components/ui/chatcn/button"
import { clamp, createFrameLoop, lerp, useFrameLoop, useReducedMotion } from "@/lib/chatcn-micro"
import {
  CH,
  type Clock,
  CW,
  conditionLabel,
  createDay,
  createScene,
  DEGREE,
  DEGREE_W,
  DIGIT_H,
  DIGIT_W,
  DIGITS,
  hourLabel,
  K,
  lightAt,
  nightAt,
  type PixelWeatherCondition,
  type PixelWeatherDay,
  type PixelWeatherHour,
  paletteAt,
  type RGB,
  SH,
  screen,
} from "@/lib/chatcn-pixel-weather"
import { cn } from "@/lib/utils"

interface PixelWeatherProps extends Omit<React.ComponentProps<"div">, "children"> {
  /** The name of the place. */
  location: string
  /** One entry an hour from midnight, in the place's own time: 24, or 25 with the next midnight. */
  hourly?: PixelWeatherHour[]
  unit?: "C" | "F"
  /** "6:12" or an ISO date time, in the place's own time. */
  sunrise?: string
  sunset?: string
  /** The hour it opens at. */
  defaultHour?: number
  /** The hour to show. Change it and the day travels there. */
  hour?: number
  /** Called with the whole hour when a person moves it. */
  onHourChange?: (hour: number) => void
  clock?: Clock
  /** Optional OKLCH hue for the inks. Lightness still follows the weather and time. */
  paletteHue?: number
  /** The coloured ground behind the card, which changes with the hour and takes its shadow. */
  ground?: boolean
  loading?: boolean
  /** What went wrong and how to fix it, in place of the forecast. */
  error?: string
  onRetry?: () => void
}

// The strip and the numerals, in cells.
const TICK0 = 10 * K
const PITCH = 5 * K
const BAR = 3 * K
const TICK_BASE = 132 * K + 1
const THUMB_Y = 124 * K
const NUM_X = 79 * K
const NUM_Y = 8 * K
const NUM_STEP = 20 * K
const NUM_ROLL = 37 * K
const DROP = K // the numerals' hard shadow
const FEATHER = 5 * K
/** How far the shadow can reach past the card. */
const REACH = 11 * K
const hourToCell = (h: number) => TICK0 + BAR / 2 + h * PITCH

const AXIS = [0, 6, 12, 18]
const LOADING: PixelWeatherHour[] = Array.from({ length: 24 }, () => ({
  temp: 0,
  condition: "fog",
  intensity: 0.9,
}))

const pack = ([r, g, b]: RGB, alpha = 255) => ((alpha << 24) | (b << 16) | (g << 8) | r) >>> 0
// design-lint-ignore-next-line a mixed ink of the picture, not interface colour
const css = (c: RGB | undefined) => (c ? `rgb(${c.join(" ")})` : "")

/** One damped spring step. */
function spring(x: number, v: number, to: number, dt: number, k: number, c: number) {
  const speed = v + (-k * (x - to) - c * v) * dt
  return [x + speed * dt, speed] as const
}

/** A drawing made of cells, shown at any size with every cell the same size as its neighbours. */
function createPrint(out: HTMLCanvasElement) {
  const cells = document.createElement("canvas")
  const between = document.createElement("canvas")
  const ctx = cells.getContext("2d")
  const outCtx = out.getContext("2d")
  const midCtx = between.getContext("2d")
  let image: ImageData | null = null
  let px = new Uint32Array(0)
  return {
    /** The cells to fill, one packed colour each. */
    size(w: number, h: number) {
      if (!image || image.width !== w || image.height !== h) {
        cells.width = w
        cells.height = h
        image = new ImageData(w, h)
        px = new Uint32Array(image.data.buffer)
      }
      return px
    },
    /** Puts them on the page, `scale` device pixels to a cell. */
    show(scale: number) {
      if (!image || !ctx || !outCtx || !midCtx) return
      ctx.putImageData(image, 0, 0)
      const w = Math.max(1, Math.round(image.width * scale))
      const h = Math.max(1, Math.round(image.height * scale))
      if (out.width !== w || out.height !== h) {
        out.width = w
        out.height = h
      }
      // Uneven cells would show as stripes in the screen. So: whole steps up first, hard edged,
      // then down to size, which softens every edge by the same fraction of a pixel.
      const whole = Math.max(1, Math.ceil(scale - 0.01))
      let from = cells
      if (Math.abs(scale - whole) > 0.01 && scale > 1) {
        const mw = image.width * whole
        const mh = image.height * whole
        if (between.width !== mw || between.height !== mh) {
          between.width = mw
          between.height = mh
        }
        midCtx.imageSmoothingEnabled = false
        midCtx.clearRect(0, 0, mw, mh)
        midCtx.drawImage(cells, 0, 0, mw, mh)
        from = between
      }
      outCtx.imageSmoothingEnabled = from === between || scale < 1
      outCtx.clearRect(0, 0, w, h)
      outCtx.drawImage(from, 0, 0, w, h)
    },
  }
}

/** The temperature: rolling digits behind a screened slot, each with a hard shadow. */
function drawTemperature(idx: Uint8Array, value: number) {
  const v = Math.abs(value)
  const ones = v % 10
  const tens = Math.floor(v / 10) + clamp(ones - 9)
  const hundreds = Math.floor(v / 100) + clamp((v % 100) - 99)
  const below = Math.round(value) < 0

  const paint = (set: (i: number, ink: number) => void) => {
    const roll = (x0: number, pos: number, blank: boolean) => {
      const off = Math.round(pos * NUM_ROLL)
      for (let pass = 0; pass < 2; pass++) {
        const shift = pass ? 0 : DROP
        for (let y = 1 - FEATHER; y < DIGIT_H + FEATHER; y++) {
          const row = y + off - shift
          const n = Math.floor(row / NUM_ROLL)
          const gy = row - n * NUM_ROLL
          if (gy >= DIGIT_H || n < 0 || (blank && n === 0)) continue
          const digit = DIGITS[n % 10] as Uint8Array
          const edge =
            y < 0 ? (FEATHER + y) / FEATHER : y >= DIGIT_H ? (DIGIT_H + FEATHER - y) / FEATHER : 1
          for (let x = 0; x < DIGIT_W; x++) {
            if (!digit[gy * DIGIT_W + x]) continue
            const cx = x0 + x + shift
            const cy = NUM_Y + y
            if (edge === 1 || screen(cx, cy) <= edge * 0.8) set(cy * CW + cx, pass * 3)
          }
        }
      }
    }
    if (hundreds > 0) roll(NUM_X - NUM_STEP, hundreds, true)
    roll(NUM_X, tens, true)
    roll(NUM_X + NUM_STEP, ones, false)
    const stamp = (x0: number, y0: number, w: number, h: number, mask?: Uint8Array) => {
      for (let pass = 0; pass < 2; pass++)
        for (let i = 0; i < w * h; i++) {
          if (mask && !mask[i]) continue
          const shift = pass ? 0 : DROP
          set((y0 + Math.floor(i / w) + shift) * CW + x0 + (i % w) + shift, pass * 3)
        }
    }
    stamp(NUM_X + DIGIT_W * 2 + 7 * K, NUM_Y, DEGREE_W, DEGREE_W, DEGREE)
    if (below) {
      const lead = v >= 99.5 ? -1 : v >= 9.5 ? 0 : 1
      stamp(NUM_X + NUM_STEP * lead - 15 * K, NUM_Y + 14 * K, 11 * K, 4 * K)
    }
  }

  // Wide numbers reach the sun and the moon, which are the same ink. Those step back round them.
  if (hundreds > 0 || below)
    paint((i, ink) => {
      if (ink === 0) return
      for (let y = -4; y <= 4; y++)
        for (let x = -4; x <= 4; x++)
          if (x * x + y * y < 18 && idx[i + y * CW + x] === 3) idx[i + y * CW + x] = 1
    })
  paint((i, ink) => {
    idx[i] = ink
  })
}

/** The hours as bars, with the sun, the moon, a drop or a flake riding over them. */
function drawStrip(
  idx: Uint8Array,
  day: PixelWeatherDay,
  h: number,
  { press, since, waiting }: { press: number; since: number; waiting: boolean },
) {
  const put = (x: number, y: number, k: number) => {
    if (x >= 0 && x < CW && y >= SH - 4 * K && y < CH) idx[y * CW + x] = k
  }
  const thumb = hourToCell(h)
  for (let i = 0; i < day.bars; i++) {
    const c = TICK0 + PITCH * i
    const dist = (c + BAR / 2 - thumb) / PITCH
    const far = Math.abs(dist)
    const swell = waiting ? 0 : Math.exp(-dist * dist * 0.42) * 2.2
    // Thunder runs out through the bars.
    const rumble =
      since < 1100
        ? Math.sin(since / 46 - far * 1.5) * 2.6 * Math.exp(-since / 260) * Math.exp(-far * 0.13)
        : 0
    // Bars sink as the thumb passes over them.
    const duck = waiting ? 1 : clamp((far - 0.95) / 0.6)
    const tall = Math.round(Math.max(2, 2.6 + day.rise(i) + swell + rumble) * duck * K)
    const now = day.levels(i)
    const falls = !waiting && Math.max(now.rain, now.snow) > 0.3
    for (let j = 0; j < tall; j++)
      for (let k = 0; k < BAR; k++)
        if (!falls || ((j + k) & 1) === 0 || j === tall - 1)
          put(c + k, TICK_BASE - j, !waiting && i < h ? 2 : 1)
  }
  if (waiting) return
  const { rain, snow } = day.levels(h)
  const night = nightAt(day.solar(h))
  const R = (4.6 + press * 0.9 - rain * 0.1) * K
  const cx = Math.round(thumb - 0.5)
  const half = (dy: number, r: number) => {
    const circle = Math.abs(dy) > r ? -1 : Math.sqrt(r * r - dy * dy)
    if (dy >= 0) return circle
    const tip = r * 1.56
    const drop = dy < -tip ? -1 : r * (1 - (-dy / tip) ** 1.45)
    // Even a drizzle reads as a drop.
    return lerp(circle, drop, Math.max(rain, Math.min(0.9, rain * 2.2)))
  }
  // Six arms, each with a pair of twigs.
  const flake = (x: number, y: number) => {
    const d = Math.hypot(x, y)
    if (d > R * 1.12) return false
    for (let a = 0; a < 3; a++) {
      const an = (a * Math.PI) / 3 + Math.PI / 2
      const along = Math.abs(x * Math.cos(an) + y * Math.sin(an))
      const side = Math.abs(y * Math.cos(an) - x * Math.sin(an))
      if (
        side < 0.45 * K ||
        (along > R * 0.5 && Math.abs(along - R * 0.5 - side) < 0.42 * K && side < R * 0.36)
      )
        return true
    }
    return false
  }
  for (let y = -11 * K; y <= 8 * K; y++)
    for (let x = -9 * K; x <= 9 * K; x++) {
      if (Math.abs(x) > half(y, R + 1.4 * K)) continue
      let k = Math.abs(x) <= half(y, R) ? 3 : 0
      if (snow > 0.15) k = flake(x, y) ? 3 : 0
      else if (k && night > 0.5 && rain < 0.15 && Math.hypot(x - 2.6 * K, y + 1.8 * K) < R * 0.82)
        k = 0
      put(cx + x, THUMB_Y + y, k)
    }
}

/** Turns a length of the design, drawn 483 px wide, into one that follows the card. */
const cq = (px: number, min?: number) => {
  const v = `${Math.round((px / 4.83) * 1000) / 1000}cqw`
  return min ? `max(${min}px, ${v})` : v
}

/**
 * A weather widget that is a small world. Drag along the hours and the light, the sky, the weather
 * and all of its colours move with them: each new set of inks spreads out from the sun through a
 * dithered front, over the picture and the ground it lies on. The temperature rolls, rain falls in
 * front of the mountain, and a storm that is held still strikes.
 */
function PixelWeather({
  location,
  hourly,
  unit = "C",
  sunrise,
  sunset,
  defaultHour = 7,
  hour,
  onHourChange,
  clock = 12,
  paletteHue,
  ground = true,
  loading = false,
  error,
  onRetry,
  className,
  style,
  ...props
}: PixelWeatherProps) {
  const reduced = useReducedMotion()
  const loopRef = useFrameLoop()
  const cardRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const groundRef = React.useRef<HTMLCanvasElement>(null)
  const sliderRef = React.useRef<HTMLDivElement>(null)
  const hourRef = React.useRef<HTMLDivElement>(null)
  const conditionRef = React.useRef<HTMLDivElement>(null)

  const failed = error ?? (!loading && !hourly?.length ? "No forecast for this place." : undefined)
  const waiting = loading || !!failed
  // Keyed by what it says, so a parent that writes the hours inline never rebuilds the day.
  const key = JSON.stringify([waiting ? 0 : hourly, sunrise, sunset, unit, paletteHue])
  const day = React.useMemo(
    () => createDay((!waiting && hourly) || LOADING, { sunrise, sunset, unit, paletteHue }),
    [key],
  )

  const [first] = React.useState(() => {
    const h = clamp(Number.isFinite(hour ?? defaultHour) ? (hour ?? defaultHour) : 7, 0, 24)
    const P = paletteAt(day, Math.min(h, 23.999))
    return { h, inks: P.mix.map(css), ground: css((P.wave > 0.5 ? P.b : P.a)[4]) }
  })

  const live = React.useRef({
    key,
    day,
    waiting,
    empty: !!failed,
    clock,
    unit,
    reduced,
    ground,
    onHourChange,
  })
  live.current = { key, day, waiting, empty: !!failed, clock, unit, reduced, ground, onHourChange }

  const [motion] = React.useState(() => ({
    h: first.h,
    v: 0,
    target: first.h,
    mode: "rest" as "rest" | "drag" | "fling",
    press: 0,
    temp: Math.round(day.temp(first.h)),
    tempV: 0,
    told: Math.round(first.h),
    trail: [] as [number, number][],
  }))

  /** Sends the hour somewhere: it glides there, or is there at once with less motion. */
  const travel = React.useCallback(
    (to: number, mode: "drag" | "fling", byHand: boolean) => {
      const { day: d, onHourChange: tell } = live.current
      motion.target = mode === "fling" ? clamp(Math.round(to), 0, d.last) : to
      motion.mode = mode
      const whole = clamp(Math.round(to), 0, d.last)
      if (byHand && whole !== motion.told) {
        motion.told = whole
        tell?.(whole)
      } else motion.told = whole
      loopRef.current?.wake()
    },
    [motion, loopRef],
  )

  React.useEffect(() => {
    if (hour === undefined || !Number.isFinite(hour) || motion.mode === "drag") return
    if (Math.round(motion.target) !== Math.round(hour)) travel(hour, "fling", false)
  }, [hour, motion, travel])
  // A shorter forecast than before: the hour stays on it.
  React.useEffect(() => {
    if (motion.target > day.last && motion.mode !== "drag") travel(day.last, "fling", false)
  }, [day, motion, travel])

  React.useLayoutEffect(() => {
    const card = cardRef.current
    const root = card?.parentElement
    const canvas = canvasRef.current
    const groundCanvas = groundRef.current
    if (!card || !root || !canvas || !groundCanvas) return
    const scene = createScene()
    const print = createPrint(canvas)
    const floor = createPrint(groundCanvas)
    const box = { cell: 0, left: 0, top: 0, right: 0, bottom: 0 }
    const start = performance.now()
    let last = start
    let owed = 0
    let calm = start // since when the storm has been held still
    let struck = Number.NEGATIVE_INFINITY
    const front = new Uint8Array(CW * CH)
    let frontAt = ""
    let drawn = ""
    let grounded = ""
    let inked = ""
    let said = ""

    const measure = () => {
      const cell = card.clientWidth / CW
      box.cell = cell
      if (!cell) return
      // The ground runs past the edges of the widget, on the same grid as the card.
      const spill = live.current.ground
      const cells = (px: number) => Math.max(0, Math.ceil(px / cell)) + 1
      // Without a ground there is only the shadow. It stops at the edge of the page, which would
      // scroll sideways otherwise.
      const edge = card.getBoundingClientRect()
      const fits = (px: number) => clamp(Math.floor(px / cell), 0, REACH)
      const page = document.documentElement.clientWidth
      box.left = spill ? cells(card.offsetLeft) : fits(edge.left)
      box.right = spill
        ? cells(root.clientWidth - card.offsetLeft - card.clientWidth)
        : fits(page - edge.right)
      box.top = spill ? cells(card.offsetTop) : REACH
      box.bottom = spill ? cells(root.clientHeight - card.offsetTop - card.clientHeight) : REACH
      const st = groundCanvas.style
      st.left = `${card.offsetLeft - box.left * cell}px`
      st.top = `${card.offsetTop - box.top * cell}px`
      st.width = `${(box.left + CW + box.right) * cell}px`
      st.height = `${(box.top + CH + box.bottom) * cell}px`
    }

    const tick = (now: number): boolean => {
      const s = motion
      const { day: d, waiting: idle, clock: c, unit: u, reduced: still } = live.current
      owed += Math.min(0.06, Math.max(0, now - last) / 1000)
      last = now
      const held = s.mode === "drag"
      const warm = () => Math.round(d.temp(clamp(s.h, 0, d.last)))
      if (still) {
        owed = 0
        s.h = clamp(s.target, 0, d.last)
        s.v = 0
        if (!held) s.mode = "rest"
        s.press = 0
        s.temp = warm()
        s.tempV = 0
      }
      const DT = 1 / 240
      for (; owed >= DT; owed -= DT) {
        if (s.mode === "drag") [s.h, s.v] = spring(s.h, s.v, s.target, DT, 620, 46)
        else if (s.mode === "fling") {
          ;[s.h, s.v] = spring(s.h, s.v, s.target, DT, 27, 8.1)
          if (Math.abs(s.h - s.target) < 0.006 && Math.abs(s.v) < 0.05) {
            s.h = s.target
            s.v = 0
            s.mode = "rest"
          }
        }
        s.press += ((held ? 1 : 0) - s.press) * Math.min(1, DT * 18)
        const to = warm()
        ;[s.temp, s.tempV] = spring(s.temp, s.tempV, to, DT, 210, 24)
        if (Math.abs(s.tempV) < 0.01 && Math.abs(s.temp - to) < 0.003) s.temp = to
      }
      if (s.press < 0.001) s.press = 0
      if (!box.cell) return false
      const h = clamp(s.h, 0, 23.999)
      const levels = d.levels(h)

      // Lightning, once a storm has been held for a moment.
      if (still || idle || levels.bolt < 0.8 || levels.rain <= 0.5 || Math.abs(s.v) > 1.5) {
        calm = now
      } else if (now - calm > 380 && now - struck > 4600) {
        struck = now
      }
      const since = now - struck
      const invert = since < 85 || (since >= 150 && since < 270)
      const flash = since < 270 ? 0.9 : Math.max(0, 0.9 * Math.exp((270 - since) / 190) - 0.02)

      // The world moves in steps, 12 a second, like the print it is. Rain falls in 24.
      const seconds = still ? 0 : (now - start) / 1000
      const t = Math.floor(seconds * 12 + 0.001) / 12
      const rainT = levels.rain > 0.02 ? Math.floor(seconds * 24 + 0.001) / 24 : 0
      const dpr = Math.min(4, window.devicePixelRatio || 1)
      const scale = box.cell * dpr
      const shake = Math.min(since, 1100)
      const sign = `${live.current.key}|${h}|${t}|${rainT}|${flash}|${shake}|${s.temp}|${s.press}|${scale}|${idle}|${live.current.empty}`
      if (sign !== drawn) {
        drawn = sign
        const P = paletteAt(d, h)
        const { idx } = scene
        scene.render(d, P, { h, t, rainT, flash, bolt: since < 400 })
        if (!idle) drawTemperature(idx, s.temp)
        if (!live.current.empty)
          drawStrip(idx, d, h, { press: s.press, since: shake, waiting: idle })

        // The front of new inks rolls out from the light.
        const light = lightAt(d.solar(h))
        const lx = light.x * K
        const ly = light.y * K
        const reach = P.wave * 1.4
        const arrived = (x: number, y: number) =>
          reach - Math.hypot(x - lx, (y - ly) * 1.1) / (170 * K) > screen(x >> 1, y >> 1) * 0.4
        const whole = P.wave <= 0 ? P.a : P.wave >= 1 ? P.b : null
        const a = P.a.map((v) => pack(v))
        const b = P.b.map((v) => pack(v))
        const px = print.size(CW, CH)
        const plain = whole === P.a ? a : b
        // Where the front has been only changes with the hour.
        const line = `${P.wave}|${lx}|${ly}`
        if (!whole && line !== frontAt) {
          frontAt = line
          for (let y = 0; y < CH; y++)
            for (let x = 0; x < CW; x++) front[y * CW + x] = arrived(x, y) ? 1 : 0
        }
        for (let i = 0; i < CW * CH; i++) {
          const k = idx[i] as number
          const set = whole ? plain : front[i] ? b : a
          px[i] = set[invert ? 3 - k : k] as number
        }
        print.show(scale)

        // The ground, and the card's shadow falling away from the light.
        const night = nightAt(d.solar(h))
        const shade = lerp(0.98, 0.8, night) * (1 - levels.storm * 0.3)
        const mark = `${a[4]}|${b[4]}|${P.wave}|${lx}|${ly}|${invert}|${shade}|${scale}|${Object.values(box)}|${live.current.ground}`
        if (mark !== grounded) {
          grounded = mark
          const W = box.left + CW + box.right
          const H = box.top + CH + box.bottom
          const gp = floor.size(W, H)
          const mx = box.left + CW / 2 + clamp((62 - light.x) / 50, -1, 1) * 4 * K
          const my = box.top + CH / 2 + (4 + clamp((light.y - 19) / 43) * 2) * K
          const open = !live.current.ground
          const clear = open ? 0 : null
          const under = (set: RGB[], of: number[]) => [
            clear ?? (of[invert ? 0 : 4] as number),
            open ? pack(set[0] as RGB, 70) : (of[invert ? 1 : 5] as number),
          ]
          const ga = under(P.a, a)
          const gb = under(P.b, b)
          for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
              const qx = Math.abs(x + 0.5 - mx) - CW / 2 + 9 * K
              const qy = Math.abs(y + 0.5 - my) - CH / 2 + 9 * K
              let dark = 0
              if (qx < 14 * K && qy < 14 * K) {
                const far =
                  Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
                  Math.min(Math.max(qx, qy), 0) -
                  9 * K
                if (clamp((4.5 * K - far) / (10 * K)) * shade > screen(x, y)) dark = 1
              }
              const set = whole
                ? whole === P.a
                  ? ga
                  : gb
                : arrived(x - box.left, y - box.top)
                  ? gb
                  : ga
              gp[y * W + x] = set[dark] as number
            }
          floor.show(scale)
        }

        const tint = `${P.mix}|${invert}`
        if (tint !== inked) {
          inked = tint
          for (let k = 0; k < 4; k++)
            card.style.setProperty(`--pixel-ink-${k}`, css(P.mix[invert ? 3 - k : k]))
          // What the words stand on: unseen on the sky, an edge where the sun or a cloud passes.
          const sky = P.tone[0] < 0.5 ? 0 : 1
          card.style.setProperty("--pixel-sky", css(P.mix[invert ? 3 - sky : sky]))
          if (live.current.ground && (P.wave < 0.02 || P.wave > 0.98))
            root.style.backgroundColor = css((P.wave > 0.5 ? P.b : P.a)[4])
        }
      }

      const label = hourRef.current
      const slider = sliderRef.current
      if (label && slider && !idle) {
        const hours = hourLabel(h, c)
        const sky = conditionLabel(d, h, c)
        const temp = Math.round(d.temp(clamp(Math.round(h), 0, d.last)))
        const degrees = `${temp} degrees ${u === "F" ? "Fahrenheit" : "Celsius"}`
        const words = `${hours}, ${degrees}, ${sky}`
        const place = conditionRef.current
        if (words !== said || !label.textContent || place?.textContent !== sky) {
          said = words
          label.textContent = hours
          if (place) place.textContent = sky
          slider.setAttribute("aria-valuenow", String(clamp(Math.round(h), 0, d.last)))
          slider.setAttribute("aria-valuetext", words)
        }
        const wide = CW * box.cell
        const edge = label.offsetWidth / 2 + wide * 0.025
        label.style.transform = `translateX(${clamp(hourToCell(h) * box.cell, edge, wide - edge)}px) translateX(-50%)`
      } else if (label?.textContent && slider) {
        // Back to waiting: the old hour says nothing about the new forecast.
        said = label.textContent = ""
        slider.removeAttribute("aria-valuetext")
      }
      return !still
    }

    measure()
    tick(start)
    const loop = createFrameLoop(canvas, tick)
    loopRef.current = loop
    const ro = new ResizeObserver(() => {
      measure()
      drawn = grounded = ""
      tick(performance.now())
    })
    ro.observe(card)
    ro.observe(root)
    return () => {
      loop.stop()
      loopRef.current = null
      ro.disconnect()
    }
    // The loop reads everything else from a ref: a new day only has to draw again.
  }, [motion, loopRef, ground])

  /* The hand ------------------------------------------------------------------------------------*/

  const touch = React.useRef<{ id: number; x: number; y: number } | null>(null)
  /** The pointer that holds the hours. Any other one only passes over. */
  const holder = React.useRef<number | null>(null)
  const hourUnder = (e: React.PointerEvent) => {
    const r = cardRef.current?.getBoundingClientRect()
    if (!r?.width) return motion.h
    const h = (((e.clientX - r.left) / r.width) * CW - TICK0 - BAR / 2) / PITCH
    // Past either end it follows a quarter of the way.
    return h < 0 ? h * 0.25 : h > day.last ? day.last + (h - day.last) * 0.25 : h
  }
  const grab = (e: React.PointerEvent) => {
    touch.current = null
    holder.current = e.pointerId
    motion.trail = []
    try {
      cardRef.current?.setPointerCapture(e.pointerId)
    } catch {
      // A scripted pointer cannot be captured. It still drags while it is over the card.
    }
    travel(hourUnder(e), "drag", true)
  }
  const release = () => {
    touch.current = null
    holder.current = null
    if (motion.mode !== "drag") return
    const a = motion.trail[0]
    const b = motion.trail[motion.trail.length - 1]
    const moving = a && b && performance.now() - b[0] < 70 && b[0] - a[0] > 8
    const speed = moving ? ((b[1] - a[1]) / (b[0] - a[0])) * 1000 : 0
    // Thrown: it rests at the hour where friction would leave it.
    const thrown = Math.abs(speed) > 2
    if (thrown) motion.v = clamp(speed, -70, 70)
    travel(thrown ? motion.h + speed * 0.32 : motion.target, "fling", true)
  }
  const letGo = (e: React.PointerEvent) => {
    if (e.pointerId === (touch.current?.id ?? holder.current)) release()
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a widget with one slider is not a form's fieldset
    <div
      data-slot="pixel-weather"
      data-state={failed ? "error" : loading ? "loading" : "ready"}
      role="group"
      aria-label={location ? `Weather in ${location}` : "Weather"}
      aria-busy={loading || undefined}
      dir="ltr"
      className={cn(
        "relative isolate grid w-full place-items-center",
        ground && "overflow-hidden px-[6.5%] py-8 sm:py-10",
        className,
      )}
      style={{
        // The type it was drawn with. Without it, yours.
        fontFamily: '"Hedvig Letters Sans", var(--font-sans, ui-sans-serif), sans-serif',
        backgroundColor: ground ? first.ground : undefined,
        ...style,
      }}
      {...props}
    >
      <canvas
        ref={groundRef}
        aria-hidden
        className="pointer-events-none max-w-none"
        // The canvases are sized from the card, so they never take part in its layout.
        style={{ position: "absolute" }}
      />
      <div
        ref={cardRef}
        data-slot="pixel-weather-card"
        className={cn(
          "@container relative isolate aspect-[276/284] w-full max-w-[483px] min-w-56 touch-pan-y overflow-hidden select-none",
          !waiting && "cursor-grab active:cursor-grabbing",
        )}
        style={
          {
            borderRadius: "5.8% / 5.63%",
            backgroundColor: "var(--pixel-ink-0)",
            color: "var(--pixel-ink-3)",
            "--pixel-ink-0": first.inks[0],
            "--pixel-ink-1": first.inks[1],
            "--pixel-ink-2": first.inks[2],
            "--pixel-ink-3": first.inks[3],
          } as React.CSSProperties
        }
        onPointerDown={(e) => {
          if (waiting || e.button !== 0) return
          // A new press takes over from the one before.
          if (motion.mode === "drag") release()
          // Not for a scripted demo, which would take the focus from the page.
          if (e.nativeEvent.isTrusted && sliderRef.current) {
            sliderRef.current.dataset.by = "hand"
            sliderRef.current.focus({ preventScroll: true })
          }
          // A finger on the picture may be starting to scroll the page. On the strip it is not.
          const onStrip = sliderRef.current?.contains(e.target as Node)
          if (e.pointerType === "touch" && !onStrip)
            touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
          else grab(e)
        }}
        onPointerMove={(e) => {
          const from = touch.current
          if (from) {
            if (e.pointerId !== from.id) return
            const dx = Math.abs(e.clientX - from.x)
            if (dx > 8 && dx > Math.abs(e.clientY - from.y)) grab(e)
            return
          }
          if (motion.mode !== "drag" || e.pointerId !== holder.current) return
          const now = performance.now()
          const h = hourUnder(e)
          motion.trail.push([now, h])
          while (motion.trail.length > 2 && now - (motion.trail[0]?.[0] ?? 0) > 90)
            motion.trail.shift()
          travel(h, "drag", true)
        }}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onLostPointerCapture={letGo}
      >
        <canvas
          ref={canvasRef}
          aria-hidden
          className="pointer-events-none"
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
        />
        <div
          className="pointer-events-none absolute flex flex-col"
          style={{
            left: "7.04%",
            top: "4.83%",
            maxWidth: waiting ? "86%" : "42%",
            textShadow: Array(4).fill("0 0 0.18em var(--pixel-sky)").join(),
          }}
        >
          <div
            className="truncate tracking-[-0.012em]"
            style={{ fontSize: cq(25, 15), lineHeight: 1.12 }}
          >
            {location}
          </div>
          <div
            ref={conditionRef}
            className={failed ? "text-pretty" : "truncate"}
            style={{ fontSize: cq(17, 12), lineHeight: 1.41, marginTop: cq(2) }}
            key={waiting ? "waiting" : "forecast"}
            role={failed ? "alert" : undefined}
          >
            {failed ?? (loading ? "Loading the forecast…" : conditionLabel(day, first.h, clock))}
          </div>
        </div>
        {failed ? (
          onRetry ? (
            <div className="absolute inset-x-0 bottom-0 grid h-[24%] place-items-center">
              <Button size="sm" variant="outline" onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : null
        ) : (
          <div
            ref={sliderRef}
            data-slot="pixel-weather-hours"
            role="slider"
            tabIndex={waiting ? -1 : 0}
            aria-label="Hour of the day"
            aria-valuemin={0}
            aria-valuemax={day.last}
            aria-valuenow={Math.round(first.h)}
            aria-disabled={waiting || undefined}
            className="absolute inset-x-0 bottom-0 h-[24%] touch-none outline-none after:pointer-events-none after:absolute after:inset-[4%_1%] after:rounded-[8px_8px_22px_22px] focus-visible:not-data-[by=hand]:after:shadow-[0_0_0_2px_var(--pixel-ink-2)]"
            onBlur={(e) => delete e.currentTarget.dataset.by}
            onKeyDown={(e) => {
              // A press needs no ring. The keys bring it back.
              delete e.currentTarget.dataset.by
              const by: Record<string, number> = {
                ArrowRight: 1,
                ArrowUp: 1,
                ArrowLeft: -1,
                ArrowDown: -1,
                PageUp: 3,
                PageDown: -3,
                Home: -24,
                End: 24,
              }
              const d = by[e.key]
              if (!d || waiting) return
              e.preventDefault()
              travel(motion.target + d, "fling", true)
            }}
          >
            <div
              ref={hourRef}
              className="absolute left-0 w-max text-center whitespace-nowrap tabular-nums will-change-transform"
              style={{ top: `calc(${cq(18)} - 0.66em)`, fontSize: cq(18, 13), lineHeight: 1.33 }}
            />
            {AXIS.filter((h) => h <= day.last).map((h) => (
              <div
                key={h}
                aria-hidden
                className={cn(
                  "absolute whitespace-nowrap text-[var(--pixel-ink-2)] tabular-nums",
                  h > 0 && "-translate-x-1/2",
                )}
                style={{
                  left: `${((h ? hourToCell(h) : TICK0) / CW) * 100}%`,
                  bottom: `calc(${cq(18)} - 0.64em)`,
                  fontSize: cq(14, 11),
                  lineHeight: 1.28,
                }}
              >
                {h === 0 && clock === 12 ? "12 am" : hourLabel(h, clock)}
              </div>
            ))}
          </div>
        )}
        {/* A hairline, so the card's edge stays crisp where the ground and the sky share a tone. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={{
            boxShadow: "inset 0 0 0 0.75px color-mix(in srgb, var(--pixel-ink-0) 30%, transparent)",
          }}
        />
      </div>
    </div>
  )
}

export type { PixelWeatherCondition, PixelWeatherHour, PixelWeatherProps }
export { PixelWeather }
