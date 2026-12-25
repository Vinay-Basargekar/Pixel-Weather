import AppKit
import CoreGraphics

enum PlacementGrip {
    case move, lowerLeft, lowerRight

    @MainActor var cursor: NSCursor { .openHand }
    var label: String { self == .move ? "Drag to move" : "Drag to resize" }
}

@MainActor
final class DesktopPanel: NSPanel {
    static let desktopLevel = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
    private static let frameKey = "desktopWidgetFrame"
    static let aspect = CGFloat(276) / 284
    static let minWidth: CGFloat = 240
    static let maxWidth: CGFloat = 640

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init() {
        let width: CGFloat = 320
        let size = Self.cardSize(width)
        super.init(contentRect: NSRect(origin: .zero, size: size),
                   styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "Pixel Weather"
        appearance = NSAppearance(named: .darkAqua)
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        acceptsMouseMovedEvents = true
        animationBehavior = .none
        collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        level = Self.desktopLevel

        if let stored = UserDefaults.standard.string(forKey: Self.frameKey), !NSRectFromString(stored).isEmpty {
            setFrame(NSRectFromString(stored), display: false)
        } else if !setFrameUsingName("WeatherWindow", force: true) {
            if let visible = NSScreen.main?.visibleFrame {
                setFrame(NSRect(x: visible.maxX - size.width - 28, y: visible.maxY - size.height - 28,
                                width: size.width, height: size.height), display: false)
            } else {
                center()
            }
        }
        keepOnScreen()
    }

    static func cardSize(_ width: CGFloat) -> NSSize {
        NSSize(width: width, height: width / aspect)
    }

    func storePlacement() {
        UserDefaults.standard.set(NSStringFromRect(frame), forKey: Self.frameKey)
    }

    func keepOnScreen() {
        let midpoint = NSPoint(x: frame.midX, y: frame.midY)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(midpoint) }) ?? screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame.insetBy(dx: 8, dy: 8)
        let width = min(max(frame.width, Self.minWidth), Self.maxWidth, visible.width, visible.height * Self.aspect)
        let size = Self.cardSize(width)
        let origin = NSPoint(x: max(visible.minX, min(frame.minX, visible.maxX - size.width)),
                             y: max(visible.minY, min(frame.maxY - size.height, visible.maxY - size.height)))
        setFrame(NSRect(origin: origin, size: size), display: true)
    }

    func resizedFrame(from original: NSRect, by delta: NSSize, grip: PlacementGrip = .lowerRight) -> NSRect {
        let horizontal = grip == .lowerLeft ? -delta.width : delta.width
        let change = abs(delta.width) >= abs(delta.height * Self.aspect)
            ? horizontal : -delta.height * Self.aspect
        let midpoint = NSPoint(x: original.midX, y: original.midY)
        let available = NSScreen.screens.first { $0.frame.contains(midpoint) }?.visibleFrame
        let fittingWidth = available.map { min($0.width, $0.height * Self.aspect) }
            ?? Self.maxWidth
        let width = min(max(original.width + change, Self.minWidth), max(Self.minWidth, min(Self.maxWidth, fittingWidth)))
        let size = Self.cardSize(width)
        let x = grip == .lowerLeft ? original.maxX - size.width : original.minX
        let y = original.maxY - size.height
        let origin = available.map {
            NSPoint(x: max($0.minX, min(x, $0.maxX - size.width)), y: max($0.minY, min(y, $0.maxY - size.height)))
        } ?? NSPoint(x: x, y: y)
        return NSRect(origin: origin, size: size)
    }
}

@MainActor
private struct PlacementDrag {
    let grip: PlacementGrip
    private let original: NSRect
    private let start: NSPoint
    private(set) var moved = false

    init(_ grip: PlacementGrip, panel: DesktopPanel, event: NSEvent) {
        self.grip = grip
        original = panel.frame
        start = panel.convertPoint(toScreen: event.locationInWindow)
    }

