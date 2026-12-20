import SwiftUI

/// Profile tab, mirroring the Expo app's Profile screen: Discord linking
/// (status / link / unlink / presence toggle) and Spotify connecting.
/// Both are opt-in and honest about their limits — see the notes in each
/// section.
struct ProfileView: View {
    var body: some View {
        NavigationStack {
            List {
                AudioDiagnosticsSection()
                DiscordSection()
                SpotifySection()
                TidalSection()
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("Profile")
        }
    }
}

// MARK: - Discord

/// Discord linking is server-side OAuth on the Tunely backend
/// (`/api/discord/status`, `/start`, `/unlink`); the app never sees
/// Discord tokens. The presence toggle is stored on-device, like the
/// Expo app, and turning it off sends one final "paused" report so a
/// stale now-playing doesn't linger.
///
/// Honest note: linking here only controls *whether* your playback is
/// shared. Actually showing Rich Presence on your Discord profile needs
/// the desktop companion (`discord-presence/` in the repo) running on
/// the same computer as the Discord desktop app — Discord only accepts
/// presence over a local IPC socket, so a phone can't set it alone.
private struct DiscordSection: View {
    @EnvironmentObject private var player: PlayerStore
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    @AppStorage("tunely.discord.presenceEnabled")
    private var presenceEnabled = true

    @State private var status: DiscordStatus?
    @State private var isLoading = false
    @State private var isWorking = false
    @State private var errorMessage: String?
    @State private var isConfirmingUnlink = false

