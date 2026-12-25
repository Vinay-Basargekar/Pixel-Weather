import AppKit

// Draw the icon at its design resolution, then scale it with hard pixel edges.
let units = 32
let source = NSImage(size: NSSize(width: units, height: units), flipped: true) { _ in
    func fill(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ color: UInt32) {
        NSColor(srgbRed: Double((color >> 16) & 255) / 255,
                green: Double((color >> 8) & 255) / 255,
                blue: Double(color & 255) / 255, alpha: 1).setFill()
        NSRect(x: x, y: y, width: w, height: h).fill()
    }
    NSBezierPath(roundedRect: NSRect(x: 1, y: 1, width: 30, height: 30), xRadius: 7, yRadius: 7).addClip()
    fill(0, 0, 32, 32, 0x243e63)
    fill(0, 15, 32, 17, 0x356678)
    let sun = [(12, 8, 7, 1), (11, 9, 9, 2), (10, 11, 11, 5), (11, 16, 9, 2), (12, 18, 7, 1)]
    for (x, y, w, h) in sun { fill(x, y, w, h, 0xffd991) }
    fill(0, 19, 32, 13, 0x366879)
    fill(0, 22, 32, 10, 0x284d64)
    fill(12, 21, 7, 1, 0xedd392)
    fill(14, 23, 7, 1, 0xe3bc82)
    fill(10, 24, 6, 1, 0x8d9f9d)
    fill(17, 26, 8, 1, 0x789ea5)
    fill(6, 27, 6, 1, 0x416e80)
    fill(20, 12, 6, 1, 0xa9bec6)
    fill(23, 11, 4, 1, 0xa9bec6)
    return true
}

let pixels = 1024
let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
                             samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                             bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
NSGraphicsContext.current?.imageInterpolation = .none
source.draw(in: NSRect(x: 0, y: 0, width: pixels, height: pixels))
NSGraphicsContext.restoreGraphicsState()
let png = image.representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
