import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { ArtworkTile } from '@/components/ArtworkTile';
import { Glass } from '@/components/Glass';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, spacing, typography } from '@/theme/tokens';

interface MiniPlayerProps {
  bottomOffset: number;
}

/** Floating pill mini-player (Apple Music style). */
export function MiniPlayer({ bottomOffset }: MiniPlayerProps) {
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const skipNext = usePlayerStore((state) => state.skipNext);
  const previewArtworkUrl = usePlayerStore((state) => state.previewArtworkUrl);

  if (!currentTrack) return null;

  return (
    <Animated.View
      entering={FadeInDown.duration(220)}
      exiting={FadeOutDown.duration(180)}
      style={[styles.wrapper, { bottom: bottomOffset }]}
    >
      <Glass radius={28} style={styles.glassWrap}>
      <Pressable
        onPress={() => router.push('/player')}
        style={({ pressed }) => [styles.container, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Now playing ${currentTrack.title} by ${currentTrack.artist}. Tap to expand.`}
      >
        {/* Square artwork only — no YouTube video in the mini-player. */}
        <ArtworkTile
          artwork={currentTrack.artwork}
          size={42}
          borderRadius={14}
          showRing={false}
          thumbnailUrl={previewArtworkUrl ?? currentTrack.thumbnailUrl}
        />

        <View style={styles.meta}>
          <Text numberOfLines={1} style={styles.title}>{currentTrack.title}</Text>
          <Text numberOfLines={1} style={styles.artist}>{currentTrack.artist}</Text>
        </View>

        <Pressable
          onPress={togglePlayPause}
          hitSlop={12}
          style={styles.playControl}
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
        >
          <Ionicons name={isPlaying ? 'pause' : 'play'} size={22} color={colors.accentText} />
        </Pressable>

        <Pressable
          onPress={skipNext}
          hitSlop={12}
          style={styles.control}
          accessibilityRole="button"
          accessibilityLabel="Next track"
        >
          <Ionicons name="play-forward" size={24} color="#fff" />
        </Pressable>
      </Pressable>
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    zIndex: 20,
  },
  glassWrap: { backgroundColor: colors.miniPlayer },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 62,
    paddingLeft: spacing.sm,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  playControl: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  pressed: { opacity: 0.92 },
  meta: { flex: 1, gap: 1 },
  title: { ...typography.subtitle, fontSize: 15, color: '#fff' },
  artist: { ...typography.body, fontSize: 13, color: colors.textSecondary },
  control: { alignItems: 'center', justifyContent: 'center' },
});
