import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text,
  TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import {
  FREE_MUSIC_SOURCES, tunelyApi,
  type FreeMusicSource, type FreeMusicStatus,
} from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';
import { formatDuration } from '@/utils/format';

type SourceKey = FreeMusicSource | 'all';

/**
 * Free Music: full songs that are Creative Commons / public domain
 * (Openverse, Internet Archive, ccMixter, Freesound, Musopen), played
 * in full through the shared player store. Napster / 7digital are
 * licensed catalogues — preview/metadata only, and disabled until
 * partnership keys are set on the backend. Every row shows its
 * licence; attribution is kept on the track (player + Library).
 */
export default function FreeMusicScreen() {
  const [source, setSource] = useState<SourceKey>('all');
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<FreeMusicStatus>({});
  const runRef = useRef(0);

  const playTrack = usePlayerStore((s) => s.playTrack);
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const freeTrackIds = useLibraryStore((s) => s.freeTrackIds);
  const saveFreeTrack = useLibraryStore((s) => s.saveFreeTrack);
  const removeFreeTrack = useLibraryStore((s) => s.removeFreeTrack);

  const search = useCallback(async (nextSource: SourceKey, nextQuery: string) => {
    const run = ++runRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await tunelyApi.freeMusicSearch(nextSource, nextQuery, 30);
      if (runRef.current !== run) return;
      setTracks(result.tracks);
      setErrors(result.errors);
      setError(result.error);
    } catch (err) {
      if (runRef.current !== run) return;
      setTracks([]);
      setErrors({});
      setError(err instanceof Error ? err.message : 'Free Music search failed.');
    } finally {
      if (runRef.current === run) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void search('all', ''), 0);
    tunelyApi.freeMusicStatus()
      .then(setStatus)
      .catch(() => setStatus({}));
    return () => clearTimeout(timer);
  }, [search]);

  const pickSource = (next: SourceKey) => {
    setSource(next);
    void search(next, query);
  };

  const selectedStatus = source === 'all' ? null : status[source];
  const disabledReason = selectedStatus && !selectedStatus.available
    ? selectedStatus.reason
    : null;
  const errorNotes = Object.entries(errors)
    .map(([key, message]) => `${labelFor(key)}: ${message}`);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10}
          accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={26} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Free Music</Text>
          <Text style={styles.subtitle}>
            Full songs · Creative Commons & public domain
          </Text>
        </View>
      </View>

      <View style={styles.searchBar}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => void search(source, query)}
          placeholder="Search free music (jazz, piano, rain…)"
          placeholderTextColor={colors.textMuted}
          style={styles.searchInput}
          returnKeyType="search"
          autoCapitalize="none"
        />
        {query ? (
          <Pressable onPress={() => { setQuery(''); void search(source, ''); }}
            hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}>
        {FREE_MUSIC_SOURCES.map(({ key, label }) => {
          const sourceStatus = key === 'all' ? null : status[key];
          const off = sourceStatus != null && !sourceStatus.available;
          return (
            <Pressable key={key} onPress={() => pickSource(key)}
              style={[styles.chip, source === key && styles.chipActive]}
              accessibilityRole="button"
              accessibilityLabel={`${label}${off ? ' (not configured)' : ''}`}>
              <Text style={[styles.chipText, source === key && styles.chipTextActive]}>
                {label}{off ? ' · off' : ''}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {disabledReason ? (
        <View style={styles.notice}>
          <Ionicons name="lock-closed-outline" size={16} color={colors.warning} />
          <Text style={styles.noticeText}>{disabledReason}</Text>
        </View>
      ) : null}
      {!disabledReason && error ? (
        <View style={styles.notice}>
          <Ionicons name="alert-circle-outline" size={16} color={colors.warning} />
          <Text style={styles.noticeText}>{error}</Text>
        </View>
      ) : null}
      {!disabledReason && !error && errorNotes.length > 0 && tracks.length > 0 ? (
        <Text style={styles.errorNotes} numberOfLines={2}>
          Some sources unavailable — {errorNotes.join(' · ')}
        </Text>
      ) : null}

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.loadingText}>Searching free sources…</Text>
        </View>
      ) : (
        <FlashList
          data={tracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <FreeTrackRow
              track={item}
              isCurrent={currentTrackId === item.id}
              isPlaying={isPlaying && currentTrackId === item.id}
              saved={freeTrackIds.includes(item.id)}
              onPlay={() => {
                if (!item.audioUrl) return;
                playTrack(item, tracks.filter((t) => t.audioUrl));
                router.push('/player');
              }}
              onToggleSave={() => (freeTrackIds.includes(item.id)
                ? removeFreeTrack(item.id)
                : saveFreeTrack(item))}
            />
          )}
          ListEmptyComponent={
            <EmptyState
              icon="leaf-outline"
              title={disabledReason ? 'Source not configured' : 'No free tracks found'}
              description={disabledReason
                ?? error
                ?? 'Try another search or source. Free Music only lists '
                  + 'Creative Commons / public-domain tracks with full audio.'}
              actionLabel="Retry"
              onAction={() => void search(source, query)}
            />
          }
        />
      )}
    </SafeAreaView>
  );
}

