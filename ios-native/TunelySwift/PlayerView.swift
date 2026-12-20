import SwiftUI
import WebKit

/// Full-screen player: square artwork and a 30-second preview by
/// default — no YouTube video screen. Tapping "Full song" swaps in the
/// official YouTube embed, fully visible (no stream extraction), with
/// transport controls, a volume slider, and a best-effort MusicBrainz
/// "About this track" section. Lyrics live in their own tab, not here.
struct PlayerView: View {
    @EnvironmentObject private var player: PlayerStore
    @Environment(\.dismiss) private var dismiss

    @State private var embedError: String?
    @State private var enrichment: MusicBrainzEnrichment?
    @State private var enrichmentLoadedFor: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                if let track = player.current {
                    VStack(spacing: 20) {
                        // Square artwork.
                        ArtworkView(url: track.thumbnailURL, cornerRadius: 24)
                            .frame(maxWidth: 420)
                            .shadow(color: .black.opacity(0.5), radius: 24, y: 12)

                        VStack(spacing: 4) {
                            Text(track.title)
                                .font(.title3.weight(.bold))
                                .multilineTextAlignment(.center)
                            Text(track.artistDisplay)
                                .font(.body)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                            if let album = track.albumTitle, !album.isEmpty {
                                Text(album)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                            }
                        }

                        // Official YouTube embed — only after tapping
                        // "Full song", and fully visible while it plays.
                        if player.showFullSong {
                        VStack(spacing: 8) {
                            YouTubeEmbedView(
                                videoID: track.id,
                                playbackNonce: player.playbackNonce,
                                isPlaying: player.isPlaying,
                                volume: player.volume,
                                onState: { state in player.report(state: state) },
                                onTime: { position, duration in
                                    player.report(position: position, duration: duration)
                                },
                                onError: { code in
                                    embedError = Self.embedErrorMessage(code: code)
                                        + " Playing the 30-second preview instead."
                                    player.embedFailed()
                                }
                            )
                            .aspectRatio(16 / 9, contentMode: .fit)
                            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                            .overlay {
                                if let embedError {
                                    VStack(spacing: 10) {
                                        Image(systemName: "exclamationmark.triangle")
                                            .font(.title2)
                                            .foregroundStyle(.orange)
                                        Text(embedError)
                                            .font(.subheadline)
                                            .multilineTextAlignment(.center)
                                        if let url = URL(string: "https://www.youtube.com/watch?v=\(track.id)") {
                                            Link("Open in YouTube", destination: url)
                                                .font(.subheadline.weight(.semibold))
                                        }
                                    }
                                    .padding(16)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                                    .background(.black.opacity(0.85))
                                }
                            }

                            HStack {
                                Text("Playing via YouTube")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                if let url = URL(string: "https://www.youtube.com/watch?v=\(track.id)") {
                                    Link("Open in YouTube", destination: url)
                                        .font(.caption.weight(.semibold))
                                }
                            }
                        }
                        }

                        // Full song is opt-in: the embed above only
                        // appears after this tap.
                        VStack(spacing: 8) {
                            Button {
                                embedError = nil
                                player.toggleFullSong()
                            } label: {
                                Label(
                                    player.showFullSong ? "Back to preview" : "Full song",
                                    systemImage: player.showFullSong
                                        ? "music.note" : "play.rectangle.fill"
                                )
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 20)
                                .padding(.vertical, 10)
                                .background(.white.opacity(0.14), in: Capsule())
                            }
                            .foregroundStyle(.white)
                            .accessibilityLabel(
                                player.showFullSong
                                    ? "Back to 30-second preview"
                                    : "Play full song in YouTube player"
                            )

                            Text(previewLabel)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)

                            if let embedError, !player.showFullSong {
                                Text(embedError)
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                                    .multilineTextAlignment(.center)
                            }
                        }

