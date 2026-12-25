import AppKit
import ImageIO

enum WeatherTheme: String, CaseIterable, Codable {
    case wallpaper, original, moss, teal, amber, plum, rose, custom

    var title: String {
        switch self {
        case .wallpaper: "Match Wallpaper"
        case .original: "Original"
        case .moss: "Moss"
        case .teal: "Teal"
        case .amber: "Amber"
        case .plum: "Plum"
        case .rose: "Rose"
        case .custom: "Custom Color"
        }
    }

    // The artwork uses OKLCH hue. The reference angles describe these colors in HSV.
    private var colors: (artwork: Double, reference: Double)? {
        switch self {
        case .wallpaper, .original, .custom: nil
        case .moss: (151, 126)
        case .teal: (194, 177)
        case .amber: (63, 31)
        case .plum: (302, 284)
        case .rose: (12, 347)
        }
    }

    var hue: Double? { colors?.artwork }

    static func contrasting(with background: Double) -> WeatherTheme {
        let opposite = (background + 180).truncatingRemainder(dividingBy: 360)
        func distance(_ hue: Double) -> Double {
            let difference = abs(hue - opposite)
            return min(difference, 360 - difference)
        }
        return allCases.compactMap { theme in
            theme.colors.map { (theme, distance($0.reference)) }
        }.min { $0.1 < $1.1 }?.0 ?? .original
    }
}

struct WeatherAppearance: Codable, Equatable {
    let mode: WeatherTheme
    let hue: Double?
    let hex: String?
    let edge: String?
}

@MainActor
final class WallpaperTheme {
    private struct Bitmap {
        let width: Int
        let height: Int
        let pixels: [UInt8]
    }

    private struct ImageVersion: Equatable {
        let url: URL
        let modified: Date?
    }

    private var version: ImageVersion?
    private var imageHue: Double?
    private var imageBitmap: Bitmap?

    func appearance(for theme: WeatherTheme, on screen: NSScreen?, customHex: String,
                    around frame: NSRect? = nil) -> WeatherAppearance {
        if theme == .custom {
            return WeatherAppearance(mode: theme, hue: Self.artworkHue(for: customHex), hex: customHex, edge: nil)
        }
        guard theme == .wallpaper, let screen else {
            return WeatherAppearance(mode: theme, hue: theme.hue, hex: customHex, edge: nil)
        }

        let workspace = NSWorkspace.shared
        if let url = workspace.desktopImageURL(for: screen), url.isFileURL {
            let newVersion = ImageVersion(url: url, modified: try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)
            if newVersion != version {
                version = newVersion
                imageBitmap = Self.bitmap(in: url, maxPixelSize: 192)
                imageHue = imageBitmap.flatMap(Self.dominantHue)
            }
            let clipping = (workspace.desktopImageOptions(for: screen)?[.allowClipping] as? NSNumber)?.boolValue ?? true
            let edge = frame.flatMap { area in
                imageBitmap.flatMap { Self.edge(around: area, on: screen.frame, in: $0, clipping: clipping) }
            }
            return WeatherAppearance(mode: theme, hue: imageHue.flatMap { WeatherTheme.contrasting(with: $0).hue },
                                     hex: customHex, edge: edge)
        }

        version = nil
        imageHue = nil
        imageBitmap = nil
        let color = workspace.desktopImageOptions(for: screen)?[.fillColor] as? NSColor
        if let fill = color?.usingColorSpace(.sRGB), fill.saturationComponent > 0.15 {
            let luminance = Self.luminance(fill.redComponent, fill.greenComponent, fill.blueComponent)
            return WeatherAppearance(mode: theme, hue: WeatherTheme.contrasting(with: fill.hueComponent * 360).hue,
                                     hex: customHex, edge: Self.edge(for: [luminance]))
        }
        return WeatherAppearance(mode: theme, hue: nil, hex: customHex, edge: nil)
    }

