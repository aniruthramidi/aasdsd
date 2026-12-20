import AVFoundation
import Foundation

/// App-wide playback state: what is playing, the queue it came from,
/// volume, and the real (in-memory) recently-played list that Library
/// shows.
///
/// Default playback is a legal 30-second preview (Apple's iTunes Search
/// API `previewUrl`, played with `AVPlayer`) behind square artwork — no
/// YouTube video screen. The official YouTube embed only appears, fully
/// visible in `PlayerView`, when the user taps "Full song"
/// (`showFullSong`); it is never hidden or obscured.
@MainActor
final class PlayerStore: ObservableObject {
    @Published private(set) var current: Track?
    @Published private(set) var queue: [Track] = []
    @Published var isPlayerPresented = false
    @Published var isPlaying = false {
        didSet { syncPreviewPlayback() }
    }
    /// 0…1, applied to the preview player and forwarded to the embed
    /// via JavaScript (`setVolume`) in full-song mode.
    @Published var volume: Double = 0.8 {
        didSet { previewPlayer?.volume = Float(volume) }
    }
    @Published private(set) var positionSeconds: Double = 0
    @Published private(set) var durationSeconds: Double = 0
    @Published private(set) var recentlyPlayed: [Track] = []
    /// Bumped on every `play` so replaying the same song reloads playback.
    @Published private(set) var playbackNonce = 0
    /// True only after the user taps "Full song": `PlayerView` then shows
    /// the visible official YouTube embed. Reset on every new track.
    @Published private(set) var showFullSong = false
    /// Honest preview state for the player label.
    @Published private(set) var previewStatus: PreviewStatus = .idle

    enum PreviewStatus {
        case idle, loading, ready, unavailable
    }

    private var previewPlayer: AVPlayer?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var previewTask: Task<Void, Never>?

    func play(_ track: Track, queue: [Track] = []) {
        guard track.isPlayable else { return }
        let playableQueue = queue.filter(\.isPlayable)
        self.queue = playableQueue.contains(track) ? playableQueue : [track]
        current = track
        playbackNonce += 1
        positionSeconds = 0
        durationSeconds = 30
        showFullSong = false
        isPlayerPresented = true
        recentlyPlayed.removeAll { $0.id == track.id }
        recentlyPlayed.insert(track, at: 0)
        recentlyPlayed = Array(recentlyPlayed.prefix(30))
        startPreview(for: track)
        isPlaying = true
    }

    /// "Full song" button: swap the preview for the visible official
    /// YouTube embed, or back to the 30-second preview.
    func toggleFullSong() {
        guard let current else { return }
        showFullSong.toggle()
        if showFullSong {
            previewPlayer?.pause()
            positionSeconds = 0
            durationSeconds = Double(current.durationSeconds ?? 0)
            isPlaying = true
        } else {
            positionSeconds = 0
            durationSeconds = 30
            startPreview(for: current)
            isPlaying = true
        }
    }

    /// Embed failed: fall back to the preview (embed unmounts).
    func embedFailed() {
        guard showFullSong, let current else { return }
        showFullSong = false
        positionSeconds = 0
        durationSeconds = 30
        startPreview(for: current)
        isPlaying = true
    }

    /// Closing the player stops playback (the embed lives in the sheet).
    func closePlayer() {
        showFullSong = false
        isPlaying = false
        previewPlayer?.pause()
    }

    var hasNext: Bool { nextTrack != nil }
    var hasPrevious: Bool { previousTrack != nil }

    var nextTrack: Track? {
        guard let current, let index = queue.firstIndex(of: current),
              index + 1 < queue.count else { return nil }
        return queue[index + 1]
    }

    var previousTrack: Track? {
        guard let current, let index = queue.firstIndex(of: current),
              index > 0 else { return nil }
        return queue[index - 1]
    }

    func playNext() {
        guard let nextTrack else {
            isPlaying = false
            return
        }
        play(nextTrack, queue: queue)
    }

