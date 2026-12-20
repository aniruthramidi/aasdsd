import SwiftUI

/// Onboarding choices, persisted in `UserDefaults`.
///
/// `completedKey` doubles as the `@AppStorage` key the app root and
/// Library observe, so finishing or resetting onboarding swaps the
/// whole UI without any extra wiring. Home reads the artists/languages
/// from here on every load and passes them to the API as
/// `artists` / `languages` params.
enum UserPreferences {
    static let completedKey = "tunely.onboarding.completed"
    private static let artistsKey = "tunely.onboarding.favouriteArtists"
    private static let languagesKey = "tunely.onboarding.preferredLanguages"

    static let allLanguages = [
        "Hindi", "Telugu", "Tamil", "Punjabi", "English",
        "Malayalam", "Kannada", "Bengali", "Marathi",
    ]

    static let suggestedArtists = [
        "Arijit Singh", "Anirudh Ravichander", "Shreya Ghoshal",
        "Sid Sriram", "Diljit Dosanjh", "A. R. Rahman", "Pritam",
        "Jonita Gandhi", "Badshah", "Taylor Swift", "Ed Sheeran",
        "The Weeknd",
    ]

    static var favouriteArtists: [String] {
        UserDefaults.standard.stringArray(forKey: artistsKey) ?? []
    }

    static var preferredLanguages: [String] {
        UserDefaults.standard.stringArray(forKey: languagesKey) ?? []
    }

    static func complete(favouriteArtists: [String], preferredLanguages: [String]) {
        let defaults = UserDefaults.standard
        defaults.set(favouriteArtists, forKey: artistsKey)
        defaults.set(preferredLanguages, forKey: languagesKey)
        defaults.set(true, forKey: completedKey)
    }

    /// Forget the choices and show onboarding again (Library → Reset).
    static func reset() {
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: artistsKey)
        defaults.removeObject(forKey: languagesKey)
        defaults.set(false, forKey: completedKey)
    }
}

/// First-launch flow: Get Started → favourite artists → preferred
/// languages. Every step can be skipped; skipping the last step (or
/// tapping Finish) persists whatever was picked and enters the app.
struct OnboardingView: View {
    @AppStorage(UserPreferences.completedKey) private var hasCompletedOnboarding = false

    private enum Step { case welcome, artists, languages }
    @State private var step: Step = .welcome
    @State private var selectedArtists: Set<String> = []
    @State private var selectedLanguages: Set<String> = []

    var body: some View {
        Group {
            switch step {
            case .welcome:
                welcomeStep
            case .artists:
                ArtistPickerStep(selected: $selectedArtists) {
                    step = .languages
                }
            case .languages:
                languageStep
            }
        }
        .background(Theme.background)
        .animation(.easeInOut(duration: 0.25), value: step)
    }

    // MARK: - Step 1: Get Started (logo / name / button only)

