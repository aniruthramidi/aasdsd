import SwiftUI

/// Home: Movie Hits, the Top Trending playlist card, and featured albums.
/// Each section loads independently so one failing endpoint only affects
/// its own section.
struct HomeView: View {
    @EnvironmentObject private var player: PlayerStore

    @State private var movieHits: [Track]?
    @State private var movieHitsError: String?
    @State private var trending: [Track]?
    @State private var trendingError: String?
    @State private var albums: [Track]?
    @State private var albumsError: String?
    @State private var hasLoaded = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 32) {
                    movieHitsSection
                    trendingSection
                    albumsSection
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
            .background(Theme.background)
            .navigationTitle("Home")
            .refreshable { await load() }
            .task {
                guard !hasLoaded else { return }
                hasLoaded = true
                await load()
            }
        }
    }

    // MARK: - Movie Hits

    @ViewBuilder
    private var movieHitsSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionHeader(title: "Movie Hits", subtitle: "Songs from the movies everyone is playing")

            if let movieHits {
                if movieHits.isEmpty {
                    Text("No movie hits right now. Pull to refresh.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(alignment: .top, spacing: 16) {
                            ForEach(movieHits) { item in
                                movieHitCard(item)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .scrollClipDisabled()
                }
            } else if let movieHitsError {
                ErrorCard(message: movieHitsError) { Task { await loadMovieHits() } }
            } else {
                LoadingRows(count: 2)
            }
        }
    }

    @ViewBuilder
    private func movieHitCard(_ item: Track) -> some View {
        // Movie hits may come back as songs or as movie albums; songs
        // play, albums open their track list.
        if item.isPlayable {
            Button {
                player.play(item, queue: (movieHits ?? []).filter(\.isPlayable))
            } label: {
                cardLabel(item)
            }
            .buttonStyle(.plain)
        } else {
            NavigationLink {
                AlbumDetailView(album: item)
            } label: {
                cardLabel(item)
            }
            .buttonStyle(.plain)
        }
    }

    private func cardLabel(_ item: Track) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ArtworkView(url: item.thumbnailURL, cornerRadius: 14)
                .frame(width: 160, height: 160)
            Text(item.title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Text(item.artistDisplay)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(width: 160, alignment: .leading)
        .contentShape(Rectangle())
    }

    // MARK: - Top Trending playlist card

    @ViewBuilder
    private var trendingSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionHeader(title: "Top Trending")

            if let trending {
                if trending.isEmpty {
                    Text("Trending is empty right now. Pull to refresh.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else {
                    NavigationLink {
                        TrackListView(
                            title: "Top Trending",
                            subtitle: "Trending in India",
                            tracks: trending
                        )
                    } label: {
                        trendingCard(tracks: trending)
                    }
                    .buttonStyle(.plain)
                }
            } else if let trendingError {
                ErrorCard(message: trendingError) { Task { await loadTrending() } }
            } else {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(Theme.surface)
                    .frame(height: 190)
                    .redacted(reason: .placeholder)
            }
        }
    }

    private func trendingCard(tracks: [Track]) -> some View {
        ZStack(alignment: .bottomLeading) {
            // 2×2 collage of the top tracks' artwork.
            LazyVGrid(
                columns: [GridItem(.flexible(), spacing: 0), GridItem(.flexible(), spacing: 0)],
                spacing: 0
            ) {
                ForEach(Array(tracks.prefix(4).enumerated()), id: \.offset) { _, track in
                    ArtworkView(url: track.thumbnailURL, cornerRadius: 0)
                }
            }
            LinearGradient(
                colors: [.clear, .black.opacity(0.85)],
                startPoint: .center,
                endPoint: .bottom
            )
            HStack(alignment: .bottom, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("PLAYLIST")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white.opacity(0.75))
                        .tracking(1.2)
                    Text("Top Trending")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(.white)
                    Text("\(tracks.count) songs · Trending in India")
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.8))
                }
                Spacer()
                Button {
                    if let first = tracks.first {
                        player.play(first, queue: tracks)
                    }
                } label: {
                    Image(systemName: "play.fill")
                        .font(.title3)
                        .foregroundStyle(.black)
                        .frame(width: 52, height: 52)
                        .background(.white, in: Circle())
                }
                .accessibilityLabel("Play Top Trending")
            }
            .padding(18)
        }
        .frame(height: 220)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .contentShape(Rectangle())
    }

    // MARK: - Featured albums

    @ViewBuilder
    private var albumsSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionHeader(title: "Featured Albums")

            if let albums {
                if albums.isEmpty {
                    Text("No featured albums right now. Pull to refresh.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(alignment: .top, spacing: 16) {
                            ForEach(albums) { album in
                                NavigationLink {
                                    AlbumDetailView(album: album)
                                } label: {
                                    VStack(alignment: .leading, spacing: 8) {
                                        ArtworkView(url: album.thumbnailURL, cornerRadius: 14)
                                            .frame(width: 140, height: 140)
                                        Text(album.title)
                                            .font(.subheadline.weight(.semibold))
                                            .lineLimit(2)
                                            .multilineTextAlignment(.leading)
                                        Text(albumSubtitle(album))
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    .frame(width: 140, alignment: .leading)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .scrollClipDisabled()
                }
            } else if let albumsError {
                ErrorCard(message: albumsError) { Task { await loadAlbums() } }
            } else {
                LoadingRows(count: 2)
            }
        }
    }

    private func albumSubtitle(_ album: Track) -> String {
        if let year = album.year { return "\(album.artistDisplay) · \(year)" }
        return album.artistDisplay
    }

    // MARK: - Loading

    private func load() async {
        async let movie: Void = loadMovieHits()
        async let trend: Void = loadTrending()
        async let featured: Void = loadAlbums()
        _ = await (movie, trend, featured)
    }

    private func loadMovieHits() async {
        do {
            movieHits = try await APIClient.shared.movieHits()
            movieHitsError = nil
        } catch is CancellationError {
        } catch {
            if movieHits == nil { movieHitsError = error.localizedDescription }
        }
    }

    private func loadTrending() async {
        do {
            trending = try await APIClient.shared.trending()
            trendingError = nil
        } catch is CancellationError {
        } catch {
            if trending == nil { trendingError = error.localizedDescription }
        }
    }

    private func loadAlbums() async {
        do {
            albums = try await APIClient.shared.featuredAlbums()
            albumsError = nil
        } catch is CancellationError {
        } catch {
            if albums == nil { albumsError = error.localizedDescription }
        }
    }
}

/// A plain track list (Top Trending, album contents, …). Tapping a row
/// plays it with the whole list as the queue.
struct TrackListView: View {
    @EnvironmentObject private var player: PlayerStore

    let title: String
    var subtitle: String? = nil
    let tracks: [Track]

    var body: some View {
        List {
            if let subtitle {
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .listRowSeparator(.hidden)
            }
            ForEach(Array(tracks.enumerated()), id: \.element.id) { index, track in
                Button {
                    player.play(track, queue: tracks)
                } label: {
                    TrackRow(track: track, index: index, isCurrent: player.current?.id == track.id)
                }
                .buttonStyle(.plain)
                .listRowBackground(Theme.background)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Album / movie-album detail: fetches the album's tracks, then shows
/// them as a playable list.
struct AlbumDetailView: View {
    @EnvironmentObject private var player: PlayerStore

    let album: Track
    @State private var tracks: [Track]?
    @State private var errorMessage: String?

    var body: some View {
        Group {
            if let tracks {
                if tracks.isEmpty {
                    ContentUnavailableView(
                        "No tracks found",
                        systemImage: "music.note",
                        description: Text("This album came back without any playable songs.")
                    )
                } else {
                    TrackListView(title: album.title, subtitle: album.artistDisplay, tracks: tracks)
                }
            } else if let errorMessage {
                VStack(spacing: 16) {
                    ContentUnavailableView(
                        "Couldn't load this album",
                        systemImage: "cloud.slash",
                        description: Text(errorMessage)
                    )
                    Button("Try Again") { Task { await load() } }
                        .buttonStyle(.borderedProminent)
                }
            } else {
                ProgressView("Loading album…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.background)
        .navigationTitle(album.title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        guard tracks == nil else { return }
        do {
            // Movie hits can be albums or playlists; fetch accordingly.
            var fetched: [Track]
            if album.kind == .playlist {
                fetched = try await APIClient.shared.playlistTracks(playlistID: album.id)
            } else {
                fetched = try await APIClient.shared.albumTracks(albumID: album.id)
            }
            // Album tracks often have no artwork of their own; borrow the album's.
            fetched = fetched.map { track in
                var track = track
                if track.thumbnailURL == nil { track.thumbnailURL = album.thumbnailURL }
                if track.albumTitle == nil { track.albumTitle = album.title }
                return track
            }
            tracks = fetched
            errorMessage = nil
        } catch is CancellationError {
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
