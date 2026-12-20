import Combine
import Foundation
import Security
import SpotifyWebAPI
import UIKit

/// One Spotify playlist / track / album, flattened for display.
///
/// Deliberately *not* Tunely's `Track`: a Spotify id is not a YouTube
/// video id, so these items can't go into Tunely's player. Tapping one
/// opens it in Spotify. (The Spotify Web API cannot stream full songs
/// inside a third-party app; its playback endpoints only remote-control
/// an already-active Spotify device and require Spotify Premium.)
struct SpotifyItem: Identifiable, Equatable {
    let id: String
    let title: String
    let subtitle: String
    let imageURL: URL?
    let externalURL: URL?
}

/// Spotify account linking via Peter-Schorn/SpotifyAPI
/// (https://github.com/Peter-Schorn/SpotifyAPI), using the Authorization
/// Code Flow with PKCE — the right flow for a mobile app, since it needs
/// no client secret in the app. Only the public client ID is configured,
/// in `Info.plist` under `SpotifyClientID` (see ios-native/README.md).
///
/// Guarded so the app builds and runs with no credentials: while the
/// client ID is still the placeholder, no API client is created,
/// `isConfigured` is false, and Profile shows setup instructions instead
/// of a broken Connect button.
@MainActor
final class SpotifyService: ObservableObject {
    static let shared = SpotifyService()

    /// Must match the redirect URI registered in the Spotify Developer
    /// Dashboard exactly (no trailing slash). The `tunely` URL scheme is
    /// declared in Info.plist.
    static let redirectURL = URL(string: "tunely://spotify-callback")!

    /// Read-only scopes: your playlists, your top tracks, your profile.
    /// No playback scopes — Tunely does not remote-control Spotify.
    private static let scopes: Set<Scope> = [
        .playlistReadPrivate,
        .playlistReadCollaborative,
        .userTopRead,
        .userReadPrivate,
    ]

    @Published private(set) var isConfigured = false
    @Published private(set) var isAuthorized = false
    @Published private(set) var isConnecting = false
    @Published private(set) var isLoadingLibrary = false
    @Published private(set) var isSearching = false
    @Published private(set) var displayName: String?
    @Published private(set) var playlists: [SpotifyItem] = []
    @Published private(set) var topTracks: [SpotifyItem] = []
    @Published private(set) var albumResults: [SpotifyItem] = []
    @Published var errorMessage: String?

    private var api: SpotifyAPI<AuthorizationCodeFlowPKCEManager>?
    private var cancellables: Set<AnyCancellable> = []
    /// PKCE verifier + state for the in-flight authorization request.
    /// Regenerated for every Connect attempt.
    private var codeVerifier: String?
    private var authorizationState: String?

    private init() {
        guard let clientID = Self.configuredClientID() else { return }
        isConfigured = true
        let api = SpotifyAPI(
            authorizationManager: AuthorizationCodeFlowPKCEManager(clientId: clientID)
        )
        self.api = api

        // Subscribe BEFORE restoring from the Keychain so the restore
        // itself updates `isAuthorized` (per the library's docs).
        api.authorizationManagerDidChange
            .receive(on: RunLoop.main)
            .sink { [weak self] in self?.authorizationDidChange() }
            .store(in: &cancellables)
        api.authorizationManagerDidDeauthorize
            .receive(on: RunLoop.main)
            .sink { [weak self] in self?.authorizationDidDeauthorize() }
            .store(in: &cancellables)

        if let data = KeychainStore.load(),
           let manager = try? JSONDecoder().decode(
               AuthorizationCodeFlowPKCEManager.self, from: data
           ) {
            api.authorizationManager = manager
        }
        if isAuthorized {
            Task { await refreshLibrary() }
        }
    }

