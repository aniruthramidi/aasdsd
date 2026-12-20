import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { LyricsState } from '@/hooks/useLyrics';
import { colors, spacing, typography } from '@/theme/tokens';

interface LyricsViewProps {
  lyrics: LyricsState;
  /** Tap a timed line to seek. Omit to render lines as plain text. */
  onSeekLine?: (startMs: number) => void;
  /** Reports each line's y offset within this view (for auto-scroll). */
  onLineLayout?: (index: number, y: number) => void;
}

/**
 * Shared synced-lyrics rendering for the player and the Lyrics tab.
 * Renders inside the caller's scroll container — it owns no scrolling.
 */
export function LyricsView({ lyrics, onSeekLine, onLineLayout }: LyricsViewProps) {
  if (lyrics.status === 'idle' || lyrics.status === 'loading') {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.accent} />
        <Text style={styles.muted}>Loading lyrics…</Text>
      </View>
    );
  }

  if (lyrics.status === 'error') {
    return (
      <View style={styles.message}>
        <Text style={styles.muted}>
          Couldn’t load lyrics right now. Check your connection and try again.
        </Text>
        <Pressable
          onPress={lyrics.retry}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Retry loading lyrics"
        >
          <Text style={styles.retry}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  if (!lyrics.result?.available) {
    return <Text style={styles.muted}>Lyrics aren’t available for this track.</Text>;
  }

  return (
    <View style={styles.lines}>
      {lyrics.lines.length > 0 ? (
        lyrics.lines.map((line, index) => {
          const seekable = line.startMs != null && Boolean(onSeekLine);
          return (
            <Pressable
              key={`${index}-${line.startMs ?? 'x'}`}
              disabled={!seekable}
              onPress={() => {
                if (line.startMs != null) onSeekLine?.(line.startMs);
              }}
              onLayout={(event) => onLineLayout?.(index, event.nativeEvent.layout.y)}
              accessibilityRole={seekable ? 'button' : undefined}
              accessibilityLabel={seekable ? `Seek to: ${line.text}` : undefined}
              accessibilityState={index === lyrics.activeIndex ? { selected: true } : undefined}
            >
              <Text
                style={[styles.line, index === lyrics.activeIndex && styles.lineActive]}
              >
                {line.text}
              </Text>
            </Pressable>
          );
        })
      ) : (
        <Text style={styles.line}>{lyrics.result.lyrics}</Text>
      )}
      {lyrics.result.source ? (
        <Text style={styles.source}>Lyrics via {lyrics.result.source}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  lines: { gap: spacing.sm },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  message: { gap: spacing.sm, alignItems: 'flex-start' },
  muted: { ...typography.body, color: 'rgba(255,255,255,0.6)', lineHeight: 20 },
  retry: { ...typography.subtitle, color: colors.accent, fontWeight: '700' },
  line: {
    fontSize: 19,
    lineHeight: 27,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.45)',
  },
  lineActive: { color: '#fff', fontSize: 21, lineHeight: 29 },
  source: { ...typography.micro, color: 'rgba(255,255,255,0.4)', marginTop: spacing.md },
});
