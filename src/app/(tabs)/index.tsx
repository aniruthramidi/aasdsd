import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { AlbumCard } from '@/components/AlbumCard';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { tunelyApi } from '@/services/api';
import { useAuthStore } from '@/stores/useAuthStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Album, Track } from '@/types/music';
import { formatGreeting } from '@/utils/format';

export default function HomeScreen() {
  const user = useAuthStore((state) => state.user);
  const recentTrackIds = useLibraryStore((state) => state.recentTrackIds);
  const remoteTracksById = useLibraryStore((state) => state.remoteTracksById);
  const cacheRemoteTracks = useLibraryStore((state) => state.cacheRemoteTracks);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const backendUrl = useBackendUrl();

  const [charts, setCharts] = useState<Track[] | null>(null);
  const [chartsError, setChartsError] = useState<string | null>(null);
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [albumsError, setAlbumsError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadCharts = useCallback(async () => {
    if (!backendUrl) return;
    const [chartsResult, albumsResult] = await Promise.allSettled([
      tunelyApi.charts('IN'),
      tunelyApi.featuredAlbums(20),
    ]);
    if (chartsResult.status === 'fulfilled') {
      setCharts(chartsResult.value.slice(0, 10));
      cacheRemoteTracks(chartsResult.value);
      setChartsError(null);
    } else {
      setChartsError(
        chartsResult.reason instanceof Error
          ? chartsResult.reason.message
          : 'Could not load charts.',
      );
    }
    if (albumsResult.status === 'fulfilled') {
      setAlbums(albumsResult.value);
      setAlbumsError(null);
    } else {
      setAlbumsError(
        albumsResult.reason instanceof Error
          ? albumsResult.reason.message
          : 'Could not load albums.',
      );
    }
  }, [backendUrl, cacheRemoteTracks]);

  useEffect(() => { const t = setTimeout(() => void loadCharts(), 0); return () => clearTimeout(t); }, [loadCharts]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadCharts();
    setRefreshing(false);
  }, [loadCharts]);

  const greeting = useMemo(() => formatGreeting(), []);
  const recentTracks = useMemo(
    () =>
      recentTrackIds
        .map((id) => remoteTracksById[id])
        .filter((item): item is Track => Boolean(item && item.source === 'youtube')),
    [recentTrackIds, remoteTracksById],
  );
  const shownTracks = recentTracks.length > 0 ? recentTracks : (charts ?? []);
  const quickPicks = useMemo(() => (albums ?? []).slice(0, 4), [albums]);

  const openAlbum = (album: Album) => {
    router.push({ pathname: '/album/[id]', params: { id: album.id } });
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <FlashList
        data={shownTracks}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
            tintColor={colors.accent} colors={[colors.accent]} />
        }
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            <ScreenHeader
              title={greeting}
              subtitle={user ? `Welcome back, ${user.displayName}` : 'Ready to listen'}
              rightSlot={
                <Pressable
                  onPress={() => router.push('/(tabs)/search')}
                  style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
                  android_ripple={{ color: colors.surfacePressed, borderless: true }}
                  accessibilityRole="button"
                  accessibilityLabel="Search music"
                >
                  <Ionicons name="search" size={20} color={colors.textPrimary} />
                </Pressable>
              }
            />

            <Pressable
              onPress={() => router.push('/(tabs)/profile')}
              style={({ pressed }) => [styles.statusChip, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Backend settings"
            >
              <View style={[styles.statusDot, { backgroundColor: backendUrl ? colors.accent : colors.warning }]} />
              <Text numberOfLines={1} style={styles.statusText}>
                {backendUrl ? `YouTube Music live · ${backendUrl.replace(/^https?:\/\//, '')}` : 'Backend offline — check Profile'}
              </Text>
              <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
            </Pressable>

            <View style={styles.quickGrid}>
              {quickPicks.map((album) => (
                <Pressable
                  key={album.id}
                  onPress={() => openAlbum(album)}
                  style={({ pressed }) => [styles.quickCard, pressed && styles.pressed]}
                  android_ripple={{ color: colors.surfacePressed }}
                >
                  <ArtworkTile
                    artwork={{ primary: '#163A3E', secondary: '#2EE59D', glow: '#536DFE', icon: 'disc' }}
                    size={52} borderRadius={0}
                    showRing={false} thumbnailUrl={album.thumbnailUrl} />
                  <Text numberOfLines={2} style={styles.quickTitle}>{album.title}</Text>
                </Pressable>
              ))}
            </View>

            {backendUrl ? (
              <>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Trending in India</Text>
                  <Pressable onPress={() => void loadCharts()} hitSlop={8}>
                    <Text style={styles.sectionAction}>Refresh</Text>
                  </Pressable>
                </View>
                {!charts && !chartsError ? (
                  <SkeletonRows count={4} />
                ) : chartsError && !charts ? (
                  <View style={styles.errorCard}>
                    <Ionicons name="cloud-offline-outline" size={20} color={colors.warning} />
                    <Text style={styles.errorText}>{chartsError}</Text>
                    <Pressable onPress={() => void loadCharts()} hitSlop={8}>
                      <Text style={styles.sectionAction}>Retry</Text>
                    </Pressable>
                  </View>
                ) : (
                  (charts ?? []).map((track, index) => (
                    <TrackRow key={track.id} track={track} index={index}
                      contextQueue={charts ?? []} showIndex />
                  ))
                )}
              </>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Featured Albums</Text>
              <Pressable onPress={() => router.push('/(tabs)/search')} hitSlop={8}>
                <Text style={styles.sectionAction}>Search albums</Text>
              </Pressable>
            </View>

            <View style={styles.carouselWrapper}>
              {!albums && !albumsError ? (
                <SkeletonRows count={2} />
              ) : albumsError && !albums ? (
                <View style={styles.errorCard}>
                  <Ionicons name="cloud-offline-outline" size={20} color={colors.warning} />
                  <Text style={styles.errorText}>{albumsError}</Text>
                  <Pressable onPress={() => void loadCharts()} hitSlop={8}>
                    <Text style={styles.sectionAction}>Retry</Text>
                  </Pressable>
                </View>
              ) : (
                <FlashList
                  data={albums ?? []}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  keyExtractor={(item) => item.id}
                  contentContainerStyle={styles.carouselContent}
                  ItemSeparatorComponent={() => <View style={styles.carouselSpacer} />}
                  renderItem={({ item }) => (
                    <AlbumCard album={item} onPress={() => openAlbum(item)} />
                  )}
                />
              )}
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                {recentTracks.length > 0 ? 'Recently Played' : 'Trending Tracks'}
              </Text>
              <Pressable
                onPress={() => { const first = shownTracks[0]; if (first) { playTrack(first, shownTracks); router.push('/player'); } }}
                hitSlop={8}
              >
                <Text style={styles.sectionAction}>Play all</Text>
              </Pressable>
            </View>
          </View>
        }
        renderItem={({ item }) => <TrackRow track={item} contextQueue={shownTracks} />}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  listContent: { paddingBottom: 112 },
  headerBlock: { gap: spacing.lg, paddingBottom: spacing.xs },
  headerIconBtn: {
    width: 40, height: 40, borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated, borderWidth: 1,
    borderColor: colors.borderSubtle, alignItems: 'center', justifyContent: 'center',
  },
  statusChip: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    marginHorizontal: spacing.lg, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2,
    backgroundColor: colors.surface, borderRadius: radii.pill,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { ...typography.caption, color: colors.textSecondary, flex: 1 },
  quickGrid: {
    flexDirection: 'row', flexWrap: 'wrap',
    paddingHorizontal: spacing.lg, gap: spacing.sm,
  },
  quickCard: {
    width: '48.7%', flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.surface, borderRadius: radii.md, overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.borderSubtle,
    gap: spacing.sm + 2, paddingRight: spacing.sm,
  },
  quickTitle: {
    ...typography.caption, fontSize: 13, fontWeight: '600',
    color: colors.textPrimary, flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    paddingHorizontal: spacing.lg, paddingTop: spacing.xs,
  },
  sectionTitle: { ...typography.section, color: colors.textPrimary },
  sectionAction: { ...typography.caption, color: colors.accent, fontWeight: '600' },
  errorCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    marginHorizontal: spacing.lg, padding: spacing.lg,
    backgroundColor: colors.surface, borderRadius: radii.lg,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  errorText: { ...typography.body, color: colors.textSecondary, flex: 1 },
  carouselWrapper: { minHeight: 204 },
  carouselContent: { paddingHorizontal: spacing.lg },
  carouselSpacer: { width: spacing.md },
  pressed: { opacity: 0.78 },
});
