import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  Image,
  LayoutChangeEvent,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { TrackRow } from '@/components/TrackRow';
import { YouTubeEmbedPlayer } from '@/components/YouTubeEmbedPlayer';
import { isApiConfigured, tunelyApi } from '@/services/api';
import { highResArtwork } from '@/services/preview';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import { formatDuration } from '@/utils/format';

export default function PlayerModal() {
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const queue = usePlayerStore((state) => state.queue);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const positionMs = usePlayerStore((state) => state.positionMs);
  const shuffle = usePlayerStore((state) => state.shuffle);
  const repeatMode = usePlayerStore((state) => state.repeatMode);

  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const skipNext = usePlayerStore((state) => state.skipNext);
  const skipPrevious = usePlayerStore((state) => state.skipPrevious);
  const seekTo = usePlayerStore((state) => state.seekTo);
  const playbackError = usePlayerStore((state) => state.playbackError);
  const playbackMode = usePlayerStore((state) => state.playbackMode);
  const setPlaybackMode = usePlayerStore((state) => state.setPlaybackMode);
  const previewStatus = usePlayerStore((state) => state.previewStatus);
  const previewArtworkUrl = usePlayerStore((state) => state.previewArtworkUrl);
  const previewDurationMs = usePlayerStore((state) => state.previewDurationMs);
  const setPlayerExpanded = usePlayerStore((state) => state.setPlayerExpanded);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const cycleRepeat = usePlayerStore((state) => state.cycleRepeat);

  const isLiked = useLibraryStore((state) =>
    currentTrack ? state.likedTrackIds.includes(currentTrack.id) : false,
  );
  const toggleLike = useLibraryStore((state) => state.toggleLike);

  const [barWidth, setBarWidth] = useState(0);

  // Expand the global YouTube embed into this screen while focused;
  // it shrinks back to the visible mini-player video on close.
  useFocusEffect(
    useCallback(() => {
      setPlayerExpanded(true);
      return () => setPlayerExpanded(false);
    }, [setPlayerExpanded]),
  );
  const artworkScale = useSharedValue(isPlaying ? 1 : 0.92);

  useEffect(() => {
    artworkScale.value = withSpring(isPlaying ? 1 : 0.92, {
      damping: 16,
      stiffness: 160,
    });
  }, [isPlaying, artworkScale]);

  const artworkAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: artworkScale.value }],
  }));

  if (!currentTrack) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} style={styles.closeBtn} hitSlop={10}>
            <Ionicons name="chevron-down" size={24} color={colors.textPrimary} />
          </Pressable>
        </View>
        <EmptyState
          icon="musical-notes-outline"
          title="Nothing playing"
          description="Pick any track to start your Tunely session."
        />
      </SafeAreaView>
    );
  }

  const displayDurationMs =
    playbackMode === 'preview' && currentTrack.source === 'youtube'
      ? previewDurationMs
      : currentTrack.durationMs;
  const progress =
    displayDurationMs > 0
      ? Math.min(1, Math.max(0, positionMs / displayDurationMs))
      : 0;
  const squareArtwork =
    previewArtworkUrl ?? highResArtwork(currentTrack.thumbnailUrl);

  const handleBarLayout = (event: LayoutChangeEvent) => {
    setBarWidth(event.nativeEvent.layout.width);
  };

  const handleSeekPress = (locationX: number) => {
    if (barWidth <= 0) return;
    const ratio = Math.min(1, Math.max(0, locationX / barWidth));
    seekTo(ratio * displayDurationMs);
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View
        style={[
          styles.ambientGlow,
          { backgroundColor: currentTrack.artwork.glow },
        ]}
      />

      <View style={styles.topBar}>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Close player"
        >
          <Ionicons name="chevron-down" size={24} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerCenter}>
          <Text style={styles.playingFrom}>NOW PLAYING</Text>
          <Text numberOfLines={1} style={styles.albumLabel}>
            {currentTrack.album}
          </Text>
        </View>
        <View style={styles.topSpacer} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <Animated.View style={[styles.artworkWrap, artworkAnimStyle]}>
          {squareArtwork ? (
            <Image
              source={{ uri: squareArtwork }}
              style={styles.squareArtwork}
              resizeMode="cover"
            />
          ) : (
            <ArtworkTile
              artwork={currentTrack.artwork}
              size={320}
              borderRadius={12}
              thumbnailUrl={currentTrack.thumbnailUrl}
            />
          )}
        </Animated.View>

        <View style={styles.trackMetaRow}>
          <View style={styles.trackCopy}>
            <Text numberOfLines={1} style={styles.trackTitle}>
              {currentTrack.title}
            </Text>
            <Text numberOfLines={1} style={styles.trackArtist}>
              {currentTrack.artist} · {currentTrack.genre}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              toggleLike(currentTrack.id);
              if (currentTrack.source === 'youtube' && isApiConfigured()) {
                tunelyApi.likeSong(currentTrack.id, isLiked ? 'INDIFFERENT' : 'LIKE').catch(() => {});
              }
            }}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={isLiked ? 'Unlike track' : 'Like track'}
          >
            <Ionicons
              name={isLiked ? 'heart' : 'heart-outline'}
              size={26}
              color={isLiked ? colors.accent : colors.textSecondary}
            />
          </Pressable>
        </View>

        <View style={styles.progressSection}>
          <Pressable
            onLayout={handleBarLayout}
            onPress={(event) => handleSeekPress(event.nativeEvent.locationX)}
            style={styles.progressHitArea}
            accessibilityRole="adjustable"
            accessibilityLabel="Track progress"
          >
            <View style={styles.progressTrack}>
              <View
                style={[styles.progressFill, { width: `${progress * 100}%` }]}
              />
              <View
                style={[
                  styles.progressThumb,
                  { left: `${progress * 100}%` },
                ]}
              />
            </View>
          </Pressable>
          <View style={styles.timeRow}>
            <Text style={styles.timeText}>{formatDuration(positionMs)}</Text>
            <Text style={styles.timeText}>
              {formatDuration(displayDurationMs)}
            </Text>
          </View>
        </View>

        <View style={styles.controlsRow}>
          <Pressable
            onPress={toggleShuffle}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Toggle shuffle"
          >
            <Ionicons
              name="shuffle"
              size={22}
              color={shuffle ? colors.accent : colors.textMuted}
            />
          </Pressable>

          <Pressable
            onPress={skipPrevious}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Previous track"
          >
            <Ionicons name="play-skip-back" size={30} color={colors.textPrimary} />
          </Pressable>

          <Pressable
            onPress={togglePlayPause}
            style={({ pressed }) => [styles.playButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
          >
            <Ionicons
              name={isPlaying ? 'pause' : 'play'}
              size={30}
              color={colors.accentText}
              style={!isPlaying ? styles.playIconOffset : undefined}
            />
          </Pressable>

          <Pressable
            onPress={skipNext}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Next track"
          >
            <Ionicons name="play-skip-forward" size={30} color={colors.textPrimary} />
          </Pressable>

          <Pressable
            onPress={cycleRepeat}
            hitSlop={10}
            style={styles.repeatBtn}
            accessibilityRole="button"
            accessibilityLabel={`Repeat mode ${repeatMode}`}
          >
            <Ionicons
              name="repeat"
              size={22}
              color={repeatMode !== 'off' ? colors.accent : colors.textMuted}
            />
            {repeatMode === 'one' ? (
              <Text style={styles.repeatOneBadge}>1</Text>
            ) : null}
          </Pressable>
        </View>

        {currentTrack.source === 'youtube' ? (
          <View style={styles.modeToggle}>
            <Pressable
              onPress={() => setPlaybackMode('preview')}
              style={[styles.modeBtn, playbackMode === 'preview' && styles.modeBtnActive]}
              accessibilityRole="button"
              accessibilityLabel="Play 30 second preview"
            >
              <Text style={[styles.modeText, playbackMode === 'preview' && styles.modeTextActive]}>
                {previewStatus === 'loading' ? 'Loading preview…' : '30s Preview'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setPlaybackMode('youtube')}
              style={[styles.modeBtn, playbackMode === 'youtube' && styles.modeBtnActive]}
              accessibilityRole="button"
              accessibilityLabel="Play full song video"
            >
              <Text style={[styles.modeText, playbackMode === 'youtube' && styles.modeTextActive]}>
                Full song (video)
              </Text>
            </Pressable>
          </View>
        ) : null}

        {currentTrack.source === 'youtube' && playbackMode === 'youtube' ? (
          <YouTubeEmbedPlayer variant="expanded" />
        ) : null}

        {playbackError ? (
          <View style={styles.errorNotice}>
            <Ionicons name="alert-circle-outline" size={18} color={colors.warning} />
            <Text style={styles.errorNoticeText}>{playbackError}</Text>
            {currentTrack.source === 'youtube' ? (
              <Pressable
                onPress={() =>
                  void Linking.openURL(
                    `https://www.youtube.com/watch?v=${currentTrack.id}`,
                  )
                }
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Open in YouTube"
              >
                <Text style={styles.errorAction}>Open in YouTube</Text>
              </Pressable>
            ) : null}
          </View>
        ) : currentTrack.source === 'youtube' ? (
          <View style={styles.queueNotice}>
            <Ionicons name="logo-youtube" size={16} color={colors.danger} />
            <Text style={styles.queueNoticeText}>
              {playbackMode === 'preview'
                ? '30-second preview via Apple Music. Tap Full song for the complete track.'
                : 'Full song via the official YouTube player above.'}
            </Text>
            <Pressable
              onPress={() =>
                void Linking.openURL(
                  `https://www.youtube.com/watch?v=${currentTrack.id}`,
                )
              }
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Open in YouTube"
            >
              <Text style={styles.errorAction}>Open in YouTube</Text>
            </Pressable>
          </View>
        ) : null}

        {queue.length > 0 ? (
          <View style={styles.queueSection}>
            <Text style={styles.queueHeading}>Up Next ({queue.length})</Text>
            {queue.map((track, index) => (
              <TrackRow
                key={track.id}
                track={track}
                index={index}
                contextQueue={queue}
                showIndex
                openPlayer={false}
              />
            ))}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  ambientGlow: {
    position: 'absolute',
    width: 360,
    height: 360,
    borderRadius: 180,
    top: -120,
    alignSelf: 'center',
    opacity: 0.22,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
  },
  playingFrom: {
    ...typography.micro,
    color: colors.textMuted,
    letterSpacing: 1.2,
  },
  albumLabel: {
    ...typography.caption,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  topSpacer: {
    width: 38,
  },
  scrollContent: {
    paddingBottom: spacing.xxxl,
  },
  squareArtwork: {
    width: 320,
    height: 320,
    borderRadius: 12,
    backgroundColor: '#000',
  },
  modeToggle: {
    flexDirection: 'row',
    marginHorizontal: spacing.xl,
    marginTop: spacing.xl,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 999,
    padding: 4,
    gap: 4,
  },
  modeBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderRadius: 999,
  },
  modeBtnActive: { backgroundColor: colors.accent },
  modeText: { ...typography.caption, color: colors.textSecondary, fontWeight: '700' },
  modeTextActive: { color: colors.accentText },
  errorNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.xl,
    marginTop: spacing.xl,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: 'rgba(255, 181, 71, 0.35)',
    backgroundColor: 'rgba(255, 181, 71, 0.08)',
  },
  errorNoticeText: {
    ...typography.caption,
    color: colors.textSecondary,
    flex: 1,
    lineHeight: 17,
  },
  errorAction: { ...typography.caption, color: colors.accent, fontWeight: '700' },
  artworkWrap: {
    alignItems: 'center',
    marginTop: spacing.lg,
    marginBottom: spacing.xxl,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.45,
    shadowRadius: 28,
    elevation: 14,
  },
  trackMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  trackCopy: {
    flex: 1,
    gap: 3,
  },
  trackTitle: {
    ...typography.hero,
    fontSize: 25,
    lineHeight: 30,
    color: colors.textPrimary,
  },
  trackArtist: {
    ...typography.body,
    color: colors.textSecondary,
  },
  progressSection: {
    paddingHorizontal: spacing.xl,
    marginTop: spacing.xl,
  },
  progressHitArea: {
    paddingVertical: spacing.md,
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    justifyContent: 'center',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: colors.accent,
  },
  progressThumb: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
    marginLeft: -6,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: -2,
  },
  timeText: {
    ...typography.caption,
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xxxl,
    marginTop: spacing.lg,
  },
  playButton: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playIconOffset: {
    marginLeft: 3,
  },
  repeatBtn: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  repeatOneBadge: {
    position: 'absolute',
    top: -4,
    right: -6,
    fontSize: 9,
    fontWeight: '800',
    color: colors.accent,
  },
  queueNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.xl,
    marginTop: spacing.xl,
  },
  queueNoticeText: {
    ...typography.micro,
    color: colors.textMuted,
    textAlign: 'center',
  },
  queueSection: {
    marginTop: spacing.xxl,
    gap: spacing.xs,
  },
  queueHeading: {
    ...typography.section,
    color: colors.textPrimary,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.xs,
  },
  pressed: {
    opacity: 0.84,
    transform: [{ scale: 0.97 }],
  },
});