    /// The client ID from Info.plist, or nil while it's still the
    /// placeholder / empty / an unexpanded build setting.
    private static func configuredClientID() -> String? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "SpotifyClientID")
            as? String else { return nil }
        let clientID = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clientID.isEmpty,
              !clientID.hasPrefix("$("),
              clientID != "YOUR_SPOTIFY_CLIENT_ID" else { return nil }
        return clientID
    }

    // MARK: - Connect / disconnect

    /// Opens Spotify's authorize page in the browser. Spotify redirects
    /// back to `tunely://spotify-callback`, which the app forwards to
    /// `handleCallback(url:)` via `onOpenURL`.
    func connect() {
        guard let api else {
            errorMessage = "Spotify isn't set up yet — add a client ID first (see README)."
            return
        }
        let verifier = String.randomURLSafe(length: 128)
        let state = String.randomURLSafe(length: 128)
        codeVerifier = verifier
        authorizationState = state
        guard let url = api.authorizationManager.makeAuthorizationURL(
            redirectURI: Self.redirectURL,
            codeChallenge: String.makeCodeChallenge(codeVerifier: verifier),
            state: state,
            scopes: Self.scopes
        ) else {
            errorMessage = "Couldn't create the Spotify authorization URL."
            return
        }
        errorMessage = nil
        isConnecting = true
        UIApplication.shared.open(url)
    }

    /// Returns true when the URL was Spotify's redirect back to us.
    @discardableResult
    func handleCallback(url: URL) -> Bool {
        guard url.scheme == Self.redirectURL.scheme,
              url.host == Self.redirectURL.host else { return false }
        guard let api, let codeVerifier, let authorizationState else {
            isConnecting = false
            return true
        }
        self.codeVerifier = nil
        self.authorizationState = nil
        api.authorizationManager.requestAccessAndRefreshTokens(
            redirectURIWithQuery: url,
            codeVerifier: codeVerifier,
            state: authorizationState
        )
        .receive(on: RunLoop.main)
        .sink(
            receiveCompletion: { [weak self] completion in
                guard let self else { return }
                self.isConnecting = false
                if case .failure(let error) = completion {
                    if let authError = error as? SpotifyAuthorizationError,
                       authError.accessWasDenied {
                        self.errorMessage = "Spotify authorization was denied."
                    } else {
                        self.errorMessage = "Couldn't connect Spotify: \(error.localizedDescription)"
                    }
                }
            },
            receiveValue: { [weak self] in
                self?.errorMessage = nil
                Task { await self?.refreshLibrary() }
            }
        )
        .store(in: &cancellables)
        return true
    }

    func disconnect() {
        api?.authorizationManager.deauthorize()
    }

    private func authorizationDidChange() {
        guard let api else { return }
        isAuthorized = api.authorizationManager.isAuthorized(for: Self.scopes)
            || api.authorizationManager.isAuthorized()
        // Persist (tokens included) in the Keychain — never UserDefaults.
        // The library refreshes the access token automatically and emits
        // this signal again, so re-saving here keeps storage current.
        if let data = try? JSONEncoder().encode(api.authorizationManager) {
            KeychainStore.save(data)
        }
    }

    private func authorizationDidDeauthorize() {
        isAuthorized = false
        isConnecting = false
        displayName = nil
        playlists = []
        topTracks = []
        albumResults = []
        KeychainStore.delete()
    }

    // MARK: - Library data

    /// Your Spotify profile name, playlists, and top tracks.
    func refreshLibrary() async {
        guard let api, isAuthorized, !isLoadingLibrary else { return }
        isLoadingLibrary = true
        defer { isLoadingLibrary = false }
        do {
            async let profile = Self.value(api.currentUserProfile())
            async let playlistPage = Self.value(api.currentUserPlaylists(limit: 20))
            async let topPage = Self.value(
                api.currentUserTopTracks(.mediumTerm, limit: 20)
            )
            let (user, playlistResult, topResult) = try await (profile, playlistPage, topPage)
            displayName = user.displayName ?? user.id
            playlists = playlistResult.items.map(Self.item(fromPlaylist:))
            topTracks = topResult.items.map(Self.item(fromTrack:))
            errorMessage = nil
        } catch {
            errorMessage = "Couldn't load your Spotify library: \(error.localizedDescription)"
        }
    }

    /// Official-album search on Spotify's catalogue. Requires being
    /// connected (every Web API request needs authorization), even
    /// though albums are public data.
    func searchAlbums(query: String) async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api, isAuthorized, !trimmed.isEmpty else { return }
        isSearching = true
        defer { isSearching = false }
        do {
            let result = try await Self.value(
                api.search(query: trimmed, categories: [.album], limit: 20)
            )
            albumResults = (result.albums?.items ?? []).map(Self.item(fromAlbum:))
            errorMessage = nil
        } catch {
            errorMessage = "Spotify album search failed: \(error.localizedDescription)"
        }
    }

    // MARK: - Mapping (SpotifyWebAPI models → display items)

    private static func item(
        fromPlaylist playlist: Playlist<PlaylistItemsReference>
    ) -> SpotifyItem {
        SpotifyItem(
            id: "playlist:\(playlist.id)",
            title: playlist.name,
            subtitle: playlist.owner?.displayName.map { "by \($0)" } ?? "Playlist",
            imageURL: playlist.images.first?.url,
            externalURL: playlist.externalURLs?["spotify"]
        )
    }

    private static func item(fromTrack track: SpotifyWebAPI.Track) -> SpotifyItem {
        SpotifyItem(
            id: "track:\(track.id ?? track.uri ?? track.name)",
            title: track.name,
            subtitle: (track.artists ?? []).map(\.name).joined(separator: ", "),
            imageURL: track.album?.images?.first?.url,
            externalURL: track.externalURLs?["spotify"]
        )
    }

    private static func item(fromAlbum album: Album) -> SpotifyItem {
        let artists = (album.artists ?? []).map(\.name).joined(separator: ", ")
        let year = album.releaseDate.map { String($0.prefix(4)) }
        return SpotifyItem(
            id: "album:\(album.id ?? album.uri ?? album.name)",
            title: album.name,
            subtitle: [artists, year].compactMap { $0 }.filter { !$0.isEmpty }
                .joined(separator: " • "),
            imageURL: album.images?.first?.url,
            externalURL: album.externalURLs?["spotify"]
        )
    }

    /// Bridge a one-shot Combine publisher to async/await.
    private static func value<T>(
        _ publisher: AnyPublisher<T, Error>
    ) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            var cancellable: AnyCancellable?
            var resumed = false
            cancellable = publisher.first().sink(
                receiveCompletion: { completion in
                    guard !resumed else { return }
                    resumed = true
                    if case .failure(let error) = completion {
                        continuation.resume(throwing: error)
                    }
                    cancellable?.cancel()
                },
                receiveValue: { value in
                    guard !resumed else { return }
                    resumed = true
                    continuation.resume(returning: value)
                    cancellable?.cancel()
                }
            )
        }
    }
}

/// Minimal Keychain storage for the encoded Spotify authorization
/// manager (access + refresh tokens). One generic-password item.
private enum KeychainStore {
    private static let service = "com.tunely.spotify-auth"
    private static let account = "authorizationManager"

    private static var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func save(_ data: Data) {
        delete()
        var query = baseQuery
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(query as CFDictionary, nil)
    }

    static func load() -> Data? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else {
            return nil
        }
        return result as? Data
    }

    static func delete() {
        SecItemDelete(baseQuery as CFDictionary)
    }
}
