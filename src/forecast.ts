import { fromWeatherCode, type PixelWeatherHour } from "./lib/chatcn-pixel-weather"

export interface Place {
  name: string
  region?: string
  country?: string
  latitude: number
  longitude: number
  postalCode?: string
}

export interface Forecast {
  date: string
  timeZone: string
  hourly: PixelWeatherHour[]
  sunrise?: string
  sunset?: string
}

type WeatherRequest =
  | { action: "previewColor"; hex?: string }
  | { action: "places"; query: string }
  | { action: "forecast"; latitude: number; longitude: number }
  | { action: "savePlace"; place: Place }
  | { action: "settings"; open: boolean }
  | { action: "theme"; mode: ThemeMode; hex?: string }

export const themes = [
  ["wallpaper", "Match wallpaper"], ["original", "Original"],
  ["moss", "Moss"], ["teal", "Teal"], ["amber", "Amber"], ["plum", "Plum"], ["rose", "Rose"],
  ["custom", "Custom color"],
] as const
export type ThemeMode = typeof themes[number][0]
export interface Appearance {
  mode: ThemeMode
  hue?: number
  hex?: string
  edge?: "light" | "dark"
}

declare global {
  interface Window {
    pixelWeatherSavedPlace?: Place
    pixelWeatherOpenSettings?: () => void
    pixelWeatherCloseSettings?: () => void
    pixelWeatherAppearance?: Appearance
    webkit?: { messageHandlers: { weather: { postMessage(request: WeatherRequest): Promise<unknown> } } }
  }
}

interface ForecastResponse {
  timezone: string
  hourly: {
    time: string[]
    temperature_2m: (number | null)[]
    weather_code: (number | null)[]
  }
  current: {
    time: string
    temperature_2m: number | null
    weather_code: number | null
  }
  daily: {
    time: string[]
    sunrise: (string | null)[]
    sunset: (string | null)[]
  }
}

export const samePlace = (a: Place, b: Place) =>
  a.latitude === b.latitude && a.longitude === b.longitude

export function localClock(timeZone: string, now: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value
  return { date: [part("year"), part("month"), part("day")].join("-"), hour: Number(part("hour")) }
}

async function nativeRequest<T>(request: WeatherRequest, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  const handler = window.webkit?.messageHandlers.weather
  if (!handler) throw new Error("Open Pixel Weather.app to use live weather.")
  const result = await handler.postMessage(request)
  signal?.throwIfAborted()
  return result as T
}

export function searchPlaces(query: string) {
  return nativeRequest<Place[]>({ action: "places", query })
}

export function savePlace(place: Place) {
  return nativeRequest<boolean>({ action: "savePlace", place })
}

export function setSettingsOpen(open: boolean) {
  return nativeRequest<boolean>({ action: "settings", open })
}

export function setTheme(mode: ThemeMode, hex?: string) {
  return nativeRequest<boolean>({ action: "theme", mode, hex })
}

export function previewColor(hex?: string) {
  return nativeRequest<boolean>({ action: "previewColor", hex })
}

export async function fetchForecast(place: Place, signal: AbortSignal): Promise<Forecast> {
  const data = await nativeRequest<ForecastResponse>({
    action: "forecast", latitude: place.latitude, longitude: place.longitude,
  }, signal)
  const date = localClock(data.timezone, Date.now()).date
  const dayIndex = data.daily.time.indexOf(date)
  const hours = new Map<number, PixelWeatherHour>()

  const add = (hour: number, temp: number | null, code: number | null) => {
    if (temp !== null && Number.isFinite(temp) && code !== null && Number.isFinite(code)) {
      hours.set(hour, { temp, ...fromWeatherCode(code) })
    }
  }

  data.hourly.time.forEach((stamp, index) => {
    if (stamp.startsWith(date)) {
      add(Number(stamp.slice(11, 13)), data.hourly.temperature_2m[index], data.hourly.weather_code[index])
    } else if (stamp === data.daily.time[dayIndex + 1] + "T00:00") {
      add(24, data.hourly.temperature_2m[index], data.hourly.weather_code[index])
    }
  })
  if (data.current.time.startsWith(date)) {
    // Now uses the provider's current value, rather than the older hourly value.
    add(localClock(data.timezone, Date.now()).hour, data.current.temperature_2m, data.current.weather_code)
  }
  if (dayIndex < 0 || !hours.size) throw new Error("Today's forecast is unavailable. Please try again.")

  // A skipped local hour at a clock change uses the nearest available forecast.
  const available = [...hours.keys()]
  const hourly = Array.from({ length: hours.has(24) ? 25 : 24 }, (_, hour) => {
    const nearest = available.reduce((a, b) => Math.abs(hour - a) <= Math.abs(hour - b) ? a : b)
    return hours.get(hour) ?? hours.get(nearest)!
  })
  return {
    date, timeZone: data.timezone, hourly,
    sunrise: data.daily.sunrise[dayIndex] ?? undefined,
    sunset: data.daily.sunset[dayIndex] ?? undefined,
  }
}
