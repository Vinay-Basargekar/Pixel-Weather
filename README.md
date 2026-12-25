# Pixel Weather

An animated weather widget for your Mac desktop. It shows live local conditions and lets you explore the day hour by hour.

![Pixel Weather animating from morning to evening](assets/pixel-weather-day.gif)

*Animation preview with sample conditions.*

## Features

- Animated pixel scene that changes with the weather and time of day
- Live forecast with a draggable hourly timeline
- Search by city or Indian PIN code
- Borderless desktop panel with hover-to-show move and resize grips
- Wallpaper-matched colors, presets, and a custom color picker
- Menu bar controls and optional launch at login
- No local web server

## Built with

Swift and AppKit for the macOS utility, plus TypeScript, React, and WebKit for the animated widget. Requires macOS 14 or later. Node.js is needed to build, not to run the app.

## References

- [chatcn Pixel Weather](https://chatcn.dev/docs/components/pixel-weather) — pixel scene component
- [Open-Meteo](https://open-meteo.com/) — live weather and location search
- [Postal PIN Code API](https://api.postalpincode.in/) — Indian PIN lookup

## Build

Run `npm ci` and `npm run build`. The app is created at `build/Pixel Weather.app`. Install that app in Applications to use the latest build.
