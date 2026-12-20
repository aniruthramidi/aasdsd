import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { ArtworkTile } from '@/components/ArtworkTile';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';
import { formatDuration } from '@/utils/format';

interface TrackRowProps {
  track: Track;
  index?: number;
  contextQueue?: Track[];
  showIndex?: boolean;
  onPress?: () => void;
  openPlayer?: boolean;
}

export function TrackRow({
  track,
  index,
  contextQueue,
  showIndex = false,
  onPress,
  openPlayer = true,
}: TrackRowProps) {
  const isCurrent = usePlayerStore((state) => state.currentTrack?.id === track.id);
  const isPlaying = usePlayerStore((state) => state.isPlaying && state.currentTrack?.id === track.id);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);

  const isLiked = useLibraryStore((state) => state.likedTrackIds.includes(track.id));
  const toggleLike = useLibraryStore((state) => state.toggleLike);

  const handlePress = () => {
    if (onPress) {
      onPress();
      return;
    }
    if (isCurrent && !openPlayer) {
      togglePlayPause();
      return;
    }
    if (!isCurrent) playTrack(track, contextQueue);
    if ((track.source === 'youtube' || track.source === 'generated'
      || track.source === 'free') && openPlayer) {
      router.push('/player');
    }
  };

  return (
    <Pressable
      onPress={handlePress}
      android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [
        styles.row,
        isCurrent && styles.rowActive,
        pressed && styles.rowPressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`${track.title} by ${track.artist}`}
    >
      {showIndex && index !== undefined ? (
        <View style={styles.indexSlot}>
          {isPlaying ? (
            <Ionicons name="stats-chart" size={14} color={colors.accent} />
          ) : (
            <Text style={[styles.indexText, isCurrent && styles.activeText]}>
              {index + 1}
            </Text>
          )}
        </View>
      ) : null}

      {track.thumbnailUrl ? (
        <Image source={{ uri: squareArtworkUrl(track.thumbnailUrl, 192) }} style={styles.thumb} resizeMode="cover" />
      ) : (
        <ArtworkTile artwork={track.artwork} size={50} borderRadius={14} showRing={false} />
      )}

      <View style={styles.meta}>
        <Text
          numberOfLines={1}
          style={[styles.title, isCurrent && styles.activeText]}
        >
          {track.title}
        </Text>
        <Text numberOfLines={1} style={styles.subtitle}>
          {track.artist} · {track.album}
        </Text>
        {track.source === 'free' && track.license ? (
          <Text numberOfLines={1} style={styles.license}>
            {track.license}{track.previewOnly ? ' · preview' : ' · full song'}
          </Text>
        ) : null}
      </View>

      <Text style={styles.duration}>{formatDuration(track.durationMs)}</Text>

      <Pressable
        onPress={() => toggleLike(track)}
        hitSlop={10}
        style={styles.iconButton}
        accessibilityRole="button"
        accessibilityLabel={isLiked ? 'Remove from liked tracks' : 'Like track'}
      >
        <Ionicons
          name={isLiked ? 'heart' : 'heart-outline'}
          size={19}
          color={isLiked ? colors.accent : colors.textMuted}
        />
      </Pressable>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
    borderRadius: radii.lg,
  },
  rowActive: {
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  rowPressed: {
    backgroundColor: colors.surfacePressed,
  },
  indexSlot: {
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  indexText: {
    ...typography.caption,
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  thumb: { width: 50, height: 50, aspectRatio: 1, borderRadius: 14 },
  meta: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typography.subtitle,
    color: colors.textPrimary,
  },
  activeText: {
    color: colors.accent,
  },
  subtitle: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  license: {
    ...typography.caption,
    fontSize: 11,
    color: colors.accent,
  },
  duration: {
    ...typography.caption,
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  iconButton: {
    padding: 2,
  },
});
