import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { DEMO_TRACKS, GENRES } from '@/data/catalog';
import {
  apiPlaylistToPlaylist, apiSongToTrack, tunelyApi,
  type ApiSearchResult, type SearchFilter,
} from '@/services/api';
import type { Album } from '@/types/music';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';

type Chip = 'all' | SearchFilter;
const CHIPS: { key: Chip; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'songs', label: 'Songs' },
  { key: 'albums', label: 'Albums' },
  { key: 'artists', label: 'Artists' },
  { key: 'playlists', label: 'Playlists' },
];

export default function SearchScreen() {
  const backendUrl = useBackendUrl();
  const playTrack = usePlayerStore((s) => s.playTrack);
  const cacheRemotePlaylists = useLibraryStore((s) => s.cacheRemotePlaylists);
  const cacheRemoteTracks = useLibraryStore((s) => s.cacheRemoteTracks);

  const [query, setQuery] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [genre, setGenre] = useState('All');
  const [resultSet, setResultSet] = useState<{ key: string; results: ApiSearchResult[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [errorSet, setErrorSet] = useState<{ key: string; message: string } | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [featuredAlbums, setFeaturedAlbums] = useState<Album[] | null>(null);
  const requestId = useRef(0);

  const runSearch = useCallback(async (q: string, filter: Chip) => {
    const id = ++requestId.current;
    const key = `${filter}:${q}`;
    setSearching(true);
    try {
      const { results: found } = await tunelyApi.search(q, filter === 'all' ? undefined : filter);
      if (requestId.current !== id) return;
      setResultSet({ key, results: found.filter((r) => r.id) });
      setErrorSet(null);
    } catch (err) {
      if (requestId.current !== id) return;
      setErrorSet({ key, message: err instanceof Error ? err.message : 'Search failed.' });
    } finally {
      if (requestId.current === id) setSearching(false);
    }
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!backendUrl || q.length < 2) return;
    const t = setTimeout(() => void runSearch(q, chip), 450);
    return () => clearTimeout(t);
  }, [query, chip, backendUrl, runSearch, retryTick]);

  useEffect(() => {
    if (!backendUrl) return;
    let cancelled = false;
    tunelyApi.featuredAlbums(20)
      .then((albums) => { if (!cancelled) setFeaturedAlbums(albums); })
      .catch(() => { if (!cancelled) setFeaturedAlbums([]); });
    return () => { cancelled = true; };
  }, [backendUrl]);

  const searchKey = `${chip}:${query.trim()}`;
  const results = resultSet?.key === searchKey ? resultSet.results : null;
  const error = errorSet?.key === searchKey ? errorSet.message : null;

  const songQueue = useMemo(
    () => (results ?? []).filter((r) => r.type === 'song').map((r) => apiSongToTrack(r as never)),
    [results],
  );

  const demoTracks = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return DEMO_TRACKS.filter((track) => {
      if (genre !== 'All' && track.genre !== genre) return false;
      if (!normalized) return true;
      return [track.title, track.artist, track.album, track.genre]
        .some((f) => f.toLowerCase().includes(normalized));
    });
  }, [query, genre]);

  const openResult = useCallback(async (result: ApiSearchResult) => {
    if (result.type === 'song') {
      const track = apiSongToTrack(result);
      cacheRemoteTracks([track, ...songQueue]);
      playTrack(track, songQueue.length ? songQueue : [track]);
    } else if (result.type === 'playlist') {
      cacheRemotePlaylists([apiPlaylistToPlaylist(result)]);
      router.push({ pathname: '/playlist/[id]', params: { id: result.id } });
    } else if (result.type === 'album') {
      router.push({ pathname: '/album/[id]', params: { id: result.id } });
    } else if (result.type === 'artist') {
      try {
        const tracks = await tunelyApi.artistTopSongs(result.id);
        if (tracks[0]) { cacheRemoteTracks(tracks); playTrack(tracks[0], tracks); }
      } catch { /* keep browsing */ }
    }
  }, [cacheRemotePlaylists, cacheRemoteTracks, playTrack, songQueue]);

  const showRemote = Boolean(backendUrl && query.trim().length >= 2);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScreenHeader
        title="Search"
        subtitle={backendUrl ? 'Live YouTube Music search' : 'Demo catalog — connect a backend in Profile'}
      />

      <View style={styles.searchBoxWrapper}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Songs, albums, artists, playlists"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {searching ? <ActivityIndicator size="small" color={colors.accent} /> : null}
          {query.length > 0 && !searching ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipBar} style={styles.chipBarWrap}>
        {(backendUrl ? CHIPS : GENRES.map((g) => ({ key: g as Chip, label: g }))).map((item) => {
          const active = backendUrl ? chip === item.key : genre === item.label;
          return (
            <Pressable
              key={item.label}
              onPress={() => (backendUrl ? setChip(item.key) : setGenre(item.label))}
              style={[styles.chip, active && styles.chipActive]}
              android_ripple={{ color: colors.surfacePressed }}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {showRemote ? (
        searching && !results ? (
          <SkeletonRows count={7} />
        ) : error ? (
          <EmptyState icon="cloud-offline-outline" title="Search unavailable"
            description={error} actionLabel="Retry"
            onAction={() => setRetryTick((n) => n + 1)} />
        ) : (
          <FlashList
            data={results ?? []}
            keyExtractor={(item, index) => `${item.type}-${item.id}-${index}`}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) =>
              item.type === 'song' ? (
                <TrackRow track={apiSongToTrack(item)} contextQueue={songQueue} />
              ) : (
                <ResultRow result={item} onPress={() => void openResult(item)} />
              )
            }
            ListEmptyComponent={
              searching ? null : (
                <EmptyState icon="search-outline" title="No results"
                  description={`Nothing found for “${query.trim()}”. Try another spelling.`} />
              )
            }
          />
        )
      ) : backendUrl ? (
        <FlashList
          data={featuredAlbums ?? []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={
            <Text style={styles.hint}>
              Type at least 2 characters to search, or open a real album:
            </Text>
          }
          renderItem={({ item }) => (
            <ResultRow
              result={{
                type: 'album', id: item.id, title: item.title,
                artist: item.artist, year: item.year ?? null,
                thumbnailUrl: item.thumbnailUrl ?? null,
              }}
              onPress={() =>
                router.push({ pathname: '/album/[id]', params: { id: item.id } })}
            />
          )}
          ListEmptyComponent={
            featuredAlbums === null ? (
              <SkeletonRows count={6} />
            ) : (
              <EmptyState icon="disc-outline" title="No albums loaded"
                description="Check the backend in Profile, then pull to retry search." />
            )
          }
        />
      ) : (
        <FlashList
          data={demoTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={null}
          renderItem={({ item }) => <TrackRow track={item} contextQueue={demoTracks} />}
          ListEmptyComponent={
            <EmptyState icon="search-outline" title="No matching tracks"
              description="Try a different keyword or clear the genre filter."
              actionLabel="Reset filters"
              onAction={() => { setQuery(''); setGenre('All'); }} />
          }
        />
      )}
    </SafeAreaView>
  );
}

function ResultRow({ result, onPress }: { result: ApiSearchResult; onPress: () => void }) {
  const subtitle =
    result.type === 'album'
      ? `Album${result.artist ? ` · ${result.artist}` : ''}${result.year ? ` · ${result.year}` : ''}`
      : result.type === 'artist'
        ? `Artist${result.subscribers ? ` · ${result.subscribers} subscribers` : ''}`
        : result.type === 'playlist'
          ? `Playlist${result.author ? ` · ${result.author}` : ''}${result.trackCount != null ? ` · ${result.trackCount} tracks` : ''}`
          : '';
  const icon = result.type === 'artist' ? 'person' : result.type === 'album' ? 'disc' : 'list';
  return (
    <Pressable onPress={onPress} android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [styles.resultRow, pressed && styles.pressed]}
      accessibilityRole="button" accessibilityLabel={`${result.title}, ${subtitle}`}>
      {result.thumbnailUrl ? (
        <Image source={{ uri: result.thumbnailUrl }}
          style={[styles.resultThumb, result.type === 'artist' && styles.resultThumbRound]} />
      ) : (
        <ArtworkTile
          artwork={{ primary: '#163A3E', secondary: '#2EE59D', glow: '#536DFE', icon }}
          size={48} borderRadius={result.type === 'artist' ? 24 : 10} showRing={false} />
      )}
      <View style={styles.resultMeta}>
        <Text numberOfLines={1} style={styles.resultTitle}>{result.title}</Text>
        <Text numberOfLines={1} style={styles.resultSubtitle}>{subtitle}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  searchBoxWrapper: { paddingHorizontal: spacing.lg, marginBottom: spacing.md },
  searchBox: {
    height: 48, borderRadius: radii.lg, backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.borderSubtle, flexDirection: 'row',
    alignItems: 'center', paddingHorizontal: spacing.md, gap: spacing.sm,
  },
  input: { flex: 1, ...typography.body, fontSize: 15, color: colors.textPrimary, paddingVertical: 0 },
  chipBarWrap: { flexGrow: 0, marginBottom: spacing.sm },
  chipBar: { paddingHorizontal: spacing.lg, gap: spacing.sm, paddingVertical: 2 },
  chip: {
    paddingHorizontal: spacing.md + 2, paddingVertical: spacing.sm,
    borderRadius: radii.pill, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  chipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { ...typography.caption, fontSize: 13, color: colors.textSecondary, fontWeight: '600' },
  chipTextActive: { color: colors.accentText },
  hint: {
    ...typography.caption, color: colors.textMuted,
    paddingHorizontal: spacing.lg, paddingBottom: spacing.sm,
  },
  listContent: { paddingBottom: 112 },
  resultRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 2,
  },
  resultThumb: { width: 48, height: 48, borderRadius: 10 },
  resultThumbRound: { borderRadius: 24 },
  resultMeta: { flex: 1, gap: 2 },
  resultTitle: { ...typography.subtitle, color: colors.textPrimary },
  resultSubtitle: { ...typography.caption, color: colors.textSecondary },
  pressed: { backgroundColor: colors.surfacePressed },
});
