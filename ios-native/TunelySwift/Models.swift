import Foundation

/// One playable / browsable item from the Tunely backend.
///
/// The backend normalizes YouTube Music payloads into a consistent shape
/// (see `backend/app/normalize.py`), but fields are frequently `null`
/// (missing artist, artwork, duration…), so everything except `id` and
/// `title` is optional here and `APIClient` parses defensively.
struct Track: Identifiable, Hashable {
    enum Kind: String, Hashable {
        case song
        case album
        case playlist
        case artist
        case unknown
    }

    let id: String
    let title: String
    var artist: String?
    var albumTitle: String?
    var thumbnailURL: URL?
    var durationSeconds: Int?
    var year: String?
    var kind: Kind = .song
    /// Free Music (CC/public-domain) direct full-audio file, when present.
    var audioURL: URL?
    var license: String?
    var attribution: String?
    /// openverse|archive|ccmixter|freesound|musopen|napster|7digital
    var freeSource: String?
    var previewOnly = false

    var artistDisplay: String { artist ?? "Unknown artist" }

    var durationDisplay: String? {
        guard let durationSeconds, durationSeconds > 0 else { return nil }
        let minutes = durationSeconds / 60
        let seconds = durationSeconds % 60
        return String(format: "%d:%02d", minutes, seconds)
    }

    /// Only songs can go into the YouTube embed player; albums and
    /// playlists are opened as track lists instead. Free Music tracks
    /// play their direct audio file instead of a preview/embed.
    var isPlayable: Bool { kind == .song }
    var isFreeMusic: Bool { freeSource != nil }
}

/// One timed lyric line, when the backend provides timestamps.
struct LyricLine: Identifiable, Hashable {
    var id: String { "\(startSeconds ?? -1)-\(text)" }
    let text: String
    var startSeconds: Double?
}

/// Lyrics for a track, from `GET /api/lyrics/{videoId}`.
/// The endpoint may return plain text, a `lyrics`/`text` string, or timed
/// `lines`; `APIClient` normalizes all of those into this shape.
struct Lyrics: Hashable {
    var text: String?
    var lines: [LyricLine] = []

    var isEmpty: Bool {
        lines.isEmpty && (text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }
}

/// MusicBrainz enrichment for the playing track, from
/// `GET /api/musicbrainz/enrich?artist=…&album=…&track=…`.
///
/// Every field is optional: the backend returns `null` for whichever of
/// artist / release / recording it couldn't match, and individual
/// fields inside each object may be missing too. `APIClient` parses
/// defensively (genres/tags/credits may be plain strings or
/// `{ name, … }` objects) and normalizes credits to display strings.
/// The player shows this best-effort and hides it when `hasContent`
/// is false.
struct MusicBrainzEnrichment: Equatable {
    struct Artist: Equatable {
        var mbid: String?
        var name: String?
        var type: String?
        var country: String?
        var area: String?
        var disambiguation: String?
        var genres: [String] = []
        var tags: [String] = []
        var verified: Bool?
        var score: Double?
    }

    struct Release: Equatable {
        var mbid: String?
        var title: String?
        var date: String?
        var country: String?
        var status: String?
        var primaryType: String?
        var secondaryTypes: [String] = []
        var genres: [String] = []
        var tags: [String] = []
        var artistCredit: String?
        var disambiguation: String?
    }

    struct Recording: Equatable {
        var mbid: String?
        var title: String?
        var firstReleaseDate: String?
        var lengthMs: Int?
        var genres: [String] = []
        var tags: [String] = []
        var artistCredit: String?
        /// Display-ready credit lines, e.g. "Name — producer".
        var credits: [String] = []
    }

    var source: String?
    var artist: Artist?
    var release: Release?
    var recording: Recording?

    /// True when there is anything worth showing in the player —
    /// an all-empty match counts as no data.
    var hasContent: Bool {
        if let artist,
           artist.name != nil || artist.type != nil || artist.country != nil
            || artist.area != nil || !artist.genres.isEmpty || !artist.tags.isEmpty {
            return true
        }
        if let release,
           release.title != nil || release.date != nil
            || !release.genres.isEmpty || !release.tags.isEmpty {
            return true
        }
        if let recording,
           recording.firstReleaseDate != nil || !recording.credits.isEmpty
            || !recording.genres.isEmpty || !recording.tags.isEmpty {
            return true
        }
        return false
    }

    /// Genres from recording, release, then artist — deduped, capped.
    var allGenres: [String] {
        Self.deduped((recording?.genres ?? []) + (release?.genres ?? []) + (artist?.genres ?? []))
    }

    /// Tags from recording, release, then artist — deduped, capped,
    /// minus anything already shown as a genre.
    var allTags: [String] {
        let genres = Set(allGenres.map { $0.lowercased() })
        return Self.deduped(
            (recording?.tags ?? []) + (release?.tags ?? []) + (artist?.tags ?? [])
        ).filter { !genres.contains($0.lowercased()) }
    }

    private static func deduped(_ values: [String], limit: Int = 8) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for value in values {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, seen.insert(trimmed.lowercased()).inserted else { continue }
            result.append(trimmed)
            if result.count >= limit { break }
        }
        return result
    }
}

/// Discord linking state from `GET /api/discord/status`, mirroring the
/// Expo app's Profile → Discord section. Linking is server-side OAuth;
/// the app never sees Discord tokens. `configured == false` means the
/// backend has no Discord application set up yet; `nil` means unknown.
struct DiscordStatus: Equatable {
    var linked = false
    var configured: Bool?
    var username: String?
    var displayName: String?
    var avatarURL: URL?

    var displayLabel: String {
        displayName ?? username ?? "Discord"
    }
}

/// TIDAL linking state from `GET /api/tidal/status`. Linking is
/// server-side device OAuth; the app never sees TIDAL tokens and
/// never receives stream/audio URLs (metadata + deep links only).
struct TidalStatus: Equatable {
    var linked = false
    var configured: Bool?
    var pending = false
    var username: String?
}

struct TidalLoginStart: Equatable {
    var verificationURL: URL?
    var userCode: String?
    var expiresIn = 300
    var interval = 5
}

/// One TIDAL metadata item; tapping opens `tidalURL` in TIDAL.
struct TidalItem: Identifiable, Equatable {
    var id: String
    var type: String
    var title: String
    var artist: String?
    var coverURL: URL?
    var tidalURL: URL?
}
