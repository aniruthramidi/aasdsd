import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { tunelyApi, type MusicBrainzEnrichment } from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Album, Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

export default function AlbumDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const playTrack = usePlayerStore((s) => s.playTrack);
  const cacheRemoteTracks = useLibraryStore((s) => s.cacheRemoteTracks);
  const [album, setAlbum] = useState<Album | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [musicBrainzResult, setMusicBrainzResult] = useState<{
    key: string;
    data: MusicBrainzEnrichment;
  } | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const result = await tunelyApi.album(id);
      setAlbum(result.album);
      setTracks(result.tracks);
      cacheRemoteTracks(result.tracks);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this album.');
    }
  }, [id, cacheRemoteTracks]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  // Best-effort MusicBrainz enrichment under the hero meta; any
  // failure / no match simply renders nothing extra.
  const albumTitle = album?.title;
  const albumArtist = album?.artist;
  useEffect(() => {
    if (!albumTitle) return;
    let cancelled = false;
    tunelyApi
      .musicbrainzEnrich({ artist: albumArtist, album: albumTitle })
      .then((data) => {
        if (!cancelled && (data.artist || data.release || data.recording)) {
          setMusicBrainzResult({ key: albumTitle, data });
        }
      })
      .catch(() => { /* best-effort */ });
    return () => {
      cancelled = true;
    };
  }, [albumTitle, albumArtist]);

  const musicBrainz = musicBrainzResult && musicBrainzResult.key === albumTitle
    ? musicBrainzResult.data
    : null;
  const mbRelease = musicBrainz?.release ?? null;
  const mbArtist = musicBrainz?.artist ?? null;
  const mbMeta = [
    mbRelease?.date ?? musicBrainz?.recording?.firstReleaseDate ?? null,
    mbRelease?.country ?? mbArtist?.country ?? null,
    [mbRelease?.primaryType, ...(mbRelease?.secondaryTypes ?? [])]
      .filter(Boolean)
      .join(' · ') || null,
    mbArtist?.type ?? null,
  ].filter(Boolean).join(' · ');
  const mbChips = musicBrainz
    ? [
        ...(mbRelease?.genres ?? []),
        ...(mbArtist?.genres ?? []),
        ...(mbRelease?.tags ?? []),
        ...(mbArtist?.tags ?? []),
      ].filter(
        (chip, index, all) =>
          all.findIndex((v) => v.toLowerCase() === chip.toLowerCase()) === index,
      ).slice(0, 8)
    : [];

  const loading = !album && !error;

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
        <Text style={styles.topTitle}>Album</Text>
        <View style={styles.topSpacer} />
      </View>

      <FlashList
        data={tracks}
        keyExtractor={(item, index) => `${item.id}-${index}`}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
        ListHeaderComponent={
          album ? (
            <View style={styles.hero}>
              {album.thumbnailUrl ? (
                <Image source={{ uri: squareArtworkUrl(album.thumbnailUrl, 552) }} style={styles.heroArt} resizeMode="cover" />
              ) : (
                <ArtworkTile
                  artwork={{ primary: '#163A3E', secondary: '#0A84FF', glow: '#536DFE', icon: 'disc' }}
                  size={184}
                  borderRadius={22}
                />
              )}
              <View style={styles.heroCopy}>
                <Text style={styles.title}>{album.title}</Text>
                <Text style={styles.meta}>
                  {album.artist}
                  {album.year ? ` · ${album.year}` : ''} · {tracks.length} tracks
                </Text>
              </View>
              {musicBrainz && (mbMeta || mbChips.length > 0 || mbArtist?.verified) ? (
                <View style={styles.mbSection}>
                  {mbMeta || mbArtist?.verified ? (
                    <View style={styles.mbMetaRow}>
                      {mbMeta ? <Text style={styles.mbMeta}>{mbMeta}</Text> : null}
                      {mbArtist?.verified ? (
                        <Ionicons
                          name="checkmark-circle"
                          size={16}
                          color={colors.accent}
                          accessibilityLabel="Verified artist"
                        />
                      ) : null}
                    </View>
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
                  <Text style={styles.mbSource}>MusicBrainz</Text>
                </View>
              ) : null}
              {tracks.length > 0 ? (
                <Pressable
                  onPress={() => { playTrack(tracks[0], tracks); router.push('/player'); }}
                  style={({ pressed }) => [styles.playAll, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel="Play album"
                >
                  <Ionicons name="play" size={18} color={colors.accentText} />
                  <Text style={styles.playAllText}>Play album</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null
        }
        renderItem={({ item, index }) => (
          <TrackRow track={item} index={index} contextQueue={tracks} showIndex />
        )}
        ListEmptyComponent={
          loading ? (
            <SkeletonRows count={8} />
          ) : error ? (
            <EmptyState
              icon="cloud-offline-outline"
              title="Couldn't load album"
              description={error}
              actionLabel="Retry"
              onAction={() => void load()}
            />
          ) : (
            <EmptyState
              icon="disc-outline"
              title="No tracks on this album"
              description="YouTube Music returned no playable tracks for it."
            />
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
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
  topSpacer: { width: 38 },
  listContent: { paddingBottom: 120 },
  hero: {
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.lg,
  },
  heroArt: { width: 184, height: 184, aspectRatio: 1, borderRadius: 22 },
  heroCopy: { alignItems: 'center', gap: spacing.xs + 2 },
  title: {
    ...typography.hero,
    fontSize: 26,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  meta: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  mbSection: { alignItems: 'center', gap: spacing.sm },
  mbMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  mbMeta: { ...typography.caption, color: colors.textSecondary, textAlign: 'center' },
  mbChips: {
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm,
  },
  mbChip: {
    borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: 5,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  mbChipText: { ...typography.caption, color: colors.textPrimary, fontWeight: '600' },
  mbSource: { ...typography.micro, color: colors.textMuted },
  playAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  playAllText: { ...typography.subtitle, color: colors.accentText, fontWeight: '700' },
  pressed: { opacity: 0.8 },
});
