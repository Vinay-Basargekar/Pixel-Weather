import Foundation

struct Place: Codable {
    let name: String
    let region: String?
    let country: String?
    let latitude: Double
    let longitude: Double
    let postalCode: String?

    var isValid: Bool {
        !name.isEmpty && name.count <= 160 && (-90...90).contains(latitude)
            && (-180...180).contains(longitude)
    }
}

private struct GeoResult: Decodable {
    let name: String
    let admin1: String?
    let country: String?
    let latitude: Double
    let longitude: Double
    let featureCode: String?

    enum CodingKeys: String, CodingKey {
        case name, admin1, country, latitude, longitude
        case featureCode = "feature_code"
    }

    func place(postalCode: String? = nil) -> Place {
        Place(name: name, region: admin1 == name ? nil : admin1, country: country,
              latitude: latitude, longitude: longitude, postalCode: postalCode)
    }
}

private struct GeocodingResponse: Decodable {
    let results: [GeoResult]?
}

private struct PostalResponse: Decodable {
    let postOffice: [PostOffice]?

    enum CodingKeys: String, CodingKey { case postOffice = "PostOffice" }
}

private struct PostOffice: Decodable {
    let name: String?
    let district: String?
    let state: String?
    let block: String?
    let deliveryStatus: String?

    enum CodingKeys: String, CodingKey {
        case name = "Name", district = "District", state = "State", block = "Block"
        case deliveryStatus = "DeliveryStatus"
    }
}

enum WeatherService {
    private static let currentNames = [
        "bangalore": "Bengaluru", "bombay": "Mumbai", "calcutta": "Kolkata",
        "madras": "Chennai", "allahabad": "Prayagraj", "gurgaon": "Gurugram",
    ]

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 12
        return URLSession(configuration: config)
    }()

    private static func request(host: String, path: String, query: [String: String] = [:]) async throws -> Data {
        var url = URLComponents()
        url.scheme = "https"
        url.host = host
        url.path = path
        if !query.isEmpty {
            url.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        guard let endpoint = url.url else { throw URLError(.badURL) }
        let (data, response) = try await session.data(from: endpoint)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return data
    }

    static func forecast(latitude: Double, longitude: Double) async throws -> Any {
        let data = try await request(host: "api.open-meteo.com", path: "/v1/forecast", query: [
            "latitude": String(latitude), "longitude": String(longitude),
            "timezone": "auto", "forecast_days": "2",
            "hourly": "temperature_2m,weather_code", "current": "temperature_2m,weather_code",
            "daily": "sunrise,sunset",
        ])
        return try JSONSerialization.jsonObject(with: data)
    }

    static func places(query: String) async throws -> [Place] {
        if query.range(of: #"^[1-9][0-9]{5}(?:\s*,\s*India)?$"#, options: .regularExpression) != nil {
            let pin = String(query.prefix(6))
            let matches = try await locate(pin, country: "IN")
            if !matches.isEmpty { return matches.map { $0.place(postalCode: pin) } }
            if let place = try await indianPostalPlace(pin) { return [place] }
        }
        return try await locate(query).map { $0.place() }
    }

    private static func locate(_ name: String, country: String? = nil) async throws -> [GeoResult] {
        var query = ["name": name, "count": "7", "language": "en"]
        query["countryCode"] = country
        let data = try await request(host: "geocoding-api.open-meteo.com", path: "/v1/search", query: query)
        return try JSONDecoder().decode(GeocodingResponse.self, from: data).results ?? []
    }

    private static func indianPostalPlace(_ pin: String) async throws -> Place? {
        let data = try await request(host: "api.postalpincode.in", path: "/pincode/" + pin)
        let offices = try JSONDecoder().decode([PostalResponse].self, from: data).first?.postOffice ?? []
        let districts = Dictionary(grouping: offices) { $0.district }
        guard let officesInDistrict = districts.max(by: { $0.value.count < $1.value.count })?.value,
              let office = officesInDistrict.first, let state = office.state?.lowercased() else { return nil }

        // Prefer a delivery post office's locality before the district center.
        var searched = Set<String>()
        let localities = officesInDistrict.filter { $0.deliveryStatus == "Delivery" }.compactMap(\.name)
        for candidate in localities + [office.block, office.district].compactMap({ $0 }) {
            let clean = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: #"\s+(cantt|cantonment|urban|city|s\.?o\.?|b\.?o\.?|h\.?o\.?)$"#,
                                      with: "", options: [.regularExpression, .caseInsensitive])
            let name = currentNames[clean.lowercased()] ?? clean
            guard !name.isEmpty, name != "NA", searched.insert(name).inserted else { continue }
            let towns = try await locate(name, country: "IN")
            if let town = towns.first(where: {
                $0.featureCode?.hasPrefix("PPL") == true
                    && $0.name.caseInsensitiveCompare(name) == .orderedSame
                    && $0.admin1?.lowercased().contains(state) == true
            }) {
                return town.place(postalCode: pin)
            }
        }
        return nil
    }
}
