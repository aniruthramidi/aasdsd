import SwiftUI

@main
struct TunelySwiftApp: App {
    @StateObject private var player = PlayerStore()
    /// First launch shows onboarding (Get Started → favourite artists →
    /// preferred languages); finishing or skipping persists this flag
    /// in UserDefaults. Library → Reset onboarding flips it back.
    @AppStorage(UserPreferences.completedKey) private var hasCompletedOnboarding = false

    var body: some Scene {
        WindowGroup {
            Group {
                if hasCompletedOnboarding {
                    TabView {
                        HomeView()
                            .tabItem { Label("Home", systemImage: "house.fill") }

                        SearchView()
                            .tabItem { Label("Search", systemImage: "magnifyingglass") }

                        LyricsView()
                            .tabItem { Label("Lyrics", systemImage: "quote.bubble.fill") }

                        LibraryView()
                            .tabItem { Label("Library", systemImage: "music.note.list") }

                        ProfileView()
                            .tabItem { Label("Profile", systemImage: "person.crop.circle") }
                    }
                } else {
                    OnboardingView()
                }
            }
            .tint(Theme.accent)
            .preferredColorScheme(.dark)
            // Spotify PKCE redirect: tunely://spotify-callback?code=…
            .onOpenURL { url in
                SpotifyService.shared.handleCallback(url: url)
            }
            .environmentObject(player)
            .fullScreenCover(isPresented: $player.isPlayerPresented) {
                PlayerView()
                    .environmentObject(player)
            }
        }
    }
}
