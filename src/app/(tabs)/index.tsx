import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { tunelyApi } from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { colors, spacing, typography } from '@/theme/tokens';
import type { Album, Track } from '@/types/music';

const TOP_PICK_LABELS = ['We Recommend', 'Made for You', 'New for You', 'We Recommend'];

export default function HomeScreen() {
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

  const load = useCallback(async () => {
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
      setChartsError(chartsResult.reason instanceof Error ? chartsResult.reason.message : 'Could not load charts.');
    }
    if (albumsResult.status === 'fulfilled') {
      setAlbums(albumsResult.value);
      setAlbumsError(null);
    } else {
      setAlbumsError(albumsResult.reason instanceof Error ? albumsResult.reason.message : 'Could not load albums.');
    }
  }, [backendUrl, cacheRemoteTracks]);

  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const recentTracks = useMemo(
    () => recentTrackIds.map((id) => remoteTracksById[id]).filter((item): item is Track => Boolean(item && item.source === 'youtube')),
    [recentTrackIds, remoteTracksById],
  );
  const recentCards = recentTracks.length > 0 ? recentTracks : (charts ?? []);

  const openAlbum = (album: Album) => router.push({ pathname: '/album/[id]', params: { id: album.id } });

  const errorCard = (message: string) => (
    <View style={styles.errorCard}>
      <Ionicons name="cloud-offline-outline" size={20} color={colors.warning} />
      <Text style={styles.errorText}>{message}</Text>
      <Pressable onPress={() => void load()} hitSlop={8}>
        <Text style={styles.sectionAction}>Retry</Text>
      </Pressable>
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <FlashList
        data={charts ?? []}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#fff" colors={['#fff']} />}
        ListHeaderComponent={
          <View>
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

            <Text style={styles.sectionTitle}>Top Picks for You</Text>
            {!albums && !albumsError ? (
              <View style={styles.skeletonPad}><SkeletonRows count={2} /></View>
            ) : albumsError && !albums ? (
              errorCard(albumsError)
            ) : (
              <FlashList
                data={albums ?? []}
                horizontal
                showsHorizontalScrollIndicator={false}
                keyExtractor={(item) => item.id}
                contentContainerStyle={styles.carouselContent}
                ItemSeparatorComponent={() => <View style={{ width: spacing.md }} />}
                renderItem={({ item, index }) => (
                  <Pressable
                    onPress={() => openAlbum(item)}
                    style={({ pressed }) => [styles.topPickCard, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`Open album ${item.title} by ${item.artist}`}
                  >
                    {item.thumbnailUrl ? (
                      <Image source={{ uri: item.thumbnailUrl }} style={styles.topPickImage} resizeMode="cover" />
                    ) : (
                      <ArtworkTile artwork={{ primary: '#1C1C3A', secondary: '#0A84FF', glow: '#BF5AF2', icon: 'disc' }} size={264} borderRadius={0} showRing={false} />
                    )}
                    <View style={styles.topPickShade} />
                    <View style={styles.topPickCopy}>
                      <Text style={styles.topPickLabel}>{TOP_PICK_LABELS[index % TOP_PICK_LABELS.length]}</Text>
                      <Text numberOfLines={2} style={styles.topPickTitle}>{item.title}</Text>
                      <Text numberOfLines={1} style={styles.topPickSubtitle}>
                        {item.artist}{item.year ? ` · ${item.year}` : ''}
                      </Text>
                    </View>
                  </Pressable>
                )}
              />
            )}

            <Pressable
              style={styles.recentHeader}
              onPress={() => router.push('/(tabs)/library')}
              accessibilityRole="button"
              accessibilityLabel="Recently played, open library"
            >
              <Text style={styles.sectionTitle}>Recently Played</Text>
              <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
            </Pressable>

            {recentCards.length > 0 ? (
              <FlashList
                data={recentCards}
                horizontal
                showsHorizontalScrollIndicator={false}
                keyExtractor={(item) => `recent-${item.id}`}
                contentContainerStyle={styles.carouselContent}
                ItemSeparatorComponent={() => <View style={{ width: spacing.md }} />}
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => { playTrack(item, recentCards); router.push('/player'); }}
                    style={({ pressed }) => [styles.recentCard, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={`Play ${item.title} by ${item.artist}`}
                  >
                    {item.thumbnailUrl ? (
                      <Image source={{ uri: item.thumbnailUrl }} style={styles.recentImage} resizeMode="cover" />
                    ) : (
                      <ArtworkTile artwork={item.artwork} size={168} borderRadius={12} showRing={false} />
                    )}
                    <Text numberOfLines={1} style={styles.recentTitle}>{item.title}</Text>
                    <Text numberOfLines={1} style={styles.recentArtist}>{item.artist}</Text>
                  </Pressable>
                )}
              />
            ) : (
              <Text style={styles.emptyNote}>Play a song and it will show up here.</Text>
            )}

            <View style={styles.trendingHeader}>
              <Text style={styles.sectionTitle}>Trending in India</Text>
              <Pressable onPress={() => void load()} hitSlop={8}>
                <Text style={styles.sectionAction}>Refresh</Text>
              </Pressable>
            </View>
            {!charts && !chartsError ? (
              <View style={styles.skeletonPad}><SkeletonRows count={4} /></View>
            ) : chartsError && !charts ? (
              errorCard(chartsError)
            ) : null}
          </View>
        }
        renderItem={({ item, index }) => (
          <TrackRow track={item} index={index} contextQueue={charts ?? []} showIndex />
        )}
      />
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
  topPickCard: {
    width: 264, height: 340, borderRadius: 16, overflow: 'hidden', backgroundColor: '#1C1C1E',
  },
  topPickImage: { ...StyleSheet.absoluteFill, width: 264, height: 340 },
  topPickShade: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: 150,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  topPickCopy: { position: 'absolute', left: 18, right: 18, bottom: 18, gap: 2 },
  topPickLabel: { fontSize: 14, color: 'rgba(255,255,255,0.85)' },
  topPickTitle: { fontSize: 19, lineHeight: 24, fontWeight: '700', color: '#fff' },
  topPickSubtitle: { fontSize: 14, color: 'rgba(255,255,255,0.85)' },
  recentHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 2,
    marginTop: spacing.xxl,
  },
  recentCard: { width: 168, gap: 3 },
  recentImage: { width: 168, height: 168, borderRadius: 12, backgroundColor: '#1C1C1E' },
  recentTitle: { ...typography.subtitle, color: '#fff', marginTop: spacing.sm },
  recentArtist: { ...typography.body, color: colors.textSecondary },
  emptyNote: { ...typography.body, color: colors.textSecondary, paddingHorizontal: spacing.xl },
  trendingHeader: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    paddingRight: spacing.xl, marginTop: spacing.xxl,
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
