import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { Glass } from '@/components/Glass';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, spacing, typography } from '@/theme/tokens';
import type { Track } from '@/types/music';

/** Tunely Wrapped: real local listening stats only, no invented numbers. */
export default function WrappedScreen() {
  const playCounts = useLibraryStore((s) => s.playCounts);
  const estimatedListeningMs = useLibraryStore((s) => s.estimatedListeningMs);
  const remoteTracksById = useLibraryStore((s) => s.remoteTracksById);
  const playTrack = usePlayerStore((s) => s.playTrack);

  const topTracks = useMemo(
    () =>
      Object.entries(playCounts)
        .map(([id, count]) => ({ track: remoteTracksById[id], count }))
        .filter((x): x is { track: Track; count: number } => Boolean(x.track))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5),
    [playCounts, remoteTracksById],
  );
  const topArtists = useMemo(() => {
    const byArtist = new Map<string, number>();
    Object.entries(playCounts).forEach(([id, count]) => {
      const artist = remoteTracksById[id]?.artist;
      if (artist) byArtist.set(artist, (byArtist.get(artist) ?? 0) + count);
    });
    return [...byArtist.entries()]
      .map(([artist, count]) => ({ artist, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
  }, [playCounts, remoteTracksById]);

  const totalPlays = Object.values(playCounts).reduce((a, b) => a + b, 0);
  const minutes = Math.round(estimatedListeningMs / 60_000);
  const year = new Date().getFullYear();

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={28} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.headerTitle}>Tunely Wrapped</Text>
        <View style={{ width: 28 }} />
      </View>

      {totalPlays === 0 ? (
        <EmptyState
          icon="sparkles-outline"
          title="Nothing to wrap yet"
          description="Play a few songs in Tunely and your real listening stats will show up here."
        />
      ) : (
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {/* Receipt-style share card */}
          <Glass style={styles.receipt} radius={28}>
            <Text style={styles.receiptBrand}>TUNELY WRAPPED {year}</Text>
            <View style={styles.dashed} />
            <View style={styles.statRow}>
              <View style={styles.stat}>
                <Text style={styles.statValue}>{totalPlays}</Text>
                <Text style={styles.statLabel}>plays</Text>
              </View>
              <View style={styles.stat}>
                <Text style={styles.statValue}>~{minutes}</Text>
                <Text style={styles.statLabel}>minutes*</Text>
              </View>
              <View style={styles.stat}>
                <Text style={styles.statValue}>{topArtists.length}</Text>
                <Text style={styles.statLabel}>top artists</Text>
              </View>
            </View>
            <View style={styles.dashed} />
            {topTracks[0] ? (
              <>
                <Text style={styles.receiptLabel}>MOST PLAYED</Text>
                <Text numberOfLines={2} style={styles.receiptTop}>
                  {topTracks[0].track.title}
                </Text>
                <Text style={styles.receiptArtist}>
                  {topTracks[0].track.artist} · {topTracks[0].count} plays
                </Text>
              </>
            ) : null}
            <Text style={styles.footnote}>
              *Estimated on this device: previews count 30 seconds, full songs count their length.
            </Text>
          </Glass>

          <Text style={styles.section}>Top tracks</Text>
          <Glass style={styles.listCard}>
            {topTracks.map(({ track, count }, index) => (
              <Pressable
                key={track.id}
                onPress={() => { playTrack(track, topTracks.map((t) => t.track)); router.push('/player'); }}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={`Play ${track.title} by ${track.artist}, ${count} plays`}
              >
                <Text style={styles.rank}>{index + 1}</Text>
                <ArtworkTile artwork={track.artwork} size={48} borderRadius={10} thumbnailUrl={track.thumbnailUrl} showRing={false} />
                <View style={styles.rowCopy}>
                  <Text numberOfLines={1} style={styles.rowTitle}>{track.title}</Text>
                  <Text numberOfLines={1} style={styles.rowMeta}>{track.artist}</Text>
                </View>
                <Text style={styles.count}>{count}×</Text>
              </Pressable>
            ))}
          </Glass>

          <Text style={styles.section}>Top artists</Text>
          <Glass style={styles.listCard}>
            {topArtists.map(({ artist, count }, index) => (
              <View key={artist} style={styles.row}>
                <Text style={styles.rank}>{index + 1}</Text>
                <View style={styles.artistAvatar}>
                  <Ionicons name="person" size={20} color={colors.accent} />
                </View>
                <View style={styles.rowCopy}>
                  <Text numberOfLines={1} style={styles.rowTitle}>{artist}</Text>
                  <Text style={styles.rowMeta}>{count} plays</Text>
                </View>
              </View>
            ))}
          </Glass>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: spacing.lg, paddingVertical: spacing.md,
  },
  headerTitle: { ...typography.title, color: colors.textPrimary },
  content: { paddingHorizontal: spacing.lg, paddingBottom: 140, gap: spacing.md },
  receipt: { padding: spacing.xl, gap: spacing.md },
  receiptBrand: {
    color: colors.accent, fontSize: 13, fontWeight: '800',
    letterSpacing: 2, textAlign: 'center',
  },
  dashed: {
    borderTopWidth: 1, borderStyle: 'dashed', borderColor: 'rgba(255,255,255,0.25)',
  },
  statRow: { flexDirection: 'row', justifyContent: 'space-around' },
  stat: { alignItems: 'center', gap: 2 },
  statValue: { fontSize: 34, fontWeight: '800', color: colors.textPrimary, letterSpacing: -0.5 },
  statLabel: { ...typography.caption, color: colors.textSecondary },
  receiptLabel: {
    ...typography.micro, color: colors.textMuted, letterSpacing: 1.5, textAlign: 'center',
  },
  receiptTop: {
    fontSize: 24, lineHeight: 30, fontWeight: '800',
    color: colors.textPrimary, textAlign: 'center',
  },
  receiptArtist: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  footnote: { ...typography.micro, color: colors.textMuted, textAlign: 'center' },
  section: { ...typography.section, color: colors.textPrimary, marginTop: spacing.md },
  listCard: { paddingVertical: spacing.sm },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
  },
  rank: { width: 22, textAlign: 'center', fontWeight: '800', color: colors.accent, fontSize: 16 },
  rowCopy: { flex: 1, gap: 1 },
  rowTitle: { ...typography.subtitle, color: colors.textPrimary },
  rowMeta: { ...typography.caption, color: colors.textSecondary },
  count: { ...typography.subtitle, color: colors.textSecondary },
  artistAvatar: {
    width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accentMuted,
    alignItems: 'center', justifyContent: 'center',
  },
  pressed: { opacity: 0.8 },
});