    static func validHex(_ value: String) -> Bool {
        value.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) != nil
    }

    static func artworkHue(for hex: String) -> Double {
        guard validHex(hex) else { return 238 }
        let digits = Array(hex.dropFirst())
        func channel(_ start: Int) -> Double {
            let value = Double(Int(String(digits[start...start + 1]), radix: 16) ?? 0) / 255
            return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        let r = channel(0), g = channel(2), b = channel(4)
        let l = pow(0.4122214708*r + 0.5363325363*g + 0.0514459929*b, 1.0/3.0)
        let m = pow(0.2119034982*r + 0.6806995451*g + 0.1073969566*b, 1.0/3.0)
        let s = pow(0.0883024619*r + 0.2817188376*g + 0.6299787005*b, 1.0/3.0)
        let a = 1.9779984951*l - 2.4285922050*m + 0.4505937099*s
        let bb = 0.0259040371*l + 0.7827717662*m - 0.8086757660*s
        guard hypot(a, bb) > 0.01 else { return 238 }
        return (atan2(bb, a) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
    }

    static func dominantHue(in url: URL) -> Double? {
        bitmap(in: url, maxPixelSize: 48).flatMap(dominantHue)
    }

    private static func bitmap(in url: URL, maxPixelSize: Int) -> Bitmap? {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceThumbnailMaxPixelSize: maxPixelSize] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
        let rendered = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height,
                                          bitsPerComponent: 8, bytesPerRow: width * 4, space: rgb,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return rendered ? Bitmap(width: width, height: height, pixels: pixels) : nil
    }

    private static func dominantHue(_ image: Bitmap) -> Double? {
        let width = image.width
        let height = image.height
        let pixels = image.pixels
        // A saturation-weighted histogram avoids averaging opposing colors to gray.
        var histogram = [Double](repeating: 0, count: 24)
        for offset in stride(from: 0, to: pixels.count, by: 4) where pixels[offset + 3] >= 230 {
            let r = Double(pixels[offset]) / 255
            let g = Double(pixels[offset + 1]) / 255
            let b = Double(pixels[offset + 2]) / 255
            let high = max(r, g, b)
            let low = min(r, g, b)
            let chroma = high - low
            guard high > 0.13, chroma > 0.075 else { continue }
            let sector = high == r ? (g - b) / chroma : high == g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma
            let hue = (sector * 60 + 360).truncatingRemainder(dividingBy: 360)
            histogram[Int(hue / 15)] += chroma * (chroma / high)
        }
        let smoothed = histogram.indices.map { bin in
            histogram[bin] + 0.45 * (histogram[(bin + 23) % 24] + histogram[(bin + 1) % 24])
        }
        guard let bin = smoothed.indices.max(by: { smoothed[$0] < smoothed[$1] }),
              smoothed[bin] >= Double(width * height) * 0.015 else { return nil }
        return (Double(bin) + 0.5) * 15
    }

    private static func luminance(_ r: Double, _ g: Double, _ b: Double) -> Double {
        func linear(_ value: Double) -> Double {
            value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    private static func edge(for background: [Double]) -> String? {
        guard !background.isEmpty else { return nil }
        func weakestContrast(_ ink: Double) -> Double {
            let contrasts = background.map { value in
                (max(ink, value) + 0.05) / (min(ink, value) + 0.05)
            }.sorted()
            return contrasts[contrasts.count / 10]
        }
        // Keep a pale or deep edge in the artwork hue, whichever separates it
        // from more of the nearby wallpaper. The two values approximate the CSS inks.
        return weakestContrast(0.67) >= weakestContrast(0.015) ? "light" : "dark"
    }

    private static func edge(around frame: NSRect, on screen: NSRect,
                             in image: Bitmap, clipping: Bool) -> String? {
        let scaleX = screen.width / CGFloat(image.width)
        let scaleY = screen.height / CGFloat(image.height)
        let scale = clipping ? max(scaleX, scaleY) : min(scaleX, scaleY)
        guard scale > 0 else { return nil }
        let imageLeft = screen.minX + (screen.width - CGFloat(image.width) * scale) / 2
        let imageTop = screen.minY + (screen.height + CGFloat(image.height) * scale) / 2
        var values: [Double] = []

        func sample(_ point: NSPoint) {
            guard screen.contains(point) else { return }
            let x = Int((point.x - imageLeft) / scale)
            let y = Int((imageTop - point.y) / scale)
            guard x >= 0, x < image.width, y >= 0, y < image.height else { return }
            let index = (y * image.width + x) * 4
            guard image.pixels[index + 3] >= 230 else { return }
            values.append(luminance(Double(image.pixels[index]) / 255,
                                    Double(image.pixels[index + 1]) / 255,
                                    Double(image.pixels[index + 2]) / 255))
        }

        let step = max(8, min(frame.width, frame.height) / 16)
        for x in stride(from: frame.minX, through: frame.maxX, by: step) {
            sample(NSPoint(x: x, y: frame.maxY + 8))
            sample(NSPoint(x: x, y: frame.minY - 8))
        }
        for y in stride(from: frame.minY, through: frame.maxY, by: step) {
            sample(NSPoint(x: frame.minX - 8, y: y))
            sample(NSPoint(x: frame.maxX + 8, y: y))
        }
        return edge(for: values)
    }
}