    mutating func update(panel: DesktopPanel, event: NSEvent) {
        let point = panel.convertPoint(toScreen: event.locationInWindow)
        let delta = NSSize(width: point.x - start.x, height: point.y - start.y)
        guard moved || abs(delta.width) + abs(delta.height) >= 3 else { return }
        moved = true
        if grip == .move {
            panel.setFrameOrigin(NSPoint(x: original.minX + delta.width, y: original.minY + delta.height))
        } else {
            panel.setFrame(panel.resizedFrame(from: original, by: delta, grip: grip), display: true)
        }
    }

    func finish(panel: DesktopPanel) {
        guard moved else { return }
        panel.keepOnScreen()
        panel.storePlacement()
    }
}

@MainActor
final class PlacementHandle: NSView {
    private unowned let panel: DesktopPanel
    private let grip: PlacementGrip
    private var drag: PlacementDrag?
    private var hovering = false
    private var tracking: NSTrackingArea?
    var dragChanged: (() -> Void)?
    var isDragging: Bool { drag != nil }

    init(grip: PlacementGrip, panel: DesktopPanel) {
        self.grip = grip
        self.panel = panel
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(grip.label + " Pixel Weather")
        setAccessibilityHelp("Drag this grip to move or resize the widget.")
    }

    required init?(coder: NSCoder) { nil }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func accessibilityPerformPress() -> Bool { false }

    func clearHover() {
        hovering = false
        needsDisplay = true
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        hovering = true
        needsDisplay = true
    }

    override func mouseExited(with event: NSEvent) {
        hovering = false
        needsDisplay = true
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: grip.cursor)
    }

    override func mouseDown(with event: NSEvent) {
        drag = PlacementDrag(grip, panel: panel, event: event)
        dragChanged?()
        NSCursor.closedHand.set()
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        drag?.update(panel: panel, event: event)
    }

    override func mouseUp(with event: NSEvent) {
        guard let session = drag else { return }
        drag = nil
        session.finish(panel: panel)
        dragChanged?()
        grip.cursor.set()
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        let emphasized = hovering || drag != nil
        let backing = grip == .move
            ? NSRect(x: bounds.midX - 15, y: bounds.midY - 5, width: 30, height: 10)
            : bounds.insetBy(dx: 4, dy: 4)
        NSColor(srgbRed: 0.035, green: 0.065, blue: 0.105, alpha: emphasized ? 0.93 : 0.68).setFill()
        NSBezierPath(roundedRect: backing, xRadius: 4, yRadius: 4).fill()

        let ink = NSColor(srgbRed: 0.97, green: 0.89, blue: 0.74, alpha: emphasized ? 1 : 0.72)
        if grip == .move {
            ink.setFill()
            NSRect(x: bounds.midX - 7, y: bounds.midY - 1, width: 14, height: 2).fill()
        } else {
            ink.setStroke()
            drawCornerGrip(in: backing.insetBy(dx: 4, dy: 4), side: grip)
        }
    }
}

@MainActor
private func drawCornerGrip(in rect: NSRect, side: PlacementGrip) {
    let path = NSBezierPath()
    path.lineWidth = 1.5
    let left = side == .lowerLeft
    for distance in [CGFloat(4), 8] {
        let x = left ? rect.minX : rect.maxX
        path.move(to: NSPoint(x: x, y: rect.minY + distance))
        path.line(to: NSPoint(x: x + (left ? distance : -distance), y: rect.minY))
    }
    path.stroke()
}

@MainActor
final class WeatherContent: NSView {
    private var tracking: NSTrackingArea?
    var hoverChanged: (() -> Void)?
    private(set) var isHovered = false

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = true
        layer?.backgroundColor = NSColor(srgbRed: 0.063, green: 0.098, blue: 0.157, alpha: 1).cgColor
    }

    required init?(coder: NSCoder) { nil }

    override func layout() {
        super.layout()
        layer?.cornerRadius = bounds.width * 0.058
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero,
                                  options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited, .mouseMoved],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) { setHovered(true) }
    override func mouseMoved(with event: NSEvent) { setHovered(true) }
    override func mouseExited(with event: NSEvent) { setHovered(false) }

    func clearHover() { setHovered(false) }

    private func setHovered(_ hovered: Bool) {
        guard isHovered != hovered else { return }
        isHovered = hovered
        hoverChanged?()
    }
}