    var body: some View {
        Section {
            HStack(spacing: 12) {
                avatar
                VStack(alignment: .leading, spacing: 2) {
                    Text("Discord").font(.headline)
                    Text(statusLabel)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if isLoading {
                    ProgressView()
                } else {
                    Button {
                        Task { await refresh() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("Refresh Discord status")
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(Theme.background)

            if status?.configured == false {
                Text(
                    "Discord linking isn't set up on the Tunely backend yet "
                    + "(no Discord application configured there)."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)
                .listRowBackground(Theme.background)
            } else if status?.linked == true {
                Toggle("Share what I'm playing", isOn: $presenceEnabled)
                    .onChange(of: presenceEnabled) { _, enabled in
                        reportPresence(isPlaying: enabled && player.isPlaying)
                    }
                    .listRowBackground(Theme.background)
                Button(role: .destructive) {
                    isConfirmingUnlink = true
                } label: {
                    Label("Unlink Discord", systemImage: "link.badge.minus")
                }
                .disabled(isWorking)
                .listRowBackground(Theme.background)
            } else {
                Button {
                    Task { await link() }
                } label: {
                    Label(
                        isWorking ? "Opening Discord…" : "Link Discord",
                        systemImage: "link"
                    )
                }
                .disabled(isWorking || status == nil)
                .listRowBackground(Theme.background)
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .listRowBackground(Theme.background)
            }

            Text(
                "Rich Presence shows on your Discord profile only while the "
                + "Tunely desktop companion (discord-presence/) is running on "
                + "the same computer as the Discord desktop app. Discord "
                + "accepts presence only over a local connection, so this "
                + "phone can't set it by itself — linking here just controls "
                + "whether your playback is shared."
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
            .listRowBackground(Theme.background)
        } header: {
            Text("Discord Rich Presence")
        }
        .task { await refresh() }
        // Keep the backend's now-playing (and thus the desktop
        // companion's Rich Presence) in sync while this tab exists.
        .onChange(of: player.current?.id) { _, _ in
            if presenceEnabled { reportPresence(isPlaying: player.isPlaying) }
        }
        .onChange(of: player.isPlaying) { _, isPlaying in
            if presenceEnabled { reportPresence(isPlaying: isPlaying) }
        }
        .onChange(of: scenePhase) { _, phase in
            // Coming back from the browser after linking.
            if phase == .active { Task { await refresh() } }
        }
        .confirmationDialog(
            "Unlink Discord?",
            isPresented: $isConfirmingUnlink,
            titleVisibility: .visible
        ) {
            Button("Unlink", role: .destructive) { Task { await unlink() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Tunely will stop sharing what you're playing to Discord.")
        }
    }

    @ViewBuilder
    private var avatar: some View {
        if let avatarURL = status?.avatarURL {
            AsyncImage(url: avatarURL) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFill()
                } else {
                    discordGlyph
                }
            }
            .frame(width: 44, height: 44)
            .clipShape(Circle())
        } else {
            discordGlyph
        }
    }

    private var discordGlyph: some View {
        ZStack {
            Circle().fill(Theme.surfaceElevated)
            Image(systemName: "bubble.left.and.bubble.right.fill")
                .foregroundStyle(Theme.accent)
        }
        .frame(width: 44, height: 44)
    }

    private var statusLabel: String {
        guard let status else {
            return errorMessage == nil ? "Checking…" : "Couldn't check status"
        }
        if status.configured == false { return "Not set up on the backend" }
        if status.linked { return "Linked as \(status.displayLabel)" }
        return "Not linked"
    }

    private func refresh() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            status = try await APIClient.shared.discordStatus()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func link() async {
        isWorking = true
        defer { isWorking = false }
        do {
            let url = try await APIClient.shared.discordStartURL()
            openURL(url)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func unlink() async {
        isWorking = true
        defer { isWorking = false }
        do {
            try await APIClient.shared.discordUnlink()
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func reportPresence(isPlaying: Bool) {
        guard status?.linked == true, let track = player.current else { return }
        let position = player.positionSeconds
        Task {
            await APIClient.shared.discordReportPresence(
                track: track, isPlaying: isPlaying, positionSeconds: position
            )
        }
    }
}

// MARK: - Spotify

/// Connect Spotify (PKCE via Peter-Schorn/SpotifyAPI) to see your
/// playlists and top tracks and to search Spotify's official albums.
/// Tapping an item opens it in Spotify.
///
/// Honest note: the Spotify Web API does not stream full songs inside
/// third-party apps. Its playback endpoints only remote-control an
/// already-active Spotify device and require Spotify Premium, so
/// Tunely makes no in-app Spotify playback claim — playback here stays
/// the preview / YouTube embed you already know.
private struct SpotifySection: View {
    @ObservedObject private var spotify = SpotifyService.shared
    @Environment(\.openURL) private var openURL
    @State private var albumQuery = ""
    @State private var isConfirmingDisconnect = false

    var body: some View {
        Section {
            HStack(spacing: 12) {
                ZStack {
                    Circle().fill(Theme.surfaceElevated)
                    Image(systemName: "music.note")
                        .foregroundStyle(Theme.spotifyGreen)
                }
                .frame(width: 44, height: 44)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Spotify").font(.headline)
                    Text(statusLabel)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if spotify.isConnecting || spotify.isLoadingLibrary {
                    ProgressView()
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(Theme.background)

            if !spotify.isConfigured {
                Text(
                    "Not set up yet. Create an app at "
                    + "developer.spotify.com/dashboard, add the redirect URI "
                    + "tunely://spotify-callback, and put its client ID in "
                    + "Info.plist (SpotifyClientID). Steps are in "
                    + "ios-native/README.md. No client secret is needed."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)
                .listRowBackground(Theme.background)
            } else if spotify.isAuthorized {
                Button {
                    Task { await spotify.refreshLibrary() }
                } label: {
                    Label("Refresh playlists & top tracks", systemImage: "arrow.clockwise")
                }
                .disabled(spotify.isLoadingLibrary)
                .listRowBackground(Theme.background)

                itemRows(title: "Your playlists", items: spotify.playlists)
                itemRows(title: "Your top tracks", items: spotify.topTracks)

                HStack {
                    TextField("Search Spotify albums", text: $albumQuery)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { searchAlbums() }
                    if spotify.isSearching {
                        ProgressView()
                    } else {
                        Button("Search", action: searchAlbums)
                            .disabled(albumQuery.trimmingCharacters(
                                in: .whitespaces).isEmpty)
                    }
                }
                .listRowBackground(Theme.background)
                itemRows(title: "Albums", items: spotify.albumResults)

                Button(role: .destructive) {
                    isConfirmingDisconnect = true
                } label: {
                    Label("Disconnect Spotify", systemImage: "link.badge.minus")
                }
                .listRowBackground(Theme.background)
            } else {
                Button {
                    spotify.connect()
                } label: {
                    Label(
                        spotify.isConnecting ? "Waiting for Spotify…" : "Connect Spotify",
                        systemImage: "link"
                    )
                }
                .disabled(spotify.isConnecting)
                .listRowBackground(Theme.background)
            }

            if let errorMessage = spotify.errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .listRowBackground(Theme.background)
            }

            Text(
                "Spotify here is for your playlists, top tracks, and album "
                + "search — tapping an item opens it in Spotify. The Spotify "
                + "Web API can't play full songs inside Tunely: its playback "
                + "controls only remote-control an active Spotify device and "
                + "need Spotify Premium."
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
            .listRowBackground(Theme.background)
        } header: {
            Text("Spotify")
        }
        .confirmationDialog(
            "Disconnect Spotify?",
            isPresented: $isConfirmingDisconnect,
            titleVisibility: .visible
        ) {
            Button("Disconnect", role: .destructive) { spotify.disconnect() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your Spotify playlists and top tracks will no longer show here.")
        }
    }

    private var statusLabel: String {
        if !spotify.isConfigured { return "Needs a Spotify client ID" }
        if spotify.isAuthorized {
            return spotify.displayName.map { "Connected as \($0)" } ?? "Connected"
        }
        return "Not connected"
    }

    @ViewBuilder
    private func itemRows(title: String, items: [SpotifyItem]) -> some View {
        if !items.isEmpty {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .listRowBackground(Theme.background)
            ForEach(items) { item in
                Button {
                    if let url = item.externalURL { openURL(url) }
                } label: {
                    HStack(spacing: 12) {
                        ArtworkView(url: item.imageURL, cornerRadius: 6)
                            .frame(width: 44, height: 44)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title).lineLimit(1)
                            if !item.subtitle.isEmpty {
                                Text(item.subtitle)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.forward.app")
                            .foregroundStyle(.secondary)
                    }
                }
                .buttonStyle(.plain)
                .listRowBackground(Theme.background)
            }
        }
    }

    private func searchAlbums() {
        Task { await spotify.searchAlbums(query: albumQuery) }
    }
}

// MARK: - Audio diagnostics

/// "Test sound" + audio-session state, so a silent phone can be told
/// apart from a broken stream: if the tone plays, output/session are
/// fine and the issue is the track's preview/audio URL.
private struct AudioDiagnosticsSection: View {
    @EnvironmentObject private var player: PlayerStore

    var body: some View {
        Section {
            Button {
                player.playTestSound()
            } label: {
                Label("Test sound", systemImage: "speaker.wave.2.fill")
                    .font(.headline)
            }
            .listRowBackground(Theme.background)
            Text(player.audioSessionInfo)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .listRowBackground(Theme.background)
            Text(
                "App volume: \(Int(player.volume * 100))%"
                + (player.testSoundPlayed ? " · Test tone played" : "")
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
            .listRowBackground(Theme.background)
            if let error = player.lastPlaybackError {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .listRowBackground(Theme.background)
            }
            Text(
                "Playback uses the .playback audio session, so it plays "
                + "even with the silent switch on. If Test sound is "
                + "silent, check the phone volume and output route."
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
            .listRowBackground(Theme.background)
        } header: {
            Text("Audio")
        }
    }
}

// MARK: - TIDAL

/// TIDAL linking is server-side device OAuth on the Tunely backend
/// (`/api/tidal/*`); the app never sees TIDAL tokens. Metadata only:
/// playlists/search rows open in TIDAL ("Open in TIDAL") — Tunely
/// does not play TIDAL audio.
private struct TidalSection: View {
    @Environment(\.openURL) private var openURL

    @State private var status: TidalStatus?
    @State private var playlists: [TidalItem] = []
    @State private var isWorking = false
    @State private var pendingCode: String?
    @State private var errorMessage: String?

    var body: some View {
        Section {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("TIDAL").font(.headline)
                    Text(statusLabel)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if isWorking { ProgressView() }
            }
            .padding(.vertical, 4)
            .listRowBackground(Theme.background)

            if status?.linked == true {
                ForEach(playlists.prefix(10)) { item in
                    Button {
                        if let url = item.tidalURL { openURL(url) }
                    } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.title).foregroundStyle(.primary)
                                if let artist = item.artist {
                                    Text(artist)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            Text("Open in TIDAL")
                                .font(.caption)
                                .foregroundStyle(Theme.accent)
                        }
                    }
                    .listRowBackground(Theme.background)
                }
                Button(role: .destructive) {
                    Task { await disconnect() }
                } label: {
                    Label("Disconnect TIDAL", systemImage: "link.badge.minus")
                }
                .disabled(isWorking)
                .listRowBackground(Theme.background)
            } else {
                if let pendingCode {
                    Text("Code: \(pendingCode) — approve in the browser, then tap Check.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Theme.background)
                    Button {
                        Task { await check() }
                    } label: {
                        Label("Check TIDAL login", systemImage: "checkmark.circle")
                    }
                    .disabled(isWorking)
                    .listRowBackground(Theme.background)
                }
                Button {
                    Task { await connect() }
                } label: {
                    Label("Connect TIDAL", systemImage: "link")
                }
                .disabled(isWorking || status == nil)
                .listRowBackground(Theme.background)
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .listRowBackground(Theme.background)
            }

            Text("Songs open in TIDAL — Tunely does not play TIDAL audio.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .listRowBackground(Theme.background)
        } header: {
            Text("TIDAL")
        }
        .task { await refresh() }
    }

    private var statusLabel: String {
        guard let status else { return "Checking…" }
        if status.configured == false { return "Not set up on the backend" }
        if status.linked {
            return status.username.map { "Linked as \($0)" } ?? "Linked"
        }
        return "Not linked"
    }

    private func refresh() async {
        do {
            status = try await APIClient.shared.tidalStatus()
            errorMessage = nil
            if status?.linked == true {
                playlists = (try? await APIClient.shared.tidalPlaylists()) ?? []
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func connect() async {
        isWorking = true
        defer { isWorking = false }
        do {
            let start = try await APIClient.shared.tidalLoginStart()
            pendingCode = start.userCode
            if let url = start.verificationURL { openURL(url) }
            // Poll check until linked or the code expires.
            let deadline = Date().addingTimeInterval(TimeInterval(start.expiresIn))
            while Date() < deadline {
                try? await Task.sleep(
                    nanoseconds: UInt64(max(3, start.interval)) * 1_000_000_000)
                let check = try await APIClient.shared.tidalLoginCheck()
                if check.linked {
                    status = check
                    pendingCode = nil
                    await refresh()
                    return
                }
            }
            errorMessage = "TIDAL login expired. Tap Connect TIDAL to try again."
            pendingCode = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func check() async {
        isWorking = true
        defer { isWorking = false }
        do {
            status = try await APIClient.shared.tidalLoginCheck()
            if status?.linked == true {
                pendingCode = nil
                await refresh()
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func disconnect() async {
        isWorking = true
        defer { isWorking = false }
        do {
            try await APIClient.shared.tidalLogout()
            playlists = []
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
