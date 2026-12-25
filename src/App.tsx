import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent } from "react"
import { PixelWeather } from "./components/ui/chatcn/pixel-weather"
import {
  fetchForecast, localClock, samePlace, savePlace, searchPlaces, setSettingsOpen, setTheme, previewColor, themes,
  type Appearance, type Forecast, type Place, type ThemeMode,
} from "./forecast"

const starterPlace: Place = {
  name: "Pune", region: "Maharashtra", country: "India", latitude: 18.51957, longitude: 73.85535,
}

function loadPlace(): Place {
  const place = window.pixelWeatherSavedPlace
  if (place?.name && Number.isFinite(place.latitude) && Number.isFinite(place.longitude)) return place
  return starterPlace
}

function wheelColor(hue: number) {
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12
    const value = .5 - .375 * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(value * 255).toString(16).padStart(2, "0")
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

function useForecast(place: Place, now: number) {
  const [result, setResult] = useState<{ place: Place; forecast: Forecast }>()
  const [failure, setFailure] = useState<{ place: Place; message: string }>()
  const [refresh, setRefresh] = useState(0)
  const retry = () => {
    setFailure(undefined)
    setRefresh(count => count + 1)
  }

  useEffect(() => {
    let controller: AbortController | undefined
    let updated = 0
    const update = () => {
      controller?.abort()
      const request = new AbortController()
      controller = request
      updated = Date.now()
      fetchForecast(place, request.signal).then(forecast => {
        if (request.signal.aborted) return
        setResult({ place, forecast })
        setFailure(undefined)
      }).catch((error: Error) => {
        if (!request.signal.aborted) {
          setFailure({ place, message: error.message })
        }
      })
    }
    const wake = () => {
      if (!document.hidden && Date.now() - updated >= 60_000) update()
    }
    update()
    const interval = window.setInterval(update, 5 * 60_000)
    document.addEventListener("visibilitychange", wake)
    return () => {
      controller?.abort()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", wake)
    }
  }, [place, refresh])

  const forecast = result && samePlace(result.place, place) ? result.forecast : undefined
  const clock = forecast && localClock(forecast.timeZone, now)
  const today = forecast?.date === clock?.date ? forecast : undefined
  useEffect(() => {
    if (clock && clock.date !== forecast?.date) setRefresh(count => count + 1)
  }, [clock?.date, forecast?.date])
  return {
    today, currentHour: clock?.hour,
    error: failure && samePlace(failure.place, place) ? failure.message : undefined,
    retry,
  }
}

function WeatherSettings({ onPick, preview, onNow, appearance }: {
  onPick: (place: Place) => void
  preview: boolean
  onNow: () => void
  appearance: Appearance
}) {
  const [results, setResults] = useState<Place[]>([])
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [colorsOpen, setColorsOpen] = useState(false)
  const [wheelHue, setWheelHue] = useState(appearance.hue ?? 0)
  const [wheelHex, setWheelHex] = useState<string>()
  const previewTint = (hex?: string) => { void previewColor(hex).catch(() => {}) }
  const colorAt = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - box.left - box.width / 2
    const y = event.clientY - box.top - box.height / 2
    const hue = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360
    const hex = wheelColor(hue)
    if (!wheelHex || Math.round(hue) !== Math.round(wheelHue)) {
      setWheelHue(hue)
      setWheelHex(hex)
      previewTint(hex)
    }
    return hex
  }
  const selectTint = (hex: string) => {
    void setTheme("custom", hex).then(() => {
      previewTint()
      setColorsOpen(false)
    }).catch(() => setStatus("Could not save the color."))
  }
  const tray = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const searchVersion = useRef(0)

  useEffect(() => {
    const panel = tray.current
    if (!panel) return
    const isOpen = () => panel.matches(":popover-open")
    const toggle = () => {
      const visible = isOpen()
      setOpen(visible)
      void setSettingsOpen(visible).catch(() => {})
      if (visible) {
        input.current?.focus({ preventScroll: true })
      } else {
        previewTint()
        setColorsOpen(false)
        searchVersion.current += 1
        setResults([])
        setStatus("")
        setBusy(false)
      }
    }

    panel.addEventListener("toggle", toggle)
    window.pixelWeatherOpenSettings = () => { if (!isOpen()) panel.showPopover() }
    window.pixelWeatherCloseSettings = () => { if (isOpen()) panel.hidePopover() }
    return () => {
      panel.removeEventListener("toggle", toggle)
      delete window.pixelWeatherOpenSettings
      delete window.pixelWeatherCloseSettings
    }
  }, [])

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const query = input.current?.value.trim() ?? ""
    if (query.length < 2) {
      setStatus("Enter a city or PIN.")
      input.current?.focus()
      return
    }

    const version = ++searchVersion.current
    setResults([])
    setBusy(true)
    setStatus("Searching…")
    try {
      const matches = await searchPlaces(query)
      if (version !== searchVersion.current) return
      setResults(matches)
      setStatus(matches.length ? "" : "No match. Try a city or check the PIN.")
    } catch (error) {
      if (version === searchVersion.current) {
        setStatus(error instanceof Error ? error.message : "Search failed. Try again.")
      }
    } finally {
      if (version === searchVersion.current) setBusy(false)
    }
  }

  function pick(place: Place) {
    onPick(place)
    if (input.current) input.current.value = ""
    tray.current?.hidePopover()
  }

  return (
    <>
      <div className="card-actions">
        {preview && <button type="button" className="now-button" aria-label="Back to now" onClick={onNow}>Now</button>}
        <button type="button" className="more-button" aria-label="Weather settings" aria-haspopup="dialog"
          popoverTarget="weather-settings" aria-expanded={open} title="Weather settings">
          <span aria-hidden="true" />
        </button>
      </div>
      <div id="weather-settings" className="settings" ref={tray} popover="auto"
        role="dialog" aria-label="Weather settings">
        <search aria-label="Find a forecast location">
          <form className="search-field" onSubmit={search}>
            <input id="location" name="location" ref={input} type="search" placeholder="City or PIN"
              aria-label="City or PIN / postal code" autoCorrect="off" autoCapitalize="none"
              spellCheck={false} enterKeyHint="search" minLength={2} maxLength={100} required />
            <button type="submit" className="search-button" aria-label="Search location" title="Search location"
              disabled={busy}>→</button>
            <button type="button" className="close-button" aria-label="Close settings" title="Close settings"
              onClick={() => tray.current?.hidePopover()}>×</button>
          </form>
          <p className="search-status" role="status">{status}</p>
          {!!results.length && (
            <ul className="results" aria-label="Matching locations">
              {results.map((result, index) => (
                <li key={index}>
                  <button type="button" onClick={() => pick(result)}>
                    <strong>{result.name}</strong>
                    <span>{[result.region, result.country, result.postalCode && "PIN " + result.postalCode].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </search>
        <footer className="settings-actions">
          <select aria-label="Color palette" title="Color palette" value={appearance.mode}
            onChange={event => { void setTheme(event.target.value as ThemeMode).catch(() => setStatus("Could not change the palette.")) }}>
            {themes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button type="button" className="custom-color" aria-label="Choose a custom widget color"
            aria-expanded={colorsOpen} onClick={() => { previewTint(); setColorsOpen(!colorsOpen) }}>
            <span style={{ background: appearance.hex ?? "#59c8a8" }} />
          </button>
          <a href="https://open-meteo.com/" rel="noreferrer">Open-Meteo</a>
        </footer>
        {colorsOpen && <div className="color-wheel-wrap">
          <div className="color-wheel" role="slider" tabIndex={0} aria-label="Widget color"
            aria-valuemin={0} aria-valuemax={359} aria-valuenow={Math.round(wheelHue)}
            style={{ "--wheel-angle": `${wheelHue}deg`, "--wheel-preview": wheelHex ?? appearance.hex ?? "#59c8a8" } as CSSProperties}
            onPointerMove={colorAt}
            onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); colorAt(event) }}
            onPointerUp={event => { selectTint(colorAt(event)); event.currentTarget.releasePointerCapture(event.pointerId) }}
            onPointerLeave={() => { previewTint(); setWheelHex(undefined) }}
            onKeyDown={event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
              event.preventDefault()
              const hue = (wheelHue + (event.key === "ArrowRight" ? 5 : 355)) % 360
              setWheelHue(hue)
              setWheelHex(wheelColor(hue))
              previewTint(wheelColor(hue))
            }}
            onBlur={() => { previewTint(); setWheelHex(undefined) }}>
            <span className="color-wheel-marker" aria-hidden="true" />
            <span className="color-wheel-center" aria-hidden="true" />
          </div>
          <p>Drag to preview · release to apply</p>
        </div>}
      </div>
    </>
  )
}

export function App() {
  const [place, setPlace] = useState(loadPlace)
  const [appearance, setAppearance] = useState<Appearance>(() => window.pixelWeatherAppearance ?? { mode: "wallpaper" })
  const [now, setNow] = useState(Date.now)
  const [preview, setPreview] = useState<string>()
  const [saveError, setSaveError] = useState("")
  const { today, currentHour, error, retry } = useForecast(place, now)
  const dayKey = [place.latitude, place.longitude, today?.date].join("/")
  const isPreviewing = dayKey === preview

  useEffect(() => {
    const appearanceChanged = () => {
      if (window.pixelWeatherAppearance) setAppearance(window.pixelWeatherAppearance)
    }
    window.addEventListener("pixel-weather-appearance", appearanceChanged)
    appearanceChanged()
    return () => window.removeEventListener("pixel-weather-appearance", appearanceChanged)
  }, [])

  useEffect(() => {
    const tick = () => setNow(Date.now())
    const interval = window.setInterval(tick, 10_000)
    document.addEventListener("visibilitychange", tick)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [])

  function selectPlace(next: Place) {
    setPlace(next)
    setPreview(undefined)
    setSaveError("")
    void savePlace(next).catch(() => setSaveError("This location could not be saved."))
  }

  return (
    <main className="widget" aria-labelledby="widget-title"
      style={{
        "--tray-hue": appearance.hue ?? 238,
        "--widget-edge": appearance.edge === "light"
          ? "oklch(.85 .045 var(--tray-hue))"
          : appearance.edge === "dark" ? "oklch(.17 .025 var(--tray-hue))" : "transparent",
      } as CSSProperties}>
      <h1 id="widget-title" className="sr-only">Pixel Weather</h1>
      <PixelWeather key={dayKey} location={place.name} hourly={today?.hourly}
        sunrise={today?.sunrise} sunset={today?.sunset}
        defaultHour={currentHour} hour={isPreviewing ? undefined : currentHour}
        onHourChange={() => setPreview(dayKey)} paletteHue={appearance.hue}
        ground={false} loading={!today && !error}
        error={!today && error ? "Forecast unavailable." : undefined} onRetry={retry} />
      <WeatherSettings onPick={selectPlace} preview={isPreviewing} onNow={() => setPreview(undefined)} appearance={appearance} />
      {(saveError || error) && (
        <p className="forecast-status" role="status">
          {saveError || (today ? "Refresh failed. Showing the last forecast." : error)}
        </p>
      )}
    </main>
  )
}
