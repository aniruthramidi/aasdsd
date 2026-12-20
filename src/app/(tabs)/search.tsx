import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TrackRow } from '@/components/TrackRow';
import { DEMO_TRACKS, GENRES } from '@/data/catalog';
import { isApiConfigured, tunelyApi } from '@/services/api';
import type { Track } from '@/types/music';
import { colors, radii, spacing, typography } from '@/theme/tokens';

export default function SearchScreen() {
  const [query, setQuery] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [remote, setRemote] = useState<{ q: string; tracks: Track[] } | null>(null);
  const [searching, setSearching] = useState(false);

  // Live YouTube Music search via the Tunely backend when configured;
  // falls back to the demo catalog on error / when EXPO_PUBLIC_API_URL unset.
  useEffect(() => {
    const q = query.trim();
    if (!isApiConfigured || q.length < 2) return;
    const t = setTimeout(() => {
      setSearching(true);
      tunelyApi.searchSongs(q)
        .then((tracks) => setRemote({ q, tracks }))
        .catch(() => setRemote(null))
        .finally(() => setSearching(false));
    }, 450);
    return () => clearTimeout(t);
  }, [query]);
  const remoteTracks = remote && remote.q === query.trim() ? remote.tracks : null;

  const demoTracks = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return DEMO_TRACKS.filter((track) => {
      const matchesGenre = selectedGenre === 'All' || track.genre === selectedGenre;
      if (!matchesGenre) return false;
      if (!normalized) return true;
      return (
        track.title.toLowerCase().includes(normalized) ||
        track.artist.toLowerCase().includes(normalized) ||
        track.album.toLowerCase().includes(normalized) ||
        track.genre.toLowerCase().includes(normalized)
      );
    });
  }, [query, selectedGenre]);

  const filteredTracks = remoteTracks ?? demoTracks;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScreenHeader title="Search" subtitle={isApiConfigured ? 'Live YouTube Music search' : 'Explore tracks, artists, and moods (demo)'} />

      <View style={styles.searchBoxWrapper}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Artists, tracks, albums, or genres"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {query.length > 0 ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={styles.genreBarWrapper}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.genreBar}
        >
          {GENRES.map((genre) => {
            const active = genre === selectedGenre;
            return (
              <Pressable
                key={genre}
                onPress={() => setSelectedGenre(genre)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {genre}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <View style={styles.resultMeta}>
        <Text style={styles.resultCount}>
          {searching ? 'Searching YouTube Music…' : `${filteredTracks.length} ${filteredTracks.length === 1 ? 'track' : 'tracks'}${remoteTracks ? ' · YouTube Music' : ''}`}
        </Text>
        {(query.length > 0 || selectedGenre !== 'All') ? (
          <Pressable
            onPress={() => {
              setQuery('');
              setSelectedGenre('All');
            }}
            hitSlop={8}
          >
            <Text style={styles.resetText}>Reset</Text>
          </Pressable>
        ) : null}
      </View>

      <FlashList
        data={filteredTracks}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        renderItem={({ item }) => (
          <TrackRow track={item} contextQueue={filteredTracks} />
        )}
        ListEmptyComponent={
          <EmptyState
            icon="search-outline"
            title="No matching tracks"
            description="Try a different keyword or clear the genre filter."
          />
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
  searchBoxWrapper: {
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
  },
  searchBox: {
    height: 46,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  input: {
    flex: 1,
    ...typography.body,
    color: colors.textPrimary,
    paddingVertical: 0,
  },
  genreBarWrapper: {
    marginBottom: spacing.sm,
  },
  genreBar: {
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
    paddingVertical: 2,
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  chipActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  chipText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  chipTextActive: {
    color: colors.accentText,
  },
  resultMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  resultCount: {
    ...typography.caption,
    color: colors.textMuted,
  },
  resetText: {
    ...typography.caption,
    color: colors.accent,
    fontWeight: '600',
  },
  listContent: {
    paddingBottom: 112,
  },
});