    func playPrevious() {
        // Like most players: restart the song unless we're near its start.
        if positionSeconds > 3, let current {
            play(current, queue: queue)
        } else if let previousTrack {
            play(previousTrack, queue: queue)
        }
    }

    /// Called from the embed's JavaScript bridge (full-song mode only).
    func report(state: Int) {
        guard showFullSong else { return }
        // YouTube IFrame states: 0 ended, 1 playing, 2 paused.
        switch state {
        case 0: playNext()
        case 1: isPlaying = true
        case 2: isPlaying = false
        default: break
        }
    }

    func report(position: Double, duration: Double) {
        guard showFullSong else { return }
        positionSeconds = position
        if duration > 0 { durationSeconds = duration }
    }

    // MARK: - 30-second preview (iTunes Search API + AVPlayer)

    private func syncPreviewPlayback() {
        guard !showFullSong, let previewPlayer else { return }
        if isPlaying {
            previewPlayer.volume = Float(volume)
            previewPlayer.play()
        } else {
            previewPlayer.pause()
        }
    }

    private func startPreview(for track: Track) {
        previewTask?.cancel()
        teardownPreviewPlayer()
        previewStatus = .loading
        previewTask = Task { [weak self] in
            let url = await Self.findPreviewURL(for: track)
            guard let self, !Task.isCancelled, self.current?.id == track.id,
                  !self.showFullSong else { return }
            guard let url else {
                self.previewStatus = .unavailable
                self.isPlaying = false
                return
            }
            self.previewStatus = .ready
            let item = AVPlayerItem(url: url)
            let player = AVPlayer(playerItem: item)
            player.volume = Float(self.volume)
            self.previewPlayer = player
            self.timeObserver = player.addPeriodicTimeObserver(
                forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
                queue: .main
            ) { [weak self] time in
                Task { @MainActor in
                    guard let self, !self.showFullSong else { return }
                    self.positionSeconds = time.seconds.isFinite ? time.seconds : 0
                    if let duration = player.currentItem?.duration.seconds,
                       duration.isFinite, duration > 0 {
                        self.durationSeconds = duration
                    }
                }
            }
            self.endObserver = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime,
                object: item,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor in self?.playNext() }
            }
            if self.isPlaying { player.play() }
        }
    }

    private func teardownPreviewPlayer() {
        if let timeObserver, let previewPlayer {
            previewPlayer.removeTimeObserver(timeObserver)
        }
        timeObserver = nil
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
        }
        endObserver = nil
        previewPlayer?.pause()
        previewPlayer = nil
    }

    /// Legal 30-second preview via Apple's public iTunes Search API.
    private static func findPreviewURL(for track: Track) async -> URL? {
        let title = clean(track.title)
        let artist = clean(
            (track.artistDisplay).split(whereSeparator: { ",&".contains($0) }).first
                .map(String.init) ?? ""
        )
        var components = URLComponents(string: "https://itunes.apple.com/search")
        components?.queryItems = [
            URLQueryItem(name: "term", value: "\(title) \(artist)".trimmingCharacters(in: .whitespaces)),
            URLQueryItem(name: "entity", value: "song"),
            URLQueryItem(name: "limit", value: "5"),
            URLQueryItem(name: "country", value: "IN"),
        ]
        guard let url = components?.url,
              let (data, _) = try? await URLSession.shared.data(from: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let results = json["results"] as? [[String: Any]] else {
            return nil
        }
        for result in results {
            if let preview = result["previewUrl"] as? String, let previewURL = URL(string: preview) {
                return previewURL
            }
        }
        return nil
    }

    private static func clean(_ value: String) -> String {
        var text = value
        for noise in ["official", "video", "audio", "lyric", "lyrics", "full song", "hd", "4k"] {
            text = text.replacingOccurrences(
                of: "\\b\(noise)\\b", with: " ",
                options: [.regularExpression, .caseInsensitive]
            )
        }
        text = text.replacingOccurrences(
            of: "\\([^)]*\\)|\\[[^\\]]*\\]", with: " ", options: .regularExpression
        )
        return text.split(separator: " ").joined(separator: " ")
    }
}
