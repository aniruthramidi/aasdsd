import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Linking, Modal, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { canPlayTrack, musicSearchProvider, type MusicSearchResult } from '@/services/musicSearchProvider';
import { usePlayerStore } from '@/stores/usePlayerStore';
import type { Track } from '@/types/music';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import { squareArtworkUrl } from '@/utils/artwork';
import { formatDuration } from '@/utils/format';

type Filter = 'all' | 'playable';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All tracks' },
  { key: 'playable', label: 'Playable' },
];

export default function SearchScreen() {
  const playTrack = usePlayerStore((state) => state.playTrack);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [response, setResponse] = useState<{ key: string; result: MusicSearchResult } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<Track | null>(null);
  const requestId = useRef(0);
  const trimmedQuery = query.trim();
  const searchKey = `${filter}:${trimmedQuery.toLocaleLowerCase()}`;
  const result = response?.key === searchKey ? response.result : null;
  const matchingTracks = result?.tracks;
  const tracks = useMemo(
    () => {
      const availableTracks = matchingTracks ?? [];
      return filter === 'playable' ? availableTracks.filter(canPlayTrack) : availableTracks;
    },
    [filter, matchingTracks],
  );
  const searching = loadingKey === searchKey;
  const playableQueue = useMemo(() => tracks.filter(canPlayTrack), [tracks]);

  const performSearch = useCallback(async (value: string, key: string) => {
    const id = ++requestId.current;
    setLoadingKey(key);
    setError(null);
    try {
      const searchResult = await musicSearchProvider.search(value);
      if (id !== requestId.current) return;
      setResponse({ key, result: searchResult });
    } catch (reason) {
      if (id !== requestId.current) return;
      setError({
        key,
        message: reason instanceof Error ? reason.message : 'Could not reach the music catalog.',
      });
    } finally {
      if (id === requestId.current) setLoadingKey(null);
    }
  }, []);

  useEffect(() => {
    if (trimmedQuery.length < 2) {
      requestId.current += 1;
      return;
    }
    const key = `${filter}:${trimmedQuery.toLocaleLowerCase()}`;
    const timer = setTimeout(() => void performSearch(trimmedQuery, key), 350);
    return () => clearTimeout(timer);
  }, [trimmedQuery, filter, retry, performSearch]);

  const activeError = error?.key === searchKey ? error.message : null;
  const play = (track: Track) => {
    if (!canPlayTrack(track)) return;
    playTrack(track, playableQueue.length > 0 ? playableQueue : [track]);
    setSelected(null);
    // The shared player handles licensed full tracks and partner previews.
    router.push('/player');
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScreenHeader title="Discover" subtitle="Creative Commons & licensed previews" />
      <View style={styles.searchWrap}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            accessibilityLabel="Search music"
            value={query}
            onChangeText={(value) => {
              requestId.current += 1;
              setLoadingKey(null);
              setError(null);
              setQuery(value);
            }}
            placeholder="Track, artist, or album"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {searching ? <ActivityIndicator size="small" color={colors.accent} /> : null}
          {query.length > 0 && !searching ? (
            <Pressable onPress={() => { setQuery(''); setResponse(null); setLoadingKey(null); setError(null); }} hitSlop={8} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {trimmedQuery.length >= 2 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterBar} style={styles.filterWrap}>
          {FILTERS.map((item) => {
            const active = filter === item.key;
            return (
              <Pressable key={item.key} onPress={() => setFilter(item.key)}
                accessibilityRole="button" accessibilityState={{ selected: active }}
                style={[styles.filterChip, active && styles.filterChipActive]}>
                <Text style={[styles.filterText, active && styles.filterTextActive]}>{item.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {trimmedQuery.length < 2 ? (
        <View style={styles.idle}>
          <View style={styles.idleMark}><Ionicons name="musical-notes" size={24} color={colors.accent} /></View>
          <Text style={styles.idleTitle}>Find your next listen</Text>
          <Text style={styles.idleText}>Search licensed previews and music with reuse permissions. Tracks without playback rights stay browse-only.</Text>
        </View>
      ) : searching && !result ? (
        <SkeletonRows count={5} />
      ) : activeError ? (
        <EmptyState icon="cloud-offline-outline" title="Catalog unavailable"
          description={activeError} actionLabel="Try again" onAction={() => setRetry((value) => value + 1)} />
      ) : (
        <>
          {result?.notice ? (
            <View style={styles.notice}>
              <Ionicons name={result.provider === 'demo' ? 'information-circle-outline' : 'shield-checkmark-outline'} size={17} color={colors.accent} />
              <Text style={styles.noticeText}>{result.notice}</Text>
            </View>
          ) : null}
          <FlashList
            data={tracks}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) => (
              <TrackRow track={item} contextQueue={playableQueue} openPlayer={false}
                onPress={() => setSelected(item)} />
            )}
            ListEmptyComponent={(
              <EmptyState icon="search-outline" title={filter === 'playable' ? 'No playable tracks' : 'No matches'}
                description={filter === 'playable'
                  ? 'This catalog returned no tracks with a permitted playable audio source.'
                  : `Nothing found for “${trimmedQuery}”. Try another title or artist.`} />
            )}
          />
        </>
      )}

      <TrackDetails
        track={selected}
        onClose={() => setSelected(null)}
        onPlay={play}
      />
    </SafeAreaView>
  );
}

function TrackDetails({ track, onClose, onPlay }: {
  track: Track | null;
  onClose: () => void;
  onPlay: (track: Track) => void;
}) {
  if (!track) return null;
  const playable = canPlayTrack(track);
  const duration = track.durationMs > 0 ? formatDuration(track.durationMs) : 'Duration unavailable';
  const attribution = track.attribution?.trim();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close track details" />
        <View style={styles.detailSheet}>
          <View style={styles.sheetHandle} />
          <Pressable onPress={onClose} hitSlop={10} style={styles.closeButton} accessibilityLabel="Close details">
            <Ionicons name="close" size={21} color={colors.textSecondary} />
          </Pressable>
          {track.thumbnailUrl ? (
            <Image source={{ uri: squareArtworkUrl(track.thumbnailUrl, 400) }} style={styles.detailArtwork} />
          ) : (
            <ArtworkTile artwork={track.artwork} size={172} borderRadius={radii.lg} showRing={false} />
          )}
          <Text style={styles.detailTitle}>{track.title}</Text>
          <Text style={styles.detailArtist}>{track.artist} · {track.album}</Text>
          <View style={styles.detailFacts}>
            <Text style={styles.fact}>{duration}</Text>
            <Text style={styles.fact}>{track.genre}</Text>
            <Text style={styles.fact}>{track.freeSource ?? 'Catalog'}</Text>
          </View>
          <View style={styles.licenseBlock}>
            <Text style={styles.licenseHeading}>RIGHTS & PLAYBACK</Text>
            <Text style={styles.licenseText}>{track.previewOnly ? 'Licensed partner preview only.' : track.license ?? 'No license information supplied.'}</Text>
            {attribution ? <Text style={styles.attribution}>{attribution}</Text> : null}
            {track.licenseUrl ? (
              <Pressable onPress={() => void Linking.openURL(track.licenseUrl!)} style={styles.licenseLink}>
                <Text style={styles.licenseLinkText}>View license</Text>
                <Ionicons name="open-outline" size={15} color={colors.accent} />
              </Pressable>
            ) : null}
            {!playable ? <Text style={styles.unavailable}>Playback is unavailable for this listing. No stream is fetched or inferred.</Text> : null}
          </View>
          <Pressable
            onPress={() => onPlay(track)}
            disabled={!playable}
            accessibilityRole="button"
            accessibilityState={{ disabled: !playable }}
            style={[styles.playButton, !playable && styles.playButtonDisabled]}>
            <Ionicons name={playable ? 'play' : 'ban-outline'} size={18} color={playable ? colors.accentText : colors.textMuted} />
            <Text style={[styles.playText, !playable && styles.playTextDisabled]}>{playable ? track.previewOnly ? 'Play licensed preview' : 'Play permitted audio' : 'Browse only'}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  searchWrap: { paddingHorizontal: spacing.lg, marginBottom: spacing.md },
  searchBox: {
    height: 50, borderRadius: radii.lg, backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.borderSubtle, flexDirection: 'row',
    alignItems: 'center', paddingHorizontal: spacing.md, gap: spacing.sm,
  },
  input: { flex: 1, ...typography.body, fontSize: 15, color: colors.textPrimary, paddingVertical: 0 },
  filterWrap: { flexGrow: 0, marginBottom: spacing.sm },
  filterBar: { paddingHorizontal: spacing.lg, gap: spacing.sm, paddingVertical: 2 },
  filterChip: {
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
    borderRadius: radii.pill, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  filterChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  filterText: { ...typography.caption, fontSize: 13, color: colors.textSecondary, fontWeight: '600' },
  filterTextActive: { color: colors.accentText },
  idle: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xxxl, gap: spacing.md, paddingBottom: 100 },
  idleMark: { width: 56, height: 56, borderRadius: radii.lg, backgroundColor: colors.accentMuted, alignItems: 'center', justifyContent: 'center' },
  idleTitle: { ...typography.section, color: colors.textPrimary, textAlign: 'center' },
  idleText: { ...typography.body, color: colors.textMuted, textAlign: 'center', maxWidth: 310 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  noticeText: { ...typography.caption, color: colors.textSecondary, flex: 1 },
  listContent: { paddingBottom: 180 },
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.overlay },
  detailSheet: {
    backgroundColor: colors.surface, borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl,
    alignItems: 'center', paddingHorizontal: spacing.xl, paddingTop: spacing.md,
    paddingBottom: spacing.xxxl, gap: spacing.sm,
  },
  sheetHandle: { width: 38, height: 4, borderRadius: radii.pill, backgroundColor: colors.border, marginBottom: spacing.sm },
  closeButton: { position: 'absolute', right: spacing.lg, top: spacing.lg, zIndex: 1, padding: spacing.xs },
  detailArtwork: { width: 172, height: 172, borderRadius: radii.lg, backgroundColor: colors.surfaceElevated },
  detailTitle: { ...typography.title, color: colors.textPrimary, textAlign: 'center', marginTop: spacing.sm },
  detailArtist: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  detailFacts: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.xs },
  fact: { ...typography.caption, color: colors.textMuted, backgroundColor: colors.surfaceElevated, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radii.pill },
  licenseBlock: { width: '100%', gap: spacing.xs, backgroundColor: colors.surfaceElevated, borderRadius: radii.md, padding: spacing.md, marginTop: spacing.sm },
  licenseHeading: { ...typography.micro, color: colors.accent },
  licenseText: { ...typography.body, color: colors.textPrimary },
  attribution: { ...typography.caption, color: colors.textSecondary },
  licenseLink: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, alignSelf: 'flex-start', paddingVertical: spacing.xs },
  licenseLinkText: { ...typography.caption, color: colors.accent, fontWeight: '700' },
  unavailable: { ...typography.caption, color: colors.textMuted, marginTop: spacing.xs },
  playButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, width: '100%', paddingVertical: spacing.md, borderRadius: radii.pill, backgroundColor: colors.accent, marginTop: spacing.sm },
  playButtonDisabled: { backgroundColor: colors.surfaceElevated },
  playText: { ...typography.subtitle, color: colors.accentText },
  playTextDisabled: { color: colors.textMuted },
});
