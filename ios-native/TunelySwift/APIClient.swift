import Foundation

enum APIError: LocalizedError {
    case invalidURL
    case http(status: Int, detail: String?)
    case unreachable(String)
    case badResponse

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "The backend URL is invalid."
        case .http(let status, let detail):
            if let detail, !detail.isEmpty { return detail }
            return "Tunely API error \(status)."
        case .unreachable(let message):
            return message
        case .badResponse:
            return "The backend sent something this app could not read."
        }
    }

    var isNotFound: Bool {
        if case .http(let status, _) = self { return status == 404 }
        return false
    }

    var isMethodNotAllowed: Bool {
        if case .http(let status, _) = self { return status == 405 }
        return false
    }
}

/// Stops URLSession from following a redirect so the caller can read the
/// `Location` header itself (used by `discordStartURL()`).
private final class RedirectBlocker: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// Client for the hosted Tunely backend (FastAPI + ytmusicapi).
///
/// No secrets live in the app: search / trending / albums / lyrics are
/// public backend endpoints, and playback is YouTube's official embed.
struct APIClient {
    static let shared = APIClient()

    /// Hosted backend. Change this one line to point at a local backend
    /// (e.g. `http://localhost:8000` in the Simulator).
    let baseURL = URL(string: "https://tunely-henna.vercel.app")!

    private let session: URLSession = {
        let config = URLSessionConfiguration.default
        // The hosted backend can cold-start; give it room before giving up.
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 60
        return URLSession(configuration: config)
    }()

    // MARK: - Endpoints