function labelFor(key: string): string {
  return FREE_MUSIC_SOURCES.find((s) => s.key === key)?.label ?? key;
}

function FreeTrackRow({ track, isCurrent, isPlaying, saved, onPlay, onToggleSave }: {
  track: Track;
  isCurrent: boolean;
  isPlaying: boolean;
  saved: boolean;
  onPlay: () => void;
  onToggleSave: () => void;
}) {
  const playable = Boolean(track.audioUrl);
  return (
    <Pressable
      onPress={onPlay}
      disabled={!playable}
      android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [
        styles.row, isCurrent && styles.rowActive,
        pressed && styles.rowPressed, !playable && styles.rowDisabled,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`${track.title} by ${track.artist}, ${track.license ?? ''}`}
    >
      {track.thumbnailUrl ? (
        <Image source={{ uri: squareArtworkUrl(track.thumbnailUrl, 192) }}
          style={styles.thumb} resizeMode="cover" />
      ) : (
        <ArtworkTile artwork={track.artwork} size={48} borderRadius={10} showRing={false} />
      )}
      <View style={styles.meta}>
        <Text numberOfLines={1}
          style={[styles.trackTitle, isCurrent && styles.activeText]}>
          {track.title}
        </Text>
        <Text numberOfLines={1} style={styles.trackSubtitle}>
          {track.artist} · {labelFor(track.freeSource ?? '')}
        </Text>
        <View style={styles.badgeRow}>
          <View style={styles.licenseBadge}>
            <Text style={styles.licenseText} numberOfLines={1}>
              {track.license ?? 'Free licence'}
            </Text>
          </View>
          <Text style={styles.playableText}>
            {playable
              ? track.previewOnly ? 'Licensed preview' : 'Full song'
              : 'Metadata only'}
          </Text>
        </View>
      </View>
      <Text style={styles.duration}>{formatDuration(track.durationMs)}</Text>
      <Ionicons
        name={isPlaying ? 'pause-circle' : 'play-circle'}
        size={26}
        color={playable ? colors.accent : colors.textMuted}
      />
      <Pressable onPress={onToggleSave} hitSlop={10} style={styles.iconButton}
        accessibilityRole="button"
        accessibilityLabel={saved ? 'Remove from Library Free list' : 'Save to Library'}>
        <Ionicons
          name={saved ? 'bookmark' : 'bookmark-outline'}
          size={19}
          color={saved ? colors.accent : colors.textMuted}
        />
      </Pressable>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    paddingHorizontal: spacing.lg, paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  headerCopy: { flex: 1, gap: 2 },
  title: { fontSize: 32, lineHeight: 38, fontWeight: '800', letterSpacing: -0.8, color: '#fff' },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  searchBar: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    marginHorizontal: spacing.xl, paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2, borderRadius: radii.pill,
    backgroundColor: colors.surface, borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  searchInput: { flex: 1, color: colors.textPrimary, ...typography.body, padding: 0 },
  chips: {
    paddingHorizontal: spacing.xl, paddingVertical: spacing.md,
    gap: spacing.sm, flexDirection: 'row',
  },
  chip: {
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderRadius: radii.pill, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  chipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { ...typography.caption, fontWeight: '600', color: colors.textSecondary },
  chipTextActive: { color: colors.accentText },
  notice: {
    flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm,
    marginHorizontal: spacing.xl, marginBottom: spacing.md,
    padding: spacing.md, borderRadius: radii.md,
    backgroundColor: colors.surface, borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  noticeText: { flex: 1, ...typography.caption, color: colors.textSecondary },
  errorNotes: {
    ...typography.caption, fontSize: 11, color: colors.textMuted,
    paddingHorizontal: spacing.xl, paddingBottom: spacing.sm,
  },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  loadingText: { ...typography.body, color: colors.textSecondary },
  listContent: { paddingBottom: 190 },
  row: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.lg,
    gap: spacing.md, borderRadius: radii.md,
  },
  rowActive: { backgroundColor: 'rgba(255,255,255,0.07)' },
  rowPressed: { backgroundColor: colors.surfacePressed },
  rowDisabled: { opacity: 0.55 },
  thumb: { width: 48, height: 48, aspectRatio: 1, borderRadius: 10 },
  meta: { flex: 1, gap: 2 },
  trackTitle: { ...typography.subtitle, color: colors.textPrimary },
  activeText: { color: colors.accent },
  trackSubtitle: { ...typography.caption, color: colors.textSecondary },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  licenseBadge: {
    paddingHorizontal: 6, paddingVertical: 1, borderRadius: radii.pill,
    backgroundColor: colors.accentMuted, maxWidth: '70%',
  },
  licenseText: { fontSize: 10, fontWeight: '700', color: colors.accent },
  playableText: { fontSize: 11, color: colors.textMuted },
  duration: {
    ...typography.caption, color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  iconButton: { padding: 2 },
});
