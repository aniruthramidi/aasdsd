import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { TRENDING_PLAYLIST_ID, tunelyApi } from '@/services/api';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Playlist, Track } from '@/types/music';
import { formatTotalDuration } from '@/utils/format';

export default function PlaylistDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const playlists = useLibraryStore((state) => state.playlists);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const shuffle = usePlayerStore((state) => state.shuffle);

  const remotePlaylists = useLibraryStore((state) => state.remotePlaylists);
  const remoteTracksById = useLibraryStore((state) => state.remoteTracksById);
  const cacheRemotePlaylists = useLibraryStore((state) => state.cacheRemotePlaylists);
  const cacheRemoteTracks = useLibraryStore((state) => state.cacheRemoteTracks);
  const backendUrl = useBackendUrl();
  const [remote, setRemote] = useState<{ playlist: Playlist; tracks: Track[] } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const localPlaylist = useMemo(
    () => playlists.find((item) => item.id === id)
      ?? remotePlaylists.find((item) => item.id === id),
    [playlists, remotePlaylists, id],
  );
  const isTrending = id === TRENDING_PLAYLIST_ID;
  const isRemote = Boolean(backendUrl && id && !playlists.some((pl) => pl.id === id));

  const loadRemote = useCallback(async () => {
    if (!isRemote || !id) return;
    try {
      if (isTrending) {
        // Top Trending playlist card on Home: tracks come from charts.
        const tracks = await tunelyApi.charts('IN');
        const playlist: Playlist = {
          id: TRENDING_PLAYLIST_ID,
          title: 'Top Trending',
          subtitle: 'Trending in India',
          description: 'The most-played songs in India right now, from YouTube Music charts.',
          trackIds: tracks.map((t) => t.id),
          artwork: {
            primary: '#3A1C1C', secondary: '#FF453A', glow: '#FF9F0A', icon: 'trending-up',
          },
          updatedLabel: 'YouTube Music charts',
          thumbnailUrl: tracks[0]?.thumbnailUrl,
          source: 'youtube',
          trackCount: tracks.length,
        };
        setRemote({ playlist, tracks });
        setError(null);
        cacheRemoteTracks(tracks);
        return;
      }
      const result = await tunelyApi.playlist(id);
      setRemote(result);
      setError(null);
      cacheRemotePlaylists([result.playlist]);
      cacheRemoteTracks(result.tracks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this playlist.');
    }
  }, [isRemote, isTrending, id, cacheRemotePlaylists, cacheRemoteTracks]);

  useEffect(() => { const t = setTimeout(() => void loadRemote(), 0); return () => clearTimeout(t); }, [loadRemote]);

  const playlist = remote?.playlist ?? localPlaylist;
  const loading = isRemote && !remote && !error;

  const tracks = useMemo(() => {
    if (remote) return remote.tracks;
    if (!playlist) return [];
    return playlist.trackIds
      .map((trackId) => remoteTracksById[trackId])
      .filter((track): track is Track => Boolean(track));
  }, [playlist, remote, remoteTracksById]);

  if (!playlist && !loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={colors.textPrimary} />
          </Pressable>
        </View>
        {error ? (
          <EmptyState
            icon="cloud-offline-outline"
            title="Couldn't load playlist"
            description={error}
            actionLabel="Retry"
            onAction={() => void loadRemote()}
          />
        ) : (
          <EmptyState
            icon="albums-outline"
            title="Playlist not found"
            description="This playlist may have been removed."
          />
        )}
      </SafeAreaView>
    );
  }

  if (!playlist) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={colors.textPrimary} />
          </Pressable>
        </View>
        <SkeletonRows count={8} />
      </SafeAreaView>
    );
  }

  const handlePlayAll = () => {
    if (tracks.length === 0) return;
    playTrack(tracks[0], tracks);
    router.push('/player');
  };

  const handleShufflePlay = () => {
    if (tracks.length === 0) return;
    if (!shuffle) toggleShuffle();
    const randomIndex = Math.floor(Math.random() * tracks.length);
    playTrack(tracks[randomIndex], tracks);
    router.push('/player');
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={22} color={colors.textPrimary} />
        </Pressable>
        <Text numberOfLines={1} style={styles.topTitle}>
          {playlist.subtitle}
        </Text>
        <View style={styles.topSpacer} />
      </View>

      <FlashList
        data={tracks}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing}
            onRefresh={async () => { setRefreshing(true); await loadRemote(); setRefreshing(false); }}
            tintColor={colors.accent} colors={[colors.accent]} />
        }
        ListHeaderComponent={
          <View style={styles.hero}>
            <ArtworkTile artwork={playlist.artwork} size={184} borderRadius={22} thumbnailUrl={playlist.thumbnailUrl} />

            <View style={styles.heroCopy}>
              <Text style={styles.title}>{playlist.title}</Text>
              <Text style={styles.description}>{playlist.description}</Text>
              <Text style={styles.meta}>
                {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
                {tracks.length > 0 ? ` · ${formatTotalDuration(tracks)}` : ''}
                {` · ${playlist.updatedLabel}`}
              </Text>
            </View>

            <View style={styles.ctaRow}>
              <Pressable
                onPress={handlePlayAll}
                disabled={tracks.length === 0}
                style={({ pressed }) => [
                  styles.playBtn,
                  tracks.length === 0 && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="play" size={18} color={colors.accentText} />
                <Text style={styles.playBtnText}>Play</Text>
              </Pressable>

              <Pressable
                onPress={handleShufflePlay}
                disabled={tracks.length === 0}
                style={({ pressed }) => [
                  styles.shuffleBtn,
                  tracks.length === 0 && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="shuffle" size={18} color={colors.textPrimary} />
                <Text style={styles.shuffleBtnText}>Shuffle</Text>
              </Pressable>
            </View>
          </View>
        }
        renderItem={({ item, index }) => (
          <TrackRow
            track={item}
            index={index}
            contextQueue={tracks}
            showIndex
          />
        )}
        ListEmptyComponent={
          loading ? (
            <SkeletonRows count={6} />
          ) : error ? (
            <EmptyState icon="cloud-offline-outline" title="Couldn't load playlist"
              description={error} actionLabel="Retry" onAction={() => void loadRemote()} />
          ) : (
            <EmptyState
              icon="musical-notes-outline"
              title="Empty playlist"
              description="Add tracks from Search or Home to start listening."
            />
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTitle: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  topSpacer: {
    width: 38,
  },
  listContent: {
    paddingBottom: spacing.xxxl,
  },
  hero: {
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.lg,
  },
  heroCopy: {
    alignItems: 'center',
    gap: spacing.xs + 2,
  },
  title: {
    ...typography.hero,
    fontSize: 26,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  description: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: 'center',
    maxWidth: 320,
  },
  meta: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  ctaRow: {
    flexDirection: 'row',
    width: '100%',
    gap: spacing.md,
  },
  playBtn: {
    flex: 1,
    height: 48,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  playBtnText: {
    ...typography.subtitle,
    color: colors.accentText,
    fontWeight: '700',
  },
  shuffleBtn: {
    flex: 1,
    height: 48,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  shuffleBtnText: {
    ...typography.subtitle,
    color: colors.textPrimary,
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.84,
  },
});
