import Foundation

/// App-wide playback state: what is playing, the queue it came from,
/// volume, and the real (in-memory) recently-played list that Library
/// shows. Playback itself happens in the visible YouTube embed inside
/// `PlayerView`; this store only tracks intent and position reports.
@MainActor
final class PlayerStore: ObservableObject {
    @Published private(set) var current: Track?
    @Published private(set) var queue: [Track] = []
    @Published var isPlayerPresented = false
    @Published var isPlaying = false
    /// 0…1, forwarded to the embed via JavaScript (`setVolume`).
    @Published var volume: Double = 0.8
    @Published private(set) var positionSeconds: Double = 0
    @Published private(set) var durationSeconds: Double = 0
    @Published private(set) var recentlyPlayed: [Track] = []
    /// Bumped on every `play` so replaying the same song reloads the embed.
    @Published private(set) var playbackNonce = 0

    func play(_ track: Track, queue: [Track] = []) {
        guard track.isPlayable else { return }
        let playableQueue = queue.filter(\.isPlayable)
        self.queue = playableQueue.contains(track) ? playableQueue : [track]
        current = track
        playbackNonce += 1
        positionSeconds = 0
        durationSeconds = Double(track.durationSeconds ?? 0)
        isPlaying = true
        isPlayerPresented = true
        recentlyPlayed.removeAll { $0.id == track.id }
        recentlyPlayed.insert(track, at: 0)
        recentlyPlayed = Array(recentlyPlayed.prefix(30))
    }

    var hasNext: Bool { nextTrack != nil }
    var hasPrevious: Bool { previousTrack != nil }

    var nextTrack: Track? {
        guard let current, let index = queue.firstIndex(of: current),
              index + 1 < queue.count else { return nil }
        return queue[index + 1]
    }

    var previousTrack: Track? {
        guard let current, let index = queue.firstIndex(of: current),
              index > 0 else { return nil }
        return queue[index - 1]
    }

    func playNext() {
        guard let nextTrack else {
            isPlaying = false
            return
        }
        play(nextTrack, queue: queue)
    }

    func playPrevious() {
        // Like most players: restart the song unless we're near its start.
        if positionSeconds > 3, let current {
            play(current, queue: queue)
        } else if let previousTrack {
            play(previousTrack, queue: queue)
        }
    }

    /// Called from the embed's JavaScript bridge.
    func report(state: Int) {
        // YouTube IFrame states: 0 ended, 1 playing, 2 paused.
        switch state {
        case 0: playNext()
        case 1: isPlaying = true
        case 2: isPlaying = false
        default: break
        }
    }

    func report(position: Double, duration: Double) {
        positionSeconds = position
        if duration > 0 { durationSeconds = duration }
    }
}
