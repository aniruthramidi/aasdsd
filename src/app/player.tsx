import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  LayoutChangeEvent,
  Linking,
  PanResponder,
  type GestureResponderEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { Glass } from '@/components/Glass';
import { TrackRow } from '@/components/TrackRow';
import { YouTubeEmbedPlayer } from '@/components/YouTubeEmbedPlayer';
import { tunelyApi, type MusicBrainzEnrichment } from '@/services/api';
import { highResArtwork } from '@/services/preview';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, glass, spacing, typography } from '@/theme/tokens';
import { formatDuration } from '@/utils/format';

// MusicBrainz enrichment per track id (null = looked up, no data / failed,
// so we never refetch or show an error for it).
const musicBrainzCache = new Map<string, MusicBrainzEnrichment | null>();

export default function PlayerModal() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const queue = usePlayerStore((s) => s.queue);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const positionMs = usePlayerStore((s) => s.positionMs);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const skipNext = usePlayerStore((s) => s.skipNext);
  const skipPrevious = usePlayerStore((s) => s.skipPrevious);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const playbackError = usePlayerStore((s) => s.playbackError);
  const playbackMode = usePlayerStore((s) => s.playbackMode);
  const previewStatus = usePlayerStore((s) => s.previewStatus);
  const previewArtworkUrl = usePlayerStore((s) => s.previewArtworkUrl);
  const previewDurationMs = usePlayerStore((s) => s.previewDurationMs);
  const setPlayerExpanded = usePlayerStore((s) => s.setPlayerExpanded);
  const setPlaybackMode = usePlayerStore((s) => s.setPlaybackMode);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat);
  const volume = usePlayerStore((s) => s.volume);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const sleepTimerEndsAt = usePlayerStore((s) => s.sleepTimerEndsAt);
  const sleepTimerMinutes = usePlayerStore((s) => s.sleepTimerMinutes);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const queueIndex = usePlayerStore((s) => s.queueIndex);

  const isLiked = useLibraryStore((s) => (currentTrack ? s.likedTrackIds.includes(currentTrack.id) : false));
  const toggleLike = useLibraryStore((s) => s.toggleLike);

  const { width } = useWindowDimensions();
  const [barWidth, setBarWidth] = useState(0);
  const [showQueue, setShowQueue] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showSleep, setShowSleep] = useState(false);
  // Width in a ref (not state) so the responder never reads a stale 0, and
  // the track/fill/thumb are pointerEvents="none" so locationX is always
  // relative to the full-width hit area: tap anywhere sets the volume.
  const volumeWidthRef = useRef(0);
  const applyVolumeX = (e: GestureResponderEvent) => {
    const width = volumeWidthRef.current;
    if (width > 0) {
      setVolume(Math.min(1, Math.max(0, e.nativeEvent.locationX / width)));
    }
  };
  // The player closes ONLY from the top grab bar: tap it, or drag it
  // down. Modal swipe-to-dismiss is disabled in _layout, and taps/swipes
  // on artwork/background do nothing (controls still work normally).
  const grabResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderRelease: (_e, gesture) => {
          if (Math.abs(gesture.dy) < 8 || gesture.dy > 40) router.back();
        },
        onPanResponderTerminate: () => {},
      }),
    [],
  );
  const grabBar = (
    <View
      {...grabResponder.panHandlers}
      style={styles.grabWrap}
      accessibilityRole="button"
      accessibilityLabel="Close player"
      accessibilityHint="Tap or drag down to close"
    >
      <View style={styles.grabHandle} />
    </View>
  );
  const scrollRef = useRef<{
    scrollToEnd: (o?: { animated?: boolean }) => void;
    scrollTo: (o: { y: number; animated?: boolean }) => void;
  } | null>(null);

  // MusicBrainz enrichment for the current track, cached per track id.
  // Best-effort only: failure / no match renders nothing. State is only
  // set from the fetch callbacks; loading/cached values are derived.
  const [musicBrainzResult, setMusicBrainzResult] = useState<{
    trackId: string;
    data: MusicBrainzEnrichment | null;
  } | null>(null);
  const trackId = currentTrack?.id;
  const trackTitle = currentTrack?.title;
  const trackArtist = currentTrack?.artist;
  const trackAlbum = currentTrack?.album;
  const trackSource = currentTrack?.source;
  useEffect(() => {
    if (!trackId || !trackTitle || trackSource === 'generated' || trackSource === 'free') return;
    if (musicBrainzCache.has(trackId)) return;
    let cancelled = false;
    tunelyApi
      .musicbrainzEnrich({ artist: trackArtist, album: trackAlbum, track: trackTitle })
      .then((data) => {
        const hasData = Boolean(data.artist || data.release || data.recording);
        musicBrainzCache.set(trackId, hasData ? data : null);
        if (!cancelled) {
          setMusicBrainzResult({ trackId, data: hasData ? data : null });
        }
      })
      .catch(() => {
        musicBrainzCache.set(trackId, null);
        if (!cancelled) setMusicBrainzResult({ trackId, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [trackId, trackTitle, trackArtist, trackAlbum, trackSource]);

  useFocusEffect(
    useCallback(() => {
      setPlayerExpanded(true);
      return () => {
        setPlayerExpanded(false);
        // The visible embed lives only on this screen (never in the
        // mini-player), so closing the player returns to the preview.
        if (usePlayerStore.getState().playbackMode === 'youtube') {
          usePlayerStore.getState().setPlaybackMode('preview');
        }
      };
    }, [setPlayerExpanded]),
  );

  const artworkScale = useSharedValue(isPlaying ? 1 : 0.94);
  useEffect(() => {
    artworkScale.value = withSpring(isPlaying ? 1 : 0.94, { damping: 18, stiffness: 160 });
  }, [isPlaying, artworkScale]);
  const artworkAnimStyle = useAnimatedStyle(() => ({ transform: [{ scale: artworkScale.value }] }));

  if (!currentTrack) {
    return (
      <SafeAreaView style={styles.safeArea}>
        {grabBar}
        <EmptyState icon="musical-notes-outline" title="Nothing playing" description="Pick any track to start listening." />
      </SafeAreaView>
    );
  }

  const displayDurationMs =
    playbackMode === 'preview' && currentTrack.source === 'youtube' ? previewDurationMs : currentTrack.durationMs;
  const progress = displayDurationMs > 0 ? Math.min(1, Math.max(0, positionMs / displayDurationMs)) : 0;
  const remainingMs = Math.max(0, displayDurationMs - positionMs);
  const squareArtwork = previewArtworkUrl ?? highResArtwork(currentTrack.thumbnailUrl);
  const artworkSize = Math.min(width - 72, 340);

  const onBarLayout = (e: LayoutChangeEvent) => setBarWidth(e.nativeEvent.layout.width);
  const onSeek = (x: number) => {
    if (barWidth <= 0) return;
    seekTo(Math.min(1, Math.max(0, x / barWidth)) * displayDurationMs);
  };
  const onVolumeLayout = (e: LayoutChangeEvent) => { volumeWidthRef.current = e.nativeEvent.layout.width; };

  const mbCached = musicBrainzCache.has(currentTrack.id)
    ? musicBrainzCache.get(currentTrack.id) ?? null
    : undefined;
  const mbData = mbCached !== undefined
    ? mbCached
    : musicBrainzResult?.trackId === currentTrack.id
      ? musicBrainzResult.data
      : null;
  const mbLoading = currentTrack.source !== 'generated' && currentTrack.source !== 'free'
    && mbCached === undefined
    && musicBrainzResult?.trackId !== currentTrack.id;
  const mbReleaseDate = mbData?.recording?.firstReleaseDate ?? mbData?.release?.date ?? null;
  const mbAlbum = mbData?.release?.title ?? null;
  const mbArtistLine = mbData?.artist
    ? [mbData.artist.name ?? currentTrack.artist, mbData.artist.country, mbData.artist.type]
        .filter(Boolean)
        .join(' · ')
    : null;
  const mbChips = mbData
    ? [
        ...(mbData.recording?.genres ?? []),
        ...(mbData.release?.genres ?? []),
        ...(mbData.artist?.genres ?? []),
        ...(mbData.recording?.tags ?? []),
        ...(mbData.release?.tags ?? []),
        ...(mbData.artist?.tags ?? []),
      ].filter(
        (chip, index, all) =>
          all.findIndex((v) => v.toLowerCase() === chip.toLowerCase()) === index,
      ).slice(0, 10)
    : [];
  const mbDisambiguation =
    mbData?.artist?.disambiguation ?? mbData?.release?.disambiguation ?? null;
  const mbCredits = mbData?.recording?.credits ?? [];
  const mbHasInfo = Boolean(
    mbData && (mbReleaseDate || mbAlbum || mbArtistLine || mbChips.length > 0
      || mbDisambiguation || mbCredits.length > 0),
  );

  return (
    <View style={styles.root}>
      {squareArtwork ? (
        <Image source={{ uri: squareArtwork }} style={styles.bgImage} blurRadius={70} resizeMode="cover" />
      ) : null}
      <View style={styles.bgTint} />

      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        {grabBar}

        <ScrollView
          ref={scrollRef as never}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <Animated.View style={[styles.artworkWrap, artworkAnimStyle]}>
            {squareArtwork ? (
              <Image
                source={{ uri: squareArtwork }}
                style={{ width: artworkSize, height: artworkSize, borderRadius: 24, backgroundColor: '#111' }}
                resizeMode="cover"
              />
            ) : (
              <ArtworkTile artwork={currentTrack.artwork} size={artworkSize} borderRadius={24} thumbnailUrl={currentTrack.thumbnailUrl} />
            )}
          </Animated.View>

          <View style={styles.metaRow}>
            <View style={styles.metaCopy}>
              <Text numberOfLines={1} style={styles.title}>{currentTrack.title}</Text>
              <Text numberOfLines={1} style={styles.artist}>{currentTrack.artist}</Text>
            </View>
            <Pressable
              onPress={() => toggleLike(currentTrack)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={isLiked ? 'Remove favourite' : 'Favourite'}
            >
              <Ionicons name={isLiked ? 'star' : 'star-outline'} size={27} color="#fff" />
            </Pressable>
            <Pressable
              onPress={() => setShowMenu((v) => !v)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="More options"
            >
              <Ionicons name="ellipsis-horizontal" size={24} color="#fff" />
            </Pressable>
          </View>

          {showMenu ? (
            <View style={styles.menuRow}>
              <Pressable onPress={toggleShuffle} style={styles.menuItem} accessibilityRole="button" accessibilityLabel="Toggle shuffle">
                <Ionicons name="shuffle" size={18} color={shuffle ? colors.accent : '#fff'} />
                <Text style={styles.menuText}>Shuffle{shuffle ? ' on' : ''}</Text>
              </Pressable>
              <Pressable onPress={cycleRepeat} style={styles.menuItem} accessibilityRole="button" accessibilityLabel="Cycle repeat">
                <Ionicons name="repeat" size={18} color={repeatMode !== 'off' ? colors.accent : '#fff'} />
                <Text style={styles.menuText}>Repeat {repeatMode}</Text>
              </Pressable>
              {currentTrack.source === 'youtube' ? (
                <Pressable
                  onPress={() => void Linking.openURL(`https://www.youtube.com/watch?v=${currentTrack.id}`)}
                  style={styles.menuItem}
                  accessibilityRole="button"
                  accessibilityLabel="Open in YouTube"
                >
                  <Ionicons name="logo-youtube" size={18} color="#fff" />
                  <Text style={styles.menuText}>YouTube</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <Glass style={styles.controlCard}>
          <View style={styles.progressSection}>
            <Pressable
              onLayout={onBarLayout}
              onPress={(e) => onSeek(e.nativeEvent.locationX)}
              style={styles.progressHit}
              accessibilityRole="adjustable"
              accessibilityLabel="Track progress"
            >
              <View style={styles.progressTrack} pointerEvents="none">
                <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
              </View>
            </Pressable>
            <View style={styles.timeRow}>
              <Text style={styles.timeText}>{formatDuration(positionMs)}</Text>
              <Text style={styles.timeText}>-{formatDuration(remainingMs)}</Text>
            </View>
          </View>

          <View style={styles.controlsRow}>
            <Pressable onPress={skipPrevious} hitSlop={14} accessibilityRole="button" accessibilityLabel="Previous track">
              <Ionicons name="play-back" size={46} color="#fff" />
            </Pressable>
            <Pressable
              onPress={togglePlayPause}
              hitSlop={14}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
            >
              <Ionicons name={isPlaying ? 'pause' : 'play'} size={68} color="#fff" />
            </Pressable>
            <Pressable onPress={skipNext} hitSlop={14} accessibilityRole="button" accessibilityLabel="Next track">
              <Ionicons name="play-forward" size={46} color="#fff" />
            </Pressable>
          </View>

          <View style={styles.volumeRow}>
            <Pressable onPress={() => setVolume(0)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Mute">
              <Ionicons name={volume === 0 ? 'volume-mute' : 'volume-low'} size={18} color="rgba(255,255,255,0.75)" />
            </Pressable>
            <View
              onStartShouldSetResponder={() => true}
              onStartShouldSetResponderCapture={() => true}
              onMoveShouldSetResponder={() => true}
              onMoveShouldSetResponderCapture={() => true}
              onResponderGrant={applyVolumeX}
              onResponderMove={applyVolumeX}
              onResponderRelease={applyVolumeX}
              onResponderTerminationRequest={() => false}
              onLayout={onVolumeLayout}
              style={styles.volumeHit}
              accessibilityRole="adjustable"
              accessibilityLabel="Volume"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(volume * 100) }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={(e) =>
                setVolume(volume + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1))
              }
            >
              <View style={styles.volumeTrack} pointerEvents="none">
                <View style={[styles.volumeFill, { width: `${volume * 100}%` }]} />
                <View style={[styles.volumeThumb, { left: `${volume * 100}%` }]} />
              </View>
            </View>
            <Pressable onPress={() => setVolume(1)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Maximum volume">
              <Ionicons name="volume-high" size={20} color="rgba(255,255,255,0.75)" />
            </Pressable>
          </View>

          </Glass>

          {/* No YouTube video screen by default: square artwork + 30s
              preview. The official embed appears, fully visible, only
              after the user taps 'Full song'. */}
          {currentTrack.source === 'youtube' && playbackMode === 'youtube' ? (
            <YouTubeEmbedPlayer />
          ) : null}

          {currentTrack.source === 'youtube' ? (
            <>
              <Pressable
                onPress={() =>
                  setPlaybackMode(playbackMode === 'youtube' ? 'preview' : 'youtube')
                }
                style={styles.fullSongButton}
                accessibilityRole="button"
                accessibilityLabel={
                  playbackMode === 'youtube'
                    ? 'Back to 30-second preview'
                    : 'Play full song in YouTube player'
                }
              >
                <Ionicons
                  name={playbackMode === 'youtube' ? 'musical-note' : 'logo-youtube'}
                  size={18}
                  color="#fff"
                />
                <Text style={styles.fullSongText}>
                  {playbackMode === 'youtube' ? 'Back to preview' : 'Full song'}
                </Text>
              </Pressable>
              <Text style={styles.noteText}>
                {playbackMode === 'preview'
                  ? previewStatus === 'loading'
                    ? 'Loading 30-second preview…'
                    : previewStatus === 'unavailable'
                      ? 'No preview available — tap Full song to play in the YouTube player'
                      : '30-second preview via Apple Music'
                  : 'Full song via the official YouTube player above'}
              </Text>
            </>
          ) : null}

          {currentTrack.source === 'generated' ? (
            <>
              <Text style={styles.noteText}>
                AI-generated song · full audio{currentTrack.tags ? ` · ${currentTrack.tags}` : ''}
              </Text>
              {currentTrack.lyrics ? (
                <View style={styles.mbSection}>
                  <Text style={styles.mbHeading}>Lyrics</Text>
                  <Text style={styles.mbText}>{currentTrack.lyrics}</Text>
                </View>
              ) : null}
            </>
          ) : null}

          {currentTrack.source === 'free' ? (
            <View style={styles.mbSection}>
              <Text style={styles.mbHeading}>
                {currentTrack.previewOnly ? 'Licensed preview' : 'Free Music · full song'}
                {currentTrack.license ? ` · ${currentTrack.license}` : ''}
              </Text>
              {currentTrack.attribution ? (
                <Text style={styles.mbText}>{currentTrack.attribution}</Text>
              ) : null}
              {currentTrack.sourceUrl ? (
                <Text style={styles.mbMuted}>{currentTrack.sourceUrl}</Text>
              ) : null}
              {currentTrack.licenseUrl ? (
                <Text style={styles.mbMuted}>Licence: {currentTrack.licenseUrl}</Text>
              ) : null}
            </View>
          ) : null}

          {playbackError ? (
            <View style={styles.errorNotice}>
              <Ionicons name="alert-circle-outline" size={18} color={colors.warning} />
              <Text style={styles.errorText}>{playbackError}</Text>
            </View>
          ) : null}

          <View style={styles.bottomRow}>
            <Pressable
              onPress={toggleShuffle}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Toggle shuffle"
            >
              <Ionicons
                name="shuffle"
                size={26}
                color={shuffle ? colors.accent : 'rgba(255,255,255,0.85)'}
              />
            </Pressable>
            <Pressable
              onPress={() => setShowSleep((v) => !v)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Sleep timer"
            >
              <Ionicons
                name="moon"
                size={25}
                color={sleepTimerEndsAt ? colors.accent : 'rgba(255,255,255,0.85)'}
              />
            </Pressable>
            <Pressable
              onPress={() => {
                setShowQueue((v) => !v);
                setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 250);
              }}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Up next queue"
            >
              <Ionicons name="list" size={28} color={showQueue ? colors.accent : 'rgba(255,255,255,0.85)'} />
            </Pressable>
          </View>

          {showSleep ? (
            <Glass style={styles.sleepPanel}>
              <Text style={styles.sleepTitle}>
                Sleep timer{sleepTimerEndsAt
                  ? ` · pauses in ${sleepTimerMinutes} min`
                  : ''}
              </Text>
              <View style={styles.sleepChips}>
                {[5, 10, 15, 30].map((minutes) => (
                  <Pressable
                    key={minutes}
                    onPress={() => setSleepTimer(minutes)}
                    style={({ pressed }) => [styles.sleepChip, pressed && styles.pressedChip]}
                    accessibilityRole="button"
                    accessibilityLabel={`Sleep timer ${minutes} minutes`}
                  >
                    <Text style={styles.sleepChipText}>{minutes} min</Text>
                  </Pressable>
                ))}
                <Pressable
                  onPress={() => setSleepTimer(null)}
                  style={({ pressed }) => [styles.sleepChip, pressed && styles.pressedChip]}
                  accessibilityRole="button"
                  accessibilityLabel="Turn sleep timer off"
                >
                  <Text style={styles.sleepChipText}>Off</Text>
                </Pressable>
              </View>
            </Glass>
          ) : null}

          {mbLoading ? (
            <View style={styles.mbSection}>
              <View style={styles.mbLoadingRow}>
                <ActivityIndicator size="small" color="rgba(255,255,255,0.55)" />
                <Text style={styles.mbMuted}>About this track · MusicBrainz</Text>
              </View>
            </View>
          ) : mbHasInfo && mbData ? (
            <View style={styles.mbSection}>
              <Text style={styles.mbHeading}>About this track · MusicBrainz</Text>
              {mbReleaseDate ? (
                <Text style={styles.mbText}>Released {mbReleaseDate}</Text>
              ) : null}
              {mbAlbum ? <Text style={styles.mbText}>Album · {mbAlbum}</Text> : null}
              {mbArtistLine ? (
                <View style={styles.mbArtistRow}>
                  <Text style={styles.mbText}>{mbArtistLine}</Text>
                  {mbData.artist?.verified ? (
                    <Ionicons
                      name="checkmark-circle"
                      size={16}
                      color={colors.accent}
                      accessibilityLabel="Verified artist"
                    />
                  ) : null}
                </View>
              ) : null}
              {mbDisambiguation ? (
                <Text style={styles.mbMuted}>{mbDisambiguation}</Text>
              ) : null}
              {mbChips.length > 0 ? (
                <View style={styles.mbChips}>
                  {mbChips.map((chip) => (
                    <View key={chip} style={styles.mbChip}>
                      <Text style={styles.mbChipText}>{chip}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {mbCredits.length > 0 ? (
                <View style={styles.mbCredits}>
                  <Text style={styles.mbCreditsHeading}>Credits</Text>
                  {mbCredits.map((credit, index) => (
                    <Text key={`${credit.name}-${index}`} style={styles.mbText}>
                      {credit.name}{credit.role ? ` · ${credit.role}` : ''}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          {showQueue && queue.length > 0 ? (
            <Glass style={styles.queueSection}>
              <Text style={styles.queueHeading}>
                Up Next · {Math.max(0, queue.length - queueIndex - 1)} after this
              </Text>
              {queue.map((track, index) => (
                <TrackRow key={track.id} track={track} index={index} contextQueue={queue} showIndex openPlayer={false} />
              ))}
            </Glass>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1A1512' },
  bgImage: { ...StyleSheet.absoluteFill, opacity: 0.85 },
  bgTint: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(20,16,14,0.72)' },
  safeArea: { flex: 1 },
  grabWrap: { alignItems: 'center', paddingTop: spacing.md, paddingBottom: spacing.lg, alignSelf: 'stretch' },
  grabHandle: { width: 40, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.45)' },
  scrollContent: { paddingBottom: spacing.xxxl },
  artworkWrap: {
    alignItems: 'center',
    marginTop: spacing.xl,
    marginBottom: 44,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 22 },
    shadowOpacity: 0.55,
    shadowRadius: 32,
    elevation: 16,
  },
  metaRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: spacing.xxl, gap: spacing.lg,
  },
  metaCopy: { flex: 1, gap: 1 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -0.4, color: '#fff' },
  artist: { fontSize: 21, lineHeight: 27, color: 'rgba(255,255,255,0.62)' },
  menuRow: {
    flexDirection: 'row', gap: spacing.sm,
    paddingHorizontal: spacing.xxl, marginTop: spacing.md, flexWrap: 'wrap',
  },
  menuItem: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 999,
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
  },
  menuText: { ...typography.caption, color: '#fff', fontWeight: '600' },
  progressSection: { paddingHorizontal: spacing.lg },
  progressHit: { paddingVertical: spacing.sm },
  progressTrack: {
    height: 5, borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.25)', overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.9)' },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  timeText: { fontSize: 12, color: 'rgba(255,255,255,0.55)', fontVariant: ['tabular-nums'] },
  controlCard: {
    marginHorizontal: spacing.lg, marginTop: spacing.xl,
    paddingVertical: spacing.lg,
  },
  controlsRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 44, marginTop: spacing.lg,
  },
  volumeRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingHorizontal: spacing.lg, marginTop: spacing.xl,
  },
  volumeHit: { flex: 1, paddingVertical: spacing.lg, justifyContent: 'center' },
  volumeTrack: {
    height: 5, borderRadius: 3, justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  volumeThumb: {
    position: 'absolute', width: 16, height: 16, borderRadius: 8,
    marginLeft: -8, backgroundColor: '#fff',
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.35, shadowRadius: 2, elevation: 3,
  },
  volumeFill: { height: '100%', borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.9)' },
  bottomRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 56, marginTop: spacing.xl,
  },
  fullSongButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm,
    alignSelf: 'center', marginTop: spacing.xl,
    backgroundColor: glass.fillStrong, borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.border,
    paddingHorizontal: spacing.xl, paddingVertical: spacing.md,
  },
  fullSongText: { ...typography.caption, color: '#fff', fontWeight: '700', fontSize: 15 },
  noteText: {
    ...typography.micro, color: 'rgba(255,255,255,0.5)',
    textAlign: 'center', paddingHorizontal: spacing.xxl, marginTop: spacing.lg,
  },
  errorNotice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    marginHorizontal: spacing.xxl, marginTop: spacing.lg, padding: spacing.md,
    borderRadius: 16, backgroundColor: 'rgba(255,159,10,0.12)',
  },
  errorText: { ...typography.caption, color: 'rgba(255,255,255,0.85)', flex: 1, lineHeight: 17 },
  errorAction: { ...typography.caption, color: colors.accent, fontWeight: '700' },
  mbSection: {
    marginTop: spacing.xxl, marginHorizontal: spacing.xxl, gap: spacing.sm,
    padding: spacing.lg, borderRadius: 28,
    backgroundColor: glass.fill,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.borderSoft,
  },
  mbHeading: { ...typography.section, color: '#fff', marginBottom: spacing.xs },
  mbText: { ...typography.caption, color: 'rgba(255,255,255,0.88)', lineHeight: 18 },
  mbMuted: { ...typography.caption, color: 'rgba(255,255,255,0.55)', lineHeight: 18 },
  mbLoadingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  mbArtistRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mbChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  mbChip: {
    borderRadius: 999, paddingHorizontal: spacing.md, paddingVertical: 5,
    backgroundColor: 'rgba(255,255,255,0.13)',
  },
  mbChipText: { ...typography.caption, color: '#fff', fontWeight: '600' },
  mbCredits: { gap: 2, marginTop: spacing.xs },
  mbCreditsHeading: {
    ...typography.caption, color: 'rgba(255,255,255,0.55)',
    fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6,
  },
  sleepPanel: {
    marginTop: spacing.xl, marginHorizontal: spacing.xxl,
    padding: spacing.lg, gap: spacing.md,
  },
  sleepTitle: { ...typography.subtitle, color: '#fff' },
  sleepChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  sleepChip: {
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: 999,
    backgroundColor: glass.fillStrong,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.borderSoft,
  },
  sleepChipText: { ...typography.caption, color: '#fff', fontWeight: '700' },
  pressedChip: { opacity: 0.8 },
  queueSection: {
    marginTop: spacing.xxl, marginHorizontal: spacing.lg,
    paddingVertical: spacing.lg, gap: spacing.xs,
  },
  queueHeading: {
    ...typography.section, color: '#fff',
    paddingHorizontal: spacing.lg, marginBottom: spacing.xs,
  },
});
