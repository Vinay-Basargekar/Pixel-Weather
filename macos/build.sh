#!/bin/bash
set -euo pipefail

project="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project"
npm run build:web

mkdir -p build
stage="$(mktemp -d "$project/build/.stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
app="$stage/Pixel Weather.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$stage/AppIcon.iconset"

cp macos/Info.plist "$app/Contents/Info.plist"
cp dist/index.html "$app/Contents/Resources/index.html"
xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -O \
  macos/PixelWeatherApp.swift macos/DesktopPanel.swift macos/WeatherBridge.swift macos/WeatherService.swift macos/WallpaperTheme.swift \
  -o "$app/Contents/MacOS/PixelWeather"

xcrun swift macos/AppIcon.swift "$stage/icon.png"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$stage/icon.png" --out "$stage/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  double_size=$((size * 2))
  sips -z "$double_size" "$double_size" "$stage/icon.png" --out "$stage/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil --convert icns "$stage/AppIcon.iconset" --output "$app/Contents/Resources/AppIcon.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"

rm -rf "$project/build/Pixel Weather.app"
mv "$app" "$project/build/"
printf '\nBuilt %s\n' "$project/build/Pixel Weather.app"
