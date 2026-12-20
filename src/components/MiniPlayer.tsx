import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { ArtworkTile } from '@/components/ArtworkTile';
import { YouTubeEmbedPlayer } from '@/components/YouTubeEmbedPlayer';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';

interface MiniPlayerProps {
  bottomOffset: number;
}

export function MiniPlayer({ bottomOffset }: MiniPlayerProps) {
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const positionMs = usePlayerStore((state) => state.positionMs);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const skipNext = usePlayerStore((state) => state.skipNext);
  const skipPrevious = usePlayerStore((state) => state.skipPrevious);
  const playerExpanded = usePlayerStore((state) => state.playerExpanded);
  const playbackMode = usePlayerStore((state) => state.playbackMode);
  const previewArtworkUrl = usePlayerStore((state) => state.previewArtworkUrl);

  if (!currentTrack) return null;

  const progress =
    currentTrack.durationMs > 0
      ? Math.min(1, Math.max(0, positionMs / currentTrack.durationMs))
      : 0;

  return (
    <Animated.View
      entering={FadeInDown.duration(220)}
      exiting={FadeOutDown.duration(180)}
      style={[styles.wrapper, { bottom: bottomOffset }]}
    >
      <Pressable
        onPress={() => router.push('/player')}
        style={({ pressed }) => [styles.container, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Now playing ${currentTrack.title} by ${currentTrack.artist}. Tap to expand.`}
      >
        {currentTrack.source === 'youtube' &&
        playbackMode === 'youtube' &&
        !playerExpanded ? (
          <YouTubeEmbedPlayer variant="mini" />
        ) : (
          <ArtworkTile
            artwork={currentTrack.artwork}
            size={48}
            borderRadius={9}
            showRing={false}
            thumbnailUrl={previewArtworkUrl ?? currentTrack.thumbnailUrl}
          />
        )}

        <View style={styles.meta}>
          <Text numberOfLines={1} style={styles.title}>
            {currentTrack.title}
          </Text>
          <Text numberOfLines={1} style={styles.artist}>
            {currentTrack.artist}
          </Text>
        </View>

        <View style={styles.controls}>
          <Pressable
            onPress={skipPrevious}
            hitSlop={10}
            style={styles.nextButton}
            accessibilityRole="button"
            accessibilityLabel="Previous track"
          >
            <Ionicons name="play-skip-back" size={18} color={colors.textPrimary} />
          </Pressable>

          <Pressable
            onPress={togglePlayPause}
            hitSlop={10}
            style={styles.playButton}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
          >
            <Ionicons
              name={isPlaying ? 'pause' : 'play'}
              size={18}
              color={colors.accentText}
              style={!isPlaying ? styles.playIconOffset : undefined}
            />
          </Pressable>

          <Pressable
            onPress={skipNext}
            hitSlop={10}
            style={styles.nextButton}
            accessibilityRole="button"
            accessibilityLabel="Next track"
          >
            <Ionicons name="play-skip-forward" size={18} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
        </View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    zIndex: 20,
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.miniPlayer,
    borderRadius: radii.lg,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.sm,
    gap: spacing.md,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.4,
    shadowRadius: 16,
    elevation: 10,
  },
  pressed: {
    opacity: 0.92,
  },
  videoSlot: { width: 96, height: 54, borderRadius: 8, backgroundColor: '#000' },
  meta: {
    flex: 1,
    gap: 1,
  },
  title: {
    ...typography.subtitle,
    fontSize: 14,
    color: colors.textPrimary,
  },
  artist: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  playButton: {
    width: 34,
    height: 34,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playIconOffset: {
    marginLeft: 2,
  },
  nextButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.accent,
  },
});
