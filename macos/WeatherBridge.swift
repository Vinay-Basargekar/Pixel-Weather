import Foundation
import WebKit

@MainActor
final class WeatherBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let page: URL
    private let defaults: UserDefaults
    private let placeKey = "weatherPlace"
    var settingsChanged: ((Bool) -> Void)?
    var themeChanged: ((WeatherTheme, String?) -> Void)?
    var themePreview: ((String?) -> Void)?

    init(page: URL, defaults: UserDefaults = .standard) {
        self.page = page
        self.defaults = defaults
    }

    func configure(_ configuration: WKWebViewConfiguration) {
        let content = configuration.userContentController
        content.addScriptMessageHandler(self, contentWorld: .page, name: "weather")
        if let data = defaults.data(forKey: placeKey), let json = String(data: data, encoding: .utf8) {
            content.addUserScript(WKUserScript(
                source: "window.pixelWeatherSavedPlace = " + json + ";",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            ))
        }
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.request.url?.standardizedFileURL == page.standardizedFileURL,
              let request = message.body as? [String: Any],
              let action = request["action"] as? String else {
            replyHandler(nil, "Invalid widget request.")
            return
        }

        switch action {
        case "previewColor":
            let hex = request["hex"] as? String
            guard hex == nil || WallpaperTheme.validHex(hex!) else {
                replyHandler(nil, "Choose a valid color.")
                return
            }
            themePreview?(hex)
            replyHandler(true, nil)
        case "settings":
            guard let open = request["open"] as? Bool else {
                replyHandler(nil, "Invalid settings state.")
                return
            }
            settingsChanged?(open)
            replyHandler(true, nil)
        case "theme":
            guard let value = request["mode"] as? String, let theme = WeatherTheme(rawValue: value) else {
                replyHandler(nil, "Choose a valid palette.")
                return
            }
            let hex = request["hex"] as? String
            if let hex, !WallpaperTheme.validHex(hex) {
                replyHandler(nil, "Choose a valid color.")
                return
            }
            themeChanged?(theme, hex)
            replyHandler(true, nil)
        case "places":
            guard let input = request["query"] as? String else {
                replyHandler(nil, "Enter a city or postal code.")
                return
            }
            let query = input.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (2...100).contains(query.count) else {
                replyHandler(nil, "Enter a city or postal code.")
                return
            }
            Task {
                do {
                    let places = try await WeatherService.places(query: query)
                    let data = try JSONEncoder().encode(places)
                    replyHandler(try JSONSerialization.jsonObject(with: data), nil)
                } catch {
                    replyHandler(nil, "Location search is unavailable. Check your connection and try again.")
                }
            }
        case "forecast":
            guard let lat = request["latitude"] as? Double, (-90...90).contains(lat),
                  let lon = request["longitude"] as? Double, (-180...180).contains(lon) else {
                replyHandler(nil, "Choose a valid location.")
                return
            }
            Task {
                do {
                    replyHandler(try await WeatherService.forecast(latitude: lat, longitude: lon), nil)
                } catch {
                    replyHandler(nil, "Could not load weather. Check your connection and try again.")
                }
            }
        case "savePlace":
            do {
                let data = try JSONSerialization.data(withJSONObject: request["place"] as? [String: Any] ?? [:])
                let place = try JSONDecoder().decode(Place.self, from: data)
                guard place.isValid else {
                    replyHandler(nil, "Choose a valid location.")
                    return
                }
                defaults.set(data, forKey: placeKey)
                replyHandler(true, nil)
            } catch {
                replyHandler(nil, "Could not save this location.")
            }
        default:
            replyHandler(nil, "Unknown widget request.")
        }
    }
}