    private var welcomeStep: some View {
        VStack(spacing: 28) {
            Spacer()
            Image(systemName: "music.note")
                .font(.system(size: 56, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 120, height: 120)
                .background(
                    LinearGradient(
                        colors: [Theme.accent, Theme.secondary],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    in: RoundedRectangle(cornerRadius: 28, style: .continuous)
                )
                .accessibilityHidden(true)
            Text("Tunely")
                .font(.largeTitle.weight(.heavy))
                .foregroundStyle(.white)
            Spacer()
            Button {
                step = .artists
            } label: {
                Text("Get Started")
                    .font(.headline)
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .background(.white, in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 32)
    }

    // MARK: - Step 3: Preferred languages

    private var languageStep: some View {
        VStack(alignment: .leading, spacing: 20) {
            stepHeader(
                title: "Languages you love",
                subtitle: "We'll tune Home towards music in these languages."
            )
            FlowLayout(spacing: 10) {
                ForEach(UserPreferences.allLanguages, id: \.self) { language in
                    SelectableChip(
                        title: language,
                        isSelected: selectedLanguages.contains(language)
                    ) {
                        selectedLanguages = toggling(language, in: selectedLanguages)
                    }
                }
            }
            Spacer()
            footerButtons(
                primaryTitle: "Finish",
                onPrimary: finish,
                onSkip: finish
            )
        }
        .padding(.horizontal, 24)
        .padding(.top, 32)
        .padding(.bottom, 32)
    }

    private func finish() {
        // Keep the canonical language order, not tap order.
        let languages = UserPreferences.allLanguages.filter { selectedLanguages.contains($0) }
        UserPreferences.complete(
            favouriteArtists: selectedArtists.sorted(),
            preferredLanguages: languages
        )
        hasCompletedOnboarding = true
    }
}

// MARK: - Step 2: Favourite artists

/// Suggested-artist chips plus live artist search
/// (`GET /api/search?filter=artists`), both multi-select.
private struct ArtistPickerStep: View {
    @Binding var selected: Set<String>
    let onContinue: () -> Void

    @State private var query = ""
    @State private var results: [Track] = []
    @State private var isSearching = false
    @State private var errorMessage: String?

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            stepHeader(
                title: "Pick your favourite artists",
                subtitle: "Search or tap a few suggestions — Home will lean their way."
            )

            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                TextField("Search artists", text: $query)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(Theme.card, in: Capsule())

            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !selected.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Selected")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.secondary)
                            FlowLayout(spacing: 10) {
                                ForEach(selected.sorted(), id: \.self) { name in
                                    SelectableChip(title: name, isSelected: true) {
                                        selected = toggling(name, in: selected)
                                    }
                                }
                            }
                        }
                    }

                    if trimmedQuery.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Suggested")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.secondary)
                            FlowLayout(spacing: 10) {
                                ForEach(UserPreferences.suggestedArtists, id: \.self) { name in
                                    SelectableChip(
                                        title: name,
                                        isSelected: selected.contains(name)
                                    ) {
                                        selected = toggling(name, in: selected)
                                    }
                                }
                            }
                        }
                    } else if isSearching {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("Searching artists…")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    } else if let errorMessage {
                        ErrorCard(message: errorMessage) {
                            Task { await search(trimmedQuery) }
                        }
                    } else if results.isEmpty {
                        Text("No artists found for “\(trimmedQuery)”.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } else {
                        VStack(spacing: 4) {
                            ForEach(results) { artist in
                                artistRow(artist)
                            }
                        }
                    }
                }
                .padding(.bottom, 8)
            }

            footerButtons(
                primaryTitle: "Continue",
                onPrimary: onContinue,
                onSkip: onContinue
            )
        }
        .padding(.horizontal, 24)
        .padding(.top, 32)
        .padding(.bottom, 32)
        .task(id: trimmedQuery) {
            await debouncedSearch()
        }
    }

    private func artistRow(_ artist: Track) -> some View {
        let isSelected = selected.contains(artist.title)
        return Button {
            selected = toggling(artist.title, in: selected)
        } label: {
            HStack(spacing: 12) {
                ArtworkView(url: artist.thumbnailURL, cornerRadius: 22)
                    .frame(width: 44, height: 44)
                Text(artist.title)
                    .font(.body.weight(isSelected ? .semibold : .regular))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(isSelected ? Theme.spotifyGreen : .secondary)
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(artist.title)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func debouncedSearch() async {
        let query = trimmedQuery
        guard !query.isEmpty else {
            results = []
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
            let found = try await APIClient.shared.searchArtists(query: query)
            guard !Task.isCancelled, trimmedQuery == query else { return }
            results = found
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, trimmedQuery == query else { return }
            results = []
            errorMessage = error.localizedDescription
        }
        isSearching = false
    }
}

// MARK: - Shared pieces

private func stepHeader(title: String, subtitle: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
        Text(title)
            .font(.title.weight(.heavy))
            .foregroundStyle(.white)
        Text(subtitle)
            .font(.subheadline)
            .foregroundStyle(.secondary)
    }
}

private func footerButtons(
    primaryTitle: String,
    onPrimary: @escaping () -> Void,
    onSkip: @escaping () -> Void
) -> some View {
    VStack(spacing: 12) {
        Button(action: onPrimary) {
            Text(primaryTitle)
                .font(.headline)
                .foregroundStyle(.black)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(.white, in: Capsule())
        }
        .buttonStyle(.plain)
        Button("Skip", action: onSkip)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
    }
}

/// Pure toggle (no `inout` into `@State` from escaping chip closures).
private func toggling(_ value: String, in selection: Set<String>) -> Set<String> {
    var selection = selection
    if selection.contains(value) {
        selection.remove(value)
    } else {
        selection.insert(value)
    }
    return selection
}

/// Multi-select pill: white when picked (with a check), card-grey otherwise.
private struct SelectableChip: View {
    let title: String
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.caption.weight(.bold))
                }
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(isSelected ? .black : .white)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(isSelected ? .white : Theme.card, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// Left-aligned wrapping layout for chips of varying widths.
private struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > maxWidth {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
        let width = maxWidth == .infinity ? max(x - spacing, 0) : maxWidth
        return CGSize(width: width, height: y + rowHeight)
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
