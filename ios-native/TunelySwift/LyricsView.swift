import SwiftUI

/// Lyrics tab: synced lyrics for the currently playing song, from the
/// same `GET /api/lyrics/{videoId}` endpoint the player uses
/// (`APIClient.lyrics(for:)`). Timed lines highlight and auto-scroll
/// with `player.positionSeconds`; untimed lyrics render as plain text.
/// Playback itself is untouched — tapping the header just reopens the
/// existing player sheet.
struct LyricsView: View {
    @EnvironmentObject private var player: PlayerStore

    @State private var lyrics: Lyrics?
    @State private var lyricsLoadedFor: String?
    @State private var isLoading = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Group {
                if let track = player.current {
                    content(for: track)
                } else {
                    ContentUnavailableView {
                        Label("Nothing playing", systemImage: "quote.bubble")
                    } description: {
                        Text("Play a song from Home or Search and its lyrics will show up here.")
                    }
                }
            }
            .background(Theme.background)
            .navigationTitle("Lyrics")
        }
        .task(id: player.current?.id) {
            await loadLyrics()
        }
    }

    // MARK: - Content

    @ViewBuilder
    private func content(for track: Track) -> some View {
        VStack(spacing: 0) {
            header(for: track)
            Divider().opacity(0.4)
            lyricsBody(for: track)
        }
    }

    /// Artwork + title; tapping reopens the player sheet.
    private func header(for track: Track) -> some View {
        Button {
            player.isPlayerPresented = true
        } label: {
            HStack(spacing: 12) {
                ArtworkView(url: track.thumbnailURL, cornerRadius: 6)
                    .frame(width: 52, height: 52)
                VStack(alignment: .leading, spacing: 2) {
                    Text(track.title)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Text(track.artistDisplay)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: player.isPlaying ? "speaker.wave.2.fill" : "pause.circle")
                    .foregroundStyle(Theme.accent)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Now playing: \(track.title) by \(track.artistDisplay). Open player.")
    }

    @ViewBuilder
    private func lyricsBody(for track: Track) -> some View {
        if isLoading {
            VStack(spacing: 14) {
                ProgressView()
                Text("Loading lyrics…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let lyrics, !lyrics.lines.isEmpty {
            syncedLines(lyrics.lines)
        } else if let lyrics, let text = lyrics.text,
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            ScrollView {
                Text(text)
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
            }
        } else if let errorMessage {
            VStack(spacing: 16) {
                ContentUnavailableView {
                    Label("Couldn't load lyrics", systemImage: "cloud.slash")
                } description: {
                    Text(errorMessage)
                }
                Button("Try Again") {
                    lyricsLoadedFor = nil
                    Task { await loadLyrics() }
                }
                .buttonStyle(.borderedProminent)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ContentUnavailableView {
                Label("No lyrics for this song", systemImage: "quote.bubble")
            } description: {
                Text("Lyrics aren't available for “\(track.title)” yet.")
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// Timed lines: the line at the current playback position is
    /// highlighted and kept centred. Lines without timestamps simply
    /// never highlight (same rule as the player's lyrics section).
    private func syncedLines(_ lines: [LyricLine]) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                        Text(line.text)
                            .font(.title3.weight(index == currentLineIndex(in: lines) ? .bold : .regular))
                            .foregroundStyle(index == currentLineIndex(in: lines) ? .white : .secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(index)
                    }
                }
                .padding(20)
            }
            .onChange(of: currentLineIndex(in: lines)) { _, newIndex in
                guard let newIndex else { return }
                withAnimation(.easeInOut(duration: 0.35)) {
                    proxy.scrollTo(newIndex, anchor: .center)
                }
            }
        }
    }

    /// Index of the last timed line that has started, if any.
    private func currentLineIndex(in lines: [LyricLine]) -> Int? {
        var current: Int?
        for (index, line) in lines.enumerated() {
            guard let start = line.startSeconds else { continue }
            if start <= player.positionSeconds {
                current = index
            }
        }
        return current
    }

    // MARK: - Loading

    private func loadLyrics() async {
        guard let track = player.current else {
            lyrics = nil
            lyricsLoadedFor = nil
            errorMessage = nil
            isLoading = false
            return
        }
        guard lyricsLoadedFor != track.id else { return }
        isLoading = true
        lyrics = nil
        errorMessage = nil
        do {
            lyrics = try await APIClient.shared.lyrics(for: track)
        } catch is CancellationError {
            return
        } catch {
            // A 404 / "available: false" already comes back as nil from
            // APIClient; anything thrown here is a real failure.
            if !Task.isCancelled {
                errorMessage = error.localizedDescription
            }
        }
        if !Task.isCancelled {
            lyricsLoadedFor = track.id
            isLoading = false
        }
    }
}
