import SwiftUI

/// Library is a placeholder for now — there is no account linking in the
/// native app yet, so there are no playlists or liked songs to show.
/// Instead of fake data it shows a real empty state, plus the songs
/// actually played this session once there are any. It also hosts the
/// onboarding preferences (favourite artists / preferred languages)
/// and the reset that runs onboarding again.
struct LibraryView: View {
    @EnvironmentObject private var player: PlayerStore
    @AppStorage(UserPreferences.completedKey) private var hasCompletedOnboarding = false
    @State private var isConfirmingReset = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink {
                        FreeMusicView()
                    } label: {
                        Label("Free Music", systemImage: "leaf.fill")
                            .font(.headline)
                    }
                    Text("Full songs · Creative Commons & public domain")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Theme.background)
                }
                if player.recentlyPlayed.isEmpty {
                    Section {
                        VStack(alignment: .leading, spacing: 8) {
                            Label("Your library is empty", systemImage: "music.note.list")
                                .font(.headline)
                            Text(
                                "Connect Spotify or link Discord in the Profile tab. "
                                + "Songs you play will "
                                + "show up here as recently played."
                            )
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 8)
                        .listRowBackground(Theme.background)
                    }
                } else {
                    Section("Recently Played") {
                        ForEach(player.recentlyPlayed) { track in
                            Button {
                                player.play(track, queue: player.recentlyPlayed)
                            } label: {
                                TrackRow(
                                    track: track,
                                    isCurrent: player.current?.id == track.id
                                )
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(Theme.background)
                        }
                    }
                    Section {
                        Text(
                            "Connect Spotify or link Discord in the Profile tab."
                        )
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Theme.background)
                    }
                }

                Section("Preferences") {
                    preferenceRow(
                        title: "Favourite artists",
                        values: UserPreferences.favouriteArtists
                    )
                    preferenceRow(
                        title: "Preferred languages",
                        values: UserPreferences.preferredLanguages
                    )
                    Button(role: .destructive) {
                        isConfirmingReset = true
                    } label: {
                        Label("Reset onboarding", systemImage: "arrow.counterclockwise")
                    }
                    .listRowBackground(Theme.background)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("Library")
            .confirmationDialog(
                "Reset onboarding?",
                isPresented: $isConfirmingReset,
                titleVisibility: .visible
            ) {
                Button("Reset and start over", role: .destructive) {
                    UserPreferences.reset()
                    hasCompletedOnboarding = false
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Your favourite artists and preferred languages will be cleared, and onboarding will run again.")
            }
        }
    }

    private func preferenceRow(title: String, values: [String]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.body)
            Text(values.isEmpty ? "None picked yet" : values.joined(separator: ", "))
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
        .listRowBackground(Theme.background)
    }
}
