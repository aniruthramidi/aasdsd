import SwiftUI

/// Search stays completely empty until the user types: no requests, no
/// suggestions, no placeholder results. Typing debounces, then searches
/// songs on the backend.
struct SearchView: View {
    @EnvironmentObject private var player: PlayerStore

    @State private var query = ""
    @State private var results: [Track] = []
    @State private var isSearching = false
    @State private var errorMessage: String?
    /// The query the current results belong to (so stale results never
    /// show under a different query).
    @State private var resultsQuery = ""

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        NavigationStack {
            Group {
                if trimmedQuery.isEmpty {
                    ContentUnavailableView(
                        "Search Tunely",
                        systemImage: "magnifyingglass",
                        description: Text("Type a song, artist or movie name to start searching.")
                    )
                } else if isSearching && resultsQuery != trimmedQuery {
                    VStack(spacing: 14) {
                        ProgressView()
                        Text("Searching for “\(trimmedQuery)”…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let errorMessage, resultsQuery == trimmedQuery {
                    VStack(spacing: 16) {
                        ContentUnavailableView(
                            "Search failed",
                            systemImage: "cloud.slash",
                            description: Text(errorMessage)
                        )
                        Button("Try Again") { Task { await search(trimmedQuery) } }
                            .buttonStyle(.borderedProminent)
                    }
                } else if results.isEmpty {
                    ContentUnavailableView.search(text: trimmedQuery)
                } else {
                    List(results) { track in
                        Button {
                            player.play(track, queue: results)
                        } label: {
                            TrackRow(track: track, isCurrent: player.current?.id == track.id)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(Theme.background)
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                }
            }
            .background(Theme.background)
            .navigationTitle("Search")
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Songs, artists, movies"
            )
            .autocorrectionDisabled()
            .task(id: trimmedQuery) {
                await debouncedSearch()
            }
        }
    }

    private func debouncedSearch() async {
        let query = trimmedQuery
        guard !query.isEmpty else {
            // Back to the empty state; forget previous results.
            results = []
            resultsQuery = ""
            errorMessage = nil
            isSearching = false
            return
        }
        // Debounce: `.task(id:)` cancels this when the query changes.
        try? await Task.sleep(for: .milliseconds(400))
        guard !Task.isCancelled else { return }
        await search(query)
    }

    private func search(_ query: String) async {
        isSearching = true
        errorMessage = nil
        do {
            let found = try await APIClient.shared.searchSongs(query: query)
            guard !Task.isCancelled else { return }
            results = found
            resultsQuery = query
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            results = []
            resultsQuery = query
            errorMessage = error.localizedDescription
        }
        isSearching = false
    }
}
