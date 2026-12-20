import SwiftUI

/// Library is a placeholder for now — there is no account linking in the
/// native app yet, so there are no playlists or liked songs to show.
/// Instead of fake data it shows a real empty state, plus the songs
/// actually played this session once there are any.
struct LibraryView: View {
    @EnvironmentObject private var player: PlayerStore

    var body: some View {
        NavigationStack {
            Group {
                if player.recentlyPlayed.isEmpty {
                    ContentUnavailableView {
                        Label("Your library is empty", systemImage: "music.note.list")
                    } description: {
                        Text(
                            "Playlists and liked songs will live here once account "
                            + "linking comes to the native app. Songs you play will "
                            + "show up here as recently played."
                        )
                    }
                } else {
                    List {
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
                                "Playlists and liked songs will appear here once "
                                + "account linking comes to the native app."
                            )
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .listRowBackground(Theme.background)
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                }
            }
            .background(Theme.background)
            .navigationTitle("Library")
        }
    }
}
