import SwiftUI

/// Free Music: full Creative Commons / public-domain songs from
/// Openverse, Internet Archive, ccMixter, Freesound and Musopen,
/// played in full via `PlayerStore` (direct audio file). Napster /
/// 7digital are licensed preview/metadata sources and show their
/// disabled reason until partnership keys are set on the backend.
/// Every row shows its licence.
struct FreeMusicView: View {
    @EnvironmentObject private var player: PlayerStore

    private let sources: [(key: String, label: String)] = [
        ("all", "All"), ("openverse", "Openverse"),
        ("archive", "Archive"), ("ccmixter", "ccMixter"),
        ("freesound", "Freesound"), ("musopen", "Musopen"),
        ("napster", "Napster"), ("7digital", "7digital"),
    ]

    @State private var source = "all"
    @State private var query = ""
    @State private var tracks: [Track] = []
    @State private var errors: [String: String] = [:]
    @State private var isLoading = true
    @State private var loadError: String?

    var body: some View {
        List {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(sources, id: \.key) { item in
                            Button(item.label) {
                                source = item.key
                                Task { await load() }
                            }
                            .buttonStyle(.bordered)
                            .tint(source == item.key ? Theme.accent : .gray)
                        }
                    }
                }
                .listRowBackground(Theme.background)
            }

            if let message = errors[source] ?? loadError {
                Section {
                    Label(message, systemImage: "lock.fill")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Theme.background)
                }
            }

            if isLoading {
                Section {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text("Searching free sources…")
                            .foregroundStyle(.secondary)
                    }
                    .listRowBackground(Theme.background)
                }
            } else if tracks.isEmpty {
                Section {
                    Text(
                        "No free tracks found. Try another search or source — "
                        + "Free Music only lists Creative Commons / "
                        + "public-domain tracks with full audio."
                    )
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .listRowBackground(Theme.background)
                }
            } else {
                Section("Full songs · CC / public domain") {
                    ForEach(tracks) { track in
                        Button {
                            guard track.audioURL != nil else { return }
                            player.play(
                                track,
                                queue: tracks.filter { $0.audioURL != nil }
                            )
                        } label: {
                            TrackRow(
                                track: track,
                                isCurrent: player.current?.id == track.id
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(track.audioURL == nil)
                        .listRowBackground(Theme.background)
                    }
                }
                if !errors.isEmpty, source == "all" {
                    Section {
                        Text(
                            "Some sources unavailable: "
                            + errors.keys.sorted().joined(separator: ", ")
                        )
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Theme.background)
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .navigationTitle("Free Music")
        .searchable(text: $query, prompt: "Search free music")
        .onSubmit(of: .search) { Task { await load() } }
        .task { await load() }
    }

    private func load() async {
        isLoading = true
        loadError = nil
        do {
            let result = try await APIClient.shared.freeMusicSearch(
                source: source, query: query
            )
            tracks = result.tracks
            errors = result.errors
        } catch {
            tracks = []
            errors = [:]
            loadError = error.localizedDescription
        }
        isLoading = false
    }
}