                        progress
                        transportControls
                        volumeControl
                        musicBrainzSection(for: track)
                    }
                    .padding(.horizontal, 24)
                    .padding(.top, 12)
                    .padding(.bottom, 40)
                } else {
                    ContentUnavailableView(
                        "Nothing playing",
                        systemImage: "music.note",
                        description: Text("Pick a song from Home or Search.")
                    )
                    .padding(.top, 80)
                }
            }
            .background(Theme.background)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text("Now Playing")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .preferredColorScheme(.dark)
        // Closes ONLY via the top grab bar: no swipe-to-dismiss, and
        // taps/swipes on artwork/background do nothing.
        .interactiveDismissDisabled(true)
        .safeAreaInset(edge: .top) { grabBar }
        .task(id: player.current?.id) {
            embedError = nil
            await loadEnrichment()
        }
        .onDisappear {
            // The embed lives in this sheet, so closing it stops playback
            // and returns to preview mode for the next open.
            player.closePlayer()
        }
    }

    // MARK: - Pieces

    /// Top grab bar: tap it, or drag it down, to close. This is the
    /// only way to dismiss the player.
    private var grabBar: some View {
        Capsule()
            .fill(.white.opacity(0.45))
            .frame(width: 40, height: 5)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .onTapGesture { dismiss() }
            .gesture(
                DragGesture(minimumDistance: 8)
                    .onEnded { value in
                        if value.translation.height > 40 { dismiss() }
                    }
            )
            .accessibilityLabel("Close player")
            .accessibilityHint("Tap or drag down to close")
            .accessibilityAddTraits(.isButton)
    }

    private var previewLabel: String {
        if player.showFullSong {
            return "Full song via the official YouTube player above"
        }
        if let track = player.current, track.audioURL != nil {
            if player.previewStatus == .unavailable {
                return player.lastPlaybackError
                    ?? "This track's audio could not be loaded."
            }
            let licence = track.license.map { " · \($0)" } ?? ""
            return (track.previewOnly ? "Licensed preview" : "Free Music · full song")
                + licence
        }
        switch player.previewStatus {
        case .loading: return "Loading 30-second preview…"
        case .unavailable:
            return player.lastPlaybackError
                ?? "No preview available — tap Full song to play in the YouTube player"
        case .idle, .ready: return "30-second preview via Apple Music"
        }
    }

    private var progress: some View {
        VStack(spacing: 6) {
            ProgressView(
                value: min(player.positionSeconds, max(player.durationSeconds, 0.01)),
                total: max(player.durationSeconds, 0.01)
            )
            .tint(.white)
            HStack {
                Text(Self.timeLabel(player.positionSeconds))
                Spacer()
                Text(Self.timeLabel(player.durationSeconds))
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .monospacedDigit()
        }
    }

    private var transportControls: some View {
        HStack(spacing: 44) {
            Button {
                player.playPrevious()
            } label: {
                Image(systemName: "backward.fill")
                    .font(.title)
            }
            .disabled(!player.hasPrevious && player.positionSeconds <= 3)
            .accessibilityLabel("Previous song")

            Button {
                // After a failure, play reloads the audio instead of
                // toggling a dead player item.
                if player.previewStatus == .unavailable, !player.showFullSong {
                    player.retryCurrent()
                } else {
                    player.isPlaying.toggle()
                }
            } label: {
                Image(systemName: player.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                    .font(.system(size: 72))
            }
            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")

            Button {
                player.playNext()
            } label: {
                Image(systemName: "forward.fill")
                    .font(.title)
            }
            .disabled(!player.hasNext)
            .accessibilityLabel("Next song")
        }
        .foregroundStyle(.white)
    }

    private var volumeControl: some View {
        HStack(spacing: 12) {
            Image(systemName: player.volume == 0 ? "speaker.slash.fill" : "speaker.fill")
                .foregroundStyle(.secondary)
            // Applied to the preview player, and forwarded to the embed
            // as `player.setVolume(0…100)` via JS in full-song mode.
            Slider(value: $player.volume, in: 0...1)
                .tint(.white)
                .accessibilityLabel("Volume")
            Image(systemName: "speaker.wave.3.fill")
                .foregroundStyle(.secondary)
        }
    }

    /// "About this track · MusicBrainz" — best-effort metadata below
    /// the controls. Hidden entirely while loading, on failure, or
    /// when MusicBrainz has no match for this track.
    @ViewBuilder
    private func musicBrainzSection(for track: Track) -> some View {
        if let enrichment, enrichment.hasContent {
            VStack(alignment: .leading, spacing: 12) {
                Text("About this track · MusicBrainz")
                    .font(.title3.weight(.bold))

                if let album = enrichment.release?.title ?? track.albumTitle,
                   !album.isEmpty {
                    infoRow(label: "Album", value: album)
                }
                if let releaseType = Self.releaseTypeLabel(enrichment.release) {
                    infoRow(label: "Release type", value: releaseType)
                }
                if let date = enrichment.release?.date
                    ?? enrichment.recording?.firstReleaseDate {
                    infoRow(label: "Released", value: date)
                }
                if let artistName = enrichment.artist?.name
                    ?? enrichment.recording?.artistCredit
                    ?? enrichment.release?.artistCredit {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("Artist")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 96, alignment: .leading)
                        Text(artistName)
                            .font(.subheadline)
                        if enrichment.artist?.verified == true {
                            Image(systemName: "checkmark.seal.fill")
                                .font(.subheadline)
                                .foregroundStyle(Theme.accent)
                                .accessibilityLabel("Verified artist")
                        }
                        Spacer(minLength: 0)
                    }
                }
                if let type = enrichment.artist?.type {
                    infoRow(label: "Artist type", value: type)
                }
                if let country = enrichment.artist?.country ?? enrichment.artist?.area {
                    infoRow(label: "Country", value: country)
                }
                if !enrichment.allGenres.isEmpty {
                    infoRow(
                        label: "Genres",
                        value: enrichment.allGenres.joined(separator: ", ")
                    )
                }
                if !enrichment.allTags.isEmpty {
                    infoRow(
                        label: "Tags",
                        value: enrichment.allTags.joined(separator: ", ")
                    )
                }
                if let credits = enrichment.recording?.credits, !credits.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Credits")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.secondary)
                        ForEach(credits, id: \.self) { credit in
                            Text(credit)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            .background(
                Theme.surface,
                in: RoundedRectangle(cornerRadius: 24, style: .continuous)
            )
        }
    }

    private func infoRow(label: String, value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(label)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: 96, alignment: .leading)
            Text(value)
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// "Album", "Album · Soundtrack", … from the release's types.
    private static func releaseTypeLabel(
        _ release: MusicBrainzEnrichment.Release?
    ) -> String? {
        guard let release else { return nil }
        var parts: [String] = []
        if let primaryType = release.primaryType { parts.append(primaryType) }
        parts.append(contentsOf: release.secondaryTypes)
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func loadEnrichment() async {
        guard let track = player.current else { return }
        guard enrichmentLoadedFor != track.id else { return }
        enrichment = nil
        do {
            let loaded = try await APIClient.shared.musicBrainzEnrich(
                artist: track.artist,
                album: track.albumTitle,
                track: track.title
            )
            guard !Task.isCancelled, player.current?.id == track.id else { return }
            enrichment = loaded.hasContent ? loaded : nil
            enrichmentLoadedFor = track.id
        } catch {
            // Best-effort: any failure just hides the section, and
            // leaving `enrichmentLoadedFor` unset lets a reopen retry.
            if !Task.isCancelled, player.current?.id == track.id {
                enrichment = nil
            }
        }
    }

    private static func timeLabel(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds > 0 else { return "0:00" }
        let total = Int(seconds)
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    private static func embedErrorMessage(code: Int) -> String {
        switch code {
        case 2: return "Invalid video. Try another track."
        case 5: return "YouTube player error. Try again or open it in YouTube."
        case 100: return "This video is unavailable or private."
        case 101, 150: return "The owner disabled embedding for this video."
        default: return "YouTube couldn't play this video."
        }
    }
}

// MARK: - YouTube embed (WKWebView + IFrame API)

/// YouTube's official IFrame embed in a `WKWebView`. The video stays
/// visible at 16:9; SwiftUI controls it (play / pause / volume) by
/// evaluating JavaScript, and the page reports state + position back
/// through a script message handler.
struct YouTubeEmbedView: UIViewRepresentable {
    let videoID: String
    let playbackNonce: Int
    let isPlaying: Bool
    let volume: Double
    let onState: (Int) -> Void
    let onTime: (Double, Double) -> Void
    let onError: (Int) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onState: onState, onTime: onTime, onError: onError)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(context.coordinator, name: "tunely")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.isScrollEnabled = false
        context.coordinator.webView = webView
        context.coordinator.load(
            videoID: videoID,
            playbackNonce: playbackNonce,
            volume: volume,
            isPlaying: isPlaying
        )
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.onState = onState
        coordinator.onTime = onTime
        coordinator.onError = onError

        if coordinator.loadedVideoID != videoID || coordinator.loadedNonce != playbackNonce {
            coordinator.load(
                videoID: videoID,
                playbackNonce: playbackNonce,
                volume: volume,
                isPlaying: isPlaying
            )
            return
        }
        coordinator.apply(volume: volume)
        coordinator.apply(isPlaying: isPlaying)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController
            .removeScriptMessageHandler(forName: "tunely")
        webView.stopLoading()
    }

    final class Coordinator: NSObject, WKScriptMessageHandler {
        weak var webView: WKWebView?
        var onState: (Int) -> Void
        var onTime: (Double, Double) -> Void
        var onError: (Int) -> Void

        private(set) var loadedVideoID: String?
        private(set) var loadedNonce: Int?
        private var isReady = false
        private var desiredPlaying = true
        private var lastSentPlaying: Bool?
        private var lastSentVolume: Int?

        init(
            onState: @escaping (Int) -> Void,
            onTime: @escaping (Double, Double) -> Void,
            onError: @escaping (Int) -> Void
        ) {
            self.onState = onState
            self.onTime = onTime
            self.onError = onError
        }

        func load(videoID: String, playbackNonce: Int, volume: Double, isPlaying: Bool) {
            loadedVideoID = videoID
            loadedNonce = playbackNonce
            isReady = false
            desiredPlaying = isPlaying
            lastSentPlaying = nil
            lastSentVolume = nil
            webView?.loadHTMLString(
                Self.embedHTML(videoID: videoID, volume: volume),
                baseURL: URL(string: "https://www.youtube.com")
            )
        }

        func apply(volume: Double) {
            let percent = Int((min(1, max(0, volume)) * 100).rounded())
            guard isReady, lastSentVolume != percent else { return }
            lastSentVolume = percent
            evaluate("window.__tunelyCmd && window.__tunelyCmd('volume', \(percent));")
        }

        func apply(isPlaying: Bool) {
            desiredPlaying = isPlaying
            guard isReady, lastSentPlaying != isPlaying else { return }
            lastSentPlaying = isPlaying
            evaluate(
                "window.__tunelyCmd && window.__tunelyCmd('\(isPlaying ? "play" : "pause")', 0);"
            )
        }

        private func evaluate(_ script: String) {
            webView?.evaluateJavaScript(script, completionHandler: nil)
        }

        // Messages from the embed page: ready / state / time / error.
        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard let body = message.body as? [String: Any],
                  let type = body["type"] as? String else { return }
            switch type {
            case "ready":
                isReady = true
                lastSentVolume = nil
                lastSentPlaying = nil
                // Volume is applied in the page on ready; re-assert the
                // desired play state from SwiftUI.
                apply(isPlaying: desiredPlaying)
            case "state":
                if let state = (body["state"] as? NSNumber)?.intValue {
                    // The embed is the source of truth for its own state;
                    // remember it so updateUIView doesn't echo it back.
                    if state == 1 { lastSentPlaying = true }
                    if state == 2 { lastSentPlaying = false }
                    onState(state)
                }
            case "time":
                let seconds = (body["seconds"] as? NSNumber)?.doubleValue ?? 0
                let duration = (body["duration"] as? NSNumber)?.doubleValue ?? 0
                onTime(seconds, duration)
            case "error":
                let code = (body["code"] as? NSNumber)?.intValue ?? -1
                onError(code)
            default:
                break
            }
        }

        private static func embedHTML(videoID: String, volume: Double) -> String {
            // Video IDs are [A-Za-z0-9_-]; strip anything else before
            // interpolating into the page.
            let safeID = videoID.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
            let percent = Int((min(1, max(0, volume)) * 100).rounded())
            return """
            <!DOCTYPE html><html><head>
            <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
            <style>html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden}
            #player{position:absolute;inset:0;width:100%;height:100%}</style></head>
            <body><div id="player"></div>
            <script src="https://www.youtube.com/iframe_api"></script>
            <script>
            var player = null, timer = null, vol = \(percent);
            function post(obj) {
              if (window.webkit && window.webkit.messageHandlers.tunely) {
                window.webkit.messageHandlers.tunely.postMessage(obj);
              }
            }
            function applyVolume(p) {
              try { if (vol > 0) { p.unMute(); } else { p.mute(); } p.setVolume(vol); } catch (e) {}
            }
            function onYouTubeIframeAPIReady() {
              player = new YT.Player('player', {
                videoId: '\(safeID)',
                playerVars: { autoplay: 1, playsinline: 1, rel: 0, controls: 1, fs: 1, iv_load_policy: 3 },
                events: {
                  onReady: function(e) {
                    applyVolume(e.target);
                    e.target.playVideo();
                    post({ type: 'ready' });
                    startTimer();
                  },
                  onStateChange: function(e) {
                    post({ type: 'state', state: e.data });
                    if (e.data === 1) { applyVolume(e.target); }
                  },
                  onError: function(e) { post({ type: 'error', code: e.data }); }
                }
              });
            }
            function startTimer() {
              if (timer) { clearInterval(timer); }
              timer = setInterval(function() {
                if (player && player.getCurrentTime) {
                  post({ type: 'time', seconds: player.getCurrentTime() || 0,
                         duration: player.getDuration() || 0 });
                }
              }, 500);
            }
            window.__tunelyCmd = function(cmd, arg) {
              if (!player) { return; }
              if (cmd === 'play') { applyVolume(player); player.playVideo(); }
              else if (cmd === 'pause') { player.pauseVideo(); }
              else if (cmd === 'volume') { vol = arg; applyVolume(player); }
            };
            </script></body></html>
            """
        }
    }
}
