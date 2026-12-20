import SwiftUI

@main
struct TunelySwiftApp: App {
    @StateObject private var player = PlayerStore()

    var body: some Scene {
        WindowGroup {
            TabView {
                HomeView()
                    .tabItem { Label("Home", systemImage: "house.fill") }

                SearchView()
                    .tabItem { Label("Search", systemImage: "magnifyingglass") }

                LibraryView()
                    .tabItem { Label("Library", systemImage: "music.note.list") }
            }
            .tint(Theme.accent)
            .preferredColorScheme(.dark)
            .environmentObject(player)
            .fullScreenCover(isPresented: $player.isPlayerPresented) {
                PlayerView()
                    .environmentObject(player)
            }
        }
    }
}
