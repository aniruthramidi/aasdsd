import SwiftUI

/// Spotify-style Home: avatar + All/Music chips, time greeting, 2-column
/// quick-pick grid, Made For You, December Movie Hits, Jump back in
/// (real history only), Top Trending playlist card, Popular albums.
/// Square YT Music covers; green only for active/play states.
struct HomeView: View {
    @EnvironmentObject private var player: PlayerStore

    @State private var filter: Filter = .music
    @State private var movieHits: [Track]?
    @State private var movieHitsError: String?
    @State private var trending: [Track]?
    @State private var trendingError: String?
    @State private var albums: [Track]?
    @State private var albumsError: String?
    @State private var hasLoaded = false

    private enum Filter { case all, music }

    private var monthLabel: String {
        Date().formatted(.dateTime.month(.wide))
    }

    private var greeting: String {
        switch Calendar.current.component(.hour, from: Date()) {
        case ..<12: return "Good morning"
        case ..<18: return "Good afternoon"
        default: return "Good evening"
        }
    }

    private var quickPicks: [Track] {
        if let movieHits, !movieHits.isEmpty { return Array(movieHits.prefix(8)) }
        return Array((trending ?? []).prefix(8))
    }

    private var madeForYou: [Track] { Array((albums ?? []).prefix(12)) }
    private var popularAlbums: [Track] { Array((albums ?? []).dropFirst(12).prefix(12)) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    topRow
                    Text(greeting)
                        .font(.title2.weight(.heavy))
                    quickPickGrid
                    madeForYouSection
                    movieHitsSection
                    jumpBackInSection
                    trendingSection
                    popularAlbumsSection
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 40)
            }
            .background(Theme.background)
            .navigationBarHidden(true)
            .refreshable { await load() }
            .task {
                guard !hasLoaded else { return }
                hasLoaded = true
                await load()
            }
        }
    }

    // MARK: - Top row: avatar + filter chips

    private var topRow: some View {
        HStack(spacing: 8) {
            Text("AR")
                .font(.caption.weight(.bold))
                .frame(width: 34, height: 34)
                .background(Color(red: 0.33, green: 0.33, blue: 0.33), in: Circle())
                .accessibilityLabel("Profile, Aniruth Reddy")
            chip(.all, "All")
            chip(.music, "Music")
            Spacer()
        }
    }

    private func chip(_ value: Filter, _ label: String) -> some View {
        let active = filter == value
        return Button {
            filter = value
        } label: {
            Text(label)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(active ? .black : .white)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(active ? .white : Theme.card, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label) filter")
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    // MARK: - Quick-pick grid

    @ViewBuilder
    private var quickPickGrid: some View {
        if !quickPicks.isEmpty {
            LazyVGrid(
                columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
                spacing: 8
            ) {
                ForEach(quickPicks) { item in
                    itemLink(item) {
                        HStack(spacing: 8) {
                            ArtworkView(url: item.thumbnailURL, cornerRadius: 14)
                                .frame(width: 56, height: 56)
                            Text(item.title)
                                .font(.footnote.weight(.bold))
                                .foregroundStyle(.white)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                        }
                        .padding(.trailing, 8)
                        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .contentShape(Rectangle())
                    }
                }
            }
        } else if movieHits == nil, trending == nil, movieHitsError == nil, trendingError == nil {
            LoadingRows(count: 3)
        }
    }

    /// Songs play; albums/playlists open their track list.
    @ViewBuilder
    private func itemLink<Label: View>(
        _ item: Track,
        @ViewBuilder label: () -> Label
    ) -> some View {
        if item.isPlayable {
            Button {
                player.play(item, queue: (movieHits ?? trending ?? []).filter(\.isPlayable))
            } label: { label() }
            .buttonStyle(.plain)
        } else {
            NavigationLink {
                AlbumDetailView(album: item)
            } label: { label() }
            .buttonStyle(.plain)
        }
    }

    private func squareCard(_ item: Track, size: CGFloat = 156) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ArtworkView(url: item.thumbnailURL, cornerRadius: 20)
                .frame(width: size, height: size)
            Text(item.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Text(albumSubtitle(item))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(width: size, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func rail(_ items: [Track]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(alignment: .top, spacing: 12) {
                ForEach(items) { item in
                    itemLink(item) { squareCard(item) }
                }
            }
            .padding(.vertical, 2)
        }
        .scrollClipDisabled()
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.title3.weight(.heavy))
            .foregroundStyle(.white)
    }

    // MARK: - Sections

    @ViewBuilder
    private var madeForYouSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("Made For You")
            if let albums {
                if madeForYou.isEmpty {
                    Text("Nothing here yet. Pull to refresh.")
                        .font(.subheadline).foregroundStyle(.secondary)
                } else {
                    rail(madeForYou)
                }
            } else if let albumsError {
                ErrorCard(message: albumsError) { Task { await loadAlbums() } }
            } else {
                LoadingRows(count: 2)
            }
        }
    }

    @ViewBuilder
    private var movieHitsSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("\(monthLabel) Movie Hits")
            if let movieHits {
                if movieHits.isEmpty {
                    Text("No movie hits right now. Pull to refresh.")
                        .font(.subheadline).foregroundStyle(.secondary)
                } else {
                    rail(movieHits)
                }
            } else if let movieHitsError {
                ErrorCard(message: movieHitsError) { Task { await loadMovieHits() } }
            } else {
                LoadingRows(count: 2)
            }
        }
    }

    /// Only with real listening history — initial users don't see this.
    @ViewBuilder
    private var jumpBackInSection: some View {
        if !player.recentlyPlayed.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                sectionTitle("Jump back in")
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(alignment: .top, spacing: 12) {
                        ForEach(player.recentlyPlayed) { track in
                            Button {
                                player.play(track, queue: player.recentlyPlayed)
                            } label: {
                                squareCard(track)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.vertical, 2)
                }
                .scrollClipDisabled()
            }
        }
    }

    @ViewBuilder
    private var trendingSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionTitle("Top Trending")
            if let trending {
                if trending.isEmpty {
                    Text("Trending is empty right now. Pull to refresh.")
                        .font(.subheadline).foregroundStyle(.secondary)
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
                LoadingRows(count: 2)
            }
        }
    }

    private func trendingCard(tracks: [Track]) -> some View {
        HStack(spacing: 16) {
            ArtworkView(url: tracks.first?.thumbnailURL, cornerRadius: 20)
                .frame(width: 112, height: 112)
            VStack(alignment: .leading, spacing: 4) {
                Text("PLAYLIST")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.secondary)
                    .tracking(1.2)
                Text("Top Trending")
                    .font(.title3.weight(.heavy))
                    .foregroundStyle(.white)
                Text("Trending in India · \(tracks.count) songs")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Button {
                if let first = tracks.first {
                    player.play(first, queue: tracks)
                }
            } label: {
                Image(systemName: "play.fill")
                    .font(.title3)
                    .foregroundStyle(.black)
                    .frame(width: 48, height: 48)
                    .background(Theme.spotifyGreen, in: Circle())
            }
            .accessibilityLabel("Play Top Trending")
        }
        .padding(12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var popularAlbumsSection: some View {
        if !popularAlbums.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                sectionTitle("Popular albums")
                rail(popularAlbums)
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

    // Onboarding picks, read fresh on every load so a reset +
    // re-onboard (which recreates Home) personalizes immediately.
    private var preferredLanguages: [String] { UserPreferences.preferredLanguages }
    private var favouriteArtists: [String] { UserPreferences.favouriteArtists }

    private func loadMovieHits() async {
        do {
            movieHits = try await APIClient.shared.movieHits(
                languages: preferredLanguages, artists: favouriteArtists
            )
            movieHitsError = nil
        } catch is CancellationError {
        } catch {
            if movieHits == nil { movieHitsError = error.localizedDescription }
        }
    }

    private func loadTrending() async {
        do {
            trending = try await APIClient.shared.trending(
                languages: preferredLanguages, artists: favouriteArtists
            )
            trendingError = nil
        } catch is CancellationError {
        } catch {
            if trending == nil { trendingError = error.localizedDescription }
        }
    }

    private func loadAlbums() async {
        do {
            albums = try await APIClient.shared.featuredAlbums(
                languages: preferredLanguages, artists: favouriteArtists
            )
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
