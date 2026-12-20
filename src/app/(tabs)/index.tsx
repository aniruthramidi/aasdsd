import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { PlaylistCard } from '@/components/PlaylistCard';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TrackRow } from '@/components/TrackRow';
import { DEMO_TRACKS, TRACK_BY_ID } from '@/data/catalog';
import { useAuthStore } from '@/stores/useAuthStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Playlist, Track } from '@/types/music';
import { formatGreeting } from '@/utils/format';

export default function HomeScreen() {
  const user = useAuthStore((state) => state.user);
  const playlists = useLibraryStore((state) => state.playlists);
  const recentTrackIds = useLibraryStore((state) => state.recentTrackIds);
  const playTrack = usePlayerStore((state) => state.playTrack);

  const greeting = useMemo(() => formatGreeting(), []);

  const recentTracks = useMemo(() => {
    const resolved = recentTrackIds
      .map((id) => TRACK_BY_ID[id])
      .filter((item): item is Track => Boolean(item));
    return resolved.length > 0 ? resolved : DEMO_TRACKS.slice(0, 6);
  }, [recentTrackIds]);

  const quickPicks = useMemo(() => playlists.slice(0, 4), [playlists]);

  const openPlaylist = (playlist: Playlist) => {
    router.push({ pathname: '/playlist/[id]', params: { id: playlist.id } });
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <FlashList
        data={recentTracks}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            <ScreenHeader
              title={greeting}
              subtitle={user ? `Welcome back, ${user.displayName}` : 'Ready to listen'}
              rightSlot={
                <Pressable
                  onPress={() => router.push('/(tabs)/search')}
                  style={({ pressed }) => [styles.headerIconBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Search music"
                >
                  <Ionicons name="search" size={20} color={colors.textPrimary} />
                </Pressable>
              }
            />

            <View style={styles.quickGrid}>
              {quickPicks.map((playlist) => (
                <Pressable
                  key={playlist.id}
                  onPress={() => openPlaylist(playlist)}
                  style={({ pressed }) => [styles.quickCard, pressed && styles.pressed]}
                >
                  <ArtworkTile
                    artwork={playlist.artwork}
                    size={52}
                    borderRadius={0}
                    showRing={false}
                  />
                  <Text numberOfLines={2} style={styles.quickTitle}>
                    {playlist.title}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Made for You</Text>
              <Pressable onPress={() => router.push('/(tabs)/library')} hitSlop={8}>
                <Text style={styles.sectionAction}>See library</Text>
              </Pressable>
            </View>

            <View style={styles.carouselWrapper}>
              <FlashList
                data={playlists}
                horizontal
                showsHorizontalScrollIndicator={false}
                keyExtractor={(item) => item.id}
                contentContainerStyle={styles.carouselContent}
                ItemSeparatorComponent={() => <View style={styles.carouselSpacer} />}
                renderItem={({ item }) => (
                  <PlaylistCard playlist={item} onPress={() => openPlaylist(item)} />
                )}
              />
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Recently Played</Text>
              <Pressable
                onPress={() => {
                  const first = recentTracks[0];
                  if (first) playTrack(first, recentTracks);
                }}
                hitSlop={8}
              >
                <Text style={styles.sectionAction}>Play all</Text>
              </Pressable>
            </View>
          </View>
        }
        renderItem={({ item }) => (
          <TrackRow track={item} contextQueue={recentTracks} />
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  listContent: {
    paddingBottom: 112,
  },
  headerBlock: {
    gap: spacing.lg,
    paddingBottom: spacing.xs,
  },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  quickCard: {
    width: '48.7%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    gap: spacing.sm + 2,
    paddingRight: spacing.sm,
  },
  quickTitle: {
    ...typography.caption,
    fontSize: 13,
    fontWeight: '600',
    color: colors.textPrimary,
    flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
  },
  sectionTitle: {
    ...typography.section,
    color: colors.textPrimary,
  },
  sectionAction: {
    ...typography.caption,
    color: colors.accent,
    fontWeight: '600',
  },
  carouselWrapper: {
    minHeight: 204,
  },
  carouselContent: {
    paddingHorizontal: spacing.lg,
  },
  carouselSpacer: {
    width: spacing.md,
  },
  pressed: {
    opacity: 0.78,
  },
});
