import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { Glass } from '@/components/Glass';
import { SkeletonRows } from '@/components/Skeleton';
import {
  TRENDING_PLAYLIST_ID, tunelyApi, type MovieHits,
} from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useOnboardingStore } from '@/stores/useOnboardingStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { colors, glass, spacing } from '@/theme/tokens';
import type { Album, Playlist, Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

/** Spotify-style Home palette. Green is reserved for active/play states. */
const SPOTIFY = {
  bg: '#121212',
  card: '#2A2A2A',
  cardPressed: '#3A3A3A',
  surface: '#1F1F1F',
  green: '#1DB954',
  textSecondary: '#B3B3B3',
  avatar: '#535353',
} as const;

const DISC_ARTWORK = {
  primary: '#1C1C3A', secondary: '#0A84FF', glow: '#BF5AF2', icon: 'disc' as const,
};
const TRENDING_ARTWORK = {
  primary: '#3A1C1C', secondary: '#FF453A', glow: '#FF9F0A', icon: 'trending-up' as const,
};

type MovieHitItem =
  | { kind: 'album'; album: Album }
  | { kind: 'playlist'; playlist: Playlist };

function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export default function HomeScreen() {
  const recentTrackIds = useLibraryStore((state) => state.recentTrackIds);
  const remoteTracksById = useLibraryStore((state) => state.remoteTracksById);
  const cacheRemoteTracks = useLibraryStore((state) => state.cacheRemoteTracks);
  const cacheRemotePlaylists = useLibraryStore((state) => state.cacheRemotePlaylists);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const backendUrl = useBackendUrl();
  const preferredLanguages = useOnboardingStore((state) => state.languages);
  const favouriteArtists = useOnboardingStore((state) => state.favouriteArtists);
  // Onboarding preferences personalise Home; joined keys keep `load`
  // stable unless the actual selection changes.
  const languagesKey = JSON.stringify(preferredLanguages);
  const artistsKey = JSON.stringify(favouriteArtists.map((artist) => artist.name));

  const monthLabel = useMemo(
    () => new Date().toLocaleString('en', { month: 'long' }),
    [],
  );
  const greeting = useMemo(() => greetingForHour(new Date().getHours()), []);
  const [filter, setFilter] = useState<'all' | 'music'>('music');

  const [movieHits, setMovieHits] = useState<MovieHits | null>(null);
  const [movieHitsError, setMovieHitsError] = useState<string | null>(null);
  const [trending, setTrending] = useState<Track[] | null>(null);
  const [trendingError, setTrendingError] = useState<string | null>(null);
  const [featured, setFeatured] = useState<Album[] | null>(null);
  const [featuredError, setFeaturedError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!backendUrl) return;
    const prefs = {
      languages: JSON.parse(languagesKey) as string[],
      artists: JSON.parse(artistsKey) as string[],
    };
    const [hitsResult, trendingResult, featuredResult] = await Promise.allSettled([
      tunelyApi.movieHits(monthLabel, prefs),
      tunelyApi.charts('IN'),
      tunelyApi.featuredAlbums(24, prefs),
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
    if (featuredResult.status === 'fulfilled') {
      setFeatured(featuredResult.value);
      setFeaturedError(null);
    } else {
      setFeaturedError(
        featuredResult.reason instanceof Error
          ? featuredResult.reason.message
          : 'Could not load albums.',
      );
    }
  }, [backendUrl, cacheRemotePlaylists, cacheRemoteTracks, monthLabel, languagesKey, artistsKey]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  // Real history only: never backfill with charts or anything else, so
  // initial users simply don't see "Jump back in".
  const recentTracks = useMemo(
    () => recentTrackIds
      .map((id) => remoteTracksById[id])
      .filter(
        (item): item is Track =>
          Boolean(item && (item.source === 'youtube' || item.source === 'generated'
            || item.source === 'free')),
      ),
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

  // Quick-pick grid: movie hits first, trending tracks as fallback.
  const quickPicks = useMemo(() => {
    if (movieHitItems.length > 0) {
      return movieHitItems.slice(0, 8).map((item) => ({
        key: item.kind === 'album' ? `album-${item.album.id}` : `playlist-${item.playlist.id}`,
        title: item.kind === 'album' ? item.album.title : item.playlist.title,
        thumbnailUrl: item.kind === 'album' ? item.album.thumbnailUrl : item.playlist.thumbnailUrl,
        onPress: () => openMovieHit(item),
      }));
    }
    return (trending ?? []).slice(0, 8).map((track) => ({
      key: `track-${track.id}`,
      title: track.title,
      thumbnailUrl: track.thumbnailUrl,
      onPress: () => { playTrack(track, trending ?? []); router.push('/player'); },
    }));
  }, [movieHitItems, trending, playTrack]);

  const madeForYou = useMemo(() => (featured ?? []).slice(0, 12), [featured]);
  const popularAlbums = useMemo(() => (featured ?? []).slice(12, 24), [featured]);

  const openMovieHit = (item: MovieHitItem) => {
    if (item.kind === 'album') {
      router.push({ pathname: '/album/[id]', params: { id: item.album.id } });
    } else {
      router.push({ pathname: '/playlist/[id]', params: { id: item.playlist.id } });
    }
  };

  const errorCard = (message: string) => (
    <View style={styles.errorCard}>
      <Ionicons name="cloud-offline-outline" size={20} color="#FF9F0A" />
      <Text style={styles.errorText}>{message}</Text>
      <Pressable onPress={() => void load()} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry">
        <Text style={styles.retry}>Retry</Text>
      </Pressable>
    </View>
  );

  /** Square Spotify card: cover, title, subtitle. */
  const squareCard = (
    title: string,
    subtitle: string,
    thumbnailUrl: string | undefined,
    onPress: () => void,
    accessibilityLabel: string,
    size = 156,
  ) => (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [{ width: size }, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <View style={[styles.squareWrap, { width: size, height: size }]}>
        {thumbnailUrl ? (
          <Image
            source={{ uri: squareArtworkUrl(thumbnailUrl, size * 2) }}
            style={[styles.squareImage, { width: size, height: size }]}
            resizeMode="cover"
          />
        ) : (
          <ArtworkTile artwork={DISC_ARTWORK} size={size} borderRadius={20} showRing={false} />
        )}
        <View style={styles.cardPlayBadge} pointerEvents="none">
          <Ionicons name="play" size={15} color={colors.accentText} />
        </View>
      </View>
      <Text numberOfLines={2} style={styles.cardTitle}>{title}</Text>
      <Text numberOfLines={1} style={styles.cardSubtitle}>{subtitle}</Text>
    </Pressable>
  );

  const albumRail = (albums: Album[]) => (
    <FlashList
      data={albums}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyExtractor={(item) => `album-${item.id}`}
      contentContainerStyle={styles.carouselContent}
      ItemSeparatorComponent={() => <View style={{ width: spacing.md }} />}
      renderItem={({ item }) =>
        squareCard(
          item.title,
          `${item.artist}${item.year ? ` · ${item.year}` : ''}`,
          item.thumbnailUrl,
          () => router.push({ pathname: '/album/[id]', params: { id: item.id } }),
          `Open album ${item.title} by ${item.artist}`,
        )}
    />
  );

  const filterChip = (value: 'all' | 'music', label: string) => {
    const active = filter === value;
    return (
      <Pressable
        onPress={() => setFilter(value)}
        style={({ pressed }) => [
          styles.chip, active && styles.chipActive, pressed && styles.pressed,
        ]}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityLabel={`${label} filter`}
      >
        <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
      </Pressable>
    );
  };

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
            colors={[SPOTIFY.green]}
          />
        }
      >
        {/* Spotify top row: avatar + filter chips */}
        <View style={styles.topRow}>
          <Pressable
            onPress={() => router.push('/(tabs)/profile')}
            style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Profile, Aniruth Reddy"
          >
            <Text style={styles.avatarText}>AR</Text>
          </Pressable>
          {filterChip('all', 'All')}
          {filterChip('music', 'Music')}
          <Pressable
            onPress={() => router.push('/free-music')}
            style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Free Music, full Creative Commons and public domain songs"
          >
            <Text style={styles.chipText}>Free Music</Text>
          </Pressable>
        </View>

        <Glass style={styles.heroCard}>
          <View style={styles.heroGlow} pointerEvents="none" />
          <Text style={styles.heroEyebrow}>TUNELY</Text>
          <Text style={styles.greeting}>{greeting}</Text>
          <Text style={styles.heroSubtitle}>
            {favouriteArtists.length > 0
              ? `Picked around ${favouriteArtists.slice(0, 2).map((a) => a.name).join(' & ')}`
              : 'Your music, beautifully in glass.'}
          </Text>
        </Glass>

        {/* 2-column quick-pick grid */}
        {quickPicks.length > 0 ? (
          <View style={styles.quickGrid}>
            {quickPicks.map((pick) => (
              <Pressable
                key={pick.key}
                onPress={pick.onPress}
                style={({ pressed }) => [
                  styles.quickCard, pressed && styles.quickCardPressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Open ${pick.title}`}
              >
                {pick.thumbnailUrl ? (
                  <Image
                    source={{ uri: squareArtworkUrl(pick.thumbnailUrl, 112) }}
                    style={styles.quickThumb}
                    resizeMode="cover"
                  />
                ) : (
                  <ArtworkTile artwork={DISC_ARTWORK} size={56} borderRadius={4} showRing={false} />
                )}
                <Text numberOfLines={2} style={styles.quickTitle}>{pick.title}</Text>
              </Pressable>
            ))}
          </View>
        ) : !movieHits && !trending && !movieHitsError && !trendingError ? (
          <View style={styles.skeletonPad}><SkeletonRows count={3} /></View>
        ) : null}

        {/* Made For You */}
        <Text style={styles.sectionTitle}>Made For You</Text>
        {!featured && !featuredError ? (
          <View style={styles.skeletonPad}><SkeletonRows count={2} /></View>
        ) : featuredError && madeForYou.length === 0 ? (
          errorCard(featuredError)
        ) : madeForYou.length === 0 ? (
          <Text style={styles.emptyNote}>Nothing here yet. Pull to refresh.</Text>
        ) : (
          albumRail(madeForYou)
        )}

        {/* December Movie Hits */}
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

        {/* Jump back in: only with real listening history. */}
        {recentTracks.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>Jump back in</Text>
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

        {/* Top Trending: one playlist card after scroll; tracks live in
            the playlist detail screen, not on Home. */}
        <Text style={styles.sectionTitle}>Top Trending</Text>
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
                source={{ uri: squareArtworkUrl(trending[0].thumbnailUrl, 224) }}
                style={styles.trendingImage}
                resizeMode="cover"
              />
            ) : (
              <ArtworkTile
                artwork={TRENDING_ARTWORK}
                size={112}
                borderRadius={8}
                showRing={false}
              />
            )}
            <View style={styles.trendingCopy}>
              <Text style={styles.trendingLabel}>Playlist</Text>
              <Text numberOfLines={2} style={styles.trendingName}>Top Trending</Text>
              <Text numberOfLines={2} style={styles.trendingSubtitle}>
                Trending in India
                {trending && trending.length > 0 ? ` · ${trending.length} songs` : ''}
              </Text>
            </View>
            {trending && trending.length > 0 ? (
              <Pressable
                onPress={() => { playTrack(trending[0], trending); router.push('/player'); }}
                hitSlop={10}
                style={({ pressed }) => [styles.playButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Play Top Trending"
              >
                <Ionicons name="play" size={22} color="#000" />
              </Pressable>
            ) : null}
          </Pressable>
        )}

        {/* Popular albums */}
        {popularAlbums.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>Popular albums</Text>
            {albumRail(popularAlbums)}
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  listContent: { paddingBottom: 190 },
  topRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.lg,
  },
  avatar: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: colors.accentMuted,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.border,
    alignItems: 'center', justifyContent: 'center', marginRight: spacing.xs,
  },
  avatarText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  chip: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999,
    backgroundColor: glass.fill,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.borderSoft,
  },
  chipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: colors.accentText },
  heroCard: {
    marginHorizontal: spacing.lg, marginBottom: spacing.lg,
    padding: spacing.xl, gap: 4,
  },
  heroGlow: {
    position: 'absolute', right: -40, top: -60, width: 170, height: 170,
    borderRadius: 85, backgroundColor: 'rgba(29,185,84,0.28)',
  },
  heroEyebrow: {
    color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 2.5,
  },
  greeting: {
    fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.6, color: '#fff',
  },
  heroSubtitle: { color: SPOTIFY.textSecondary, fontSize: 14, lineHeight: 19 },
  quickGrid: {
    flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  quickCard: {
    flexBasis: '48.5%', flexGrow: 1, flexDirection: 'row', alignItems: 'center',
    gap: spacing.sm, backgroundColor: glass.fill, borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.borderSoft,
    overflow: 'hidden', minHeight: 60,
  },
  quickCardPressed: { backgroundColor: glass.fillStrong },
  quickThumb: { width: 60, height: 60, aspectRatio: 1, backgroundColor: SPOTIFY.surface },
  quickTitle: {
    flex: 1, color: '#fff', fontSize: 13, lineHeight: 17, fontWeight: '700',
    paddingRight: spacing.sm,
  },
  sectionTitle: {
    fontSize: 22, lineHeight: 28, fontWeight: '800', letterSpacing: -0.4,
    color: '#fff', paddingHorizontal: spacing.lg,
    marginTop: spacing.xxl, marginBottom: spacing.md,
  },
  carouselContent: { paddingHorizontal: spacing.lg },
  squareImage: { aspectRatio: 1, borderRadius: 20, backgroundColor: SPOTIFY.surface },
  cardTitle: {
    color: '#fff', fontSize: 14, lineHeight: 18, fontWeight: '600', marginTop: spacing.sm,
  },
  cardSubtitle: { color: SPOTIFY.textSecondary, fontSize: 13, lineHeight: 17 },
  emptyNote: {
    color: SPOTIFY.textSecondary, fontSize: 14, paddingHorizontal: spacing.lg,
  },
  trendingCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.lg,
    marginHorizontal: spacing.lg, padding: spacing.md,
    borderRadius: 28, backgroundColor: glass.fill,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.borderSoft,
  },
  trendingImage: {
    width: 112, height: 112, aspectRatio: 1, borderRadius: 20,
    backgroundColor: SPOTIFY.card,
  },
  trendingCopy: { flex: 1, gap: 2 },
  trendingLabel: {
    color: SPOTIFY.textSecondary, fontSize: 11, fontWeight: '700',
    textTransform: 'uppercase', letterSpacing: 1,
  },
  trendingName: { fontSize: 20, lineHeight: 25, fontWeight: '800', color: '#fff' },
  trendingSubtitle: { color: SPOTIFY.textSecondary, fontSize: 14, lineHeight: 19 },
  playButton: {
    width: 48, height: 48, borderRadius: 24, backgroundColor: SPOTIFY.green,
    alignItems: 'center', justifyContent: 'center',
  },
  retry: { color: SPOTIFY.green, fontSize: 14, fontWeight: '700' },
  errorCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    marginHorizontal: spacing.lg, padding: spacing.lg,
    backgroundColor: glass.fill, borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.borderSoft,
  },
  errorText: { color: SPOTIFY.textSecondary, fontSize: 14, flex: 1 },
  skeletonPad: { paddingHorizontal: spacing.lg },
  squareWrap: { borderRadius: 20, overflow: 'hidden' },
  cardPlayBadge: {
    position: 'absolute', right: 10, bottom: 10, width: 34, height: 34,
    borderRadius: 17, backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: glass.border,
    shadowColor: '#000', shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4, shadowRadius: 10, elevation: 6,
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
});