    /// `GET /api/search?q=…&filter=songs`
    func searchSongs(query: String, limit: Int = 30) async throws -> [Track] {
        let json = try await getJSON(path: "/api/search", queryItems: [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "filter", value: "songs"),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
        return Self.parseTracks(from: json).filter(\.isPlayable)
    }

    /// `GET /api/search?q=…&filter=artists` — onboarding artist picker.
    /// Artist items come back as `Track`s with `kind == .artist`
    /// (name in `title`, channel id in `id`); deduped by name so the
    /// same artist never appears twice in the picker.
    func searchArtists(query: String, limit: Int = 20) async throws -> [Track] {
        let json = try await getJSON(path: "/api/search", queryItems: [
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "filter", value: "artists"),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
        var seenNames = Set<String>()
        return Self.parseTracks(from: json).filter { track in
            track.kind == .artist
                && seenNames.insert(track.title.lowercased()).inserted
        }
    }

    /// Onboarding personalization, sent on every Home request as
    /// comma-joined `languages` / `artists` params (omitted entirely
    /// when the user picked nothing / skipped onboarding).
    private static func personalizationItems(
        languages: [String],
        artists: [String]
    ) -> [URLQueryItem] {
        var items: [URLQueryItem] = []
        if !languages.isEmpty {
            items.append(URLQueryItem(
                name: "languages", value: languages.joined(separator: ",")
            ))
        }
        if !artists.isEmpty {
            items.append(URLQueryItem(
                name: "artists", value: artists.joined(separator: ",")
            ))
        }
        return items
    }

    /// `GET /api/free-music/search?source=…&q=…` — CC/public-domain
    /// full audio (Openverse/Archive/ccMixter/Freesound/Musopen) plus
    /// optional licensed Napster/7digital previews. Disabled sources
    /// come back in `errors`/`error`, not as an HTTP failure.
    func freeMusicSearch(
        source: String = "all",
        query: String = "",
        limit: Int = 30
    ) async throws -> (tracks: [Track], errors: [String: String]) {
        let json = try await getJSON(path: "/api/free-music/search", queryItems: [
            URLQueryItem(name: "source", value: source),
            URLQueryItem(name: "q", value: query),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
        var errors: [String: String] = [:]
        if let dict = json as? [String: Any] {
            if let raw = dict["errors"] as? [String: Any] {
                for (key, value) in raw {
                    if let message = value as? String { errors[key] = message }
                }
            }
            if let message = dict["error"] as? String, !message.isEmpty {
                errors[source] = message
            }
        }
        return (Self.parseTracks(from: json), errors)
    }

    /// `GET /api/trending?country=IN` → `{ country, tracks: [...] }`
    func trending(
        country: String = "IN",
        limit: Int = 20,
        languages: [String] = [],
        artists: [String] = []
    ) async throws -> [Track] {
        let json = try await getJSON(path: "/api/trending", queryItems: [
            URLQueryItem(name: "country", value: country),
            URLQueryItem(name: "limit", value: String(limit)),
        ] + Self.personalizationItems(languages: languages, artists: artists))
        return Self.parseTracks(from: json).filter(\.isPlayable)
    }

    /// `GET /api/featured-albums` → `{ albums: [...] }`
    func featuredAlbums(
        limit: Int = 20,
        languages: [String] = [],
        artists: [String] = []
    ) async throws -> [Track] {
        let json = try await getJSON(path: "/api/featured-albums", queryItems: [
            URLQueryItem(name: "limit", value: String(limit)),
        ] + Self.personalizationItems(languages: languages, artists: artists))
        return Self.parseTracks(from: json)
    }

    /// `GET /api/movie-hits`
    ///
    /// Returns movie-hit albums/playlists grouped by language:
    /// `{ month, year, sections: [{ language, albums, playlists }],
    ///    albums: [...], playlists: [...] }`.
    /// Flatten the sections (interleaving albums and playlists so one
    /// language doesn't fill the whole carousel), but still accept any
    /// other list shape (`tracks`, `results`, a bare array, …). Until
    /// the endpoint is deployed everywhere, a 404 falls back to a
    /// movie-hits search so Home is never blank.
    func movieHits(
        limit: Int = 20,
        languages: [String] = [],
        artists: [String] = []
    ) async throws -> [Track] {
        do {
            let json = try await getJSON(path: "/api/movie-hits", queryItems: [
                URLQueryItem(name: "limit", value: String(min(limit, 12))),
            ] + Self.personalizationItems(languages: languages, artists: artists))
            let items = Self.parseMovieHits(from: json)
            if !items.isEmpty { return Array(items.prefix(limit)) }
        } catch let error as APIError where error.isNotFound {
            // Endpoint not deployed yet — fall through to search.
        }
        return try await searchSongs(query: "bollywood movie hits", limit: limit)
    }

    static func parseMovieHits(from json: Any) -> [Track] {
        guard let dict = json as? [String: Any],
              let sections = dict["sections"] as? [[String: Any]],
              !sections.isEmpty else {
            return parseTracks(from: json)
        }
        var seen = Set<String>()
        var items: [Track] = []
        for section in sections {
            let albums = parseTracks(from: section["albums"] ?? [])
            let playlists = parseTracks(from: section["playlists"] ?? [])
            // Interleave so albums and playlists both show up.
            for index in 0..<max(albums.count, playlists.count) {
                for candidate in [albums[safe: index], playlists[safe: index]] {
                    guard let candidate else { continue }
                    let key = "\(candidate.kind.rawValue):\(candidate.id)"
                    if seen.insert(key).inserted { items.append(candidate) }
                }
            }
        }
        return items.isEmpty ? parseTracks(from: json) : items
    }

    /// `GET /api/albums/{browseId}` → album object with `tracks`.
    func albumTracks(albumID: String) async throws -> [Track] {
        let json = try await getJSON(path: "/api/albums/\(Self.pathEscaped(albumID))")
        return Self.parseTracks(from: json).filter(\.isPlayable)
    }

    /// `GET /api/playlists/{playlistId}` → playlist object with `tracks`.
    func playlistTracks(playlistID: String, limit: Int = 100) async throws -> [Track] {
        let json = try await getJSON(
            path: "/api/playlists/\(Self.pathEscaped(playlistID))",
            queryItems: [URLQueryItem(name: "limit", value: String(limit))]
        )
        return Self.parseTracks(from: json).filter(\.isPlayable)
    }

    /// `GET /api/lyrics/{videoId}?title=…&artist=…`
    ///
    /// The backend tries YouTube Music lyrics first, then LRCLIB by
    /// title/artist — passing the metadata we already have makes that
    /// fallback reliable. Returns `nil` when there are no lyrics
    /// (`{ available: false, … }`, 404, or an empty payload) so the
    /// player can show a calm empty state instead of an error. Accepts
    /// `{ lyrics: "…", lines: [{ text, timeMs }] }`, `{ text: "…" }`,
    /// a nested `{ lyrics: { … } }`, or a plain-text body.
    func lyrics(for track: Track) async throws -> Lyrics? {
        var queryItems = [URLQueryItem(name: "title", value: track.title)]
        if let artist = track.artist {
            queryItems.append(URLQueryItem(name: "artist", value: artist))
        }
        if let album = track.albumTitle {
            queryItems.append(URLQueryItem(name: "album", value: album))
        }
        if let duration = track.durationSeconds, duration > 0 {
            queryItems.append(URLQueryItem(name: "durationSeconds", value: String(duration)))
        }
        let data: Data
        do {
            data = try await getData(
                path: "/api/lyrics/\(Self.pathEscaped(track.id))",
                queryItems: queryItems
            )
        } catch let error as APIError where error.isNotFound {
            return nil
        }
        if let json = try? JSONSerialization.jsonObject(with: data) {
            let parsed = Self.parseLyrics(from: json)
            return parsed.isEmpty ? nil : parsed
        }
        let text = String(decoding: data, as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : Lyrics(text: text)
    }

    /// `GET /api/musicbrainz/enrich?artist=…&album=…&track=…`
    ///
    /// Best-effort MusicBrainz metadata for the player ("About this
    /// track"): `{ source, artist: {…}|null, release: {…}|null,
    /// recording: {…}|null }`. Empty/nil params are omitted; a 404
    /// (endpoint not deployed yet) or an all-null payload returns an
    /// empty enrichment, which the player simply hides.
    func musicBrainzEnrich(
        artist: String?,
        album: String?,
        track: String?
    ) async throws -> MusicBrainzEnrichment {
        var queryItems: [URLQueryItem] = []
        for (name, value) in [("artist", artist), ("album", album), ("track", track)] {
            if let value = value?.trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty {
                queryItems.append(URLQueryItem(name: name, value: value))
            }
        }
        guard !queryItems.isEmpty else { return MusicBrainzEnrichment() }
        let json: Any
        do {
            json = try await getJSON(
                path: "/api/musicbrainz/enrich", queryItems: queryItems
            )
        } catch let error as APIError where error.isNotFound {
            return MusicBrainzEnrichment()
        }
        return Self.parseMusicBrainzEnrichment(from: json)
    }

    // MARK: - Discord linking & Rich Presence
    //
    // Mirrors the Expo app: linking is server-side OAuth (the app only
    // holds the backend session cookie, never Discord tokens), and the
    // app reports now-playing to `POST /api/discord/presence`. Actually
    // *showing* Rich Presence needs the desktop companion in
    // `discord-presence/` running next to the Discord desktop app — a
    // phone cannot set Discord presence by itself.

    /// `GET /api/discord/status` → `{ linked, configured, user }`
    /// (parsed defensively: user nested or flat, avatar URL or CDN hash).
    func discordStatus() async throws -> DiscordStatus {
        let json = try await getJSON(path: "/api/discord/status")
        return Self.parseDiscordStatus(from: json)
    }

    /// URL the Link button should open: `GET /api/discord/start` either
    /// redirects to Discord's authorize page or returns JSON `{ url }`.
    /// URLSession follows redirects, so ask it not to and read the
    /// `Location` header; if there is none, fall back to the JSON body,
    /// and finally to the start URL itself (browser follows it).
    func discordStartURL() async throws -> URL {
        let startURL = baseURL.appendingPathComponent("api/discord/start")
        var request = URLRequest(url: startURL)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let delegate = RedirectBlocker()
        let session = URLSession(
            configuration: session.configuration, delegate: delegate, delegateQueue: nil
        )
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            // Can't probe the endpoint — opening it directly still works
            // for a redirecting backend.
            return startURL
        }
        guard let http = response as? HTTPURLResponse else { return startURL }
        if (300..<400).contains(http.statusCode),
           let location = http.value(forHTTPHeaderField: "Location"),
           let url = URL(string: location, relativeTo: baseURL) {
            return url.absoluteURL
        }
        if (200..<300).contains(http.statusCode),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let nested = json["data"] as? [String: Any]
            for candidate in [
                json["url"], json["authorizeUrl"], json["authorizationUrl"],
                json["redirectUrl"], nested?["url"], nested?["authorizeUrl"],
            ] {
                if let string = candidate as? String,
                   let url = URL(string: string, relativeTo: baseURL) {
                    return url.absoluteURL
                }
            }
            return startURL
        }
        throw APIError.http(status: http.statusCode, detail: Self.detail(from: data))
    }

    /// `POST /api/discord/unlink` (older backends: `/api/discord/logout`).
    func discordUnlink() async throws {
        do {
            _ = try await requestData(path: "/api/discord/unlink", method: "POST")
        } catch let error as APIError where error.isNotFound || error.isMethodNotAllowed {
            _ = try await requestData(path: "/api/discord/logout", method: "POST")
        }
    }

    /// Fire-and-forget now-playing report for Rich Presence. Callers
    /// ignore failures — playback must never wait on Discord.
    func discordReportPresence(
        track: Track, isPlaying: Bool, positionSeconds: Double
    ) async {
        let payload: [String: Any] = [
            "trackId": track.id,
            "title": track.title,
            "artist": track.artistDisplay,
            "album": track.albumTitle ?? NSNull(),
            "thumbnailUrl": track.thumbnailURL?.absoluteString ?? NSNull(),
            "isPlaying": isPlaying,
            "positionMs": max(0, Int(positionSeconds * 1000)),
            "durationMs": max(0, (track.durationSeconds ?? 0) * 1000),
        ]
        _ = try? await requestData(
            path: "/api/discord/presence", method: "POST", jsonBody: payload
        )
    }

    static func parseDiscordStatus(from json: Any) -> DiscordStatus {
        guard let root = json as? [String: Any] else { return DiscordStatus() }
        let body = (root["data"] as? [String: Any]) ?? root
        let nested = ["user", "discord", "account", "profile"]
            .compactMap { body[$0] as? [String: Any] }
            .first { !$0.isEmpty } ?? [:]

        func pick(_ keys: [String]) -> String? {
            string(nested, keys) ?? string(body, keys)
        }
        func pickBool(_ keys: [String]) -> Bool? {
            for dict in [body, nested] {
                for key in keys {
                    if let value = dict[key] as? Bool { return value }
                }
            }
            return nil
        }

        let username = pick(["username", "userName", "name"])
        let id = pick(["id", "userId", "discordId"])
        let avatar = pick(["avatarUrl", "avatar_url", "avatar", "image"])
        let avatarURL: URL? = avatar.flatMap { value in
            if value.hasPrefix("http") { return URL(string: value) }
            // Bare CDN hash + user id → avatar URL.
            guard let id else { return nil }
            return URL(string: "https://cdn.discordapp.com/avatars/\(id)/\(value).png?size=128")
        }
        let linked = pickBool(["linked", "connected", "isLinked"])
            ?? (username != nil || id != nil)
        let configured = pickBool(
            ["configured", "authConfigured", "discordConfigured"]
        ) ?? (linked ? true : nil)

        return DiscordStatus(
            linked: linked,
            configured: configured,
            username: username,
            displayName: pick(["displayName", "globalName", "global_name"]) ?? username,
            avatarURL: avatarURL
        )
    }


    // MARK: - TIDAL (metadata only, deep links out to TIDAL)
    //
    // Server-side device OAuth (`/api/tidal/*`); the app never sees
    // TIDAL tokens and never receives stream/audio URLs. Tapping an
    // item opens its tidal.com deep link ("Open in TIDAL").

    func tidalStatus() async throws -> TidalStatus {
        Self.parseTidalStatus(from: try await getJSON(path: "/api/tidal/status"))
    }

    func tidalLoginStart() async throws -> TidalLoginStart {
        let data = try await requestData(path: "/api/tidal/login/start", method: "POST")
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        return TidalLoginStart(
            verificationURL: Self.string(json, ["verificationUrl", "verificationUri"])
                .flatMap { URL(string: $0) },
            userCode: Self.string(json, ["userCode"]),
            expiresIn: (json["expiresIn"] as? NSNumber)?.intValue ?? 300,
            interval: (json["interval"] as? NSNumber)?.intValue ?? 5
        )
    }

    func tidalLoginCheck() async throws -> TidalStatus {
        let data = try await requestData(path: "/api/tidal/login/check", method: "POST")
        let json = (try? JSONSerialization.jsonObject(with: data)) ?? [:]
        return Self.parseTidalStatus(from: json)
    }

    func tidalLogout() async throws {
        _ = try await requestData(path: "/api/tidal/logout", method: "POST")
    }

    func tidalPlaylists() async throws -> [TidalItem] {
        let json = try await getJSON(path: "/api/tidal/playlists")
        return Self.parseTidalItems(from: json, key: "playlists")
    }

    func tidalSearch(query: String) async throws -> [TidalItem] {
        let json = try await getJSON(
            path: "/api/tidal/search",
            queryItems: [URLQueryItem(name: "q", value: query),
                         URLQueryItem(name: "type", value: "all")]
        )
        return Self.parseTidalItems(from: json, key: "results")
    }

    static func parseTidalStatus(from json: Any) -> TidalStatus {
        guard let body = json as? [String: Any] else { return TidalStatus() }
        let user = body["user"] as? [String: Any] ?? [:]
        return TidalStatus(
            linked: body["linked"] as? Bool ?? false,
            configured: (body["configured"] as? Bool)
                ?? (body["available"] as? Bool),
            pending: body["pending"] as? Bool ?? false,
            username: string(user, ["username", "id"])
        )
    }

    static func parseTidalItems(from json: Any, key: String) -> [TidalItem] {
        guard let body = json as? [String: Any] else { return [] }
        let list = (body[key] as? [[String: Any]])
            ?? (body["results"] as? [[String: Any]]) ?? []
        return list.compactMap { item in
            guard let id = string(item, ["id"]),
                  let title = string(item, ["title", "name"]) else { return nil }
            return TidalItem(
                id: id,
                type: string(item, ["type"]) ?? "track",
                title: title,
                artist: string(item, ["artist"]),
                coverURL: string(item, ["cover", "thumbnailUrl"])
                    .flatMap { URL(string: $0) },
                tidalURL: string(item, ["tidalUrl"]).flatMap { URL(string: $0) }
            )
        }
    }

    // MARK: - Transport

    private func getJSON(path: String, queryItems: [URLQueryItem] = []) async throws -> Any {
        let data = try await getData(path: path, queryItems: queryItems)
        do {
            return try JSONSerialization.jsonObject(with: data)
        } catch {
            throw APIError.badResponse
        }
    }

    private func getData(path: String, queryItems: [URLQueryItem] = []) async throws -> Data {
        try await requestData(path: path, method: "GET", queryItems: queryItems)
    }

    private func requestData(
        path: String,
        method: String,
        queryItems: [URLQueryItem] = [],
        jsonBody: [String: Any]? = nil
    ) async throws -> Data {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        components?.path = path
        components?.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = components?.url else { throw APIError.invalidURL }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let jsonBody {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: jsonBody)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError.unreachable(
                "Can't reach the Tunely backend. Check your connection and try again."
            )
        }

        guard let http = response as? HTTPURLResponse else { throw APIError.badResponse }
        guard (200..<300).contains(http.statusCode) else {
            throw APIError.http(status: http.statusCode, detail: Self.detail(from: data))
        }
        return data
    }

    /// FastAPI errors look like `{ "detail": "…" }` (or a list of objects).
    private static func detail(from data: Data) -> String? {
        guard let json = try? JSONSerialization.jsonObject(with: data),
              let dict = json as? [String: Any] else { return nil }
        if let detail = dict["detail"] as? String { return detail }
        if let detail = dict["message"] as? String { return detail }
        return nil
    }

    private static func pathEscaped(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
    }

    // MARK: - Defensive parsing
    //
    // The backend's normalized shape is documented in
    // `backend/app/normalize.py`, but older/newer deployments vary:
    // bare arrays vs `{ tracks: [...] }`, `videoId` vs `id`,
    // `thumbnailUrl` vs `thumbnails: [{ url }]`, `duration` as "m:ss",
    // `year` as string or number, and so on. Parse with
    // JSONSerialization and accept all of it rather than failing a whole
    // screen because one field changed type.

    /// Extract every track-like item from any known container shape.
    static func parseTracks(from json: Any) -> [Track] {
        var items: [[String: Any]] = []
        collectItems(from: json, into: &items)

        var seen = Set<String>()
        var tracks: [Track] = []
        for item in items {
            guard let track = parseTrack(from: item) else { continue }
            let key = "\(track.kind.rawValue):\(track.id)"
            guard seen.insert(key).inserted else { continue }
            tracks.append(track)
        }
        return tracks
    }

    private static let containerKeys = [
        "tracks", "results", "items", "albums", "songs",
        "playlists", "movies", "data", "hits",
    ]

    private static func collectItems(from json: Any, into items: inout [[String: Any]]) {
        if let array = json as? [Any] {
            for element in array { collectItems(from: element, into: &items) }
            return
        }
        guard let dict = json as? [String: Any] else { return }

        // A container object: { tracks: [...] }, { albums: [...] }, …
        var foundContainer = false
        for key in containerKeys {
            if let nested = dict[key] {
                foundContainer = true
                collectItems(from: nested, into: &items)
            }
        }
        // Nested single objects: { album: { tracks: [...] } }, etc.
        for key in ["album", "playlist"] {
            if let nested = dict[key] as? [String: Any], nested["tracks"] != nil {
                foundContainer = true
                collectItems(from: nested, into: &items)
            }
        }
        if foundContainer { return }

        // Otherwise treat the dictionary itself as one item.
        items.append(dict)
    }

    static func parseTrack(from dict: [String: Any]) -> Track? {
        let id = string(dict, ["id", "videoId", "browseId", "playlistId", "channelId"])
        let title = string(dict, ["title", "name"])
        guard let id, !id.isEmpty, let title, !title.isEmpty else { return nil }

        return Track(
            id: id,
            title: title,
            artist: artistName(from: dict),
            albumTitle: albumTitle(from: dict),
            thumbnailURL: thumbnailURL(from: dict),
            durationSeconds: durationSeconds(from: dict),
            year: yearString(from: dict),
            kind: kind(from: dict),
            audioURL: string(dict, ["audioUrl", "audio_url"])
                .flatMap(URL.init(string:)),
            license: string(dict, ["license"]),
            attribution: string(dict, ["attribution"]),
            // Only Free Music rows carry a licence; don't mislabel
            // YouTube rows that happen to have a "source" field.
            freeSource: dict["license"] != nil
                ? string(dict, ["source"]) : nil,
            previewOnly: boolValue(dict["previewOnly"]) ?? false
        )
    }

    private static func kind(from dict: [String: Any]) -> Track.Kind {
        let raw = (string(dict, ["type", "resultType"]) ?? "").lowercased()
        switch raw {
        case "song", "video": return .song
        case "album": return .album
        case "playlist", "community_playlist", "featured_playlist": return .playlist
        case "artist": return .artist
        default:
            if dict["videoId"] != nil { return .song }
            if dict["playlistId"] != nil { return .playlist }
            if let browseID = dict["browseId"] as? String {
                return browseID.hasPrefix("MPRE") ? .album : .artist
            }
            return .song
        }
    }

    private static func artistName(from dict: [String: Any]) -> String? {
        if let artist = dict["artist"] as? String, !artist.isEmpty { return artist }
        if let artist = dict["artist"] as? [String: Any],
           let name = artist["name"] as? String { return name }
        if let artists = dict["artists"] as? [[String: Any]] {
            let names = artists.compactMap { $0["name"] as? String }.filter { !$0.isEmpty }
            if !names.isEmpty { return names.joined(separator: ", ") }
        }
        if let author = dict["author"] as? String, !author.isEmpty { return author }
        if let author = dict["author"] as? [String: Any],
           let name = author["name"] as? String { return name }
        return nil
    }

    private static func albumTitle(from dict: [String: Any]) -> String? {
        if let album = dict["album"] as? String, !album.isEmpty { return album }
        if let album = dict["album"] as? [String: Any] {
            return (album["title"] as? String) ?? (album["name"] as? String)
        }
        return nil
    }

    private static func thumbnailURL(from dict: [String: Any]) -> URL? {
        if let url = string(dict, ["thumbnailUrl", "thumbnailURL", "imageUrl", "artworkUrl"]),
           let parsed = URL(string: url) { return parsed }
        if let thumb = dict["thumbnail"] as? String, let parsed = URL(string: thumb) {
            return parsed
        }
        // thumbnails: [{ url, width, height }] — last is usually largest.
        let lists = [dict["thumbnails"], (dict["thumbnail"] as? [String: Any])?["thumbnails"]]
        for list in lists {
            if let thumbs = list as? [[String: Any]],
               let url = thumbs.last?["url"] as? String,
               let parsed = URL(string: url) { return parsed }
        }
        return nil
    }

    private static func durationSeconds(from dict: [String: Any]) -> Int? {
        if let seconds = number(dict["durationSeconds"]) { return Int(seconds) }
        if let ms = number(dict["durationMs"]) { return Int(ms / 1000) }
        if let duration = number(dict["duration"]) { return Int(duration) }
        if let duration = dict["duration"] as? String, duration.contains(":") {
            let parts = duration.split(separator: ":").compactMap { Int($0) }
            guard !parts.isEmpty else { return nil }
            return parts.reduce(0) { $0 * 60 + $1 }
        }
        return nil
    }

    private static func yearString(from dict: [String: Any]) -> String? {
        if let year = dict["year"] as? String, !year.isEmpty { return year }
        if let year = number(dict["year"]) { return String(Int(year)) }
        return nil
    }

    static func parseLyrics(from json: Any) -> Lyrics {
        if let text = json as? String {
            return Lyrics(text: text)
        }
        guard let dict = json as? [String: Any] else { return Lyrics() }

        // { lyrics: { text / lines } }
        if let nested = dict["lyrics"] as? [String: Any] {
            return parseLyrics(from: nested)
        }

        var lines: [LyricLine] = []
        if let rawLines = dict["lines"] as? [Any] {
            for raw in rawLines {
                if let text = raw as? String, !text.isEmpty {
                    lines.append(LyricLine(text: text))
                } else if let line = raw as? [String: Any],
                          let text = string(line, ["text", "lyric", "words"]),
                          !text.isEmpty {
                    let start = number(line["startSeconds"])
                        ?? number(line["start"])
                        ?? number(line["time"])
                        ?? number(line["timeMs"]).map { $0 / 1000 }
                        ?? number(line["startTimeMs"]).map { $0 / 1000 }
                    lines.append(LyricLine(text: text, startSeconds: start))
                }
            }
        }

        let text = string(dict, ["lyrics", "text", "plainLyrics", "syncedLyrics"])
        return Lyrics(text: text, lines: lines)
    }

    /// Parse `{ source, artist, release, recording }` from
    /// `/api/musicbrainz/enrich`. Every field is optional; genres,
    /// tags, and secondary types may be plain strings or `{ name }`
    /// objects, and credits may be strings or
    /// `{ name, role/type/relationship }` objects (normalized to
    /// "Name — role" display lines).
    static func parseMusicBrainzEnrichment(from json: Any) -> MusicBrainzEnrichment {
        guard let root = json as? [String: Any] else { return MusicBrainzEnrichment() }
        let body = (root["data"] as? [String: Any]) ?? root

        var enrichment = MusicBrainzEnrichment(
            source: string(body, ["source"])
        )

        if let artist = body["artist"] as? [String: Any] {
            enrichment.artist = MusicBrainzEnrichment.Artist(
                mbid: string(artist, ["mbid", "id"]),
                name: string(artist, ["name"]),
                type: string(artist, ["type"]),
                country: string(artist, ["country"]),
                area: string(artist, ["area"]),
                disambiguation: string(artist, ["disambiguation"]),
                genres: stringArray(artist["genres"]),
                tags: stringArray(artist["tags"]),
                verified: boolValue(artist["verified"]),
                score: number(artist["score"])
            )
        }

        if let release = body["release"] as? [String: Any] {
            enrichment.release = MusicBrainzEnrichment.Release(
                mbid: string(release, ["mbid", "id"]),
                title: string(release, ["title", "name"]),
                date: string(release, ["date", "releaseDate"]),
                country: string(release, ["country"]),
                status: string(release, ["status"]),
                primaryType: string(release, ["primaryType", "primary_type"]),
                secondaryTypes: stringArray(
                    release["secondaryTypes"] ?? release["secondary_types"]
                ),
                genres: stringArray(release["genres"]),
                tags: stringArray(release["tags"]),
                artistCredit: string(release, ["artistCredit", "artist_credit"]),
                disambiguation: string(release, ["disambiguation"])
            )
        }

        if let recording = body["recording"] as? [String: Any] {
            enrichment.recording = MusicBrainzEnrichment.Recording(
                mbid: string(recording, ["mbid", "id"]),
                title: string(recording, ["title", "name"]),
                firstReleaseDate: string(
                    recording, ["firstReleaseDate", "first_release_date"]
                ),
                lengthMs: number(recording["lengthMs"] ?? recording["length_ms"])
                    .map { Int($0) },
                genres: stringArray(recording["genres"]),
                tags: stringArray(recording["tags"]),
                artistCredit: string(recording, ["artistCredit", "artist_credit"]),
                credits: creditsArray(recording["credits"])
            )
        }

        return enrichment
    }

    /// `["pop", …]` or `[{ name: "pop", count: … }, …]` → `["pop", …]`.
    private static func stringArray(_ value: Any?) -> [String] {
        guard let array = value as? [Any] else { return [] }
        return array.compactMap { element in
            if let text = element as? String,
               !text.trimmingCharacters(in: .whitespaces).isEmpty {
                return text
            }
            if let dict = element as? [String: Any] {
                return string(dict, ["name", "title"])
            }
            return nil
        }
    }

    /// Credits as strings, or objects with a name plus a role-ish
    /// field, normalized to "Name — role" (or just "Name").
    private static func creditsArray(_ value: Any?) -> [String] {
        guard let array = value as? [Any] else { return [] }
        var seen = Set<String>()
        var credits: [String] = []
        for element in array {
            let line: String?
            if let text = element as? String,
               !text.trimmingCharacters(in: .whitespaces).isEmpty {
                line = text
            } else if let dict = element as? [String: Any],
                      let name = string(dict, ["name", "artist", "credit"]) {
                if let role = string(
                    dict, ["role", "type", "relationship", "relation"]
                ) {
                    line = "\(name) — \(role)"
                } else {
                    line = name
                }
            } else {
                line = nil
            }
            if let line, seen.insert(line.lowercased()).inserted {
                credits.append(line)
            }
        }
        return credits
    }

    private static func boolValue(_ value: Any?) -> Bool? {
        if let bool = value as? Bool { return bool }
        if let number = value as? NSNumber { return number.boolValue }
        if let text = value as? String {
            switch text.lowercased() {
            case "true", "yes", "1": return true
            case "false", "no", "0": return false
            default: return nil
            }
        }
        return nil
    }

    // MARK: Small helpers

    private static func string(_ dict: [String: Any], _ keys: [String]) -> String? {
        for key in keys {
            if let value = dict[key] as? String,
               !value.trimmingCharacters(in: .whitespaces).isEmpty {
                return value
            }
        }
        return nil
    }

    private static func number(_ value: Any?) -> Double? {
        if let number = value as? NSNumber { return number.doubleValue }
        if let string = value as? String { return Double(string) }
        return nil
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}
