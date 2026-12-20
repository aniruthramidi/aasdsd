import SwiftUI

/// Colours matching the Expo app's theme (`src/theme/tokens.ts`):
/// deep green-black background, translucent glass surfaces, Tunely green.
enum Theme {
    static let background = Color(red: 0.04, green: 0.055, blue: 0.043)    // #0A0E0B
    static let spotifyGreen = Color(red: 0.11, green: 0.73, blue: 0.33)     // #1DB954, active/play only
    static let card = Color(red: 0.16, green: 0.16, blue: 0.16)             // #2A2A2A
    static let surface = Color(red: 0.11, green: 0.11, blue: 0.12)        // #1C1C1E
    static let surfaceElevated = Color(red: 0.17, green: 0.17, blue: 0.18) // #2C2C2E
    static let accent = spotifyGreen                                       // #1DB954
    static let secondary = Color(red: 0.75, green: 0.35, blue: 0.95)       // #BF5AF2
    static let glassBorder = Color.white.opacity(0.18)
}

/// Tunely's own glass card: system material, hairline highlight, soft shadow.
struct GlassCard: ViewModifier {
    var cornerRadius: CGFloat = 28
    func body(content: Content) -> some View {
        content
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(Theme.glassBorder, lineWidth: 0.5)
            )
            .shadow(color: .black.opacity(0.35), radius: 18, y: 10)
    }
}

extension View {
    func glassCard(cornerRadius: CGFloat = 28) -> some View {
        modifier(GlassCard(cornerRadius: cornerRadius))
    }
}

/// Square artwork with a graceful placeholder while loading / when the
/// backend has no thumbnail for the item.
struct ArtworkView: View {
    let url: URL?
    var cornerRadius: CGFloat = 14

    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            ZStack {
                LinearGradient(
                    colors: [Theme.surfaceElevated, Theme.surface],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                Image(systemName: "music.note")
                    .font(.system(size: max(16, side * 0.32)))
                    .foregroundStyle(.white.opacity(0.35))
                if let url {
                    AsyncImage(url: url) { phase in
                        if let image = phase.image {
                            image
                                .resizable()
                                .scaledToFill()
                                .frame(width: side, height: side)
                                .clipped()
                        }
                    }
                }
            }
            .frame(width: side, height: side)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
        .aspectRatio(1, contentMode: .fit)
    }
}

/// One tappable song row, used by Home, Search, Library and track lists.
struct TrackRow: View {
    let track: Track
    var index: Int? = nil
    var isCurrent: Bool = false

    var body: some View {
        HStack(spacing: 12) {
            if let index {
                Text("\(index + 1)")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 24, alignment: .trailing)
            }
            ArtworkView(url: track.thumbnailURL, cornerRadius: 14)
                .frame(width: 52, height: 52)
            VStack(alignment: .leading, spacing: 2) {
                Text(track.title)
                    .font(.body.weight(isCurrent ? .bold : .regular))
                    .foregroundStyle(isCurrent ? Theme.accent : .primary)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            if isCurrent {
                Image(systemName: "speaker.wave.2.fill")
                    .foregroundStyle(Theme.accent)
            } else if let duration = track.durationDisplay {
                Text(duration)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
    }

    private var subtitle: String {
        if track.isFreeMusic, let license = track.license {
            return "\(track.artistDisplay) · \(license)"
                + (track.previewOnly ? " · preview" : " · full song")
        }
        if let album = track.albumTitle, !album.isEmpty {
            return "\(track.artistDisplay) · \(album)"
        }
        return track.artistDisplay
    }
}

struct SectionHeader: View {
    let title: String
    var subtitle: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.title3.weight(.bold))
            if let subtitle {
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Inline, retryable error for a single Home section — one failed
/// endpoint should not blank the whole screen.
struct ErrorCard: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "cloud.slash")
                .foregroundStyle(.orange)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Retry", action: retry)
                .font(.subheadline.weight(.semibold))
        }
        .padding(14)
        .glassCard(cornerRadius: 24)
    }
}

struct LoadingRows: View {
    var count: Int = 4

    var body: some View {
        VStack(spacing: 14) {
            ForEach(0..<count, id: \.self) { _ in
                HStack(spacing: 12) {
                    RoundedRectangle(cornerRadius: 6)
                        .fill(Theme.surfaceElevated)
                        .frame(width: 52, height: 52)
                    VStack(alignment: .leading, spacing: 6) {
                        RoundedRectangle(cornerRadius: 4)
                            .fill(Theme.surfaceElevated)
                            .frame(width: 180, height: 14)
                        RoundedRectangle(cornerRadius: 4)
                            .fill(Theme.surface)
                            .frame(width: 110, height: 12)
                    }
                    Spacer()
                }
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityLabel("Loading")
    }
}
