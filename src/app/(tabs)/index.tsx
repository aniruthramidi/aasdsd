import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { SkeletonRows } from '@/components/Skeleton';
import {
  TRENDING_PLAYLIST_ID, tunelyApi, type MovieHits,
} from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { colors, spacing, typography } from '@/theme/tokens';
import type { Album, Playlist, Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

const DISC_ARTWORK = {
  primary: '#1C1C3A', secondary: '#0A84FF', glow: '#BF5AF2', icon: 'disc' as const,
};
const TRENDING_ARTWORK = {
  primary: '#3A1C1C', secondary: '#FF453A', glow: '#FF9F0A', icon: 'trending-up' as const,
};

type MovieHitItem =
  | { kind: 'album'; album: Album }
  | { kind: 'playlist'; playlist: Playlist };

export default function HomeScreen() {
  const recentTrackIds = useLibraryStore((state) => state.recentTrackIds);
  const remoteTracksById = useLibraryStore((state) => state.remoteTracksById);
  const cacheRemoteTracks = useLibraryStore((state) => state.cacheRemoteTracks);
  const cacheRemotePlaylists = useLibraryStore((state) => state.cacheRemotePlaylists);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const backendUrl = useBackendUrl();

  const monthLabel = useMemo(
    () => new Date().toLocaleString('en', { month: 'long' }),
    [],
  );

  const [movieHits, setMovieHits] = useState<MovieHits | null>(null);
  const [movieHitsError, setMovieHitsError] = useState<string | null>(null);
  const [trending, setTrending] = useState<Track[] | null>(null);
  const [trendingError, setTrendingError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!backendUrl) return;
    const [hitsResult, trendingResult] = await Promise.allSettled([
      tunelyApi.movieHits(monthLabel),
      tunelyApi.charts('IN'),
    ]);
    if (hitsResult.status === 'fulfilled') {
      setMovieHits(hitsResult.value);
      cacheRemotePlaylists(hitsResult.value.playlists);
      setMovieHitsError(null);
    } else {
      setMovieHitsError(
        hitsResult.reason instanceof Error
          ? hitsResult.reason.message
          : 'Could not load movie hits.',
      );
    }
    if (trendingResult.status === 'fulfilled') {
      setTrending(trendingResult.value);
      cacheRemoteTracks(trendingResult.value);
      setTrendingError(null);
    } else {
      setTrendingError(
        trendingResult.reason instanceof Error
          ? trendingResult.reason.message
          : 'Could not load trending tracks.',
      );
    }
  }, [backendUrl, cacheRemotePlaylists, cacheRemoteTracks, monthLabel]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  // Real history only: never backfill with charts or anything else.
  const recentTracks = useMemo(
    () => recentTrackIds
      .map((id) => remoteTracksById[id])
      .filter((item): item is Track => Boolean(item && item.source === 'youtube')),
    [recentTrackIds, remoteTracksById],
  );

  const movieHitItems = useMemo<MovieHitItem[]>(() => {
    // Interleave albums/playlists so neither buries the other; cap the rail.
    const albums = (movieHits?.albums ?? []).map(
      (album) => ({ kind: 'album' as const, album }),
    );
    const playlists = (movieHits?.playlists ?? []).map(
      (playlist) => ({ kind: 'playlist' as const, playlist }),
    );
    const items: MovieHitItem[] = [];
    for (let i = 0; i < Math.max(albums.length, playlists.length); i += 1) {
      if (albums[i]) items.push(albums[i]);
      if (playlists[i]) items.push(playlists[i]);
    }
    return items.slice(0, 30);
  }, [movieHits]);

  const openMovieHit = (item: MovieHitItem) => {
    if (item.kind === 'album') {
      router.push({ pathname: '/album/[id]', params: { id: item.album.id } });
    } else {
      router.push({ pathname: '/playlist/[id]', params: { id: item.playlist.id } });
    }
  };

  const errorCard = (message: string) => (
    <View style={styles.errorCard}>
      <Ionicons name="cloud-offline-outline" size={20} color={colors.warning} />
      <Text style={styles.errorText}>{message}</Text>
      <Pressable onPress={() => void load()} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry">
        <Text style={styles.sectionAction}>Retry</Text>
      </Pressable>
    </View>
  );

  const squareCard = (
    title: string,
    subtitle: string,
    thumbnailUrl: string | undefined,
    onPress: () => void,
    accessibilityLabel: string,
  ) => (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.squareCard, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      {thumbnailUrl ? (
        <Image
          source={{ uri: squareArtworkUrl(thumbnailUrl, 336) }}
          style={styles.squareImage}
          resizeMode="cover"
        />
      ) : (
        <ArtworkTile artwork={DISC_ARTWORK} size={168} borderRadius={12} showRing={false} />
      )}
      <Text numberOfLines={1} style={styles.cardTitle}>{title}</Text>
      <Text numberOfLines={1} style={styles.cardSubtitle}>{subtitle}</Text>
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#fff"
            colors={['#fff']}
          />
        }
      >
        <View style={styles.headerRow}>
          <Text style={styles.homeTitle}>Home</Text>
          <Pressable
            onPress={() => router.push('/(tabs)/profile')}
            style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Profile, Aniruth Reddy"
          >
            <Text style={styles.avatarText}>AR</Text>
          </Pressable>
        </View>

        {/* Movie Hits (current month) */}
        <Text style={styles.sectionTitle}>{monthLabel} Movie Hits</Text>
        {!movieHits && !movieHitsError ? (
          <View style={styles.skeletonPad}><SkeletonRows count={2} /></View>
        ) : movieHitsError && movieHitItems.length === 0 ? (
          errorCard(movieHitsError)
        ) : movieHitItems.length === 0 ? (
          <Text style={styles.emptyNote}>
            No movie hits came back from YouTube Music right now. Pull to refresh.
          </Text>
        ) : (
          <FlashList
            data={movieHitItems}
            horizontal
            showsHorizontalScrollIndicator={false}
            keyExtractor={(item) =>
              item.kind === 'album' ? `album-${item.album.id}` : `playlist-${item.playlist.id}`}
            contentContainerStyle={styles.carouselContent}
            ItemSeparatorComponent={() => <View style={{ width: spacing.md }} />}
            renderItem={({ item }) =>
              item.kind === 'album'
                ? squareCard(
                    item.album.title,
                    `${item.album.artist}${item.album.year ? ` · ${item.album.year}` : ''}`,
                    item.album.thumbnailUrl,
                    () => openMovieHit(item),
                    `Open album ${item.album.title} by ${item.album.artist}`,
                  )
                : squareCard(
                    item.playlist.title,
                    item.playlist.trackCount != null
                      ? `${item.playlist.trackCount} tracks · ${item.playlist.subtitle}`
                      : item.playlist.subtitle,
                    item.playlist.thumbnailUrl,
                    () => openMovieHit(item),
                    `Open playlist ${item.playlist.title}`,
                  )}
          />
        )}

        {/* Recently Played: only when there is real listening history. */}
        {recentTracks.length > 0 ? (
          <>
            <Pressable
              style={styles.recentHeader}
              onPress={() => router.push('/(tabs)/library')}
              accessibilityRole="button"
              accessibilityLabel="Recently played, open library"
            >
              <Text style={styles.sectionTitle}>Recently Played</Text>
              <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
            </Pressable>
            <FlashList
              data={recentTracks}
              horizontal
              showsHorizontalScrollIndicator={false}
              keyExtractor={(item) => `recent-${item.id}`}
              contentContainerStyle={styles.carouselContent}
              ItemSeparatorComponent={() => <View style={{ width: spacing.md }} />}
              renderItem={({ item }) =>
                squareCard(
                  item.title,
                  item.artist,
                  item.thumbnailUrl,
                  () => { playTrack(item, recentTracks); router.push('/player'); },
                  `Play ${item.title} by ${item.artist}`,
                )}
            />
          </>
        ) : null}

        {/* Top Trending: one playlist card; the track list lives in the
            playlist detail screen, not on Home. */}
        <Text style={[styles.sectionTitle, styles.trendingTitle]}>Top Trending</Text>
        {!trending && !trendingError ? (
          <View style={styles.skeletonPad}><SkeletonRows count={2} /></View>
        ) : trendingError && !trending ? (
          errorCard(trendingError)
        ) : (
          <Pressable
            onPress={() =>
              router.push({
                pathname: '/playlist/[id]',
                params: { id: TRENDING_PLAYLIST_ID },
              })}
            style={({ pressed }) => [styles.trendingCard, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Open Top Trending playlist, trending in India"
          >
            {trending?.[0]?.thumbnailUrl ? (
              <Image
                source={{ uri: squareArtworkUrl(trending[0].thumbnailUrl, 336) }}
                style={styles.trendingImage}
                resizeMode="cover"
              />
            ) : (
              <ArtworkTile
                artwork={TRENDING_ARTWORK}
                size={120}
                borderRadius={12}
                showRing={false}
              />
            )}
            <View style={styles.trendingCopy}>
              <Text style={styles.trendingLabel}>Playlist</Text>
              <Text numberOfLines={2} style={styles.trendingName}>Top Trending</Text>
              <Text numberOfLines={2} style={styles.trendingSubtitle}>
                Trending in India
                {trending && trending.length > 0 ? ` · ${trending.length} tracks` : ''}
              </Text>
            </View>
            {trending && trending.length > 0 ? (
              <Pressable
                onPress={() => { playTrack(trending[0], trending); router.push('/player'); }}
                hitSlop={10}
                style={({ pressed }) => [styles.trendingPlay, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Play Top Trending"
              >
                <Ionicons name="play" size={22} color="#000" />
              </Pressable>
            ) : null}
          </Pressable>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#000' },
  listContent: { paddingBottom: 190 },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.xl,
  },
  homeTitle: { fontSize: 40, lineHeight: 46, fontWeight: '800', letterSpacing: -1, color: '#fff' },
  avatar: {
    width: 46, height: 46, borderRadius: 23,
    backgroundColor: '#3A3A4A', borderWidth: 2, borderColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  sectionTitle: {
    fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -0.4,
    color: '#fff', paddingHorizontal: spacing.xl, marginBottom: spacing.md,
  },
  carouselContent: { paddingHorizontal: spacing.xl },
  squareCard: { width: 168, gap: 3 },
  squareImage: {
    width: 168, height: 168, aspectRatio: 1, borderRadius: 12, backgroundColor: '#1C1C1E',
  },
  cardTitle: { ...typography.subtitle, color: '#fff', marginTop: spacing.sm },
  cardSubtitle: { ...typography.body, color: colors.textSecondary },
  recentHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 2,
    marginTop: spacing.xxl,
  },
  emptyNote: {
    ...typography.body, color: colors.textSecondary, paddingHorizontal: spacing.xl,
  },
  trendingTitle: { marginTop: spacing.xxl },
  trendingCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.lg,
    marginHorizontal: spacing.xl, padding: spacing.md,
    borderRadius: 16, backgroundColor: colors.surface,
  },
  trendingImage: {
    width: 120, height: 120, aspectRatio: 1, borderRadius: 12, backgroundColor: '#1C1C1E',
  },
  trendingCopy: { flex: 1, gap: 2 },
  trendingLabel: {
    ...typography.micro, color: colors.textMuted,
    textTransform: 'uppercase', letterSpacing: 1,
  },
  trendingName: { fontSize: 22, lineHeight: 27, fontWeight: '700', color: '#fff' },
  trendingSubtitle: { ...typography.body, color: colors.textSecondary },
  trendingPlay: {
    width: 48, height: 48, borderRadius: 24, backgroundColor: '#fff',
    alignItems: 'center', justifyContent: 'center',
  },
  sectionAction: { ...typography.caption, color: colors.accent, fontWeight: '600' },
  errorCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    marginHorizontal: spacing.xl, padding: spacing.lg,
    backgroundColor: colors.surface, borderRadius: 16,
  },
  errorText: { ...typography.body, color: colors.textSecondary, flex: 1 },
  skeletonPad: { paddingHorizontal: spacing.xl },
  pressed: { opacity: 0.8 },
});
