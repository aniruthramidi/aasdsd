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
///
/// AUDIO SESSION (the "no sound" fix): the app must configure
/// `AVAudioSession` as `.playback` and activate it. Without this the
/// default `.soloAmbient` category respects the iPhone silent switch,
/// so previews/full audio play silently whenever the ringer is off —
/// exactly the reported bug. `.playback` ignores the silent switch
/// (like Spotify/Apple Music) and, with the `audio` background mode in
/// Info.plist, keeps playing in the background.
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
    /// Last playback/session error, shown in Player + Profile diagnostics
    /// instead of failing silently.
    @Published private(set) var lastPlaybackError: String?
    /// Human-readable audio-session state for Profile diagnostics.
    @Published private(set) var audioSessionInfo = "Not configured yet"
    /// True briefly after a successful Test sound tap.
    @Published private(set) var testSoundPlayed = false

    enum PreviewStatus {
        case idle, loading, ready, unavailable
    }

    private var previewPlayer: AVPlayer?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var itemStatusObservation: NSKeyValueObservation?
    private var interruptionObserver: NSObjectProtocol?
    private var testTonePlayer: AVAudioPlayer?
    private var previewTask: Task<Void, Never>?

    init() {
        configureAudioSession()
        // Pause on interruption (call/Siri), resume when iOS says to.
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            Task { @MainActor in
                guard let self,
                      let raw = notification.userInfo?[
                        AVAudioSessionInterruptionTypeKey] as? UInt,
                      let type = AVAudioSession.InterruptionType(rawValue: raw)
                else { return }
                switch type {
                case .began:
                    self.previewPlayer?.pause()
                case .ended:
                    let optionsRaw = notification.userInfo?[
                        AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                    let options = AVAudioSession.InterruptionOptions(
                        rawValue: optionsRaw)
                    if options.contains(.shouldResume), self.isPlaying,
                       !self.showFullSong {
                        self.configureAudioSession()
                        self.previewPlayer?.play()
                    }
                @unknown default:
                    break
                }
            }
        }
    }

    /// `.playback` category + active session: ignores the silent switch
    /// and allows background audio. Called at launch and before every
    /// play/test so a deactivated session (interruption, route change)
    /// never leaves the app silent. Failures are surfaced, not swallowed.
    func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
            let route = session.currentRoute.outputs
                .map(\.portName).joined(separator: ", ")
            audioSessionInfo =
                "Category: playback (ignores silent switch) · "
                + "Output: \(route.isEmpty ? "unknown" : route) · "
                + "System volume: \(Int(session.outputVolume * 100))%"
        } catch {
            lastPlaybackError =
                "Audio session failed: \(error.localizedDescription)"
            audioSessionInfo = "Audio session error: \(error.localizedDescription)"
        }
    }

    /// Profile → Test sound: plays a short generated tone through the
    /// same audio session, proving output works independent of any
    /// preview/stream URL. If this is silent, it's the device volume /
    /// output route, not Tunely's catalogue.
    func playTestSound() {
        configureAudioSession()
        if volume < 0.05 { volume = 0.8 }
        do {
            let player = try AVAudioPlayer(data: Self.toneWAVData())
            player.volume = Float(max(volume, 0.8))
            player.prepareToPlay()
            testTonePlayer = player
            testSoundPlayed = player.play()
            if testSoundPlayed {
                lastPlaybackError = nil
            } else {
                lastPlaybackError = "Test sound could not start."
            }
        } catch {
            testSoundPlayed = false
            lastPlaybackError = "Test sound failed: \(error.localizedDescription)"
        }
    }

    /// 0.7s 440Hz sine tone as in-memory WAV (no bundled asset needed).
    private static func toneWAVData() -> Data {
        let sampleRate = 44_100
        let frames = Int(Double(sampleRate) * 0.7)
        var samples = Data()
        for frame in 0..<frames {
            let envelope = min(1.0, Double(frame) / 2_000.0)
                * min(1.0, Double(frames - frame) / 4_000.0)
            let value = sin(2.0 * Double.pi * 440.0
                            * Double(frame) / Double(sampleRate))
            var sample = Int16(value * envelope * 0.6 * Double(Int16.max))
            withUnsafeBytes(of: &sample) { samples.append(contentsOf: $0) }
        }
        var wav = Data()
        func append(_ string: String) { wav.append(Data(string.utf8)) }
        func appendUInt32(_ value: UInt32) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { wav.append(contentsOf: $0) }
        }
        func appendUInt16(_ value: UInt16) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { wav.append(contentsOf: $0) }
        }
        append("RIFF"); appendUInt32(UInt32(36 + samples.count)); append("WAVE")
        append("fmt "); appendUInt32(16); appendUInt16(1); appendUInt16(1)
        appendUInt32(UInt32(sampleRate)); appendUInt32(UInt32(sampleRate * 2))
        appendUInt16(2); appendUInt16(16)
        append("data"); appendUInt32(UInt32(samples.count))
        wav.append(samples)
        return wav
    }

    func play(_ track: Track, queue: [Track] = []) {
        guard track.isPlayable else { return }
        configureAudioSession()
        // Never start silent because the slider was left at zero.
        if volume < 0.05 { volume = 0.8 }
        lastPlaybackError = nil
        let playableQueue = queue.filter(\.isPlayable)
        self.queue = playableQueue.contains(track) ? playableQueue : [track]
        current = track
        playbackNonce += 1
        positionSeconds = 0
        durationSeconds = track.audioURL != nil
            ? Double(track.durationSeconds ?? 0) : 30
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
        // Free Music already plays the full licensed file; no embed.
        guard let current, current.audioURL == nil else { return }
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
        guard !showFullSong else { return }
        if isPlaying {
            configureAudioSession()
            if volume < 0.05 { volume = 0.8 }
        }
        guard let previewPlayer else { return }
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
            // Free Music: play the direct CC/public-domain file in full.
            let url: URL?
            if let audioURL = track.audioURL {
                url = audioURL
            } else {
                url = await Self.findPreviewURL(for: track)
            }
            guard let self, !Task.isCancelled, self.current?.id == track.id,
                  !self.showFullSong else { return }
            guard let url else {
                self.previewStatus = .unavailable
                self.lastPlaybackError = track.audioURL != nil
                    ? "This track's audio file could not be loaded."
                    : "No 30-second preview found for \(track.title). "
                        + "Tap Full song to play it in the YouTube player."
                self.isPlaying = false
                return
            }
            self.previewStatus = .loading
            let item = AVPlayerItem(url: url)
            let player = AVPlayer(playerItem: item)
            player.volume = Float(max(self.volume, 0.05))
            player.isMuted = false
            self.previewPlayer = player
            // Surface item failures (bad/expired URL, network) instead
            // of sitting silently at 0:00 claiming "ready".
            self.itemStatusObservation = item.observe(\.status, options: [.new]) {
                [weak self] item, _ in
                Task { @MainActor in
                    guard let self, self.current?.id == track.id else { return }
                    switch item.status {
                    case .readyToPlay:
                        self.previewStatus = .ready
                        self.lastPlaybackError = nil
                        if self.isPlaying, !self.showFullSong {
                            self.configureAudioSession()
                            player.volume = Float(max(self.volume, 0.05))
                            player.play()
                        }
                    case .failed:
                        self.previewStatus = .unavailable
                        self.lastPlaybackError =
                            "Playback failed: "
                            + (item.error?.localizedDescription
                               ?? "unknown error")
                            + " — check your connection and tap play to retry."
                        self.isPlaying = false
                    default:
                        break
                    }
                }
            }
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

    /// Retry the current track's audio (Player error state / play tap
    /// after a failure reloads instead of toggling a dead item).
    func retryCurrent() {
        guard let current else { return }
        lastPlaybackError = nil
        play(current, queue: queue)
    }

    private func teardownPreviewPlayer() {
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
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
    /// Tries title+artist in the IN store, then title-only, then the
    /// default store; prefers a result whose track/artist actually
    /// match over blindly taking the first preview.
    private static func findPreviewURL(for track: Track) async -> URL? {
        let title = clean(track.title)
        let artist = clean(
            (track.artistDisplay).split(whereSeparator: { ",&".contains($0) }).first
                .map(String.init) ?? ""
        )
        let attempts: [(term: String, country: String?)] = [
            ("\(title) \(artist)", "IN"),
            (title, "IN"),
            ("\(title) \(artist)", nil),
            (title, nil),
        ]
        var fallback: URL?
        for attempt in attempts {
            let term = attempt.term.trimmingCharacters(in: .whitespaces)
            guard !term.isEmpty else { continue }
            var components = URLComponents(string: "https://itunes.apple.com/search")
            var items = [
                URLQueryItem(name: "term", value: term),
                URLQueryItem(name: "entity", value: "song"),
                URLQueryItem(name: "limit", value: "10"),
            ]
            if let country = attempt.country {
                items.append(URLQueryItem(name: "country", value: country))
            }
            components?.queryItems = items
            guard let url = components?.url,
                  let (data, _) = try? await URLSession.shared.data(from: url),
                  let json = try? JSONSerialization.jsonObject(with: data)
                    as? [String: Any],
                  let results = json["results"] as? [[String: Any]] else {
                continue
            }
            for result in results {
                guard let preview = result["previewUrl"] as? String,
                      let previewURL = URL(string: preview) else { continue }
                if fallback == nil { fallback = previewURL }
                let name = (result["trackName"] as? String ?? "").lowercased()
                let singer = (result["artistName"] as? String ?? "").lowercased()
                let titleHit = !title.isEmpty
                    && (name.contains(title.lowercased())
                        || title.lowercased().contains(name))
                let artistHit = artist.isEmpty
                    || singer.contains(artist.lowercased())
                if titleHit && artistHit { return previewURL }
            }
            if fallback != nil, attempt.country == nil { break }
        }
        return fallback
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
