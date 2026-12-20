import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { LyricsView } from '@/components/LyricsView';
import { useLyrics } from '@/hooks/useLyrics';
import { highResArtwork } from '@/services/preview';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, spacing, typography } from '@/theme/tokens';

/** How long auto-scroll pauses after the user scrolls manually. */
const MANUAL_SCROLL_PAUSE_MS = 6_000;

export default function LyricsScreen() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const positionMs = usePlayerStore((s) => s.positionMs);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const previewArtworkUrl = usePlayerStore((s) => s.previewArtworkUrl);

  const lyrics = useLyrics(currentTrack, positionMs);

  const scrollRef = useRef<{
    scrollTo: (options: { y: number; animated?: boolean }) => void;
  } | null>(null);
  const lineOffsetsRef = useRef(new Map<number, number>());
  const lyricsTopRef = useRef(0);
  const manualScrollUntilRef = useRef(0);
  const lastScrolledIndexRef = useRef(-1);

  // Follow the active line, unless the user just scrolled by hand.
  const activeIndex = lyrics.activeIndex;
  const trackId = currentTrack?.id;
  useEffect(() => {
    lineOffsetsRef.current.clear();
    lastScrolledIndexRef.current = -1;
    manualScrollUntilRef.current = 0;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [trackId]);

  useEffect(() => {
    const scrollToActive = () => {
      if (activeIndex < 0 || activeIndex === lastScrolledIndexRef.current) return;
      if (Date.now() < manualScrollUntilRef.current) return;
      const lineY = lineOffsetsRef.current.get(activeIndex);
      if (lineY == null) return;
      lastScrolledIndexRef.current = activeIndex;
      scrollRef.current?.scrollTo({
        y: Math.max(0, lyricsTopRef.current + lineY - 120),
        animated: true,
      });
    };
    scrollToActive();
    // Line offsets may not be measured yet when the tab first opens
    // mid-song; retry once layout has settled.
    const timer = setTimeout(scrollToActive, 400);
    return () => clearTimeout(timer);
  }, [activeIndex]);

  if (!currentTrack) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <Text style={styles.heading}>Lyrics</Text>
        <View style={styles.emptyWrap}>
          <EmptyState
            icon="mic-outline"
            title="Play a song to see lyrics"
            description="Synced lyrics for the current song will appear here."
            actionLabel="Find a song"
            onAction={() => router.push('/(tabs)/search')}
          />
        </View>
      </SafeAreaView>
    );
  }

  const artworkUrl = previewArtworkUrl ?? highResArtwork(currentTrack.thumbnailUrl);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <Text style={styles.heading}>Lyrics</Text>

      <Pressable
        onPress={() => router.push('/player')}
        style={({ pressed }) => [styles.nowPlaying, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Open player for ${currentTrack.title} by ${currentTrack.artist}`}
      >
        {artworkUrl ? (
          <Image source={{ uri: artworkUrl }} style={styles.artwork} resizeMode="cover" />
        ) : (
          <ArtworkTile
            artwork={currentTrack.artwork}
            size={52}
            borderRadius={8}
            thumbnailUrl={currentTrack.thumbnailUrl}
          />
        )}
        <View style={styles.nowPlayingCopy}>
          <Text numberOfLines={1} style={styles.title}>
            {currentTrack.title}
          </Text>
          <Text numberOfLines={1} style={styles.artist}>
            {currentTrack.artist}
          </Text>
        </View>
        <Pressable
          onPress={togglePlayPause}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
        >
          <Ionicons name={isPlaying ? 'pause-circle' : 'play-circle'} size={40} color="#fff" />
        </Pressable>
      </Pressable>

      <ScrollView
        ref={scrollRef as never}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        onScrollBeginDrag={() => {
          manualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_PAUSE_MS;
        }}
      >
        <View
          onLayout={(event) => {
            lyricsTopRef.current = event.nativeEvent.layout.y;
          }}
        >
          <LyricsView
            lyrics={lyrics}
            onSeekLine={seekTo}
            onLineLayout={(index, y) => lineOffsetsRef.current.set(index, y)}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  heading: {
    ...typography.hero,
    color: colors.textPrimary,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  emptyWrap: { flex: 1, justifyContent: 'center', paddingBottom: 120 },
  nowPlaying: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.lg,
    padding: spacing.md,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  artwork: { width: 52, height: 52, borderRadius: 8, backgroundColor: colors.surfaceElevated },
  nowPlayingCopy: { flex: 1, gap: 1 },
  title: { ...typography.subtitle, fontSize: 16, color: colors.textPrimary },
  artist: { ...typography.body, color: colors.textSecondary },
  scrollContent: {
    paddingHorizontal: spacing.xxl,
    paddingTop: spacing.sm,
    // Clear the mini-player + tab bar, matching the other tabs.
    paddingBottom: 220,
  },
  pressed: { opacity: 0.85 },
});
