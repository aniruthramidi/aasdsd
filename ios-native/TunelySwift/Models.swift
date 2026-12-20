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

    var artistDisplay: String { artist ?? "Unknown artist" }

    var durationDisplay: String? {
        guard let durationSeconds, durationSeconds > 0 else { return nil }
        let minutes = durationSeconds / 60
        let seconds = durationSeconds % 60
        return String(format: "%d:%02d", minutes, seconds)
    }

    /// Only songs can go into the YouTube embed player; albums and
    /// playlists are opened as track lists instead.
    var isPlayable: Bool { kind == .song }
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
